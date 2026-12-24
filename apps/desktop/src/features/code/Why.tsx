import type { FileReason, FileText } from "@trama/core/protocol";
import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { useController } from "../../app/controller.ts";
import { SidePanel } from "../../app/SidePanel.tsx";
import { OUTSIDE_NODE } from "../../app/view.ts";
import { classes } from "../../ui/classes.ts";
import { timeAgo } from "../../ui/time.ts";
import { KINDS } from "../graph/kinds.ts";
import { linesOfNobody, nameOfReason, nextBlock, type Origin } from "./authors.ts";

/** What changed the file, newest first, and which of it the chosen line is from. */
export function Why({
  content,
  line,
  origin,
}: {
  content: FileText;
  /** The line that the user chose. */
  line: number | null;
  origin: Origin;
}) {
  const controller = useController();
  const others = linesOfNobody(content);
  const goToNext = (target: Origin) =>
    controller.changeCode({ line: nextBlock(content, target, line ?? 0) });
  return (
    <SidePanel
      name="why"
      label="Why this file changed"
      edgeClassName="@max-[680px]:hidden"
      className="overflow-y-auto border-l border-line-soft px-[18px] py-4 @max-[680px]:h-[42%] @max-[680px]:w-auto @max-[680px]:border-t @max-[680px]:border-l-0"
    >
      <h2 className="text-title font-semibold">Why this file changed</h2>
      {content.text && (
        <p aria-live="polite" className="mt-1 text-small text-ink-3">
          {sentence(line, origin)}
        </p>
      )}
      <ul className="mt-4 grid gap-3">
        {content.reasons.map((reason) => (
          <li key={reason.step?.id ?? reason.promptId}>
            <Reason
              reason={reason}
              chosen={reason === origin}
              onOpen={() => {
                controller.showPrompt(reason.promptId);
                controller.openNode(reason.promptId, reason.step?.id ?? OUTSIDE_NODE);
              }}
              onNext={() => goToNext(reason)}
            />
          </li>
        ))}
        {others > 0 && (
          <li>
            <Card chosen={origin === null}>
              <p className="flex items-center gap-1.5 text-label text-ink-3">
                <UserRound size={12} aria-hidden="true" />
                Outside Trama
              </p>
              <p className="mt-1.5 text-small text-ink-2">
                <Lines count={others} onNext={() => goToNext(null)} />
                {others === 1 ? " is" : " are"} not from a recorded prompt.
              </p>
            </Card>
          </li>
        )}
      </ul>
    </SidePanel>
  );
}

function sentence(line: number | null, origin: Origin): string {
  if (line === null) return "Choose a line to see what it is from.";
  if (origin === undefined) return `Trama has no record of line ${line}.`;
  if (origin === null) return `Line ${line} is not from a recorded prompt`;
  return `Line ${line} is from ${nameOfReason(origin)}${origin.step ? "" : ", outside the plan"}`;
}

/** One step. A click opens it in the graph, and one on its lines goes through them. */
function Reason({
  reason,
  chosen,
  onOpen,
  onNext,
}: {
  reason: FileReason;
  chosen: boolean;
  onOpen: () => void;
  onNext: () => void;
}) {
  const { promptNumber, step, lines, changedAt } = reason;
  const kind = step && KINDS[step.kind];
  const hasQuote = step?.quote != null && step.kind !== "inferred";
  return (
    <Card chosen={chosen} className="hover:bg-raised-2">
      <p className="flex justify-between gap-2 text-label">
        <span className="text-ink-3">
          P{promptNumber}
          {step && ` · S${step.ordinal}`}
        </span>
        {kind && <span className={kind.text}>{kind.label}</span>}
      </p>
      <h3 className="mt-1.5 font-semibold break-words">
        {/* It covers the card, except for what is above it. */}
        <button
          type="button"
          title="Open it in the graph"
          onClick={onOpen}
          className="text-left after:absolute after:inset-0 after:rounded-panel"
        >
          {step?.title ?? "Outside the plan"}
        </button>
      </h3>
      <p
        className={classes(
          "mt-1.5 line-clamp-6 text-small break-words whitespace-pre-wrap text-ink-2",
          hasQuote && classes("border-l-2 pl-2", kind?.line),
        )}
      >
        {step
          ? ((hasQuote ? step.quote : step.reason) ?? "Claude did not say why.")
          : "No step accounts for this change."}
      </p>
      <p className="mt-2.5 flex justify-between gap-2 text-small text-ink-3">
        {lines === null ? (
          "Lines not known"
        ) : lines === 0 ? (
          "No lines left"
        ) : (
          <Lines count={lines} onNext={onNext} />
        )}
        <span>{timeAgo(changedAt)}</span>
      </p>
    </Card>
  );
}

/** Goes through the blocks of these lines, one with each click. */
function Lines({ count, onNext }: { count: number; onNext: () => void }) {
  return (
    <button
      type="button"
      title="Go to the next of these lines"
      onClick={onNext}
      className="relative underline-offset-2 hover:text-ink hover:underline"
    >
      {count.toLocaleString("en")} {count === 1 ? "line" : "lines"}
    </button>
  );
}

function Card({
  chosen,
  className,
  children,
}: {
  chosen: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <article
      aria-current={chosen || undefined}
      className={classes(
        "relative rounded-panel border bg-raised p-3",
        chosen ? "border-ink-2" : "border-line",
        className,
      )}
    >
      {children}
    </article>
  );
}
