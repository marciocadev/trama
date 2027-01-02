import type { StepView, UsagePart } from "@trama/core/protocol";
import { useController } from "../../app/controller.ts";
import { totalPrice } from "./words.ts";

const NAMES: Record<UsagePart["kind"], string> = {
  plan: "Before the first step",
  step: "A step of an earlier prompt",
  rest: "Between steps, and the answer",
};

type Props = { promptId: string; steps: readonly StepView[] };

/** How the cost of a prompt is divided. Without a step there is nothing to divide. */
export function CostParts({ promptId, steps, parts }: Props & { parts: readonly UsagePart[] }) {
  if (!parts.some(({ kind }) => kind === "step")) return null;
  return (
    <ul aria-label="Estimated cost by step" className="grid gap-0.5 text-small">
      {parts.map((part) => (
        <li key={`${part.kind} ${part.stepId}`} className="flex justify-between gap-3">
          <PartName promptId={promptId} steps={steps} part={part} />
          <span className="shrink-0 text-ink-2 tabular-nums">
            {totalPrice(part.models) ?? "no price"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function PartName({ promptId, steps, part }: Props & { part: UsagePart }) {
  const { openNode } = useController();
  const step = steps.find(({ id }) => id === part.stepId);
  if (step) {
    return (
      <button
        type="button"
        onClick={() => openNode(promptId, step.id)}
        className="min-w-0 truncate rounded-control text-left text-ink-2 hover:text-ink"
      >
        <span className="text-ink-3">S{step.ordinal}</span> {step.title}
      </button>
    );
  }
  return <span className="min-w-0 truncate text-ink-2">{NAMES[part.kind]}</span>;
}
