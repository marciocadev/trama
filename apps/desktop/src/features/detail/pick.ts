import type { Lines } from "../../lib/comments.ts";
import type { DiffLine } from "./diff.ts";

/** Lines of one side of a diff that are together in its file. */
export type Picked = Lines & { isOld: boolean; lines: string[] };

/** The number of a line in the old file or in the new one, if it is there. */
function numberOn(line: DiffLine | undefined, isOld: boolean): number | null {
  if (!line || line.kind === "hunk") return null;
  return isOld ? line.old : line.new;
}

/** Whether a row has a line of a file, and is not something that the diff says. */
export const isLine = (line: DiffLine | undefined): boolean =>
  numberOn(line, true) !== null || numberOn(line, false) !== null;

/** What the user means with two rows of the diff and the ones between them. */
export function pick(lines: readonly DiffLine[], anchor: number, end: number): Picked | null {
  // The numbers jump between two parts of a diff.
  const step = end < anchor ? -1 : 1;
  let limit = anchor;
  while (limit !== end && lines[limit + step]?.kind !== "hunk") limit += step;
  const rows = lines.slice(Math.min(anchor, limit), Math.max(anchor, limit) + 1);

  // A row that was taken out is only in the old file. With rows from both, the new one counts.
  const ends = [lines[anchor], lines[limit]].map((line) => line?.kind);
  const isOld = ends.includes("removed") && !ends.includes("added");
  const own = rows.filter((line) => numberOn(line, isOld) !== null);
  const [first, last] = [numberOn(own[0], isOld), numberOn(own.at(-1), isOld)];
  if (first === null || last === null) return null;
  return { isOld, first, last, lines: own.map(({ text }) => text) };
}

/** The rows with these lines, or null when the diff does not show all of them. */
export function rowsOf(
  lines: readonly DiffLine[],
  { isOld, first, last }: Lines & { isOld: boolean },
): number[] | null {
  const rows = lines.flatMap((line, index) => {
    const number = numberOn(line, isOld);
    return number !== null && number >= first && number <= last ? [index] : [];
  });
  return rows.length === last - first + 1 ? rows : null;
}
