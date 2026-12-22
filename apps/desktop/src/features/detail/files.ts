import type { ChangeView } from "@trama/core/protocol";

export type LineCount = { added: number; removed: number };

/** Every change that one node made to one file, in order. */
export type FileChanges = {
  file: string;
  changes: ChangeView[];
  operation: ChangeView["operation"];
  lines: LineCount | null;
  outOfScope: boolean;
  reviewed: boolean;
};

export function groupByFile(changes: readonly ChangeView[]): FileChanges[] {
  const files = new Map<string, ChangeView[]>();
  for (const change of changes) files.set(change.file, [...(files.get(change.file) ?? []), change]);
  return [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, group]) => ({
      file,
      changes: group,
      operation: operationOf(group),
      lines: countLines(group),
      outOfScope: group.some((change) => change.outOfScope),
      reviewed: group.every((change) => change.reviewed),
    }));
}

/** Null when Trama has the text of none of the files. */
export function countLines(changes: readonly ChangeView[]): LineCount | null {
  if (changes.every(({ added, removed }) => added === null && removed === null)) return null;
  return {
    added: changes.reduce((sum, { added }) => sum + (added ?? 0), 0),
    removed: changes.reduce((sum, { removed }) => sum + (removed ?? 0), 0),
  };
}

/** What happened to the file from the first change to the last. */
function operationOf(changes: readonly ChangeView[]): ChangeView["operation"] {
  if (changes.at(-1)?.operation === "deleted") return "deleted";
  return changes[0]?.operation === "created" ? "created" : "modified";
}
