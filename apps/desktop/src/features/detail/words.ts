/** Finds the words that are different in the lines that a change rewrote. */
import { diffArrays } from "diff";
import type { DiffLine } from "./diff.ts";

/** A part of a line, from the first character to the one after the last. */
export type Range = readonly [from: number, to: number];

/** A line much longer than any that someone writes has no colours and no words apart. */
export const LONGEST = 2_000;
/** How much of two lines has to be the same, for one to be the new version of the other. */
const ALIKE = 0.5;
/** Above this many pairs of lines, only the ones in the same place are compared. */
const PAIRS = 400;

const WORD = /[\p{L}\p{M}\p{N}_$]+|\s+|[^\p{L}\p{M}\p{N}_$\s]/gu;
const wordsOf = (text: string): string[] => text.match(WORD) ?? [];
const isSpace = (word: string): boolean => /^\s*$/.test(word);

/**
 * The parts of each line that are different from the line that it replaced, or that replaced it, by
 * the place of the line in `lines`. A line that is all new has none. Stops often, for whoever has
 * something else to do.
 */
export function* changedWords(lines: readonly DiffLine[]): Generator<[number, Range[]]> {
  let at = 0;
  while (at < lines.length) {
    const removed = run(lines, "removed", at);
    const added = run(lines, "added", removed.to);
    at = Math.max(added.to, at + 1);
    if (removed.places.length === 0 || added.places.length === 0) continue;
    const read = (index: number) => lineAt(index, lines[index]?.text ?? "");
    for (const [before, after] of pairsOf(removed.places.map(read), added.places.map(read))) {
      const [old, now] = compare(before.words, after.words);
      yield [before.index, old];
      yield [after.index, now];
    }
  }
}

type Line = { index: number; words: string[]; counts: Map<string, number>; size: number };

/** Where the lines of one kind are, from `from` on and without anything between them. */
function run(lines: readonly DiffLine[], kind: "added" | "removed", from: number) {
  const places: number[] = [];
  let to = from;
  for (; to < lines.length; to++) {
    const line = lines[to];
    // It says that the file has no line end there, between what was removed and what was added.
    if (line?.kind === "note") continue;
    if (line?.kind !== kind) break;
    places.push(to);
  }
  return { places, to };
}

function lineAt(index: number, text: string): Line {
  const words = text.length > LONGEST ? [] : wordsOf(text);
  const counts = new Map<string, number>();
  let size = 0;
  for (const word of words) {
    if (isSpace(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
    size += word.length;
  }
  return { index, words, counts, size };
}

/** From 0 to 1, how much the two lines have in common, wherever it is in them. */
function likeness(a: Line, b: Line): number {
  if (a.size + b.size === 0) return 0;
  let same = 0;
  for (const [word, count] of a.counts)
    same += word.length * Math.min(count, b.counts.get(word) ?? 0);
  return (2 * same) / (a.size + b.size);
}

/** Which line became which, always in the same order, with as much in common as possible. */
function pairsOf(removed: readonly Line[], added: readonly Line[]): [Line, Line][] {
  if (removed.length * added.length > PAIRS) {
    if (removed.length !== added.length) return [];
    return removed.flatMap((before, index): [Line, Line][] => {
      const after = added[index];
      return after && likeness(before, after) >= ALIKE ? [[before, after]] : [];
    });
  }
  // `best[i][j]` is for the lines from `i` and from `j` on.
  const best = Array.from({ length: removed.length + 1 }, () =>
    new Array<number>(added.length + 1).fill(0),
  );
  const alike = removed.map((before) => added.map((after) => likeness(before, after)));
  const bestOf = (i: number, j: number) => best[i]?.[j] ?? 0;
  const together = (i: number, j: number) => {
    const value = alike[i]?.[j] ?? 0;
    return value >= ALIKE ? value + bestOf(i + 1, j + 1) : 0;
  };
  for (let i = removed.length - 1; i >= 0; i--) {
    for (let j = added.length - 1; j >= 0; j--) {
      const row = best[i];
      if (row) row[j] = Math.max(together(i, j), bestOf(i + 1, j), bestOf(i, j + 1));
    }
  }
  const pairs: [Line, Line][] = [];
  for (let i = 0, j = 0; bestOf(i, j) > 0; ) {
    const [before, after] = [removed[i], added[j]];
    if (before && after && together(i, j) === bestOf(i, j)) {
      pairs.push([before, after]);
      i++;
      j++;
    } else if (bestOf(i + 1, j) === bestOf(i, j)) i++;
    else j++;
  }
  return pairs;
}

/** What only the old line has, and what only the new one has. */
function compare(before: string[], after: string[]): [Range[], Range[]] {
  const [old, now]: [Range[], Range[]] = [[], []];
  let [atOld, atNow] = [0, 0];
  for (const { value, added, removed } of diffArrays(before, after)) {
    const length = value.join("").length;
    if (removed) old.push([atOld, atOld + length]);
    if (added) now.push([atNow, atNow + length]);
    if (!added) atOld += length;
    if (!removed) atNow += length;
  }
  return [joined(old, before.join("")), joined(now, after.join(""))];
}

/** Words in a row that changed are one change, with the spaces between them. */
function joined(ranges: readonly Range[], text: string): Range[] {
  const all: Range[] = [];
  for (const [from, to] of ranges) {
    const last = all.at(-1);
    if (last && isSpace(text.slice(last[1], from))) all[all.length - 1] = [last[0], to];
    else all.push([from, to]);
  }
  return all;
}
