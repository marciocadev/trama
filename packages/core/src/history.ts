/**
 * `.trama/history/`: one file per finished prompt, versioned with the project. It never holds code,
 * patches, answers or evidence, because the evidence may quote the output of a command. The output
 * of the checks is taken out of the text of a prompt for the same reason.
 *
 * The files come from a repository, so whoever can push to it can write them. An imported prompt is
 * only something to look at: its steps can never start, whatever the file says.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ulid } from "ulid";
import { z } from "zod";
import { type Db, transaction } from "./db.ts";
import { withoutOutput } from "./fix.ts";
import { Operation, StepKind, StepStatus } from "./model.ts";
import { criteriaOf, dependenciesOf, findCycle, plansOf, stepsOfPlan } from "./plans.ts";
import { historyFolder, readConfig } from "./project.ts";
import { getPrompt, type Prompt } from "./prompts.ts";

const FORMAT = 1;
const MAX_FILE_SIZE = 4 * 1024 * 1024;

const Id = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const Time = z.number().int().nonnegative();
const Count = z.number().int().nonnegative().nullable();

const HistoryStep = z.object({
  id: Id,
  ordinal: z.number().int().positive(),
  title: z.string(),
  description: z.string(),
  kind: StepKind,
  reason: z.string().nullable(),
  quote: z
    .object({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
    .nullable(),
  scope: z.array(z.string()),
  // A step that was picked up again is not running for whoever reads the history.
  status: StepStatus.transform((status) => (status === "running" ? "approved" : status)),
  dependsOn: z.array(Id),
  criteria: z.array(z.object({ text: z.string(), met: z.boolean().nullable() })),
  startedAt: Time.nullable(),
  finishedAt: Time.nullable(),
});

const HistoryChange = z.object({
  file: z.string(),
  operation: Operation,
  /** Null when no step accounts for the change. */
  step: Id.nullable(),
  outOfScope: z.boolean(),
  /** Only there when it is true. Versions before 0.3.0 ignore it. */
  undone: z.literal(true).optional(),
  added: Count,
  removed: Count,
});
type HistoryChange = z.infer<typeof HistoryChange>;

const HistoryPrompt = z.object({
  format: z.literal(FORMAT),
  id: Id,
  /** `P12` in the interface. Another clone may already use it for another prompt. */
  number: z.number().int().positive(),
  text: z.string(),
  source: z.enum(["app", "terminal"]),
  status: z.enum(["done", "answered", "rejected", "interrupted", "failed"]),
  createdAt: Time,
  finishedAt: Time,
  plans: z.array(
    z.object({
      status: z.enum(["pending", "approved", "changes_requested", "rejected"]),
      steps: z.array(HistoryStep),
    }),
  ),
  changes: z.array(HistoryChange),
});
type HistoryPrompt = z.infer<typeof HistoryPrompt>;

/**
 * Writes the finished prompts that are not in the history yet, or that changed since. Those that
 * end while the history is off stay out of it, also if the user turns it on later.
 */
export function exportHistory(db: Db, root: string): void {
  const { history } = readConfig(root);
  if (!history) {
    db.exec("UPDATE prompts SET exported = 0 WHERE exported IS NULL AND finished_at IS NOT NULL");
    return;
  }
  const waiting = db
    .prepare(
      `SELECT id, touched FROM prompts
       WHERE finished_at IS NOT NULL AND (exported IS NULL OR (exported > 0 AND exported < touched))`,
    )
    .all();
  for (const { id, touched } of waiting) {
    const prompt = getPrompt(db, String(id));
    if (!prompt) continue;
    writeFile(root, prompt.id, `${JSON.stringify(describePrompt(db, prompt), null, 2)}\n`);
    db.prepare("UPDATE prompts SET exported = ? WHERE id = ?").run(Number(touched), prompt.id);
  }
}

