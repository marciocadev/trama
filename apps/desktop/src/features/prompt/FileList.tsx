import { File } from "lucide-react";
import { classes } from "../../ui/classes.ts";

/** Files offered for an `@`. The text area keeps the focus and moves the highlight. */
export function FileList({
  id,
  files,
  highlighted,
  onPick,
}: {
  id: string;
  files: readonly string[];
  highlighted: number;
  onPick: (file: string) => void;
}) {
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Files of the project"
      className="absolute top-[calc(100%-10px)] left-7 z-30 w-[440px] max-w-[calc(100%-64px)] rounded-tab border border-line bg-raised p-1 shadow-float"
    >
      {files.length === 0 && <p className="px-2 py-1.5 text-small text-ink-3">No file matches.</p>}
      {files.map((file, index) => {
        const slash = file.lastIndexOf("/") + 1;
        return (
          <div
            key={file}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            aria-selected={index === highlighted}
            // Before the text area loses the focus and closes this list.
            onPointerDown={(event) => {
              event.preventDefault();
              onPick(file);
            }}
            className={classes(
              "flex h-7 items-center gap-2 rounded-control px-2 text-small",
              index === highlighted ? "bg-fill-hover" : "hover:bg-fill-hover",
            )}
          >
            <File size={14} aria-hidden="true" className="shrink-0 text-ink-3" />
            <span className="shrink-0">{file.slice(slash)}</span>
            <span className="truncate text-ink-3">{file.slice(0, slash)}</span>
          </div>
        );
      })}
    </div>
  );
}
