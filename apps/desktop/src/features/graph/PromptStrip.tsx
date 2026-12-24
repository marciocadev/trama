import type { PromptGraph, StepView } from "@trama/core/protocol";
import { memo, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useController } from "../../app/controller.ts";
import { classes } from "../../ui/classes.ts";
import { SentImages } from "../images/SentImages.tsx";
import { useHighlight, useIsHighlighted } from "./highlight.ts";
import { KINDS } from "./kinds.ts";
import { type Segment, segmentPrompt } from "./quotes.ts";

/** Room under the text for each line that marks a quote. More than three share the last one. */
const LANES = ["pb-px", "pb-[4px]", "pb-[7px]"];

/** Not `line-clamp`: in WebKit, each button inside the text counts as one more line. */
const THREE_LINES = "max-h-[calc(3*1.9em)] overflow-hidden";
const TWO_LINES = "max-h-[calc(2*1.7em)] overflow-hidden";

/** The prompt as the user wrote it, with the part that each step answers to. */
export const PromptStrip = memo(({ prompt }: { prompt: PromptGraph }) => {
  const { text, steps } = prompt;
  const segments = useMemo(() => segmentPrompt(text, steps), [text, steps]);
  const lanes = Math.min(
    LANES.length,
    1 + Math.max(-1, ...segments.flatMap(({ quotes }) => quotes.map(({ lane }) => lane))),
  );
  const inferred = steps.filter(({ kind }) => kind === "inferred");
  const [expanded, setExpanded] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const [isLong, setIsLong] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new steps change the height
  useLayoutEffect(() => {
    const element = content.current;
    if (!element || expanded) return;
    // The lines under the quotes stick out a little. What is cut is at least a line of text.
    const measure = () =>
      setIsLong(
        [...element.children].some((child) => child.scrollHeight > child.clientHeight + 12),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [segments, expanded]);

  return (
    <div className="relative shrink-0 border-b border-line-soft px-[18px] pt-1.5 pb-3.5">
      <div ref={content} className={classes(expanded && "max-h-[40vh] overflow-y-auto")}>
        {/* The labels of the steps are inside, and are not part of the title. */}
        <h1
          aria-label={text}
          className={classes(
            "text-title leading-[1.9] break-words whitespace-pre-wrap select-text",
            !expanded && THREE_LINES,
          )}
        >
          {segments.map((segment) => (
            <Quoted key={segment.start} promptId={prompt.id} segment={segment} lanes={lanes} />
          ))}
        </h1>
        <SentImages prompt={prompt} />
        {inferred.length > 0 && (
          <p
            className={classes(
              "text-small leading-[1.7] text-ink-3 select-text",
              !expanded && TWO_LINES,
            )}
          >
            <span className="text-inferred">Inferred by Claude: </span>
            {inferred.map((step) => (
              <span key={step.id} className="mr-3">
                <StepMark promptId={prompt.id} step={step}>
                  S{step.ordinal} {step.title}
                </StepMark>
                {step.reason && ` ${step.reason}`}
              </span>
            ))}
          </p>
        )}
      </div>
      {(isLong || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-small text-ink-3 hover:text-ink"
        >
          {expanded ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
});

/** A piece of the prompt. Each quote that covers it draws its own line below the text. */
function Quoted({
  promptId,
  segment: { text, quotes, begins },
  lanes,
}: {
  promptId: string;
  segment: Segment;
  lanes: number;
}) {
  const { openNode } = useController();
  const { onPointerEnter, onPointerLeave } = useHighlight(quotes.map(({ step }) => step.id));
  // The shortest quote is the one that the user means when it is inside another.
  const [inner] = [...quotes].sort((a, b) => lengthOf(a.step) - lengthOf(b.step));
  if (!inner) return text;
  let marked: ReactNode = text;
  for (let lane = 0; lane < lanes; lane += 1) {
    const quote = quotes.find((other) => Math.min(other.lane, LANES.length - 1) === lane);
    if (!quote) continue;
    marked = (
      <Line step={quote.step} lane={lane}>
        {marked}
      </Line>
    );
  }
  return (
    <>
      <Marks promptId={promptId} steps={begins} />
      {/* The label before the quote is the button for the keyboard and for screen readers. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
      <span
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onClick={() => {
          // Selecting the text of the prompt is not a click.
          if (getSelection()?.isCollapsed !== false) openNode(promptId, inner.step.id);
        }}
      >
        {marked}
      </span>
    </>
  );
}

function lengthOf({ quote }: StepView): number {
  return quote ? quote.end - quote.start : 0;
}

function Line({ step, lane, children }: { step: StepView; lane: number; children: ReactNode }) {
  const highlighted = useIsHighlighted(step.id);
  const { quote, line } = KINDS[step.kind];
  return (
    <span
      data-step={step.id}
      data-highlighted={highlighted || undefined}
      className={classes(
        "border-b-2 pt-0.5",
        LANES[lane],
        line,
        highlighted ? "bg-ink/20" : quote,
        step.status === "skipped" && "border-dotted",
      )}
    >
      {children}
    </span>
  );
}

const MARKS = 4;

/** The labels of the quotes that begin at one place. Many steps can answer to the same words. */
function Marks({ promptId, steps }: { promptId: string; steps: readonly StepView[] }) {
  const [all, setAll] = useState(false);
  const shown = all || steps.length <= MARKS ? steps : steps.slice(0, MARKS - 1);
  return (
    <>
      {shown.map((step) => (
        <StepMark key={step.id} promptId={promptId} step={step} small>
          S{step.ordinal}
        </StepMark>
      ))}
      {shown.length < steps.length && (
        <button
          type="button"
          aria-label={`Show ${steps.length - shown.length} more steps`}
          onClick={() => setAll(true)}
          className="mr-0.5 rounded-[4px] px-1 text-label text-ink-3 hover:text-ink"
        >
          +{steps.length - shown.length}
        </button>
      )}
    </>
  );
}

function StepMark({
  promptId,
  step,
  small = false,
  children,
}: {
  promptId: string;
  step: StepView;
  small?: boolean;
  children: ReactNode;
}) {
  const { openNode } = useController();
  const handlers = useHighlight([step.id]);
  const highlighted = useIsHighlighted(step.id);
  return (
    <button
      type="button"
      aria-label={`S${step.ordinal}: ${step.title}`}
      onClick={() => openNode(promptId, step.id)}
      {...handlers}
      className={classes(
        "rounded-[4px] px-1 hover:text-ink",
        small ? "mr-0.5 text-label font-semibold" : "font-medium",
        KINDS[step.kind].text,
        highlighted && "bg-ink/20 text-ink",
      )}
    >
      {children}
    </button>
  );
}
