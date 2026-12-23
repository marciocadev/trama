import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "../ui/Button.tsx";
import { useApp, useController } from "./controller.ts";
import { problemOf } from "./project.ts";

/** The licenses of the software inside the app. */
export function LicensesDialog() {
  const { licensesOpen } = useApp();
  return licensesOpen ? <Licenses /> : null;
}

function Licenses() {
  const { backend, showLicenses } = useController();
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("Loading…");
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    backend.readLicenses().then(setText, (reason: unknown) => setText(problemOf(reason).message));
  }, [backend]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="licenses-title"
      onClose={() => showLicenses(false)}
      className="m-auto h-[640px] max-h-[calc(100%-48px)] w-[720px] max-w-[calc(100%-48px)] flex-col overflow-hidden rounded-panel border border-line bg-raised text-ink shadow-float backdrop:bg-page-a/70 open:flex"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-line-soft py-2 pr-2 pl-5">
        <h2 id="licenses-title" className="text-title font-semibold">
          Licenses
        </h2>
        <IconButton label="Close the licenses" onClick={() => dialog.current?.close()}>
          <X size={16} />
        </IconButton>
      </header>
      <pre
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard needs it to scroll the text.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4 font-mono text-small whitespace-pre-wrap text-ink-2 -outline-offset-2 select-text [overflow-wrap:anywhere]"
      >
        {text}
      </pre>
    </dialog>
  );
}
