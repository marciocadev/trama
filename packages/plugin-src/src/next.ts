import type { PlanStatus } from "@trama/core";

/** What Claude should do once it knows the state of its plan. */
export const NEXT_AFTER_DECISION: Record<PlanStatus, string> = {
  approved:
    "The user approved it. Call step_start with the id of the first step, then do the work. The user does not want the steps in left_out: do not do them, and do not propose them again.",
  changes_requested:
    "The user wants changes. Read the feedback and call plan_propose again with the whole revised plan. A step that stays keeps its title, so that the user can see what changed.",
  rejected: "The user rejected it. Do not do that work, and do not propose it again.",
  pending: "The user has not decided yet. Call plan_wait with this plan_id.",
};
