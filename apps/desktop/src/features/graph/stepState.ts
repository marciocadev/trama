import type { PromptGraph, StepView } from "@trama/core/protocol";
import {
  Ban,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CirclePlus,
  CircleSlash,
  CircleX,
  Equal,
  Hand,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import { isActive } from "../../app/controller.ts";
import type { Look } from "../../ui/Status.tsx";
import { isUndone } from "../detail/files.ts";

const LOOKS = {
  proposed: { label: "Proposed", Icon: Hand, tone: "text-inferred" },
  // How a step of a revised plan is next to the one before.
  added: { label: "New", Icon: CirclePlus, tone: "text-inferred" },
  changed: { label: "Changed", Icon: PencilLine, tone: "text-inferred" },
  kept: { label: "As before", Icon: Equal, tone: "text-ink-3" },
  revising: { label: "Being revised", Icon: RefreshCw, tone: "text-ink-3" },
  rejected: { label: "Rejected", Icon: Ban, tone: "text-ink-3" },
  undecided: { label: "Not approved", Icon: CirclePause, tone: "text-ink-3" },
  approved: { label: "Up next", Icon: CircleDashed, tone: "text-ink-2" },
  applies: { label: "Applies to every step", Icon: ShieldCheck, tone: "text-constraint" },
  unfinished: { label: "Not finished", Icon: CirclePause, tone: "text-ink-3" },
  running: { label: "Working", Icon: LoaderCircle, tone: "text-running", alive: true },
  done: { label: "Done", Icon: CircleCheck, tone: "text-done" },
  skipped: { label: "Left out", Icon: CircleSlash, tone: "text-ink-3" },
  failed: { label: "Failed", Icon: CircleX, tone: "text-alert" },
  undone: { label: "Undone", Icon: Undo2, tone: "text-ink-3" },
} as const satisfies Record<string, Look>;
export type StepState = keyof typeof LOOKS;

const CHANGES = { new: "added", changed: "changed", same: "kept" } as const;

export const lookOf = (state: StepState): Look => LOOKS[state];

/** What the state of a step means, given what happened to its plan and to its prompt. */
export function stateOf(step: StepView, { status, plans, changes }: PromptGraph): StepState {
  const isOver = step.status !== "running";
  if (isOver && isUndone(changes.filter(({ stepId }) => stepId === step.id))) return "undone";
  if (step.status === "proposed") {
    const plan = plans.find(({ id }) => id === step.planId);
    if (plan?.status === "rejected") return "rejected";
    if (plan?.status === "changes_requested" && isActive(status)) return "revising";
    if (status !== "awaiting_approval") return "undecided";
    const change = plan?.revised?.steps.find(({ id }) => id === step.id)?.change;
    return change ? CHANGES[change] : "proposed";
  }
  if (step.status === "approved") {
    // Claude reports on the constraints too, at the end.
    if (!isActive(status)) return "unfinished";
    return step.kind === "constraint" ? "applies" : "approved";
  }
  return step.status;
}
