/**
 * The model, the effort level and the auto mode of each prompt: what the user chose, and what ran.
 * They are rows of `events`, so that an earlier app or plugin can still open the database.
 */
import { z } from "zod";
import { type Db, transaction } from "./db.ts";
import type { Prompt } from "./prompts.ts";
import { Chosen, type PromptSummary, Setup } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";

const CHOSEN = "prompt.chosen";
const RAN = "prompt.ran";
const AUTO = "prompt.auto";

export function recordChosen(db: Db, promptId: string, chosen: Chosen): void {
  recordEvent(db, { kind: CHOSEN, detail: JSON.stringify(chosen), promptId });
}

export function recordRan(db: Db, prompt: Prompt, { model, effort }: Setup): void {
  recordChange(db, prompt, RAN, JSON.stringify({ model, effort }));
}

export function recordAuto(db: Db, prompt: Prompt, on: boolean): void {
  recordChange(db, prompt, AUTO, JSON.stringify(on));
}

export function setupsOf(db: Db, promptId: string): Pick<PromptSummary, "chosen" | "ran" | "auto"> {
  const read = <T>(kind: string, schema: z.ZodType<T>) =>
    details(db, promptId, kind).map((detail) => schema.parse(JSON.parse(detail)));
  return {
    chosen: read(CHOSEN, Chosen)[0] ?? null,
    ran: read(RAN, Setup),
    auto: read(AUTO, z.boolean()).at(-1) ?? null,
  };
}

/** Called by the hooks, again and again. Writes only what is different from the last time. */
function recordChange(db: Db, prompt: Prompt, kind: string, detail: string): void {
  // What Claude does after the end, such as reading the result of a command, is not the prompt.
  if (prompt.finished_at !== null) return;
  const isKnown = () => details(db, prompt.id, kind).at(-1) === detail;
  if (isKnown()) return;
  transaction(db, () => {
    // Claude uses several tools at once, and each one has its hook.
    if (isKnown()) return;
    recordEvent(db, { kind, detail, promptId: prompt.id });
    // Events have no trigger. This one tells the app that the prompt changed.
    db.prepare("UPDATE prompts SET status = status WHERE id = ?").run(prompt.id);
  });
}

function details(db: Db, promptId: string, kind: string): string[] {
  return db
    .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = ? ORDER BY rowid")
    .all(promptId, kind)
    .map(({ detail }) => String(detail));
}
