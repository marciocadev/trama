import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { classes } from "../../ui/classes.ts";
import { revealHidden } from "../detail/diff.ts";
import { KINDS } from "../graph/kinds.ts";
import { FileIcon } from "./FileIcon.tsx";
import type { FileMark } from "./marks.ts";
import { moveIn, type Row } from "./tree.ts";

const ROW = 27;
const MARGIN = 8;
/** Lines drawn above and below the ones on screen, for a scroll that is faster than the page. */
const SPARE = 12;
const STEPS_SHOWN = 2;

/**
 * The lines of the explorer. Only the ones on screen exist, so that a project may have any number of
 * files. The tree itself has the focus, and says which line is active.
 */
export function Tree({
  ref,
  rows,
  marks,
  marked,
  promptNumber,
  current,
  onToggle,
  onChoose,
}: {
  ref: Ref<HTMLDivElement>;
  rows: readonly Row[];
  marks: ReadonlyMap<string, FileMark>;
  /** Folders with something marked inside. */
  marked: ReadonlySet<string>;
  promptNumber: number | null;
  /** The file that is open. */
  current: string | null;
  onToggle: (folder: string) => void;
  onChoose: (file: string) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => box.current as HTMLDivElement, []);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });
  const [active, setActive] = useState<string | null>(current);
  // The active line may have gone with its folder.
  const at =
    [active, current]
      .map((path) => rows.findIndex((row) => row.path === path))
      .find((index) => index !== -1) ?? 0;

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setScroll({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const reveal = (index: number) => {
    const element = box.current;
    if (!element || index < 0) return;
    const top = MARGIN + index * ROW;
    if (top < element.scrollTop) element.scrollTop = top - MARGIN;
    else if (top + ROW > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + ROW + MARGIN - element.clientHeight;
    }
  };

  // Another part of the page may open a file. Its line appears in the list a moment later.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (revealed.current === current) return;
    const index = rows.findIndex((row) => row.path === current);
    if (index === -1) return;
    revealed.current = current;
    setActive(current);
    reveal(index);
  });

  const act = (row: Row) => {
    setActive(row.path);
    if (row.open === null) onChoose(row.path);
    else onToggle(row.path);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const page = Math.max(1, Math.floor(scroll.height / ROW) - 1);
    const move = moveIn(rows, at, event.key, page);
    if (!move) return;
    event.preventDefault();
    if ("to" in move) {
      setActive(rows[move.to]?.path ?? null);
      reveal(move.to);
      return;
    }
    // The same key may have chosen a file in the search, and the user did not let go of it yet.
    if (event.repeat && event.key === "Enter") return;
    const row = rows[at];
    if (row) act(row);
  };

  const first = Math.max(0, Math.floor((scroll.top - MARGIN) / ROW) - SPARE);
  const last = Math.ceil((scroll.top + scroll.height) / ROW) + SPARE;
  const drawn = rows.slice(first, last).map((row, index) => ({ row, index: first + index }));
  // The active line has to exist for a screen reader, also when it is far away.
  const activeRow = rows[at];
  if (activeRow && (at < first || at >= last)) drawn.push({ row: activeRow, index: at });

  return (
    <div
      ref={box}
      role="tree"
      aria-label="Files of the project"
      aria-activedescendant={activeRow ? `${id}-${at}` : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onScroll={({ currentTarget }) =>
        setScroll({ top: currentTarget.scrollTop, height: currentTarget.clientHeight })
      }
      className="group/tree absolute inset-0 overflow-y-auto focus-visible:outline-none"
    >
      <div style={{ height: rows.length * ROW + 2 * MARGIN }} className="relative">
        {drawn.map(({ row, index }) => (
          <Line
            key={row.path}
            id={`${id}-${index}`}
            row={row}
            top={MARGIN + index * ROW}
            mark={marks.get(row.path)}
            hasMarked={row.open === false && marked.has(row.path)}
            promptNumber={promptNumber}
            isActive={index === at}
            isCurrent={row.path === current}
            onPress={() => {
              box.current?.focus({ preventScroll: true });
              act(row);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function Line({
  id,
  row: { path, name, level, open, position, siblings },
  top,
  mark,
  hasMarked,
  promptNumber,
  isActive,
  isCurrent,
  onPress,
}: {
  id: string;
  row: Row;
  top: number;
  mark: FileMark | undefined;
  hasMarked: boolean;
  promptNumber: number | null;
  isActive: boolean;
  isCurrent: boolean;
  onPress: () => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  const FolderIcon = open ? FolderOpen : Folder;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tree has the focus and takes the keys
    <div
      id={id}
      role="treeitem"
      tabIndex={-1}
      title={path}
      aria-level={level}
      aria-posinset={position}
      aria-setsize={siblings}
      aria-expanded={open ?? undefined}
      aria-selected={isCurrent}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      style={{ top, height: ROW, paddingLeft: 6 + (level - 1) * 14 }}
      className={classes(
        "absolute inset-x-1.5 flex items-center gap-1.5 rounded-control pr-2 -outline-offset-2 hover:bg-fill-hover",
        isCurrent && "bg-fill-hover",
        isCurrent || mark || hasMarked ? "text-ink" : "text-ink-2",
        isActive && "group-focus-visible/tree:outline-2 group-focus-visible/tree:outline-focus",
      )}
    >
      <span className="grid w-3.5 shrink-0 place-items-center text-ink-3">
        {open !== null && <Chevron size={12} aria-hidden="true" />}
      </span>
      {open === null ? (
        <FileIcon name={name} />
      ) : (
        <FolderIcon size={14} aria-hidden="true" className="shrink-0 text-ink-3" />
      )}
      <span className={classes("truncate", mark?.deleted && "text-ink-3 line-through")}>
        {revealHidden(name)}
      </span>
      {hasMarked && (
        <span className="ml-auto size-1.5 shrink-0 rounded-pill bg-link">
          <span className="sr-only">P{promptNumber} changed files inside</span>
        </span>
      )}
      {mark && <Mark mark={mark} promptNumber={promptNumber} />}
    </div>
  );
}

function Mark({ mark, promptNumber }: { mark: FileMark; promptNumber: number | null }) {
  const { steps, added } = mark;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-label">
      {added !== null && added > 0 && (
        <span className="font-mono text-done tabular-nums">+{added}</span>
      )}
      {/* What was outside of the plan has no step. */}
      {steps.length === 0 && <span className="text-ink-3">P{promptNumber}</span>}
      {steps.slice(0, STEPS_SHOWN).map(({ id, ordinal, kind }) => (
        <span key={id} className={classes("font-semibold", KINDS[kind].text)}>
          S{ordinal}
        </span>
      ))}
      {steps.length > STEPS_SHOWN && (
        <span className="text-ink-3">+{steps.length - STEPS_SHOWN}</span>
      )}
    </span>
  );
}
