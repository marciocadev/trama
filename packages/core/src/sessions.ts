import { ulid } from "ulid";
import { z } from "zod";
import { type Db, transaction } from "./db.ts";

const SessionRow = z.object({
  id: z.string(),
  run_id: z.string().nullable(),
  active_step_id: z.string().nullable(),
  hooks_seen_at: z.number().nullable(),
  ended_at: z.number().nullable(),
});
export type Session = z.infer<typeof SessionRow>;

const PromptRow = z.object({ id: z.string(), number: z.number(), text: z.string() });
export type Prompt = z.infer<typeof PromptRow>;

/** Called by the hooks: `hooks_seen_at` proves that they run in this session. */
export function registerSession(db: Db, sessionId: string, runId: string | null): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO sessions (id, run_id, hooks_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET run_id = excluded.run_id, hooks_seen_at = excluded.hooks_seen_at,
       last_seen_at = excluded.last_seen_at, ended_at = NULL`,
  ).run(sessionId, runId, now, now);
}

export function endSession(db: Db, sessionId: string): void {
  db.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").run(Date.now(), sessionId);
}

export function getSession(db: Db, sessionId: string): Session | null {
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  return row ? SessionRow.parse(row) : null;
}

/** Called by the app before it starts Claude. The returned id is the run id (`TRAMA_RUN_ID`). */
export function createAppPrompt(db: Db, sessionId: string, text: string): string {
  return transaction(db, () => insertPrompt(db, { sessionId, text, source: "app" }));
}

/** Called by the `UserPromptSubmit` hook. A prompt sent by the app already has a row. */
export function recordPrompt(
  db: Db,
  prompt: { sessionId: string; runId: string | null; text: string },
): string {
  return transaction(db, () => {
    // A step approved for an earlier prompt must not authorise edits for this one.
    db.prepare("UPDATE sessions SET active_step_id = NULL WHERE id = ?").run(prompt.sessionId);
    if (prompt.runId !== null) {
      const known = db
        .prepare("UPDATE prompts SET session_id = ? WHERE id = ?")
        .run(prompt.sessionId, prompt.runId);
      if (known.changes === 1) return prompt.runId;
    }
    return insertPrompt(db, { ...prompt, source: "terminal" });
  });
}

export function currentPrompt(db: Db, sessionId: string): Prompt | null {
  const row = db
    .prepare(
      "SELECT id, number, text FROM prompts WHERE session_id = ? ORDER BY number DESC LIMIT 1",
    )
    .get(sessionId);
  return row ? PromptRow.parse(row) : null;
}

export function recordEvent(db: Db, kind: string, detail: string): void {
  db.prepare("INSERT INTO events (id, kind, detail, created_at) VALUES (?, ?, ?, ?)").run(
    ulid(),
    kind,
    detail,
    Date.now(),
  );
}

function insertPrompt(
  db: Db,
  prompt: { sessionId: string; text: string; source: "app" | "terminal" },
): string {
  const id = ulid();
  db.prepare(
    `INSERT INTO prompts (id, number, text, session_id, source, status, created_at)
     VALUES (?, (SELECT coalesce(max(number), 0) + 1 FROM prompts), ?, ?, ?, 'reading', ?)`,
  ).run(id, prompt.text, prompt.sessionId, prompt.source, Date.now());
  return id;
}
