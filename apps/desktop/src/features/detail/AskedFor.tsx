import type { Asked, PromptGraph } from "@trama/core/protocol";
import { useController } from "../../app/controller.ts";
import { StateLabel } from "../../ui/Status.tsx";
import { lookOf, stateOf } from "../graph/stepState.ts";
import { stepsToReview } from "../plan/review.ts";
import { Section } from "./DetailPanel.tsx";

/** What the user asked to change, and what the plan on screen made of it. */
export function AskedFor({ prompt }: { prompt: PromptGraph }) {
  const plan = prompt.plans.at(-1);
  const asked = plan?.asked ?? plan?.revised?.asked;
  if (!asked) return null;
  return (
    <>
      <Section title="You asked for">
        <div className="grid gap-2.5">
          {asked.feedback && (
            <p className="break-words whitespace-pre-wrap text-ink-2 select-text">
              {asked.feedback}
            </p>
          )}
          {asked.notes.length > 0 && (
            <ul className="grid gap-2.5">
              {asked.notes.map((note) => (
                <Note key={note.ordinal} prompt={prompt} note={note} />
              ))}
            </ul>
          )}
        </div>
      </Section>
      {stepsToReview(prompt).length > 0 && <Differences prompt={prompt} />}
    </>
  );
}

function Note({ prompt, note }: { prompt: PromptGraph; note: Asked["notes"][number] }) {
  const controller = useController();
  const step = prompt.steps.find(({ id }) => id === note.stepId);
  return (
    <li className="border-l-2 border-line pl-3">
      {step ? (
        <button
          type="button"
          onClick={() => controller.openNode(prompt.id, step.id)}
          className="-mx-1.5 flex max-w-full gap-2 rounded-control px-1.5 text-left hover:bg-fill-hover"
        >
          <span className="shrink-0 text-ink-3">S{step.ordinal}</span>
          <span className="min-w-0 break-words">{step.title}</span>
        </button>
      ) : (
        <p className="break-words text-ink-3">{note.title}</p>
      )}
      <p className="break-words whitespace-pre-wrap text-ink-2 select-text">{note.text}</p>
      <p className="mt-0.5 text-small text-ink-3">
        {step ? <StateLabel look={lookOf(stateOf(step, prompt))} /> : "Not in this plan any more"}
      </p>
    </li>
  );
}

function Differences({ prompt }: { prompt: PromptGraph }) {
  const revised = prompt.plans.at(-1)?.revised;
  if (!revised) return null;
  const count = (change: string) => revised.steps.filter((step) => step.change === change).length;
  const counts = [
    [count("new"), "new"],
    [count("changed"), "changed"],
    [count("same"), "as before"],
    [revised.gone.length, "taken out"],
  ] as const;
  return (
    <Section title="Since the last plan">
      <p className="text-ink-2">
        {counts
          .filter(([number]) => number > 0)
          .map(([number, what]) => `${number} ${what}`)
          .join(" · ")}
      </p>
      {revised.gone.length > 0 && (
        <ul className="mt-1.5 grid gap-1 text-ink-3 select-text">
          {revised.gone.map(({ ordinal, title }) => (
            <li key={ordinal} className="break-words">
              <span className="sr-only">Taken out: </span>
              <s>{title}</s>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
