import type { PromptGraph } from "@trama/core/protocol";
import { useState } from "react";
import { useController, useView } from "../../app/controller.ts";
import { useShortcutLabel } from "../../app/shortcuts.ts";
import { Pill } from "../../ui/Button.tsx";
import { Bar } from "./BottomBar.tsx";
import { approvalOf, stepsToReview } from "./review.ts";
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
  const setFeedback = (feedback: string | null) => controller.changeView(prompt.id, { feedback });

  if (view.feedback !== null) {
    const send = () => void run(() => controller.requestChanges(prompt));
    return (
      <Bar>
        <TextLine
          label="What should change in the plan?"
          value={view.feedback}
          onChange={setFeedback}
          onSend={send}
          onLeave={() => setFeedback(null)}
          autoFocus
        />
        <Pill onClick={() => setFeedback(null)}>Cancel</Pill>
        <Pill
          filled={view.feedback.trim() !== ""}
          disabled={busy || !view.feedback.trim()}
          onClick={send}
        >
          Send
        </Pill>
      </Bar>
    );
  }
  return (
    <Bar>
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
        {!possible && " · Select a step that does some work to approve the plan"}
      </p>
      <Pill disabled={busy} onClick={() => void run(() => controller.reject(prompt))}>
        Reject
      </Pill>
      <Pill disabled={busy} onClick={() => setFeedback("")}>
        Request changes
      </Pill>
      <Pill
        filled={possible}
        disabled={busy || !possible}
        title={`Approve (${shortcut("Enter")})`}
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
