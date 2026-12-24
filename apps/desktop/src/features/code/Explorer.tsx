import type { FileList, PromptGraph, PromptSummary } from "@trama/core/protocol";
import { Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCode, useController } from "../../app/controller.ts";
import { SidePanel } from "../../app/SidePanel.tsx";
import { useShortcutLabel } from "../../app/shortcuts.ts";
import { IconButton } from "../../ui/Button.tsx";
import { Loading } from "../../ui/Centered.tsx";
import { classes } from "../../ui/classes.ts";
import { Note } from "../../ui/Note.tsx";
import { revealHidden } from "../detail/diff.ts";
import { useFiles } from "../prompt/mention.ts";
import { FileIcon } from "./FileIcon.tsx";
import type { FileMark } from "./marks.ts";
import { markedFolders } from "./marks.ts";
import { Tree } from "./Tree.tsx";
import { buildTree, nameOf, rowsOf } from "./tree.ts";

const FOUND = 50;

/** The files of the project, or only what the selected prompt changed. */
export function Explorer({
  files,
  problem,
  prompt,
  marks,
}: {
  files: FileList | null;
  problem: string | null;
  /** The selected one. Its changes come a moment after its summary. */
  prompt: PromptGraph | PromptSummary | undefined;
  marks: ReadonlyMap<string, FileMark>;
}) {
  const controller = useController();
  const { file, focus, opened, closed, query, changedOnly } = useCode();
  const shortcut = useShortcutLabel();
  const tree = useRef<HTMLDivElement>(null);
  const onlyChanged = changedOnly && prompt !== undefined;

  const root = useMemo(
    () => buildTree(onlyChanged ? [...marks.keys()] : (files?.files ?? [])),
    [onlyChanged, marks, files],
  );
  const rows = useMemo(() => {
    const [open, shut] = [new Set(opened), new Set(closed)];
    return rowsOf(root, (folder) => (onlyChanged ? !shut.has(folder) : open.has(folder)));
  }, [root, onlyChanged, opened, closed]);
  const marked = useMemo(() => markedFolders(marks), [marks]);

  // The box of the search goes away with the focus. It goes back to where it was, or to the tree,
  // which also has it until the code of a file that was found is there.
  const isSearching = query !== null;
  const wasSearching = useRef(false);
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (isSearching) before.current = document.activeElement;
  }, [isSearching]);
  useEffect(() => {
    if (wasSearching.current && !isSearching) {
      const last = focus === "code" ? null : before.current;
      const isThere = last instanceof HTMLElement && last !== document.body && last.isConnected;
      (isThere ? last : tree.current)?.focus();
    }
    wasSearching.current = isSearching;
  }, [isSearching, focus]);

  const toggle = (folder: string) => {
    const other = (list: readonly string[]) =>
      list.includes(folder) ? list.filter((path) => path !== folder) : [...list, folder];
    controller.changeCode(onlyChanged ? { closed: other(closed) } : { opened: other(opened) });
  };

  const list = () => {
    if (query !== null && query.trim() !== "") return null;
    if (problem !== null && !onlyChanged) return <Note>{problem}</Note>;
    if (onlyChanged ? !("changes" in prompt) : !files) return <Loading after={200} />;
    if (rows.length === 0) {
      return (
        <Note>
          {onlyChanged ? `P${prompt.number} changed no files.` : "This project has no files yet."}
        </Note>
      );
    }
    return (
      <Tree
        ref={tree}
        rows={rows}
        marks={marks}
        marked={marked}
        promptNumber={prompt?.number ?? null}
        current={file}
        onToggle={toggle}
        onChoose={controller.readFile}
      />
    );
  };

  return (
    <SidePanel name="files" label="Files" className="flex flex-col border-r border-line-soft">
      {query === null ? (
        <div className="@container flex h-[49px] shrink-0 items-center gap-2 border-b border-line-soft pr-2 pl-3">
          {prompt ? (
            <div className="flex rounded-pill border border-line p-0.5 text-small">
              <Option
                active={!onlyChanged}
                onClick={() => controller.changeCode({ changedOnly: false })}
              >
                All files
              </Option>
              <Option
                active={onlyChanged}
                onClick={() => controller.changeCode({ changedOnly: true })}
              >
                Changed <span className="@max-[234px]:sr-only">by P{prompt.number}</span>
              </Option>
            </div>
          ) : (
            <h2 className="pl-1.5 font-semibold">Files</h2>
          )}
          <IconButton
            label="Find a file"
            shortcut={shortcut("findFile")}
            className="ml-auto"
            onClick={controller.findFile}
          >
            <Search size={15} />
          </IconButton>
        </div>
      ) : (
        <Finder query={query} />
      )}
      <div className={classes("relative min-h-0 flex-1", query?.trim() && "hidden")}>{list()}</div>
      {files?.truncated && query === null && !onlyChanged && (
        <p className="border-t border-line-soft px-[18px] py-2 text-small text-ink-3">
          The first {files.files.length.toLocaleString("en")} files. Find the others by name.
        </p>
      )}
    </SidePanel>
  );
}

