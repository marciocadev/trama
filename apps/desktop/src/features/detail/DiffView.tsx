import type { ChangeContent, ChangeView, PromptGraph } from "@trama/core/protocol";
import { Check, ChevronLeft, ChevronRight, CodeXml, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  isActive,
  useAllComments,
  useApp,
  useCommentsState,
  useController,
} from "../../app/controller.ts";
import { OpenInEditor } from "../../app/OpenInEditor.tsx";
import { problemOf } from "../../app/project.ts";
import { OUTSIDE_NODE } from "../../app/view.ts";
import { IconButton, Pill } from "../../ui/Button.tsx";
import { Lines } from "../../ui/Lines.tsx";
import { Note } from "../../ui/Note.tsx";
import { CommentBox } from "../comments/CommentBox.tsx";
import { Diff, type DiffComments } from "./Diff.tsx";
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
        <Pill
          title="Read the file in the Code tab"
          className="shrink-0"
          onClick={() => void controller.readChanged(file, changes.at(-1)?.id ?? "")}
        >
          <CodeXml size={14} aria-hidden="true" />
          <span className="@max-[720px]:sr-only">Code</span>
        </Pill>
        <OpenInEditor
          key={file}
          file={file}
          version={`${changes.at(-1)?.id} ${left.length}`}
          target={() => ({ file, changeId: changes.at(-1)?.id ?? "" })}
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
            title={reviewed ? "Reviewed" : "Mark as reviewed"}
            className="shrink-0"
            onClick={() =>
              void controller.review(
                changes.map(({ id }) => id),
                !reviewed,
              )
            }
          >
            <Check
              size={14}
              aria-hidden="true"
              className={reviewed ? "text-done" : "hidden @max-[600px]:block"}
            />
            <span className="@max-[600px]:sr-only">
              {reviewed ? "Reviewed" : "Mark as reviewed"}
            </span>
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
            <Change
              promptId={prompt.id}
              file={file}
              change={change}
              isLast={position === changes.length - 1}
            />
          </section>
        ))}
      </div>
    </section>
  );
}

/** The last change has the line numbers of the file as it is now. */
function Change({
  promptId,
  file,
  change,
  isLast,
}: {
  promptId: string;
  file: string;
  change: ChangeView;
  isLast: boolean;
}) {
  const comments = useDiffComments(promptId, file, change.id, isLast);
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

  const source = useMemo(
    () => ({ file, before: content?.before ?? null, after: content?.after ?? null }),
    [file, content],
  );
  if (error) return <Note>{error}</Note>;
  if (!content) return <Note>Loading…</Note>;
  if (content.skippedReason) return <Note>{SKIPPED[content.skippedReason]}</Note>;
  if (content.patch !== null) {
    if (change.added === 0 && change.removed === 0) return <Note>The file is empty.</Note>;
    return <Diff patch={content.patch} source={source} comments={comments} />;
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

/**
 * The comments that were written on this diff, and the ones of the Code tab on the same lines. It
 * is the same object until they are about other lines, and not on each letter that the user writes.
 */
function useDiffComments(
  promptId: string,
  file: string,
  changeId: string,
  isLast: boolean,
): DiffComments {
  const { comments } = useController();
  const all = useAllComments();
  const places = useCommentsState((state) => state.places);
  const list = all.flatMap((comment) => {
    if (comment.promptId !== promptId || comment.file !== file) return [];
    const { id, isOld, first, last } = comment;
    if (comment.changeId === changeId) return { id, isOld, first, last };
    const place = places[id];
    if (comment.changeId !== null || !isLast || place === null) return [];
    return { id, isOld, first, last, ...place };
  });
  const before = useRef(list);
  if (JSON.stringify(before.current) !== JSON.stringify(list)) before.current = list;
  const stable = before.current;
  return useMemo(
    () => ({
      list: stable,
      draw: (id, onDone) => <DiffBox id={id} onDone={onDone} />,
      onPick: (picked) => comments.start({ promptId, file, changeId, ...picked }),
    }),
    [comments, stable, promptId, file, changeId],
  );
}

function DiffBox({ id, onDone }: { id: string; onDone: () => void }) {
  const comment = useAllComments().find((other) => other.id === id);
  const isLost = useCommentsState(({ places }) => places[id] === null);
  const isWanted = useCommentsState(({ wanted }) => wanted === id);
  return (
    comment && <CommentBox comment={comment} isLost={isLost} isWanted={isWanted} onDone={onDone} />
  );
}
