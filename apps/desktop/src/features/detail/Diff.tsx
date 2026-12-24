import { memo, type ReactNode, startTransition, useMemo, useState } from "react";
import { Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import type { CodeColour } from "../code/colours.ts";
import { type DiffLine, parseDiff, revealHidden } from "./diff.ts";
import { cut, type Piece, type Source, type Span, useLooks } from "./looks.ts";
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

/**
 * A unified diff. A long one is drawn in parts, and says how much is left. Without `source` only
 * the words that changed stand out: a part of a file does not tell what is code in it.
 */
export function Diff({ patch, source }: { patch: string; source?: Source }) {
  const lines = useMemo(() => parseDiff(patch), [patch]);
  const { marks, spans } = useLooks(lines, source);
  const [limit, setLimit] = useState(FIRST);
  const left = lines.length - limit;
  return (
    <>
      <table className="w-full table-fixed border-collapse font-mono text-small leading-[1.55] select-text">
        <colgroup>
          <col className="w-11" />
          <col className="w-11" />
          <col className="w-5" />
          <col />
        </colgroup>
        <tbody>
          {lines.slice(0, limit).map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a diff never change
            <Row key={index} line={line} marks={marks.get(index)} spans={spans.get(index)} />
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
}

const Row = memo(function Row({
  line,
  marks,
  spans,
}: {
  line: DiffLine;
  marks: readonly Range[] | undefined;
  spans: readonly Span[] | undefined;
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
  return (
    <tr className={classes("align-top", row)}>
      <td className="pr-2 text-right text-ink-3 select-none">{line.old}</td>
      <td className="pr-2 text-right text-ink-3 select-none">{line.new}</td>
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