/** Adds the prompts of the history that the database does not have. Returns what it could not read. */
export function importHistory(db: Db, root: string): { file: string; problem: string }[] {
  const problems: { file: string; problem: string }[] = [];
  const imported: HistoryPrompt[] = [];
  // The names are ULIDs, so this is also the order in which the prompts were sent.
  for (const file of historyFiles(root)) {
    const id = file.slice(0, -".json".length);
    if (getPrompt(db, id)) continue;
    try {
      const prompt = readFile(root, file);
      if (prompt.id !== id) throw new Error("The id is not the name of the file.");
      const cycle = findCycle(new Map(stepsOf(prompt).map((step) => [step.id, step.dependsOn])));
      if (cycle) throw new Error("Its steps depend on each other in a circle.");
      transaction(db, () => insertPrompt(db, prompt));
      imported.push(prompt);
    } catch (error) {
      problems.push({ file, problem: error instanceof Error ? error.message : String(error) });
    }
  }
  // Afterwards, because a step may depend on a step of an earlier prompt.
  transaction(db, () => {
    const depend = db.prepare(
      `INSERT OR IGNORE INTO step_deps (step_id, depends_on_id)
       SELECT ?, id FROM steps WHERE id = ? AND prompt_id <= ?`,
    );
    for (const prompt of imported) {
      for (const step of stepsOf(prompt)) {
        for (const other of step.dependsOn) depend.run(step.id, other, prompt.id);
      }
    }
  });
  return problems;
}

const stepsOf = ({ plans }: HistoryPrompt) => plans.flatMap(({ steps }) => steps);

function describePrompt(db: Db, prompt: Prompt): HistoryPrompt {
  const { id, number, source } = prompt;
  const { text, move } = withoutOutput(prompt.text);
  return HistoryPrompt.parse({
    format: FORMAT,
    id,
    number,
    text,
    source,
    status: prompt.status,
    createdAt: prompt.created_at,
    finishedAt: prompt.finished_at,
    plans: plansOf(db, id).map((plan) => ({
      status: plan.status,
      steps: stepsOfPlan(db, plan.id).map((step) => ({
        id: step.id,
        ordinal: step.ordinal,
        title: step.title,
        description: step.description,
        kind: step.kind,
        reason: step.reason,
        quote:
          step.quote_start === null || step.quote_end === null
            ? null
            : move({ start: step.quote_start, end: step.quote_end }),
        scope: step.scope,
        status: step.status,
        dependsOn: dependenciesOf(db, step.id).map((other) => other.id),
        criteria: criteriaOf(db, step.id).map(({ text, met }) => ({ text, met })),
        startedAt: step.started_at,
        finishedAt: step.finished_at,
      })),
    })),
    changes: changesByFile(db, id),
  });
}

const ChangeRow = z.object({
  file: z.string(),
  operation: Operation,
  step_id: z.string().nullable(),
  out_of_scope: z.number(),
  undone_at: z.number().nullable(),
  added: z.number().nullable(),
  removed: z.number().nullable(),
});

/**
 * One entry for each file of a step, however many times Claude edited it. What the user undid is
 * apart from what is still there.
 */
function changesByFile(db: Db, promptId: string): HistoryChange[] {
  const rows = z.array(ChangeRow).parse(
    db
      .prepare(
        `SELECT file, operation, step_id, out_of_scope, undone_at, added, removed FROM changes
         WHERE prompt_id = ? ORDER BY rowid`,
      )
      .all(promptId),
  );
  const files = new Map<string, HistoryChange>();
  for (const row of rows) {
    const isUndone = row.undone_at !== null;
    const key = JSON.stringify([row.step_id, row.file, isUndone]);
    const before = files.get(key);
    const isNew = before?.operation === "created" && row.operation === "modified";
    files.set(key, {
      file: row.file,
      operation: isNew ? "created" : row.operation,
      step: row.step_id,
      outOfScope: row.out_of_scope === 1,
      ...(isUndone ? { undone: true as const } : {}),
      added: sum(before, before?.added, row.added),
      removed: sum(before, before?.removed, row.removed),
    });
  }
  return [...files.values()];
}

/** A count that is not known makes the sum unknown. */
function sum(
  before: HistoryChange | undefined,
  known: number | null | undefined,
  more: number | null,
): number | null {
  if (!before) return more;
  return known == null || more === null ? null : known + more;
}

