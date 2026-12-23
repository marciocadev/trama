/** Lines of the old text, from 1, and what takes their place. Null when nothing changed. */
export type Edit = {
  from: { line: number; column: number };
  to: { line: number; column: number };
  text: string;
};

/**
 * The smallest block of lines that turns one text into the other. Replacing only that keeps the
 * place of whoever reads the rest.
 */
export function editBetween(before: readonly string[], after: readonly string[]): Edit | null {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  if (start === before.length && start === after.length) return null;
  let end = 0;
  while (end < shortest - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;

  const inserted = after.slice(start, after.length - end);
  const lastLine = before.length - end;
  if (end > 0) {
    // Whole lines, up to the start of the first one that stays below.
    return {
      from: { line: start + 1, column: 1 },
      to: { line: lastLine + 1, column: 1 },
      text: inserted.map((line) => `${line}\n`).join(""),
    };
  }
  const to = { line: lastLine, column: (before[lastLine - 1]?.length ?? 0) + 1 };
  if (start === 0) return { from: { line: 1, column: 1 }, to, text: inserted.join("\n") };
  return {
    from: { line: start, column: (before[start - 1]?.length ?? 0) + 1 },
    to,
    text: inserted.map((line) => `\n${line}`).join(""),
  };
}

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);
