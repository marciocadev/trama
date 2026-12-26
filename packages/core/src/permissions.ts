import { ulid } from "ulid";
import { z } from "zod";
import { isSensitive } from "./contents.ts";
import { type Db, transaction } from "./db.ts";
import { PermissionStatus } from "./model.ts";
import { currentPrompt } from "./prompts.ts";
import { recordEvent } from "./sessions.ts";

const HEARTBEAT_LIMIT_MS = 10_000;

/** Rows of `events`, so that an earlier app can still open the database. */
const OFFERED = "permission.rules";
/** Only `decisions.ts` writes it. */
export const ALWAYS = "permission.always";

const PermissionRow = z.object({ status: PermissionStatus, message: z.string().nullable() });
export type PermissionAnswer = z.infer<typeof PermissionRow> & {
  /** The rules that the user chose to save. */
  always: string[];
};

export function requestPermission(
  db: Db,
  request: {
    sessionId: string;
    toolName: string;
    input: Record<string, unknown>;
    /** What Claude Code offers to save. */
    rules?: readonly string[];
    /** Whether it asks because no step is active. Then the rule is the tool, as one that only reads. */
    beforeStep?: boolean;
  },
): string {
  const id = ulid();
  const promptId = currentPrompt(db, request.sessionId)?.id ?? null;
  transaction(db, () => {
    if (request.rules?.length) {
      const detail = JSON.stringify({
        requestId: id,
        rules: request.rules,
        beforeStep: request.beforeStep ?? false,
      });
      recordEvent(db, { kind: OFFERED, detail });
    }
    db.prepare(
      `INSERT INTO permission_requests (id, prompt_id, session_id, tool_name, input, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      id,
      promptId,
      request.sessionId,
      request.toolName,
      JSON.stringify(withoutSecrets(request.input)),
      Date.now(),
    );
  });
  return id;
}

/** Version 0.7.0 and earlier did not write `beforeStep`. */
const Rules = z.object({ rules: z.array(z.string()), beforeStep: z.boolean().default(false) });

/** What the user may save with the answer. */
export const offerOf = (db: Db, requestId: string): z.infer<typeof Rules> =>
  rulesOf(db, OFFERED, requestId);

function rulesOf(db: Db, kind: string, requestId: string): z.infer<typeof Rules> {
  const row = db
    .prepare(
      `SELECT detail FROM events
       WHERE prompt_id IS NULL AND kind = ? AND json_extract(detail, '$.requestId') = ?`,
    )
    .get(kind, requestId);
  return Rules.parse(row ? JSON.parse(String(row.detail)) : { rules: [] });
}

/** An edit to a sensitive file carries its text. The request keeps only which file it is. */
function withoutSecrets(input: Record<string, unknown>): Record<string, unknown> {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== "string" || !isSensitive(file)) return input;
  return { file_path: file, content_hidden: true };
}

export function readPermission(db: Db, requestId: string): PermissionAnswer {
  const row = PermissionRow.parse(
    db.prepare("SELECT status, message FROM permission_requests WHERE id = ?").get(requestId),
  );
  return { ...row, always: row.status === "allowed" ? rulesOf(db, ALWAYS, requestId).rules : [] };
}

/** Nobody answered. The user's decision, if it arrived meanwhile, is kept. */
export function expirePermission(db: Db, requestId: string): void {
  db.prepare(
    `UPDATE permission_requests SET status = 'expired', decided_at = ?
     WHERE id = ? AND status = 'pending'`,
  ).run(Date.now(), requestId);
}

export function beat(db: Db, pid: number): void {
  db.prepare(
    `INSERT INTO engine_heartbeat (pid, updated_at) VALUES (?, ?)
     ON CONFLICT (pid) DO UPDATE SET updated_at = excluded.updated_at`,
  ).run(pid, Date.now());
}

export function stopBeating(db: Db, pid: number): void {
  db.prepare("DELETE FROM engine_heartbeat WHERE pid = ?").run(pid);
}

export function isEngineAlive(db: Db): boolean {
  return recentEngines(db).length > 0;
}

/** Process ids of the engines that gave a sign of life in the last seconds. */
export function recentEngines(db: Db): number[] {
  return db
    .prepare("SELECT pid FROM engine_heartbeat WHERE updated_at >= ?")
    .all(Date.now() - HEARTBEAT_LIMIT_MS)
    .map((row) => Number(row.pid));
}
