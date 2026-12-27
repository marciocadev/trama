import { type Db, getPlan, type PlanReport, type PlanStatus, setupsOf } from "@trama/core";

/** What Claude should do once it knows the state of its plan. */
const NEXT_AFTER_DECISION: Record<PlanStatus, string> = {
  approved:
    "The user approved it. Call step_start with the id of the first step, then do the work. The user does not want the steps in left_out: do not do them, and do not propose them again.",
  changes_requested:
    "The user wants changes. Read the feedback and call plan_propose again with the whole revised plan. A step that stays keeps its title, so that the user can see what changed.",
  rejected: "The user rejected it. Do not do that work, and do not propose it again.",
  pending: "The user has not decided yet. Call plan_wait with this plan_id.",
};

/** Nobody read this plan, and Claude must not believe or say that the user did. */
const NOT_REVIEWED =
  "The user chose to start without reviewing the plan, so nobody has read it. Call step_start with the id of the first step, then do the work. Stay within what the prompt asks, and do not say that the user approved the plan.";

export function nextFor(db: Db, { plan_id, status }: PlanReport): string {
  const { chosen } = setupsOf(db, getPlan(db, plan_id).prompt_id);
  return status === "approved" && chosen?.direct ? NOT_REVIEWED : NEXT_AFTER_DECISION[status];
}
