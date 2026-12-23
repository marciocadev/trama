import type { UndoFile } from "@trama/core/protocol";
import { useEffect, useRef } from "react";
import { nameOfLater, type Undoing, useApp, useController } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { SKIPPED } from "./DiffView.tsx";
import { revealHidden } from "./diff.ts";

/** Asks before an undo, with everything that it does to the files. */
export function UndoDialog() {
  const { undoing } = useApp();
  return undoing && <Question {...undoing} />;
}

const ACTIONS = [
  ["restore", "Go back to the text before"],
  ["delete", "Are deleted"],
  ["create", "Are created again"],
] as const;

const KEPT: Record<NonNullable<UndoFile["kept"]>, string> = {
  ...SKIPPED,
  outside: "This file is outside the project.",
  link: "This file may be a link. An earlier version of Trama did not record whether it was.",
  same: "This file is already as it was.",
};
const CONFLICTS: Record<NonNullable<UndoFile["conflict"]>, string> = {
  later: "Other work changed this file later.",
  edited: "This file is not as Claude left it. You or another program changed it.",
};

function Question({ what, also, plan, problem, busy }: Undoing) {
  const controller = useController();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    // The browser only gives the focus back when the dialog closes, and after an undo it just goes.
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const { files, running, later } = plan;
  const blocked = files.filter(({ conflict }) => conflict);
  const kept = files.filter(({ kept }) => kept);
  const back = files.filter(({ action }) => action !== "keep");
  // A file that Claude created and deleted needs nothing, but its change still counts as undone.
  const possible = blocked.length === 0 && !running && plan.changeIds.length > 0;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="undo-title"
      onClose={controller.dismissUndo}
      className="m-auto w-[480px] max-w-[calc(100%-48px)] rounded-panel border border-line bg-raised p-5 text-ink shadow-float backdrop:bg-page-a/70"
    >
      <h2 id="undo-title" className="text-title font-semibold break-words">
        Undo {listOf([what, ...also])}?
      </h2>
      <p className="mt-2 text-ink-2">
        The files on this computer go back to how they were before Claude changed them. Commits stay
        as they are, and the diff stays here.
      </p>
      <div className="-mx-1 mt-4 grid max-h-[40vh] gap-4 overflow-y-auto px-1">
        {blocked.length > 0 && (
          <Group title="Changed since" files={blocked} tone="text-alert">
            {({ conflict }) => conflict && CONFLICTS[conflict]}
          </Group>
        )}
        {ACTIONS.map(([action, title]) => (
          <Group
            key={action}
            title={title}
            files={files.filter((file) => file.action === action)}
          />
        ))}
        <Group title="Stay as they are" files={kept}>
          {({ kept }) => kept && KEPT[kept]}
        </Group>
      </div>
      {blocked.length > 0 && (
        <p className="mt-4 text-ink-2">
          {later.length > 0
            ? `${listOf(later.map(nameOfLater))} came later. Trama can undo it together with ${what}.`
            : files.length > blocked.length
              ? "Trama undoes all of them or none. The other files can go back one by one, from their diffs."
              : "Trama does not write over a file that changed since."}
        </p>
      )}
      {running && (
        <p className="mt-4 text-ink-2">
          {running.source === "app"
            ? `P${running.number} is not over yet. Undo after it ends.`
            : `P${running.number} is still open in a terminal. Undo after it ends. If that terminal is gone, close the prompt here.`}
        </p>
      )}
      <p role="alert" className="mt-3 break-words text-alert select-text empty:hidden">
        {problem}
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Pill onClick={() => dialog.current?.close()}>Cancel</Pill>
        {running?.source === "terminal" && (
          <Pill disabled={busy} onClick={() => void controller.closeRunning()}>
            Close P{running.number}
          </Pill>
        )}
        {later.length > 0 && !running && (
          <Pill disabled={busy} onClick={() => void controller.undoLaterToo()}>
            Undo {later.length === 1 && later[0] ? nameOfLater(later[0]) : "later work"} too
          </Pill>
        )}
        <Pill filled disabled={!possible || busy} onClick={() => void controller.undo()}>
          {back.length === 0
            ? "Undo"
            : `Undo ${back.length} ${back.length === 1 ? "file" : "files"}`}
        </Pill>
      </div>
    </dialog>
  );
}

const listOf = (names: string[]) => new Intl.ListFormat("en").format(names);

function Group({
  title,
  files,
  tone = "text-ink-3",
  children,
}: {
  title: string;
  files: readonly UndoFile[];
  tone?: string;
  children?: (file: UndoFile) => string | null;
}) {
  if (files.length === 0) return null;
  return (
    <section>
      <h3 className={`mb-1 text-label font-semibold ${tone}`}>
        {title} ({files.length})
      </h3>
      <ul className="grid gap-1">
        {files.map((file) => (
          <li key={file.file}>
            <span className="font-mono text-small break-all select-text">
              {revealHidden(file.file)}
            </span>
            {children && <span className="block text-small text-ink-3">{children(file)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
