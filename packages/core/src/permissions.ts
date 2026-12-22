import { ulid } from "ulid";
import { z } from "zod";
import { isSensitive } from "./contents.ts";
import type { Db } from "./db.ts";
import { PermissionStatus } from "./model.ts";
import { currentPrompt } from "./prompts.ts";

const HEARTBEAT_LIMIT_MS = 10_000;

const PermissionRow = z.object({ status: PermissionStatus, message: z.string().nullable() });
export type PermissionAnswer = z.infer<typeof PermissionRow>;

export function requestPermission(
  db: Db,
  request: { sessionId: string; toolName: string; input: Record<string, unknown> },
): string {
  const id = ulid();
  db.prepare(
    `INSERT INTO permission_requests (id, prompt_id, session_id, tool_name, input, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
  ).run(
    id,
    currentPrompt(db, request.sessionId)?.id ?? null,
    request.sessionId,
    request.toolName,
    JSON.stringify(withoutSecrets(request.input)),
    Date.now(),
  );
  return id;
}

/** An edit to a sensitive file carries its text. The request keeps only which file it is. */
function withoutSecrets(input: Record<string, unknown>): Record<string, unknown> {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== "string" || !isSensitive(file)) return input;
  return { file_path: file, content_hidden: true };
}

export function readPermission(db: Db, requestId: string): PermissionAnswer {
  return PermissionRow.parse(
    db.prepare("SELECT status, message FROM permission_requests WHERE id = ?").get(requestId),
  );
}

/** Nobody answered. The user's decision, if it arrived meanwhile, is kept. */
export function expirePermission(db: Db, requestId: string): void {
  db.prepare(
    "UPDATE permission_requests SET status = 'expired' WHERE id = ? AND status = 'pending'",
  ).run(requestId);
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
