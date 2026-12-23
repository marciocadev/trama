import type { PromptGraph, StepView } from "@trama/core/protocol";
import type { GraphView } from "../../app/view.ts";

/** The steps of the plan that waits for the user, or none. */
export function stepsToReview({ status, plans, steps }: PromptGraph): StepView[] {
  const plan = plans.at(-1);
  if (status !== "awaiting_approval" || plan?.status !== "pending") return [];
  return steps.filter(({ planId }) => planId === plan.id);
}

/** Steps that are left out: the unchecked ones and everything that depends on them. */
export function leftOut(
  steps: readonly StepView[],
  skipped: readonly string[],
): ReadonlySet<string> {
  const out = new Set(steps.filter(({ id }) => skipped.includes(id)).map(({ id }) => id));
  for (let before = -1; before !== out.size; ) {
    before = out.size;
    for (const { id, dependsOn } of steps)
      if (dependsOn.some((other) => out.has(other))) out.add(id);
  }
  return out;
}

/** The new `skipped` after the user clicks on a step. */
export function toggleStep(
  steps: readonly StepView[],
  skipped: readonly string[],
  stepId: string,
): string[] {
  if (!leftOut(steps, skipped).has(stepId)) return [...skipped, stepId];
  // It comes back with the steps it depends on.
  const back = new Set([stepId]);
  for (const id of back) {
    for (const other of steps.find((step) => step.id === id)?.dependsOn ?? []) back.add(other);
  }
  return skipped.filter((id) => !back.has(id));
}

/** The notes that the user wrote on the steps under review, in the order of the plan. */
export function notesOf(
  prompt: PromptGraph,
  { notes }: GraphView,
): { step: StepView; text: string }[] {
  return stepsToReview(prompt).flatMap((step) => {
    const text = notes[step.id]?.trim();
    return text ? { step, text } : [];
  });
}

export type Approval = {
  stepIds: string[];
  droppedCriteria: string[];
  /** Steps that leave only because they depend on one that the user unchecked. */
  dragged: StepView[];
  /** A constraint does no work, so a plan needs something else. */
  possible: boolean;
};

export function approvalOf(prompt: PromptGraph, view: GraphView): Approval {
  const steps = stepsToReview(prompt);
  const out = leftOut(steps, view.skipped);
  const accepted = steps.filter(({ id }) => !out.has(id));
  const criteria = new Set(accepted.flatMap((step) => step.criteria.map(({ id }) => id)));
  return {
    stepIds: accepted.map(({ id }) => id),
    droppedCriteria: view.dropped.filter((id) => criteria.has(id)),
    dragged: steps.filter(({ id }) => out.has(id) && !view.skipped.includes(id)),
    possible: accepted.some(({ kind }) => kind !== "constraint"),
  };
}
