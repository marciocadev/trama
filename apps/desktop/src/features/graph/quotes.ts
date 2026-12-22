import type { StepView } from "@trama/core/protocol";

/** `lane` is the line under the text where the quote is drawn, from 0. */
type Quoted = { step: StepView; lane: number };
export type Segment = { start: number; text: string; quotes: Quoted[]; begins: StepView[] };

/**
 * Cuts the prompt where a quote begins or ends. Quotes that overlap get different lanes, and each
 * one keeps its lane from beginning to end, so that both can be followed.
 */
export function segmentPrompt(text: string, steps: readonly StepView[]): Segment[] {
  const quotes = steps
    .flatMap((step) => (step.quote ? [{ step, ...step.quote }] : []))
    .filter(({ start, end }) => start >= 0 && start < end && end <= text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const lanes: number[] = [];
  const placed = quotes.map((quote) => {
    const free = lanes.findIndex((end) => end <= quote.start);
    const lane = free === -1 ? lanes.length : free;
    lanes[lane] = quote.end;
    return { ...quote, lane };
  });

  const cuts = new Set([0, text.length, ...quotes.flatMap(({ start, end }) => [start, end])]);
  const points = [...cuts].sort((a, b) => a - b);
  return points.slice(0, -1).map((start, index) => ({
    start,
    text: text.slice(start, points[index + 1]),
    quotes: placed
      .filter((quote) => quote.start <= start && start < quote.end)
      .map(({ step, lane }) => ({ step, lane })),
    begins: placed.filter((quote) => quote.start === start).map(({ step }) => step),
  }));
}
