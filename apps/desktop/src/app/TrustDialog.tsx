import { useEffect, useRef } from "react";
import { Pill } from "../ui/Button.tsx";
import { useApp, useController } from "./controller.ts";
import { folderName } from "./project.ts";

/** Asked once per folder, before anything in it can run. */
export function TrustDialog() {
  const { untrusted } = useApp();
  return untrusted === null ? null : <Question key={untrusted} root={untrusted} />;
}

function Question({ root }: { root: string }) {
  const { answerTrust } = useController();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="trust-title"
      onCancel={(event) => {
        event.preventDefault();
        answerTrust(false);
      }}
      className="m-auto w-[440px] max-w-[calc(100%-48px)] rounded-panel border border-line bg-raised p-5 text-ink shadow-float backdrop:bg-page-a/70"
    >
      <h2 id="trust-title" className="text-title font-semibold">
        Do you trust {folderName(root)}?
      </h2>
      <p className="mt-2 font-mono text-small break-all text-ink-3 select-text">{root}</p>
      <p className="mt-3 text-ink-2">
        Claude Code runs the hooks and MCP servers that a project defines, without asking. Open only
        folders whose content you trust.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Pill onClick={() => answerTrust(false)}>Cancel</Pill>
        <Pill filled onClick={() => answerTrust(true)}>
          Trust and open
        </Pill>
      </div>
    </dialog>
  );
}
