/** What the user asks to change in a plan, and what the next plan makes of it. */
import type { Asked, PlanChange, Revised, StepView } from "./protocol.ts";

type Step = Pick<
  StepView,
  "id" | "ordinal" | "title" | "description" | "kind" | "quote" | "scope" | "dependsOn" | "criteria"
>;

/** The feedback that Claude reads: what is about the whole plan, and then each step with a note. */
export function writeFeedback({ feedback, notes }: Asked): string {
  if (notes.length === 0) return feedback;
  const about = notes.map(({ ordinal, title, text }) => `S${ordinal} "${title}":\n${text}`);
  const first = feedback || "Change only these steps, and keep the others as they are.";
  return [first, ...(feedback ? ["About single steps:"] : []), ...about].join("\n\n");
}

/** Compares a plan with the one before it, which the user sent back. */
export function compareWithSentBack(
  before: { steps: readonly Step[]; asked: Asked },
  after: readonly Step[],
): Revised {
  const pairs = pairSteps(before.steps, after);
  const next = new Map([...pairs].map(([id, old]) => [old.id, id]));
  const titles = new Set(after.map(titleOf));
  const oldTitles = new Set(before.steps.map(titleOf));
  // Steps of the plan before go by the id of the one that took their place.
  const linksOf = (step: Step) => step.dependsOn.map((id) => next.get(id) ?? id);
  return {
    asked: {
      feedback: before.asked.feedback,
      notes: before.asked.notes.map((note) => ({
        ...note,
        stepId: next.get(note.stepId ?? "") ?? null,
      })),
    },
    steps: after.map((step) => {
      const old = pairs.get(step.id);
      // The same title twice: it may be either of them, so there is nothing to say.
      if (!old)
        return { id: step.id, change: oldTitles.has(titleOf(step)) ? null : "new", parts: [] };
      const parts = differences({ ...old, dependsOn: linksOf(old) }, step);
      return { id: step.id, change: parts.length > 0 ? "changed" : "same", parts };
    }),
    gone: before.steps
      .filter((step) => !next.has(step.id) && !titles.has(titleOf(step)))
      .map(({ ordinal, title }) => ({ ordinal, title })),
  };
}

const plain = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const titleOf = ({ title }: Step) => plain(title);

/** What makes a step the same one in two plans, the surest first. */
const IDENTITIES: ((step: Step) => string | null)[] = [
  titleOf,
  ({ quote }) => (quote ? `${quote.start}-${quote.end}` : null),
  ({ description }) => plain(description) || null,
];

/**
 * The step of the plan before, by the id of the new one. Claude proposes every step again, so
 * nothing but the content says which is which. Two that answer to the same identity have no pair.
 */
function pairSteps(before: readonly Step[], after: readonly Step[]): Map<string, Step> {
  const pairs = new Map<string, Step>();
  const taken = new Set<string>();
  for (const identityOf of IDENTITIES) {
    const free = before.filter(({ id }) => !taken.has(id));
    const open = after.filter(({ id }) => !pairs.has(id));
    for (const step of open) {
      const identity = identityOf(step);
      if (identity === null) continue;
      const [old, ...more] = free.filter((other) => identityOf(other) === identity);
      const rivals = open.filter((other) => identityOf(other) === identity);
      if (!old || more.length > 0 || rivals.length > 1) continue;
      pairs.set(step.id, old);
      taken.add(old.id);
    }
  }
  return pairs;
}

/** The parts of the work that are not the same. The reason and the quote only explain it. */
function differences(old: Step, now: Step): PlanChange["parts"] {
  const same: Record<PlanChange["parts"][number], boolean> = {
    title: titleOf(old) === titleOf(now),
    description: plain(old.description) === plain(now.description),
    kind: old.kind === now.kind,
    scope: sameItems(old.scope, now.scope),
    criteria: sameItems(
      old.criteria.map(({ text }) => plain(text)),
      now.criteria.map(({ text }) => plain(text)),
    ),
    dependencies: sameItems(old.dependsOn, now.dependsOn),
  };
  return PARTS.filter((part) => !same[part]);
}

const PARTS = ["title", "description", "kind", "scope", "criteria", "dependencies"] as const;

function sameItems(some: readonly string[], others: readonly string[]): boolean {
  return JSON.stringify([...some].sort()) === JSON.stringify([...others].sort());
}