function insertPrompt(db: Db, prompt: HistoryPrompt): void {
  // Its conversation is on another computer, and no other prompt belongs to it.
  const sessionId = `imported:${prompt.id}`;
  const taken = db.prepare("SELECT 1 FROM prompts WHERE number = ?").get(prompt.number);
  db.prepare(
    `INSERT INTO prompts
       (id, number, text, session_id, source, status, created_at, finished_at, imported, exported)
     VALUES (?, coalesce(?, (SELECT max(number) + 1 FROM prompts)), ?, ?, ?, ?, ?, ?, 1, 0)`,
  ).run(
    prompt.id,
    taken ? null : prompt.number,
    prompt.text,
    sessionId,
    prompt.source,
    prompt.status,
    prompt.createdAt,
    prompt.finishedAt,
  );

  for (const [index, plan] of prompt.plans.entries()) {
    const planId = ulid();
    db.prepare(
      `INSERT INTO plans (id, prompt_id, revision, summary, status, created_at)
       VALUES (?, ?, ?, '', ?, ?)`,
    ).run(planId, prompt.id, index + 1, plan.status, prompt.createdAt);
    for (const step of plan.steps) insertStep(db, prompt, planId, step);
  }

  const steps = new Set(stepsOf(prompt).map(({ id }) => id));
  for (const change of prompt.changes) {
    const id = ulid();
    db.prepare(
      `INSERT INTO changes (id, prompt_id, step_id, session_id, file, operation, added, removed,
         out_of_scope, undone_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      prompt.id,
      change.step !== null && steps.has(change.step) ? change.step : null,
      sessionId,
      change.file,
      change.operation,
      change.added,
      change.removed,
      change.outOfScope ? 1 : 0,
      change.undone ? prompt.finishedAt : null,
      prompt.finishedAt,
    );
    db.prepare(
      "INSERT INTO change_contents (change_id, skipped_reason) VALUES (?, 'imported')",
    ).run(id);
  }
}

function insertStep(
  db: Db,
  prompt: HistoryPrompt,
  planId: string,
  step: z.infer<typeof HistoryStep>,
): void {
  // Never highlight the wrong words.
  const { quote } = step;
  const isInText = quote !== null && quote.start < quote.end && quote.end <= prompt.text.length;
  db.prepare(
    `INSERT INTO steps (id, prompt_id, plan_id, ordinal, title, description, kind, reason,
       quote_start, quote_end, scope, status, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    step.id,
    prompt.id,
    planId,
    step.ordinal,
    step.title,
    step.description,
    step.kind,
    step.reason,
    isInText ? quote.start : null,
    isInText ? quote.end : null,
    JSON.stringify(step.scope),
    step.status,
    step.startedAt,
    step.finishedAt,
  );
  const criterion = db.prepare("INSERT INTO criteria (id, step_id, text, met) VALUES (?, ?, ?, ?)");
  for (const { text, met } of step.criteria) {
    criterion.run(ulid(), step.id, text, met === null ? null : Number(met));
  }
}

function historyFiles(root: string): string[] {
  try {
    return readdirSync(historyFolder(root))
      .filter((file) => file.endsWith(".json"))
      .sort();
  } catch {
    // Nothing was written yet.
    return [];
  }
}

function readFile(root: string, file: string): HistoryPrompt {
  const path = join(historyFolder(root), file);
  if (statSync(path).size > MAX_FILE_SIZE) throw new Error("The file is too large.");
  const parsed = HistoryPrompt.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
  return parsed.data;
}

/** Whoever reads the folder sees the old file or the new one, never half of it. */
function writeFile(root: string, id: string, content: string): void {
  const folder = historyFolder(root);
  const path = join(folder, `${id}.json`);
  try {
    if (readFileSync(path, "utf8") === content) return;
  } catch {
    // It is not there yet.
  }
  mkdirSync(folder, { recursive: true });
  // `local/` is ignored by git and on the same disk.
  const draft = join(folder, "../local", `${id}.${process.pid}.tmp`);
  try {
    writeFileSync(draft, content);
    renameSync(draft, path);
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
}
