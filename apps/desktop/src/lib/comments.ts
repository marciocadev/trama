import { z } from "zod";

/** Lines from 1, with both ends. */
export type Lines = { first: number; last: number };

/** What the user wrote about some lines and did not send yet. */
export const LineComment = z.object({
  id: z.string(),
  /** The prompt whose conversation it goes on with. Null in a project without prompts. */
  promptId: z.string().nullable(),
  file: z.string(),
  /** The change that the user was reading, or null in the Code tab. */
  changeId: z.string().nullable(),
  /** Whether the lines are of the file before that change. */
  isOld: z.boolean(),
  /** Where the lines were when the user wrote it. */
  first: z.number().int().positive(),
  last: z.number().int().positive(),
  code: z.string(),
  /** Whether `code` is only the beginning of the lines, because they are too long. */
  isCut: z.boolean(),
  text: z.string(),
});
export type LineComment = z.infer<typeof LineComment>;

/** All the comments are saved together with the settings, which have little room. */
const MAX_CODE = 8_000;

export function codeOf(lines: readonly string[]): Pick<LineComment, "code" | "isCut"> {
  // The line ends of Windows are not part of what the user reads.
  const code = lines.map((line) => line.replace(/\r$/, "")).join("\n");
  return { code: code.slice(0, MAX_CODE), isCut: code.length > MAX_CODE };
}

/**
 * Where the lines of a comment are in the file now: in the same place, or in the only other one
 * that has them. Null when they are gone, and when nothing tells which ones they are.
 */
export function locate(fileLines: readonly string[] | null, comment: LineComment): Lines | null {
  if (!fileLines) return null;
  const { first, last, isCut } = comment;
  const own = comment.code.split("\n");
  const isAt = (start: number) =>
    own.every((line, index) => {
      const other = fileLines[start - 1 + index];
      return isCut && index === own.length - 1 ? other?.startsWith(line) : other === line;
    });
  if (isAt(first)) return { first, last };
  const [start, another] = fileLines.flatMap((_, index) => (isAt(index + 1) ? [index + 1] : []));
  if (start === undefined || another !== undefined) return null;
  return { first: start, last: start + last - first };
}

/** `place` is null when the file does not have the lines any more. */
export type Placed = { comment: LineComment; place: Lines | null };

/** "line 5", or "lines 5-7". */
export const nameOfLines = ({ first, last }: Lines): string =>
  first === last ? `line ${first}` : `lines ${first}-${last}`;

/**
 * The text that Claude gets: what the user wrote in the reply box, and then each comment with its
 * lines. The words of the user go first, because the beginning of a prompt is its title.
 */
export function messageOf(
  text: string,
  placed: readonly Placed[],
  promptNumber: number | null,
): string {
  const comments = placed.map(({ comment, place }, index) => {
    const number = placed.length > 1 ? `${index + 1}. ` : "";
    return `${number}${comment.text.trim()}\n\n${describePlace(comment, place, promptNumber)}\n${fence(comment.code)}`;
  });
  return [text.trim(), ...comments].filter(Boolean).join("\n\n");
}

function describePlace(comment: LineComment, place: Lines | null, promptNumber: number | null) {
  const { file, isOld, isCut } = comment;
  const lines = nameOfLines(place ?? comment);
  const when = isOld
    ? ` of an older version, before a change of P${promptNumber}`
    : place
      ? ""
      : " when I wrote this, and the file changed since then";
  return `${file}, ${lines}${when}${isCut ? " (only the beginning is here)" : ""}:`;
}

/** Longer than any fence inside the code, so that nothing in it can end the block. */
function fence(code: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map(({ length }) => length));
  const marks = "`".repeat(longest + 1);
  return `${marks}\n${code}\n${marks}`;
}
