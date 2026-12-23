import { useRef } from "react";
import { useController, useView } from "../../app/controller.ts";
import { useFitHeight } from "../../ui/useFitHeight.ts";

/** What the user wants to change in one step. It goes to Claude with "Request changes". */
export function NoteBox({ promptId, stepId }: { promptId: string; stepId: string }) {
  const controller = useController();
  const note = useView(promptId).notes[stepId] ?? "";
  const input = useRef<HTMLTextAreaElement>(null);
  useFitHeight(input, note);
  return (
    <label className="block">
      <span className="mb-1.5 block text-label font-semibold text-ink-3">
        What should change in this step?
      </span>
      <textarea
        ref={input}
        rows={2}
        value={note}
        placeholder="Claude reads it when you request changes"
        onChange={(event) => controller.setNote(promptId, stepId, event.target.value)}
        className="block max-h-[30vh] min-h-[52px] w-full resize-none overflow-y-auto rounded-panel border border-line bg-raised px-3 py-[7px] leading-[18px] select-text focus:border-ink-3 focus:outline-none"
      />
    </label>
  );
}
