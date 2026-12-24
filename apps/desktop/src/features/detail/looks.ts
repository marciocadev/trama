/** How each line of a diff looks: the colours of its language, and the words that changed. */
import type { ChangeContent } from "@trama/core/protocol";
import { startTransition, useEffect, useState } from "react";
import { type CodeStyle, styleOf } from "../code/colours.ts";
import type { DiffLine } from "./diff.ts";
import { changedWords, LONGEST, type Range } from "./words.ts";

/** The file of a diff, whole, because a part of it does not say what it is in the middle of. */
export type Source = { file: string } & Pick<ChangeContent, "before" | "after">;

/** Where a style starts in a line. It goes on until the next one. */
export type Span = { readonly offset: number; readonly style: CodeStyle | null };

/** By the place of the line in the diff. A line that is not there looks plain. */
type Looks = {
  marks: ReadonlyMap<number, readonly Range[]>;
  spans: ReadonlyMap<number, readonly Span[]>;
};
const PLAIN: Looks = { marks: new Map(), spans: new Map() };

/** The lines after these have no colours. */
const COLOURED = 20_000;
/** How long the page may wait for the words at a time. */
const SLICE_MS = 8;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The diff appears at once and plain. The words come first, and the colours when they are ready. */
export function useLooks(lines: readonly DiffLine[], source: Source | undefined): Looks {
  const [found, setFound] = useState({ lines, looks: PLAIN });
  const { file, before = null, after = null } = source ?? {};
  useEffect(() => {
    let current = true;
    const isWanted = () => current;
    const add = (looks: Partial<Looks>) => {
      if (!current) return;
      // Drawing a thousand lines again takes a while, and the page goes on in the middle of it.
      startTransition(() =>
        setFound((last) => ({
          lines,
          looks: { ...(last.lines === lines ? last.looks : PLAIN), ...looks },
        })),
      );
    };
    void marksOf(lines, isWanted).then((marks) => add({ marks }));
    if (file !== undefined) {
      // The diff can be read without them.
      spansOf(lines, { file, before, after }, isWanted).then(
        (spans) => add({ spans }),
        (reason: unknown) => console.error("The diff has no colours.", reason),
      );
    }
    return () => {
      current = false;
    };
  }, [lines, file, before, after]);
  return found.lines === lines ? found.looks : PLAIN;
}

async function marksOf(lines: readonly DiffLine[], isWanted: () => boolean) {
  const marks = new Map<number, readonly Range[]>();
  // The text goes to the screen first.
  await pause();
  let until = performance.now() + SLICE_MS;
  for (const [index, ranges] of changedWords(lines)) {
    if (ranges.length > 0) marks.set(index, ranges);
    if (performance.now() < until) continue;
    await pause();
    if (!isWanted()) break;
    until = performance.now() + SLICE_MS;
  }
  return marks;
}

/** What was removed has the colours of the file before, and the rest has the ones of the file after. */
async function spansOf(
  lines: readonly DiffLine[],
  { file, before, after }: Source,
  isWanted: () => boolean,
): Promise<Map<number, readonly Span[]>> {
  const spans = new Map<number, readonly Span[]>();
  const sides = [
    { text: before, numberOf: (line: DiffLine) => (line.kind === "removed" ? line.old : null) },
    { text: after, numberOf: (line: DiffLine) => (line.kind === "hunk" ? null : line.new) },
  ];
  for (const { text, numberOf } of sides) {
    const shown = lines.flatMap((line, index) => {
      const number = numberOf(line);
      return number === null || number > COLOURED ? [] : [{ index, number, text: line.text }];
    });
    const last = shown.at(-1)?.number;
    if (text === null || last === undefined) continue;
    const { tokenize } = await import("../code/monaco.ts");
    const all = text.split("\n", last).map(withoutReturn);
    const tokens = await tokenize(file, all, isWanted);
    if (!tokens) return spans;
    for (const { index, number, text } of shown) {
      const found = tokens[number - 1];
      // Colours of another text would say something that is not there.
      if (!found || text.length > LONGEST || all[number - 1] !== withoutReturn(text)) continue;
      spans.set(
        index,
        found.map(({ offset, type }) => ({ offset, style: styleOf(type) })),
      );
    }
  }
  return spans;
}

const withoutReturn = (line: string): string => (line.endsWith("\r") ? line.slice(0, -1) : line);

/** A part of a line where nothing changes: neither the style, nor whether the words are new. */
export type Piece = { text: string; style: CodeStyle | null };
type Group = { isMarked: boolean; pieces: Piece[] };

/** Cuts a line where its looks change. Without looks it is one piece. */
export function cut(
  text: string,
  spans: readonly Span[] = [],
  marks: readonly Range[] = [],
): Group[] {
  const starts = spans.map(({ offset, style }) => ({ at: whole(text, offset), style }));
  const edges = marks.flat().map((place) => whole(text, place));
  const groups: Group[] = [];
  let style: CodeStyle | null = null;
  let [nextStart, nextEdge] = [0, 0];
  for (let at = 0; at < text.length; ) {
    for (let start = starts[nextStart]; start && start.at <= at; start = starts[++nextStart]) {
      style = start.style;
    }
    while ((edges[nextEdge] ?? Number.POSITIVE_INFINITY) <= at) nextEdge++;
    // A mark has two edges, so between them the number of the ones that passed is odd.
    const isMarked = nextEdge % 2 === 1;
    const to = Math.min(
      starts[nextStart]?.at ?? text.length,
      edges[nextEdge] ?? text.length,
      text.length,
    );
    const group = groups.at(-1);
    const last = group?.pieces.at(-1);
    const piece = { text: text.slice(at, to), style };
    if (group?.isMarked !== isMarked) groups.push({ isMarked, pieces: [piece] });
    else if (last?.style === style) last.text += piece.text;
    else group.pieces.push(piece);
    at = to;
  }
  return groups;
}

/** A cut in the middle of a character would show two that are not in the text, and hide what it is. */
function whole(text: string, place: number): number {
  const isPair = (text.codePointAt(place - 1) ?? 0) > 0xffff;
  return isPair ? place + 1 : place;
}
