import { ulid } from "ulid";
import { z } from "zod";
import type { Db } from "./db.ts";
import { PermissionStatus } from "./model.ts";

const HEARTBEAT_LIMIT_MS = 10_000;

const PermissionRow = z.object({ status: PermissionStatus, message: z.string().nullable() });
export type PermissionAnswer = z.infer<typeof PermissionRow>;

export function requestPermission(
  db: Db,
  request: { sessionId: string; toolName: string; input: unknown },
): string {
  const id = ulid();
  db.prepare(
    `INSERT INTO permission_requests (id, session_id, tool_name, input, status, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
  ).run(id, request.sessionId, request.toolName, JSON.stringify(request.input), Date.now());
  return id;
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

export function isEngineAlive(db: Db): boolean {
  const row = db.prepare("SELECT max(updated_at) AS last FROM engine_heartbeat").get();
  return Date.now() - Number(row?.last ?? 0) <= HEARTBEAT_LIMIT_MS;
}
