import type { PromptGraph } from "@trama/core/protocol";
import { useState } from "react";
import { useController, useView } from "../../app/controller.ts";
import { useShortcutLabel } from "../../app/shortcuts.ts";
import { Pill } from "../../ui/Button.tsx";
import { CommentsButton } from "../comments/CommentsButton.tsx";
import { Bar } from "./BottomBar.tsx";
import { approvalOf, notesOf, stepsToReview } from "./review.ts";
import { TextLine } from "./TextLine.tsx";

/** Approve what is checked, ask for another plan, or reject it. */
export function ReviewBar({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const view = useView(prompt.id);
  const shortcut = useShortcutLabel();
  const [busy, setBusy] = useState(false);
  const total = stepsToReview(prompt).length;
  const { stepIds, dragged, possible } = approvalOf(prompt, view);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  const setFeedback = (feedback: string | null) =>
    controller.changeView(prompt.id, { feedback, leavingNotes: false });
  const noted = notesOf(prompt, view).map(({ step }) => step.ordinal);
  const areNoted = noted.length === 1 ? "1 step has a note" : `${noted.length} steps have a note`;

  if (view.feedback !== null) {
    const send = () => void run(() => controller.requestChanges(prompt));
    const empty = view.feedback.trim() === "" && noted.length === 0;
    return (
      <Bar>
        <TextLine
          label={
            noted.length > 0
              ? `Anything else in the plan? ${areNoted}`
              : "What should change in the plan?"
          }
          value={view.feedback}
          onChange={setFeedback}
          onSend={send}
          onLeave={() => setFeedback(null)}
          autoFocus
        />
        <Pill onClick={() => setFeedback(null)}>Cancel</Pill>
        <Pill filled={!empty} disabled={busy || empty} onClick={send}>
          Send
        </Pill>
      </Bar>
    );
  }
  if (view.leavingNotes && noted.length > 0) {
    const [them, have] = noted.length === 1 ? ["it", "has a note"] : ["them", "have notes"];
    return (
      // The key brings new buttons. With the ones of the other bar, `autoFocus` does nothing.
      <Bar key="question">
        <p role="alert" className="min-w-0 flex-1">
          {listSteps(noted)} {have} that Claude did not read.
        </p>
        <Pill
          disabled={busy}
          onClick={() => controller.changeView(prompt.id, { leavingNotes: false })}
        >
          Cancel
        </Pill>
        <Pill disabled={busy} onClick={() => void run(controller.approveWithoutNotes)}>
          Approve without {them}
        </Pill>
        {/* Always enabled: it appears while `busy`, and a disabled button takes no focus. */}
        <Pill filled autoFocus onClick={() => setFeedback("")}>
          Request changes
        </Pill>
      </Bar>
    );
  }
  return (
    <Bar>
      <CommentsButton prompt={prompt} />
      <p role="status" className="min-w-0 flex-1 text-ink-2">
        <span className="text-ink">
          {stepIds.length === total
            ? `Review ${total} ${total === 1 ? "step" : "steps"}`
            : `${stepIds.length} of ${total} steps`}
        </span>
        {dragged.length > 0 && (
          <span className="text-inferred">
            {" · "}
            {listSteps(dragged.map(({ ordinal }) => ordinal))} also{" "}
            {dragged.length === 1 ? "leaves" : "leave"}, because of what{" "}
            {dragged.length === 1 ? "it depends" : "they depend"} on
          </span>
        )}
        {noted.length > 0 && ` · ${areNoted}`}
        {!possible && " · Select a step that does some work to approve the plan"}
      </p>
      <Pill disabled={busy} onClick={() => void run(() => controller.reject(prompt))}>
        Reject
      </Pill>
      {/* Someone who wrote a note wants it to be read. */}
      <Pill filled={noted.length > 0} disabled={busy} onClick={() => setFeedback("")}>
        Request changes
      </Pill>
      <Pill
        filled={possible && noted.length === 0}
        disabled={busy || !possible}
        title={`Approve (${shortcut("approve")})`}
        onClick={() => void run(controller.approve)}
      >
        {stepIds.length === total || !possible ? "Approve" : `Approve ${stepIds.length}`}
      </Pill>
    </Bar>
  );
}

function listSteps(ordinals: number[]): string {
  return new Intl.ListFormat("en").format(ordinals.map((ordinal) => `S${ordinal}`));
}
