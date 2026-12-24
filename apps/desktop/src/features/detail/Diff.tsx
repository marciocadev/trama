import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  startTransition,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Lines, nameOfLines } from "../../lib/comments.ts";
import { Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import type { CodeColour } from "../code/colours.ts";
import { type DiffLine, parseDiff, revealHidden } from "./diff.ts";
import { cut, type Piece, type Source, type Span, useLooks } from "./looks.ts";
import { isLine, type Picked, pick, rowsOf } from "./pick.ts";
import type { Range } from "./words.ts";

const FIRST = 1_000;
// Colours make a line heavier to draw, so more than this at once would be felt.
const MORE = 2_000;

const COLOURS: Record<CodeColour, string | null> = {
  // The whole line has it.
  "ink-2": null,
  "ink-3": "text-ink-3",
  asked: "text-asked",
  inferred: "text-inferred",
  constraint: "text-constraint",
  running: "text-running",
  done: "text-done",
  alert: "text-alert",
};
/** The same ones, light enough for the green and for the red. */
const CHANGED: Record<CodeColour, string> = {
  "ink-2": "text-change-ink-2",
  "ink-3": "text-change-ink-3",
  asked: "text-change-asked",
  inferred: "text-change-inferred",
  constraint: "text-change-constraint",
  running: "text-change-running",
  done: "text-change-done",
  alert: "text-change-alert",
};
const FONTS = { italic: "italic", bold: "font-semibold" };

type Look = { row: string; sign: string; mark: string; colours: typeof COLOURS };
// `theme.ts` measures the colours on the green and on the red that are here.
const LOOKS: Record<Exclude<DiffLine["kind"], "hunk">, Look> = {
  added: { row: "bg-done/12", sign: "+", mark: "bg-done/20", colours: CHANGED },
  removed: { row: "bg-alert/12", sign: "−", mark: "bg-alert/20", colours: CHANGED },
  same: { row: "text-ink-2", sign: "", mark: "", colours: COLOURS },
  note: { row: "text-ink-3", sign: "", mark: "", colours: COLOURS },
};

/** The comments on a diff, for whoever lets the user write them. */
export type DiffComments = {
  list: readonly (Lines & { id: string; isOld: boolean })[];
  onPick: (picked: Picked) => void;
  /** The box under the lines. `onDone` gives the keyboard back to them. */
  draw: (id: string, onDone: () => void) => ReactNode;
};

/**
 * A unified diff. A long one is drawn in parts, and says how much is left. Without `source` only
 * the words that changed stand out: a part of a file does not tell what is code in it.
 *
 * It is only drawn again when a prop is another one, because the user may write between its lines.
 */
export const Diff = memo(function Diff({
  patch,
  source,
  comments,
}: {
  patch: string;
  source?: Source;
  comments?: DiffComments;
}) {
  const lines = useMemo(() => parseDiff(patch), [patch]);
  const { marks, spans } = useLooks(lines, source);
  const list = comments?.list;
  const placed = useMemo(
    () =>
      (list ?? []).flatMap((comment) => {
        const rows = rowsOf(lines, comment);
        return rows ? [{ comment, rows, end: rows.at(-1) ?? 0 }] : [];
      }),
    [lines, list],
  );
  const [limit, setLimit] = useState(() => Math.max(FIRST, ...placed.map(({ end }) => end + 1)));
  const left = lines.length - limit;
  const { table, current, picked, handlers, focusLine } = usePicking(
    lines,
    limit,
    comments?.onPick,
  );
  const marked = new Set([...picked, ...placed.flatMap(({ rows }) => rows)]);
  return (
    <>
      <table
        ref={table}
        className="w-full table-fixed border-collapse font-mono text-small leading-[1.55] select-text"
        {...(comments && handlers)}
      >
        <colgroup>
          <col className="w-11" />
          <col className="w-11" />
          <col className="w-5" />
          <col />
        </colgroup>
        <tbody>
          {lines.slice(0, limit).map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a diff never change
            <Fragment key={index}>
              <Row
                line={line}
                index={index}
                marks={marks.get(index)}
                spans={spans.get(index)}
                isMarked={marked.has(index)}
                stop={comments ? (index === current ? "here" : "beside") : null}
              />
              {placed.map(
                ({ comment, end }) =>
                  end === index && (
                    <tr key={comment.id}>
                      <td colSpan={4} className="px-3 py-2 font-sans">
                        {comments?.draw(comment.id, () => focusLine(index))}
                      </td>
                    </tr>
                  ),
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {left > 0 && (
        <div className="p-3">
          <Pill onClick={() => startTransition(() => setLimit(limit + MORE))}>
            Show more, {left.toLocaleString("en")} lines are left
          </Pill>
        </div>
      )}
    </>
  );
});

/** The mouse and the keys that choose lines. */
function usePicking(
  lines: readonly DiffLine[],
  limit: number,
  onPick: ((picked: Picked) => void) | undefined,
) {
  const table = useRef<HTMLTableElement>(null);
  /** The line that the keyboard is on. All of them are one stop of `Tab`. */
  const [current, setCurrent] = useState(() => lines.findIndex(isLine));
  /** The rows that the user is choosing. */
  const [choice, setChoice] = useState<{ from: number; to: number; isDragged: boolean } | null>(
    null,
  );
  const isDragged = choice?.isDragged ?? false;
  const picked: number[] = [];
  if (choice) {
    const chosen = pick(lines, choice.from, choice.to);
    if (chosen) picked.push(...(rowsOf(lines, chosen) ?? []));
  }

  const focusLine = (index: number) => {
    setCurrent(index);
    table.current?.querySelector<HTMLElement>(`[data-line="${index}"] button`)?.focus();
  };
  const finish = (from: number, to: number) => {
    const chosen = pick(lines, from, to);
    setCurrent(to);
    setChoice(null);
    if (chosen) onPick?.(chosen);
  };

  const finishDrag = useRef(() => {});
  finishDrag.current = () => choice && finish(choice.from, choice.to);
  useEffect(() => {
    if (!isDragged) return;
    // Wherever the button of the mouse goes up.
    const onMouseUp = () => finishDrag.current();
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [isDragged]);

  const handlers = {
    onMouseDown: (event: MouseEvent) => {
      const row = rowAt(event.target);
      if (event.button !== 0 || !row?.isNumber) return;
      // Without this, the drag would also select the text.
      event.preventDefault();
      setChoice({ from: event.shiftKey ? current : row.index, to: row.index, isDragged: true });
    },
    onMouseOver: ({ target }: MouseEvent) => {
      const row = isDragged && rowAt(target);
      if (choice && row && row.index !== choice.to) setChoice({ ...choice, to: row.index });
    },
    onClick: ({ target, detail }: MouseEvent) => {
      const row = rowAt(target);
      // The mouse was already heard. This is a key, or a screen reader.
      if (detail === 0 && row?.isNumber) finish(choice?.from ?? row.index, row.index);
    },
    onKeyDown: (event: KeyboardEvent) => {
      const row = rowAt(event.target);
      if (!row?.isNumber) return;
      const next = nextLine(lines.slice(0, limit), row.index, event.key);
      if (next === null) {
        if (event.key === "Escape" && choice) {
          event.preventDefault();
          event.stopPropagation();
          setChoice(null);
        }
        return;
      }
      event.preventDefault();
      setChoice(
        event.shiftKey ? { from: choice?.from ?? row.index, to: next, isDragged: false } : null,
      );
      focusLine(next);
    },
  };
  return { table, current, picked, handlers, focusLine };
}

/** The line of the diff that has an element, and whether the element is one of its numbers. */
function rowAt(target: EventTarget): { index: number; isNumber: boolean } | null {
  const cell = target instanceof Element ? target.closest("td") : null;
  const line = cell?.parentElement?.dataset.line;
  return cell && line ? { index: Number(line), isNumber: cell.cellIndex < 2 } : null;
}

/** Where a key leads from a line. */
function nextLine(lines: readonly DiffLine[], index: number, key: string): number | null {
  const [start, step] =
    { ArrowUp: [index - 1, -1], ArrowDown: [index + 1, 1], Home: [0, 1], End: [lines.length, -1] }[
      key
    ] ?? [];
  if (start === undefined || step === undefined) return null;
  for (let next = start; next >= 0 && next <= lines.length; next += step) {
    if (isLine(lines[next])) return next;
  }
  return index;
}

const Row = memo(function Row({
  line,
  index,
  marks,
  spans,
  isMarked,
  stop,
}: {
  line: DiffLine;
  index: number;
  marks: readonly Range[] | undefined;
  spans: readonly Span[] | undefined;
  /** Whether it is one of the lines of a comment. */
  isMarked: boolean;
  /** Whether `Tab` stops here. Null in a diff without comments. */
  stop: "here" | "beside" | null;
}) {
  if (line.kind === "hunk") {
    return (
      <tr className="text-ink-3">
        <td colSpan={4} className="bg-fill-hover px-3 py-0.5">
          {line.text}
        </td>
      </tr>
    );
  }
  const { row, sign, mark, colours } = LOOKS[line.kind];
  const groups = spans || marks ? cut(line.text, spans, marks) : null;
  const isRemoved = line.kind === "removed";
  const number = line.new ?? line.old;
  const button = stop && number !== null && (
    <button
      type="button"
      tabIndex={stop === "here" ? 0 : -1}
      aria-label={`Comment on ${isRemoved ? "old " : ""}${nameOfLines({ first: number, last: number })}`}
      title="Comment on this line. Drag to choose more."
      className="w-full rounded-[3px] text-right hover:text-ink"
    >
      {number}
    </button>
  );
  const beside = classes(
    "text-ink-3 select-none",
    stop && number !== null && "cursor-pointer hover:bg-focus/25",
    isMarked && "bg-focus/25",
  );
  return (
    <tr data-line={index} className={classes("align-top", row)}>
      <td className={classes("pr-2 text-right", beside)}>{(isRemoved && button) || line.old}</td>
      <td className={classes("pr-2 text-right", beside)}>{(!isRemoved && button) || line.new}</td>
      <td className="text-center select-none">
        {sign}
        {line.kind === "added" && <span className="sr-only">added</span>}
        {line.kind === "removed" && <span className="sr-only">removed</span>}
      </td>
      <td className="pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {groups === null && revealHidden(line.text)}
        {groups?.map(({ isMarked, pieces }, index) => {
          const drawn = pieces.map((piece, place) => draw(piece, colours, place));
          return isMarked ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a line have no state
            <mark key={index} className={classes("rounded-[3px] text-inherit", mark)}>
              {drawn}
            </mark>
          ) : (
            drawn
          );
        })}
      </td>
    </tr>
  );
});

/** Not a component: a long diff has tens of thousands of them. */
function draw({ text, style }: Piece, colours: Look["colours"], key: number): ReactNode {
  const look = classes(style?.colour && colours[style.colour], style?.font && FONTS[style.font]);
  if (!look) return revealHidden(text);
  return (
    <span key={key} className={look}>
      {revealHidden(text)}
    </span>
  );
}
