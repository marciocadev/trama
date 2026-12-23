import { Pill } from "../ui/Button.tsx";
import { useModal } from "../ui/useModal.ts";
import { type Closing, useApp, useController } from "./controller.ts";

/** Asks before closing a project stops a prompt. */
export function CloseDialog() {
  const { closing } = useApp();
  return closing && <Question {...closing} />;
}

function Question({ name, prompts }: Closing) {
  const { answerClosing } = useController();
  const dialog = useModal();
  const numbers = new Intl.ListFormat("en").format(prompts.map((number) => `P${number}`));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="close-title"
      onCancel={(event) => {
        event.preventDefault();
        answerClosing(false);
      }}
      className="m-auto w-[440px] max-w-[calc(100%-48px)] rounded-panel border border-line bg-raised p-5 text-ink shadow-float backdrop:bg-page-a/70"
    >
      <h2 id="close-title" className="text-title font-semibold break-words">
        Close {name}?
      </h2>
      <p className="mt-3 text-ink-2">
        {prompts.length === 1
          ? `${numbers} is not finished, and closing the project stops it. What it already changed stays in your files.`
          : `${numbers} are not finished, and closing the project stops them. What they already changed stays in your files.`}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Pill onClick={() => answerClosing(false)}>Keep it open</Pill>
        <Pill filled onClick={() => answerClosing(true)}>
          Stop and close
        </Pill>
      </div>
    </dialog>
  );
}
