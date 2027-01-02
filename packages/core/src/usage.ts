/**
 * What each prompt of the app used: the time that Claude worked, and the tokens and the estimated
 * cost that Claude Code says at the end of a run. They are rows of `events`, so that an earlier app
 * or plugin can still open the database.
 */
import { z } from "zod";
import { type Response, splitUsage } from "./costs.ts";
import { type Db, transaction } from "./db.ts";
import { modelName } from "./model.ts";
import { getPrompt, type Prompt } from "./prompts.ts";
import { type ModelUsage, type Usage, UsagePart, type UsageTotal } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";

const USED = "prompt.used";

const Counts = z.object({
  input: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
});
const COUNTS = Counts.keyof().options;

const Spent = Counts.extend({
  model: z.string(),
  /** In dollars, from the prices that Claude Code has inside. */
  cost: z.number(),
  /** False when Claude Code has no price for the model, and `cost` is a guess. */
  priced: z.boolean(),
});
export type Spent = z.infer<typeof Spent>;

/** Null when Claude never got to work. */
const Used = z
  .object({
    worked: z.number(),
    models: z.array(Spent),
    /** What the whole conversation had spent by then. Null when nobody knows. */
    conversation: z.array(Spent).nullable(),
    /** Version 0.8.0 and earlier did not keep them. */
    parts: z.array(UsagePart).catch([]),
  })
  .nullable();
type Used = z.infer<typeof Used>;

export type Run = {
  startedAt: number;
  endedAt: number;
  /** Null when Claude Code did not say, as when it was killed. */
  spent: Spent[] | null;
  /** The answers of the API that Claude Code showed. */
  responses: readonly Response[];
  /** Whether `spent` includes the earlier prompts of the conversation. */
  addsUp: boolean;
};

/** Called when a run is over, before `finishPrompt`. Null when Claude never got to work. */
export function recordUsed(db: Db, promptId: string, run: Run | null): void {
  transaction(db, () => {
    const prompt = getPrompt(db, promptId);
    if (!prompt) return;
    const detail = JSON.stringify(run && measure(db, prompt, run));
    recordEvent(db, { kind: USED, detail, promptId });
  });
}

/** Null when nothing is known, as for every prompt of the terminal. */
export function usageOf(db: Db, promptId: string): Usage | null {
  const row = db
    .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = ?")
    .get(promptId, USED);
  const used = row ? parse(row.detail) : null;
  return used && { worked: used.worked, models: byName(used.models), parts: used.parts };
}

/** What the prompts that ended from `since` on used together. */
export function usageSince(db: Db, since: number): UsageTotal {
  const rows = db
    .prepare(
      `SELECT detail FROM prompts LEFT JOIN events ON prompt_id = prompts.id AND kind = ?
       WHERE imported = 0 AND finished_at >= ?`,
    )
    .all(USED, since);
  const known = rows.flatMap(({ detail }) => (detail === null ? [] : (parse(detail) ?? [])));
  const counted = known.filter(({ models }) => models.length > 0);
  const unknown = rows.filter(({ detail }) => detail === null).length;
  return {
    worked: known.reduce((sum, { worked }) => sum + worked, 0),
    models: byName(counted.flatMap(({ models }) => models)),
    prompts: counted.length,
    missing: unknown + known.length - counted.length,
  };
}

function measure(db: Db, prompt: Prompt, run: Run): Used {
  const { startedAt, endedAt, spent, addsUp, responses } = run;
  const before = addsUp ? spentBefore(db, prompt) : [];
  const models = spent && before ? without(spent, before) : [];
  return {
    // The clock of the computer may have gone back.
    worked: Math.max(0, endedAt - startedAt - waited(db, prompt.id, run)),
    models,
    conversation: addsUp ? spent : null,
    parts: splitUsage(byName(models), responses),
  };
}

/** What the conversation had spent when this prompt started. Null when nobody knows. */
function spentBefore(db: Db, { id, session_id }: Prompt): Spent[] | null {
  const earlier = db
    .prepare(
      `SELECT detail FROM prompts LEFT JOIN events ON prompt_id = prompts.id AND kind = ?
       WHERE session_id = ? AND prompts.id < ? ORDER BY prompts.id DESC`,
    )
    .all(USED, session_id, id);
  for (const { detail } of earlier) {
    // From the terminal, or from an app that did not keep it. Claude Code counts it all the same.
    if (detail === null) return null;
    const conversation = parse(detail)?.conversation;
    if (conversation) return conversation;
    // Claude Code only saves its count when a run ends well, so this one is not in the next.
  }
  return [];
}

function without(all: readonly Spent[], before: readonly Spent[]): Spent[] {
  const known = new Map(before.map((spent) => [spent.model, spent]));
  const rest = all.map((spent) => {
    const earlier = known.get(spent.model);
    known.delete(spent.model);
    if (!earlier) return spent;
    const left = { ...spent, cost: Math.max(0, spent.cost - earlier.cost) };
    for (const count of COUNTS) left[count] -= earlier[count];
    return left;
  });
  // A count only goes down when it starts again, as after `/clear`.
  const startedAgain = known.size > 0 || rest.some((spent) => COUNTS.some((key) => spent[key] < 0));
  return (startedAgain ? [...all] : rest).filter((spent) => COUNTS.some((key) => spent[key] > 0));
}

/** How long Claude waited for the user: for a plan, or for a permission. Several may overlap. */
function waited(db: Db, promptId: string, { startedAt, endedAt }: Run): number {
  const waits = z
    .array(z.object({ created_at: z.number(), decided_at: z.number().nullable() }))
    .parse(
      db
        .prepare(
          `SELECT created_at, decided_at FROM plans WHERE prompt_id = ?
         UNION ALL SELECT created_at, decided_at FROM permission_requests WHERE prompt_id = ?
         ORDER BY created_at`,
        )
        .all(promptId, promptId),
    );
  let total = 0;
  let until = startedAt;
  for (const { created_at, decided_at } of waits) {
    const from = Math.max(until, created_at);
    const to = Math.min(decided_at ?? endedAt, endedAt);
    if (to <= from) continue;
    total += to - from;
    until = to;
  }
  return total;
}

/** `claude-opus-5-6` and `claude-opus-5-6[1m]` are one model for the user. The dearest comes first. */
function byName(all: readonly Spent[]): ModelUsage[] {
  const models = new Map<string, ModelUsage>();
  for (const spent of all) {
    const name = modelName(spent.model);
    const cost = spent.priced ? spent.cost : null;
    const model = models.get(name);
    if (!model) {
      const { input, cacheRead, cacheWrite, output } = spent;
      models.set(name, { name, input, cacheRead, cacheWrite, output, cost });
      continue;
    }
    for (const count of COUNTS) model[count] += spent[count];
    model.cost = model.cost === null || cost === null ? null : model.cost + cost;
  }
  return [...models.values()].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
}

const parse = (detail: unknown): Used => Used.parse(JSON.parse(String(detail)));
