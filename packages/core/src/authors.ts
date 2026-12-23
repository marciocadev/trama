/** Tells who wrote each line of a file, from the text before and after each change of it. */
import { diffArrays } from "diff";

/** Comparing two large texts with nothing in common can take minutes. */
const LIMIT_MS = 1_000;

/**
 * One change, and its author: null when it is nobody that Trama knows. A text is null when it was
 * not kept, and empty when there was no file.
 */
export type Version = { by: string | null; before: string | null; after: string | null };

/** Lines in a row by the same author, from 1. */
export type Block = { first: number; last: number; by: string | null };

/** Of a line: undefined when Trama cannot tell. */
type Author = string | null | undefined;

/**
 * The blocks of `text` whose author is known. The other lines were there before the first change,
 * or came while a text was not kept: no author is better than a wrong one. `settled` is false while
 * a change may be on the disk and not in `versions` yet. Null when it would take too long.
 */
export function authorsOf(
  versions: Iterable<Version>,
  text: string,
  { settled, limit = LIMIT_MS }: { settled: boolean; limit?: number },
): Block[] | null {
  const deadline = performance.now() + limit;
  let known: { lines: string[]; authors: Author[] } | null = null;
  // Whether nothing is missing since the last text, so that what is new was not recorded.
  let isWhole = true;
  for (const { by, before, after } of versions) {
    if (before !== null) {
      known = follow(known, before, isWhole ? null : undefined, deadline);
      if (!known) return null;
    }
    if (after !== null) {
      known = follow(known, after, before === null ? undefined : by, deadline);
      if (!known) return null;
    }
    isWhole = after !== null;
  }
  if (!known) return [];
  const now = follow(known, text, isWhole && settled ? null : undefined, deadline);
  return now && toBlocks(now.authors);
}

/** The lines that stay keep their author, and the new ones are by `author`. Null when it is late. */
function follow(
  known: { lines: string[]; authors: Author[] } | null,
  text: string,
  author: Author,
  deadline: number,
): { lines: string[]; authors: Author[] } | null {
  const lines = linesOf(text);
  if (!known) return { lines, authors: lines.map(() => undefined) };
  const timeout = deadline - performance.now();
  const parts = timeout > 0 ? diffArrays(known.lines, lines, { timeout }) : undefined;
  if (!parts) return null;
  let at = 0;
  const authors = parts.flatMap(({ added, removed, count }) => {
    if (added) return Array.from({ length: count }, () => author);
    at += count;
    return removed ? [] : known.authors.slice(at - count, at);
  });
  return { lines, authors };
}

/** As an editor counts them, without the empty one after the end of the last line. */
function linesOf(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function toBlocks(authors: readonly Author[]): Block[] {
  const blocks: Block[] = [];
  for (const [index, by] of authors.entries()) {
    if (by === undefined) continue;
    const last = blocks.at(-1);
    if (last?.last === index && last.by === by) last.last += 1;
    else blocks.push({ first: index + 1, last: index + 1, by });
  }
  return blocks;
}
