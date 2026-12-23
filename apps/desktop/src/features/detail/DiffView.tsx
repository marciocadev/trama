import type { ChangeContent, ChangeView, PromptGraph } from "@trama/core/protocol";
import { Check, ChevronLeft, ChevronRight, SquarePen, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isActive, useApp, useController } from "../../app/controller.ts";
import { problemOf } from "../../app/project.ts";
import { OUTSIDE_NODE } from "../../app/view.ts";
import { IconButton, Pill } from "../../ui/Button.tsx";
import { Lines } from "../../ui/Lines.tsx";
import { Diff } from "./Diff.tsx";
import { revealHidden } from "./diff.ts";
import { groupByFile, undoable } from "./files.ts";

export const SKIPPED: Record<NonNullable<ChangeContent["skippedReason"]>, string> = {
  sensitive: "This file may hold secrets, so Trama does not keep its text.",
  binary: "This file is not text.",
  too_large: "This file is larger than 2 MB, so Trama does not keep its text.",
  unknown: "Trama does not know what this file had before.",
  too_many: "This command changed too many files to keep the text of all of them.",
  imported: "The history of the repository has no code. The diff is on the computer that made it.",
};

/** Everything that one node changed in one file, over the graph. */
export function DiffView({
  prompt,
  node,
  file,
}: {
  prompt: PromptGraph;
  node: string;
  file: string;
}) {
  const controller = useController();
  const container = useRef<HTMLElement>(null);
  const stepId = node === OUTSIDE_NODE ? null : node;
  const files = groupByFile(prompt.changes.filter((change) => change.stepId === stepId));
  const index = files.findIndex((other) => other.file === file);
  const current = files[index];

  // The keyboard goes to the diff, and back to where it was when the diff closes.
  useEffect(() => {
    const before = document.activeElement;
    container.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  if (!current) return null;
  const open = (other: string | undefined) => {
    if (other) controller.changeView(prompt.id, { file: other });
  };
  const { changes, reviewed, undone, lines } = current;
  const left = undoable(changes);
  const active = isActive(prompt.status);
  return (
    <section
      ref={container}
      tabIndex={-1}
      aria-label={`Changes in ${file}`}
      className="absolute inset-0 z-10 flex flex-col bg-page-b focus:outline-none"
    >
      <header className="@container flex shrink-0 items-center gap-1 border-b border-line-soft py-2 pr-2 pl-[18px]">
        <h2 title={file} className="min-w-0 truncate font-mono text-small select-text">
          {revealHidden(file)}
        </h2>
        <span className="shrink-0 px-2 text-small">{lines && <Lines {...lines} />}</span>
        <span className="flex-1" />
        <OpenInEditor
          key={`${file} ${left.length}`}
          file={file}
          changeId={changes.at(-1)?.id ?? ""}
        />
        {left.length > 0 && (
          <Pill
            disabled={active}
            title={
              active ? "Claude is still working on this prompt" : "Undo the changes in this file"
            }
            className="shrink-0"
            onClick={() =>
              void controller.askToUndo(
                revealHidden(file.slice(file.lastIndexOf("/") + 1)),
                left.map(({ id }) => id),
              )
            }
          >
            <Undo2 size={14} aria-hidden="true" />
            <span className="@max-[600px]:sr-only">Undo</span>
          </Pill>
        )}
        {undone ? (
          <span className="flex shrink-0 items-center gap-1.5 px-2 text-ink-2">
            <Undo2 size={14} aria-hidden="true" className="text-ink-3" />
            Undone
          </span>
        ) : (
          <Pill
            aria-pressed={reviewed}
            className="shrink-0"
            onClick={() =>
              void controller.review(
                changes.map(({ id }) => id),
                !reviewed,
              )
            }
          >
            {reviewed && <Check size={14} aria-hidden="true" className="text-done" />}
            {reviewed ? "Reviewed" : "Mark as reviewed"}
          </Pill>
        )}
        <IconButton
          label="Previous file"
          disabled={index === 0}
          onClick={() => open(files[index - 1]?.file)}
        >
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton
          label="Next file"
          disabled={index === files.length - 1}
          onClick={() => open(files[index + 1]?.file)}
        >
          <ChevronRight size={16} />
        </IconButton>
        <IconButton
          label="Close the diff"
          onClick={() => controller.changeView(prompt.id, { file: null })}
        >
          <X size={16} />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {changes.map((change, position) => (
          <section key={change.id}>
            {changes.length > 1 && (
              <h3 className="px-[18px] pt-4 pb-2 text-label font-semibold text-ink-3">
                Change {position + 1} of {changes.length}
                {change.undone && !undone && " · Undone"}
              </h3>
            )}
            <Change change={change} />
          </section>
        ))}
      </div>
    </section>
  );
}

/** The last change has the line numbers of the file as it is now. */
function OpenInEditor({ file, changeId }: { file: string; changeId: string }) {
  const controller = useController();
  const project = useApp((state) => state.project);
  const editor = useApp((state) => state.settings.editor);
  const [problem, setProblem] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new change may have deleted the file
  useEffect(() => {
    if (!project) return;
    let current = true;
    const check = () =>
      controller.backend.checkFile(project.root, file).then(
        () => current && setProblem(null),
        (reason: unknown) => current && setProblem(problemOf(reason).message),
      );
    void check();
    // The user may delete the file, or bring it back, in another window.
    window.addEventListener("focus", check);
    return () => {
      current = false;
      window.removeEventListener("focus", check);
    };
  }, [controller, project, file, changeId]);
  return (
    <Pill
      disabled={problem !== null}
      title={problem ?? `Open in ${editor?.name ?? "editor"}`}
      className="shrink-0"
      onClick={() => void controller.openInEditor({ file, changeId })}
    >
      <SquarePen size={14} aria-hidden="true" />
      <span className="@max-[600px]:sr-only">Open in editor</span>
    </Pill>
  );
}

function Change({ change }: { change: ChangeView }) {
  const project = useApp((state) => state.project);
  const [content, setContent] = useState<ChangeContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    project
      ?.readChange(change.id)
      .then((read) => current && setContent(read))
      .catch((reason: unknown) => current && setError(problemOf(reason).message));
    return () => {
      current = false;
    };
  }, [project, change.id]);

  if (error) return <Note>{error}</Note>;
  if (!content) return <Note>Loading…</Note>;
  if (content.skippedReason) return <Note>{SKIPPED[content.skippedReason]}</Note>;
  if (content.patch !== null) {
    if (change.added === 0 && change.removed === 0) return <Note>The file is empty.</Note>;
    return <Diff patch={content.patch} />;
  }
  return (
    <>
      <Note>The two versions are too different to compare. This is the new one.</Note>
      <pre className="px-[18px] font-mono text-small whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
        {revealHidden(content.after ?? "")}
      </pre>
    </>
  );
}

function Note({ children }: { children: string }) {
  return <p className="px-[18px] py-4 text-ink-3">{children}</p>;
}
