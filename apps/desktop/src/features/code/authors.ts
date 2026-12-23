import type { FileReason, FileText } from "@trama/core/protocol";

/** The colour of a mark: the one of the kind of step, or none for what is not from a step. */
type Tone = "asked" | "inferred" | "constraint" | "none";

/** What is written beside a block of lines. */
export type LineMark = {
  first: number;
  last: number;
  label: string;
  /** The whole name, for the mouse. */
  title: string;
  tone: Tone;
  /** Whether it is from the same as the line that the user chose. */
  chosen: boolean;
};

/** What a line is from. `null` is nobody that Trama knows, and undefined when it cannot tell. */
export type Origin = FileReason | null | undefined;

export function originOf({ blocks, reasons }: FileText, line: number | null): Origin {
  const block = blocks.find(({ first, last }) => line !== null && first <= line && line <= last);
  if (!block) return undefined;
  return block.reason === null ? null : reasons[block.reason];
}

/** "S5 of P12", or only the prompt when no step accounts for it. */
export const nameOfReason = ({ promptNumber, step }: FileReason): string =>
  step ? `S${step.ordinal} of P${promptNumber}` : `P${promptNumber}`;

/** The steps of the selected prompt have their own names. The ones of others, the prompt's. */
export function lineMarks(
  content: FileText,
  chosen: Origin,
  selectedPrompt: string | null,
): LineMark[] {
  return content.blocks.flatMap(({ first, last, reason: index }) => {
    const reason = index === null ? null : content.reasons[index];
    if (reason === undefined) return [];
    const step = reason?.promptId === selectedPrompt ? reason?.step : null;
    return {
      first,
      last,
      label: reason ? (step ? `S${step.ordinal}` : `P${reason.promptNumber}`) : "You",
      title: reason ? nameOfReason(reason) : "Not from a recorded prompt",
      tone: reason?.step?.kind ?? "none",
      chosen: chosen === reason,
    };
  });
}

/** Where the next block of the same origin begins after a line, or the first one again. */
export function nextBlock({ blocks, reasons }: FileText, origin: Origin, line: number): number {
  const own = blocks.filter(
    ({ reason }) => (reason === null ? null : reasons[reason]) === origin && origin !== undefined,
  );
  return (own.find(({ first }) => first > line) ?? own[0])?.first ?? line;
}

/** How many lines of the file no recorded prompt wrote, although they came after the first one. */
export const linesOfNobody = ({ blocks }: FileText): number =>
  blocks.reduce(
    (sum, { first, last, reason }) => sum + (reason === null ? last - first + 1 : 0),
    0,
  );
