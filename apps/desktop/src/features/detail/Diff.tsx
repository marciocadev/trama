import { useMemo, useState } from "react";
import { Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { type DiffLine, parseDiff, revealHidden } from "./diff.ts";

const FIRST = 1_000;
const MORE = 4_000;

const LOOKS: Record<Exclude<DiffLine["kind"], "hunk">, { row: string; sign: string }> = {
  added: { row: "bg-done/12", sign: "+" },
  removed: { row: "bg-alert/12", sign: "−" },
  same: { row: "text-ink-2", sign: "" },
  note: { row: "text-ink-3", sign: "" },
};

/** A unified diff. A long one is drawn in parts, and says how much is left. */
export function Diff({ patch }: { patch: string }) {
  const lines = useMemo(() => parseDiff(patch), [patch]);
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
            <Row key={index} line={line} />
          ))}
        </tbody>
      </table>
      {left > 0 && (
        <div className="p-3">
          <Pill onClick={() => setLimit(limit + MORE)}>
            Show more, {left.toLocaleString("en")} lines are left
          </Pill>
        </div>
      )}
    </>
  );
}

function Row({ line }: { line: DiffLine }) {
  if (line.kind === "hunk") {
    return (
      <tr className="text-ink-3">
        <td colSpan={4} className="bg-fill-hover px-3 py-0.5">
          {line.text}
        </td>
      </tr>
    );
  }
  const { row, sign } = LOOKS[line.kind];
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
        {revealHidden(line.text)}
      </td>
    </tr>
  );
}