function Option({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={classes(
        "h-6 rounded-pill px-2.5 whitespace-nowrap",
        active ? "bg-raised-2 text-ink" : "text-ink-3 hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

/** Finds a file by its name. The box keeps the focus and moves the highlight. */
function Finder({ query }: { query: string }) {
  const controller = useController();
  const { focus } = useCode();
  const id = useId();
  const found = useFiles(query.trim() === "" ? null : query, FOUND);
  const [highlighted, setHighlighted] = useState(0);
  const at = Math.min(highlighted, (found?.length ?? 1) - 1);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus !== "search") return;
    input.current?.focus();
    input.current?.select();
    controller.changeCode({ focus: null });
  }, [controller, focus]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another line is highlighted
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") controller.changeCode({ query: null });
    else if (event.key === "ArrowDown") setHighlighted(Math.min(at + 1, (found?.length ?? 1) - 1));
    else if (event.key === "ArrowUp") setHighlighted(Math.max(at - 1, 0));
    else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
      const file = found?.[at];
      if (file) controller.readFound(file);
    } else return;
    event.preventDefault();
  };

  return (
    <>
      <div className="flex h-[49px] shrink-0 items-center gap-2 border-b border-line-soft pr-2 pl-3">
        <input
          ref={input}
          role="combobox"
          aria-label="Find a file"
          aria-autocomplete="list"
          aria-expanded={found !== null}
          aria-controls={`${id}-list`}
          aria-activedescendant={found?.length ? `${id}-${at}` : undefined}
          placeholder="Find a file"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setHighlighted(0);
            controller.changeCode({ query: event.target.value });
          }}
          onKeyDown={onKeyDown}
          className="h-[30px] min-w-0 flex-1 rounded-pill border border-line bg-transparent px-3 text-small placeholder:text-ink-3"
        />
        <IconButton label="Stop looking" onClick={() => controller.changeCode({ query: null })}>
          <X size={15} />
        </IconButton>
      </div>
      {found?.length === 0 && <Note>No file matches.</Note>}
      <div
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Files that match"
        className={classes(
          "min-h-0 overflow-y-auto px-1.5 py-2",
          found?.length ? "flex-1" : "hidden",
        )}
      >
        {found?.map((path, index) => {
          const name = nameOf(path);
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the box has the focus and takes the keys
            <div
              key={path}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              title={path}
              aria-selected={index === at}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => controller.readFound(path)}
              className={classes(
                "flex h-[27px] items-center gap-1.5 rounded-control px-2",
                index === at ? "bg-fill-hover" : "text-ink-2 hover:bg-fill-hover",
              )}
            >
              <FileIcon name={name} />
              <span className="max-w-full shrink-0 truncate">{revealHidden(name)}</span>
              <span className="truncate text-small text-ink-3">
                {revealHidden(path.slice(0, -name.length))}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
