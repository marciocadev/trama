import type { StepView } from "@trama/core/protocol";

/** Complete class names: Tailwind does not find the ones that are put together at run time. */
export const KINDS: Record<
  StepView["kind"],
  { label: string; text: string; quote: string; line: string }
> = {
  asked: { label: "Asked", text: "text-asked", quote: "bg-asked/13", line: "border-asked" },
  inferred: {
    label: "Inferred",
    text: "text-inferred",
    quote: "bg-inferred/13",
    line: "border-inferred",
  },
  constraint: {
    label: "Constraint",
    text: "text-constraint",
    quote: "bg-constraint/13",
    line: "border-constraint",
  },
};
