/**
 * The model and the effort level of each prompt: what the user chose, and what ran. They are rows of
 * `events`, so that an earlier app or plugin can still open the database.
 */
import { type Db, transaction } from "./db.ts";
import type { Prompt } from "./prompts.ts";
import { type PromptSummary, Setup } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";

const CHOSEN = "prompt.chosen";
const RAN = "prompt.ran";

export function recordChosen(db: Db, promptId: string, chosen: Setup): void {
  recordEvent(db, { kind: CHOSEN, detail: JSON.stringify(chosen), promptId });
}

/** Called by the hooks, again and again. Writes only what is different from the last time. */
export function recordRan(db: Db, prompt: Prompt, ran: Setup): void {
  // What Claude does after the end, such as reading the result of a command, is not the prompt.
  if (prompt.finished_at !== null) return;
  const isKnown = () => {
    const last = setupsOf(db, prompt.id).ran.at(-1);
    return last?.model === ran.model && last.effort === ran.effort;
  };
  if (isKnown()) return;
  transaction(db, () => {
    // Claude uses several tools at once, and each one has its hook.
    if (isKnown()) return;
    recordEvent(db, { kind: RAN, detail: JSON.stringify(ran), promptId: prompt.id });
    // Events have no trigger. This one tells the app that the prompt changed.
    db.prepare("UPDATE prompts SET status = status WHERE id = ?").run(prompt.id);
  });
}

export function setupsOf(db: Db, promptId: string): Pick<PromptSummary, "chosen" | "ran"> {
  const read = (kind: string) =>
    db
      .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = ? ORDER BY rowid")
      .all(promptId, kind)
      .map(({ detail }) => Setup.parse(JSON.parse(String(detail))));
  return { chosen: read(CHOSEN)[0] ?? null, ran: read(RAN) };
}
