/**
 * The user's decisions. Only the app may import this module: nothing that Claude can call
 * (MCP server, hooks) is allowed to reach it. `packages/plugin-src/build.ts` enforces it.
 */
import { type Db, transaction } from "./db.ts";
import { type Decision, RuleError } from "./model.ts";
import { ALWAYS, offerOf } from "./permissions.ts";
import {
  criteriaOf,
  dependenciesOf,
  describe,
  findStep,
  getPlan,
  type Plan,
  plansOf,
  recordAsked,
  stepsOfPlan,
} from "./plans.ts";
import { acceptedStepStates, getPrompt, setPromptStatus } from "./prompts.ts";
import type { Asked } from "./protocol.ts";
import { writeFeedback } from "./revision.ts";
import { isInScope } from "./scope.ts";
import { recordEvent } from "./sessions.ts";
import { setupsOf } from "./setups.ts";

export { closeTerminalPrompt, planUndo, undoChanges } from "./undo.ts";

export function decidePlan(db: Db, planId: string, decision: Decision): void {
  transaction(db, () => {
    const plan = getPlan(db, planId);
    if (plan.status !== "pending") {
      throw new RuleError(`This plan is already ${plan.status.replace("_", " ")}.`);
    }
    if (getPrompt(db, plan.prompt_id)?.status !== "awaiting_approval") {
      throw new RuleError("Claude is no longer waiting for this plan. Send the prompt again.");
    }

    const hadAcceptedSteps = acceptedStepStates(db, plan.prompt_id).length > 0;
    const close = db.prepare(
      "UPDATE plans SET status = ?, feedback = ?, decided_at = ? WHERE id = ?",
    );
    switch (decision.kind) {
      case "approve":
        acceptSteps(db, planId, decision);
        close.run("approved", null, Date.now(), planId);
        setPromptStatus(db, plan.prompt_id, "running");
        return;
      case "request_changes":
        close.run("changes_requested", keepAsked(db, plan, decision), Date.now(), planId);
        setPromptStatus(db, plan.prompt_id, hadAcceptedSteps ? "running" : "reading");
        return;
      case "reject":
        close.run("rejected", null, Date.now(), planId);
        setPromptStatus(db, plan.prompt_id, hadAcceptedSteps ? "running" : "rejected");
        return;
      default:
        decision satisfies never;
    }
  });
}

/**
 * Starts the plan that waits in a prompt that the user sent to start right away. The user decided
 * that with the prompt, in the app. Nothing that Claude can call writes that choice.
 */
export function startDirectPlan(db: Db, promptId: string): void {
  if (!setupsOf(db, promptId).chosen?.direct) return;
  const plan = plansOf(db, promptId).find(({ status }) => status === "pending");
  if (!plan) return;
  const stepIds = stepsOfPlan(db, plan.id).map(({ id }) => id);
  decidePlan(db, plan.id, { kind: "approve", stepIds, droppedCriteria: [] });
}

/** Keeps what the user asked for, and returns the text of it for Claude. */
function keepAsked(
  db: Db,
  plan: Plan,
  { feedback, notes }: Extract<Decision, { kind: "request_changes" }>,
): string {
  const steps = stepsOfPlan(db, plan.id);
  const unknown = notes.find(({ stepId }) => !steps.some(({ id }) => id === stepId));
  if (unknown) throw new RuleError(`Step "${unknown.stepId}" is not part of this plan.`);
  const asked: Asked = {
    feedback,
    notes: steps.flatMap(({ id, ordinal, title }) =>
      notes
        .filter(({ stepId }) => stepId === id)
        .map(({ text }) => ({ ordinal, title, text, stepId: id })),
    ),
  };
  recordAsked(db, plan, asked);
  return writeFeedback(asked);
}

