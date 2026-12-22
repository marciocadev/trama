/**
 * The user's decisions. Only the app may import this module: nothing that Claude can call
 * (MCP server, hooks) is allowed to reach it.
 */
import { type Db, transaction } from "./db.ts";
import { type PlanStatus, RuleError } from "./model.ts";

export type Decision =
  { kind: "approve" } | { kind: "request_changes"; feedback: string } | { kind: "reject" };

const PLAN_STATUS = {
  approve: "approved",
  request_changes: "changes_requested",
  reject: "rejected",
} as const satisfies Record<Decision["kind"], PlanStatus>;

export function decidePlan(db: Db, planId: string, decision: Decision): void {
  transaction(db, () => {
    const feedback = decision.kind === "request_changes" ? decision.feedback : null;
    const decided = db
      .prepare(
        "UPDATE plans SET status = ?, feedback = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(PLAN_STATUS[decision.kind], feedback, Date.now(), planId);
    if (decided.changes !== 1)
      throw new RuleError(`Plan "${planId}" is not waiting for a decision.`);

    if (decision.kind === "approve") {
      db.prepare("UPDATE steps SET status = 'approved' WHERE plan_id = ?").run(planId);
      db.prepare(
        "UPDATE prompts SET status = 'running' WHERE id = (SELECT prompt_id FROM plans WHERE id = ?)",
      ).run(planId);
    }
  });
}

export function decidePermission(
  db: Db,
  requestId: string,
  answer: { allow: boolean; message?: string },
): void {
  const decided = db
    .prepare(
      "UPDATE permission_requests SET status = ?, message = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
    )
    .run(answer.allow ? "allowed" : "denied", answer.message ?? null, Date.now(), requestId);
  if (decided.changes !== 1) {
    throw new RuleError(`Permission request "${requestId}" is not waiting for an answer.`);
  }
}
