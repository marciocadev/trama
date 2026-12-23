export type DiffLine =
  | { kind: "hunk"; text: string }
  | {
      kind: "added" | "removed" | "same" | "note";
      old: number | null;
      new: number | null;
      text: string;
    };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Reads a unified diff. The lines before the first hunk only repeat the name of the file. */
export function parseDiff(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let [oldLine, newLine] = [0, 0];
  let started = false;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      started = true;
      [oldLine, newLine] = [Number(hunk[1]), Number(hunk[2])];
      lines.push({ kind: "hunk", text: hunk[0] });
      continue;
    }
    if (!started) continue;
    const text = line.slice(1);
    if (line.startsWith("+")) lines.push({ kind: "added", old: null, new: newLine++, text });
    else if (line.startsWith("-")) lines.push({ kind: "removed", old: oldLine++, new: null, text });
    else if (line.startsWith("\\"))
      lines.push({ kind: "note", old: null, new: null, text: text.trim() });
    else lines.push({ kind: "same", old: oldLine++, new: newLine++, text });
  }
  // The line ends of Windows only matter when they are not the same everywhere.
  const texts = lines.filter(({ kind }) => kind !== "hunk" && kind !== "note");
  if (!texts.every(({ text }) => text.endsWith("\r"))) return lines;
  return lines.map((line) => ({ ...line, text: line.text.replace(/\r$/, "") }));
}

/** Where to look in the file as it is after the change. */
export function firstChangedLine(patch: string): number {
  let next = 1;
  for (const line of parseDiff(patch)) {
    if (line.kind === "hunk") next = Number(HUNK.exec(line.text)?.[2]);
    else if (line.kind === "same") next++;
    else if (line.kind !== "note") break;
  }
  // An empty file starts at 0 in a diff.
  return Math.max(next, 1);
}

/** Control and invisible characters, and the ones that change the direction of the text. */
const HIDDEN = /(?!\t|\n|\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * Shows the characters that would hide or reorder a part of the text. What the user allows or
 * reviews must be what is there.
 */
export function revealHidden(text: string): string {
  return text.replace(HIDDEN, (character) => {
    if (character === "\r") return "␍";
    return `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;
  });
}
