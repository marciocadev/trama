import type { ChangeView, PromptGraph } from "@trama/core/protocol";
import { Check, FileMinus, FilePen, FilePlus, TriangleAlert } from "lucide-react";
import { useController, useView } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { Lines } from "../../ui/Lines.tsx";
import { revealHidden } from "./diff.ts";
import { groupByFile } from "./files.ts";

const OPERATIONS = {
  created: { label: "Created", Icon: FilePlus },
  modified: { label: "Modified", Icon: FilePen },
  deleted: { label: "Deleted", Icon: FileMinus },
} as const;

/** The files that the open node changed. Each one opens its diff. */
export function FileList({
  prompt,
  changes,
}: {
  prompt: PromptGraph;
  changes: readonly ChangeView[];
}) {
  const controller = useController();
  const { file: open } = useView(prompt.id);
  const files = groupByFile(changes);
  const pending = files.filter(({ reviewed }) => !reviewed);
  return (
    <>
      <ul className="-mx-1.5 grid">
        {files.map(({ file, operation, lines, outOfScope, reviewed }) => {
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
                  <span className="block break-all">{revealHidden(file.slice(slash))}</span>
                  <span className="block truncate text-small text-ink-3">
                    {file.slice(0, slash)}
                  </span>
                  {outOfScope && (
                    <span className="mt-0.5 flex items-center gap-1 text-small text-alert">
                      <TriangleAlert size={12} aria-hidden="true" />
                      Outside the scope of the step
                    </span>
                  )}
                </span>
                <span className="flex flex-col items-end text-small">
                  {lines && <Lines {...lines} />}
                  {reviewed && (
                    <span className="flex items-center gap-1 text-ink-3">
                      <Check size={12} aria-hidden="true" className="text-done" />
                      Reviewed
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {pending.length > 1 && (
        <Pill
          className="mt-2"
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
    </>
  );
}
