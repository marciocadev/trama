import type { ChangeView, PromptGraph } from "@trama/core/protocol";
import { Check, FileMinus, FilePen, FilePlus, TriangleAlert, Undo2 } from "lucide-react";
import { isActive, useController, useView } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { Lines } from "../../ui/Lines.tsx";
import { revealHidden } from "./diff.ts";
import { groupByFile, undoable } from "./files.ts";

const OPERATIONS = {
  created: { label: "Created", Icon: FilePlus },
  modified: { label: "Modified", Icon: FilePen },
  deleted: { label: "Deleted", Icon: FileMinus },
} as const;

/** The files that the open node changed. Each one opens its diff. */
export function FileList({
  prompt,
  changes,
  what,
}: {
  prompt: PromptGraph;
  changes: readonly ChangeView[];
  /** Names all of them in the question before an undo. */
  what: string;
}) {
  const controller = useController();
  const { file: open } = useView(prompt.id);
  const files = groupByFile(changes);
  const pending = files.filter(({ reviewed, undone }) => !reviewed && !undone);
  const left = undoable(changes);
  return (
    <>
      <ul className="-mx-1.5 grid">
        {files.map(({ file, operation, lines, outOfScope, reviewed, undone }) => {
          const { label, Icon } = OPERATIONS[operation];
          const slash = file.lastIndexOf("/") + 1;
          return (
            <li key={file}>
              <button
                type="button"
                title={file}
                aria-pressed={file === open}
                onClick={() =>
                  controller.changeView(prompt.id, { file: file === open ? null : file })
                }
                className="flex w-full items-start gap-2 rounded-control px-1.5 py-1.5 text-left hover:bg-fill-hover aria-pressed:bg-fill-hover"
              >
                <Icon size={14} aria-label={label} className="mt-0.5 shrink-0 text-ink-3" />
                <span className="min-w-0 flex-1">
                  <span className={classes("block break-all", undone && "text-ink-3 line-through")}>
                    {revealHidden(file.slice(slash))}
                  </span>
                  <span className="block truncate text-small text-ink-3">
                    {file.slice(0, slash)}
                  </span>
                  {outOfScope && !undone && (
                    <span className="mt-0.5 flex items-center gap-1 text-small text-alert">
                      <TriangleAlert size={12} aria-hidden="true" />
                      Outside the scope of the step
                    </span>
                  )}
                </span>
                <span className="flex flex-col items-end text-small">
                  {lines && <Lines {...lines} />}
                  {undone ? (
                    <span className="flex items-center gap-1 text-ink-3">
                      <Undo2 size={12} aria-hidden="true" />
                      Undone
                    </span>
                  ) : (
                    reviewed && (
                      <span className="flex items-center gap-1 text-ink-3">
                        <Check size={12} aria-hidden="true" className="text-done" />
                        Reviewed
                      </span>
                    )
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
        {pending.length > 1 && (
          <Pill
            onClick={() =>
              void controller.review(
                pending.flatMap((file) => file.changes.map(({ id }) => id)),
                true,
              )
            }
          >
            Mark all {pending.length} as reviewed
          </Pill>
        )}
        {left.length > 0 && (
          <Pill
            disabled={isActive(prompt.status)}
            title={isActive(prompt.status) ? "Claude is still working on this prompt" : undefined}
            onClick={() =>
              void controller.askToUndo(
                what,
                left.map(({ id }) => id),
              )
            }
          >
            <Undo2 size={14} aria-hidden="true" />
            Undo {what}
          </Pill>
        )}
      </div>
    </>
  );
}
