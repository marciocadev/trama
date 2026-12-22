import { ulid } from "ulid";
import { z } from "zod";
import type { Db } from "./db.ts";

const SessionRow = z.object({
  id: z.string(),
  run_id: z.string().nullable(),
  active_step_id: z.string().nullable(),
  hooks_seen_at: z.number().nullable(),
  ended_at: z.number().nullable(),
});
export type Session = z.infer<typeof SessionRow>;

/** Called by the hooks: `hooks_seen_at` proves that they run in this session. */
export function registerSession(db: Db, sessionId: string, runId: string | null): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO sessions (id, run_id, hooks_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET run_id = excluded.run_id, hooks_seen_at = excluded.hooks_seen_at,
       last_seen_at = excluded.last_seen_at, ended_at = NULL`,
  ).run(sessionId, runId, now, now);
}

export function getSession(db: Db, sessionId: string): Session | null {
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  return row ? SessionRow.parse(row) : null;
}

export function closeSession(db: Db, sessionId: string): void {
  db.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").run(Date.now(), sessionId);
  db.prepare("DELETE FROM snapshots WHERE session_id = ?").run(sessionId);
}

export function recordEvent(
  db: Db,
  event: { kind: string; detail: string; promptId?: string },
): void {
  db.prepare(
    "INSERT INTO events (id, prompt_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(ulid(), event.promptId ?? null, event.kind, event.detail, Date.now());
}

/** Keeps a failure of a hook. It does not wait: the hook may have spent its time on a busy database. */
export function recordHookFailure(db: Db, detail: string): void {
  db.exec("PRAGMA busy_timeout = 100");
  recordEvent(db, { kind: "hook.failed", detail });
}
