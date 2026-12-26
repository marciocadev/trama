/**
 * What the command that checks the project said after a prompt. The command itself is never here: it
 * is in the settings of the app, because whoever can write to the repository could change this
 * database too.
 *
 * They are rows of `events`, so that an earlier app or plugin can still open the database. The output
 * may have secrets, so nothing of it goes to the history.
 */
import { type Db, transaction } from "./db.ts";
import { CheckRun } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";

const CHECKED = "prompt.checked";
const ATTEMPT = "prompt.attempt";

/** Takes the place of what an earlier run said about the prompt. */
export function recordCheck(db: Db, promptId: string, run: CheckRun): void {
  transaction(db, () => {
    db.prepare("DELETE FROM events WHERE prompt_id = ? AND kind = ?").run(promptId, CHECKED);
    recordEvent(db, { kind: CHECKED, detail: JSON.stringify(run), promptId });
    // Events have no trigger. This one tells the app that the prompt changed.
    db.prepare("UPDATE prompts SET status = status WHERE id = ?").run(promptId);
  });
}

export function checkOf(db: Db, promptId: string): CheckRun | null {
  const detail = detailOf(db, promptId, CHECKED);
  return detail === null ? null : CheckRun.parse(JSON.parse(detail));
}

/** For a new engine: the one that was running these is gone, and did not say how they ended. */
export function closeLostChecks(db: Db): void {
  for (const row of db.prepare("SELECT prompt_id FROM events WHERE kind = ?").all(CHECKED)) {
    const promptId = String(row.prompt_id);
    const run = checkOf(db, promptId);
    if (run?.status === "running") recordCheck(db, promptId, { ...run, status: "stopped" });
  }
}

/** Marks a prompt that Trama sent by itself, because the checks failed. The first one is 1. */
export function recordAttempt(db: Db, promptId: string, attempt: number): void {
  recordEvent(db, { kind: ATTEMPT, detail: String(attempt), promptId });
}

/** Null for a prompt that the user wrote. */
export function attemptOf(db: Db, promptId: string): number | null {
  const detail = detailOf(db, promptId, ATTEMPT);
  return detail === null ? null : Number(detail);
}

export function hasChanges(db: Db, promptId: string): boolean {
  return (
    db.prepare("SELECT 1 FROM changes WHERE prompt_id = ? LIMIT 1").get(promptId) !== undefined
  );
}

/** The place of the last change in the project. Pass it to `changedSince`. */
export function lastChange(db: Db): number {
  return Number(db.prepare("SELECT coalesce(max(rowid), 0) AS last FROM changes").get()?.last);
}

/** Whether Claude changed files since then, or has a tool at work that may be changing them. */
export function changedSince(db: Db, change: number): boolean {
  if (lastChange(db) > change) return true;
  const atWork = db
    .prepare(
      `SELECT 1 FROM snapshots JOIN prompts ON prompts.session_id = snapshots.session_id
       WHERE finished_at IS NULL AND snapshots.id <> 'prompt:' || snapshots.session_id LIMIT 1`,
    )
    .get();
  return atWork !== undefined;
}

function detailOf(db: Db, promptId: string, kind: string): string | null {
  const row = db
    .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = ? ORDER BY rowid DESC")
    .get(promptId, kind);
  return row ? String(row.detail) : null;
}