function acceptSteps(
  db: Db,
  planId: string,
  { stepIds, droppedCriteria }: Extract<Decision, { kind: "approve" }>,
): void {
  const accepted = new Set(stepIds);
  const steps = stepsOfPlan(db, planId);
  const known = new Set(steps.map(({ id }) => id));
  const unknown = stepIds.find((id) => !known.has(id));
  if (unknown) throw new RuleError(`Step "${unknown}" is not part of this plan.`);
  if (!steps.some(({ id, kind }) => accepted.has(id) && kind !== "constraint")) {
    throw new RuleError("Select at least one step to approve, or reject the plan.");
  }

  for (const step of steps) {
    if (!accepted.has(step.id)) continue;
    const missing = dependenciesOf(db, step.id).filter(
      ({ id, status }) => !accepted.has(id) && !["approved", "running", "done"].includes(status),
    );
    if (missing.length > 0) {
      throw new RuleError(
        `${describe(step)} depends on ${missing.map(describe).join(", ")}, which is not approved.`,
      );
    }
  }

  const setStatus = db.prepare("UPDATE steps SET status = ? WHERE id = ?");
  for (const { id } of steps) setStatus.run(accepted.has(id) ? "approved" : "skipped", id);

  const criteria = new Set(steps.flatMap(({ id }) => criteriaOf(db, id)).map(({ id }) => id));
  for (const id of droppedCriteria) {
    if (!criteria.has(id)) throw new RuleError(`Criterion "${id}" is not part of this plan.`);
    db.prepare("DELETE FROM criteria WHERE id = ?").run(id);
  }
}

export function decidePermission(
  db: Db,
  requestId: string,
  answer: {
    allow: boolean;
    message?: string | undefined;
    /** The rules to save. Only the ones that were offered with the request. */
    always?: readonly string[] | undefined;
  },
): void {
  transaction(db, () => {
    const decided = db
      .prepare(
        `UPDATE permission_requests SET status = ?, message = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(answer.allow ? "allowed" : "denied", answer.message ?? null, Date.now(), requestId);
    if (decided.changes !== 1)
      throw new RuleError("This request is no longer waiting for an answer.");
    if (!answer.always) return;
    if (!answer.allow) throw new RuleError("A request that is denied saves no rule.");
    const offered = offerOf(db, requestId).rules;
    const unknown = answer.always.find((rule) => !offered.includes(rule));
    if (unknown !== undefined) {
      throw new RuleError(`Trama did not offer the rule "${unknown}" for this request.`);
    }
    const detail = JSON.stringify({ requestId, rules: answer.always });
    recordEvent(db, { kind: ALWAYS, detail });
  });
}

export function reviewChanges(db: Db, changeIds: readonly string[], reviewed: boolean): void {
  transaction(db, () => {
    const update = db.prepare("UPDATE changes SET reviewed_at = ? WHERE id = ?");
    for (const id of changeIds) {
      const updated = update.run(reviewed ? Date.now() : null, id);
      if (updated.changes !== 1) throw new RuleError(`There is no change "${id}".`);
    }
  });
}

/** Explains a change that no step covered. */
export function assignChange(db: Db, changeId: string, stepId: string): void {
  transaction(db, () => {
    const change = db.prepare("SELECT * FROM changes WHERE id = ?").get(changeId);
    if (!change) throw new RuleError(`There is no change "${changeId}".`);
    if (change.step_id !== null) throw new RuleError("This change already belongs to a step.");
    const step = findStep(db, stepId);
    if (!step || step.prompt_id !== change.prompt_id) {
      throw new RuleError("The step must belong to the same prompt as the change.");
    }
    if (step.kind === "constraint" || ["proposed", "skipped"].includes(step.status)) {
      throw new RuleError(`${describe(step)} did no work, so it cannot explain a change.`);
    }
    db.prepare("UPDATE changes SET step_id = ?, out_of_scope = ? WHERE id = ?").run(
      step.id,
      isInScope(step.scope, String(change.file)) ? 0 : 1,
      changeId,
    );
  });
}
