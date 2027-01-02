import type { PromptGraph, StepView } from "@trama/core/protocol";
import { Check, X } from "lucide-react";
import { useController, useProject, useView } from "../../app/controller.ts";
import { classes } from "../../ui/classes.ts";
import { StateLabel } from "../../ui/Status.tsx";
import { KINDS } from "../graph/kinds.ts";
import { lookOf, stateOf } from "../graph/stepState.ts";
import { NoteBox } from "../plan/NoteBox.tsx";
import { leftOut, stepsToReview } from "../plan/review.ts";
import { StepCost } from "../usage/StepCost.tsx";
import { Panel, Section } from "./DetailPanel.tsx";
import { FileList } from "./FileList.tsx";

export function StepDetail({ prompt, step }: { prompt: PromptGraph; step: StepView }) {
  const controller = useController();
  const { skipped } = useView(prompt.id);
  const inReview = stepsToReview(prompt);
  const canChoose = inReview.includes(step);
  const included = canChoose && !leftOut(inReview, skipped).has(step.id);
  const changes = prompt.changes.filter(({ stepId }) => stepId === step.id);
  const kind = KINDS[step.kind];
  const used = prompt.usage?.parts.find(({ stepId }) => stepId === step.id);
  return (
    <Panel
      prompt={prompt}
      eyebrow={
        <>
          S{step.ordinal}
          <StateLabel look={lookOf(canChoose && !included ? "skipped" : stateOf(step, prompt))} />
        </>
      }
      title={step.title}
    >
      {canChoose && (
        <label className="flex w-fit items-center gap-2">
          <input
            type="checkbox"
            checked={included}
            onChange={() => controller.toggleStep(prompt.id, step.id)}
            className="size-3.5 accent-action"
          />
          Include this step
        </label>
      )}
      {step.description && (
        <p className="break-words whitespace-pre-wrap text-ink-2 select-text">{step.description}</p>
      )}
      <LastRequest prompt={prompt} step={step} />
      {canChoose && <NoteBox promptId={prompt.id} stepId={step.id} />}
      <Section title={step.kind === "inferred" ? "Why Claude added it" : "In your prompt"}>
        <Origin prompt={prompt} step={step} tone={kind.line} />
      </Section>
      <Dependencies prompt={prompt} step={step} />
      <Section title="Scope">
        {step.scope.length === 0 ? (
          <p className="text-ink-2">Any file of the project</p>
        ) : (
          <ul className="grid gap-0.5 font-mono text-small break-all text-ink-2 select-text">
            {step.scope.map((glob) => (
              <li key={glob}>{glob}</li>
            ))}
          </ul>
        )}
      </Section>
      {step.criteria.length > 0 && (
        <Section title="Criteria">
          <ul className="grid gap-2">
            {step.criteria.map((criterion) => (
              <Criterion
                key={criterion.id}
                promptId={prompt.id}
                criterion={criterion}
                canChoose={included}
              />
            ))}
          </ul>
        </Section>
      )}
      {changes.length > 0 && (
        <Section title="Files">
          <FileList prompt={prompt} changes={changes} what={`S${step.ordinal}`} />
        </Section>
      )}
      {used && (
        <Section title="Usage">
          <StepCost part={used} />
        </Section>
      )}
    </Panel>
  );
}

/** The note that the user wrote on this step in the plan before, and what became of it. */
function LastRequest({ prompt, step }: { prompt: PromptGraph; step: StepView }) {
  const plan = prompt.plans.find(({ id }) => id === step.planId);
  const notes = (plan?.asked ?? plan?.revised?.asked)?.notes.filter(
    ({ stepId }) => stepId === step.id,
  );
  const change = plan?.revised?.steps.find(({ id }) => id === step.id);
  const parts = change?.parts ?? [];
  const hasNote = notes !== undefined && notes.length > 0;
  if (!hasNote && parts.length === 0) return null;
  return (
    <Section title={hasNote ? "You asked for" : "Since the last plan"}>
      {notes?.map(({ text }) => (
        <p key={text} className="break-words whitespace-pre-wrap text-ink-2 select-text">
          {text}
        </p>
      ))}
      {parts.length > 0 && (
        <p className={hasNote ? "mt-1 text-small text-ink-3" : "text-ink-2"}>
          Changed: {new Intl.ListFormat("en").format(parts)}
        </p>
      )}
      {hasNote && change?.change === "same" && (
        <p className="mt-1 text-small text-inferred">Claude left this step as it was.</p>
      )}
    </Section>
  );
}

function Origin({ prompt, step, tone }: { prompt: PromptGraph; step: StepView; tone: string }) {
  if (step.kind !== "inferred" && step.quote) {
    return (
      <blockquote
        className={classes("border-l-2 pl-3 break-words whitespace-pre-wrap text-ink-2", tone)}
      >
        {prompt.text.slice(step.quote.start, step.quote.end)}
      </blockquote>
    );
  }
  return (
    <p className="break-words text-ink-2 select-text">
      {step.reason ?? "Claude did not quote a part of the prompt that is really there."}
    </p>
  );
}

function Dependencies({ prompt, step }: { prompt: PromptGraph; step: StepView }) {
  const controller = useController();
  const externals = useProject((state) => state.externals);
  if (step.dependsOn.length === 0) return null;
  return (
    <Section title="Depends on">
      <ul className="-mx-1.5 grid">
        {step.dependsOn.map((id) => {
          const own = prompt.steps.find((other) => other.id === id);
          const external = externals[id];
          const other = own ?? external;
          if (!other) return null;
          const target = own ? prompt.id : (external?.promptId ?? prompt.id);
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => {
                  if (!own) controller.showPrompt(target);
                  controller.openNode(target, id);
                }}
                className="flex w-full gap-2 rounded-control px-1.5 py-1 text-left text-ink-2 hover:bg-fill-hover hover:text-ink"
              >
                <span className="shrink-0 text-ink-3">
                  {external && !own && `P${external.promptNumber} · `}S{other.ordinal}
                </span>
                {other.title}
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Criterion({
  promptId,
  criterion: { id, text, met, evidence },
  canChoose,
}: {
  promptId: string;
  criterion: StepView["criteria"][number];
  canChoose: boolean;
}) {
  const controller = useController();
  const { dropped } = useView(promptId);
  if (canChoose) {
    return (
      <li>
        <label className="flex gap-2 text-ink-2">
          <input
            type="checkbox"
            checked={!dropped.includes(id)}
            onChange={() => controller.toggleCriterion(promptId, id)}
            className="mt-0.5 size-3.5 shrink-0 accent-action"
          />
          <span className="min-w-0 break-words">{text}</span>
        </label>
      </li>
    );
  }
  return (
    <li className="flex gap-2 select-text">
      <span className="mt-0.5 w-3.5 shrink-0">
        {met === true && <Check size={14} aria-label="Met" className="text-done" />}
        {met === false && <X size={14} aria-label="Not met" className="text-alert" />}
        {met === null && <span className="block pl-1 text-ink-3">·</span>}
      </span>
      <span className="min-w-0 break-words text-ink-2">
        {text}
        {evidence && <span className="mt-0.5 block text-small text-ink-3">{evidence}</span>}
      </span>
    </li>
  );
}
