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
  /** Whether nothing of what the node did to the file is left. */
  undone: boolean;
};

export function groupByFile(changes: readonly ChangeView[]): FileChanges[] {
  const files = new Map<string, ChangeView[]>();
  for (const change of changes) files.set(change.file, [...(files.get(change.file) ?? []), change]);
  return [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, group]) => {
      const undone = isUndone(group);
      // The diff of what was undone stays, so the row still says what it was.
      const shown = undone ? group : group.filter((change) => !change.undone);
      return {
        file,
        changes: group,
        operation: operationOf(shown),
        lines: countLines(shown),
        outOfScope: shown.some((change) => change.outOfScope),
        reviewed: shown.every((change) => change.reviewed),
        undone,
      };
    });
}

export const isUndone = (changes: readonly ChangeView[]) =>
  changes.length > 0 && changes.every(({ undone }) => undone);

/**
 * What an undo is asked for. The files without stored text go along, so that the question can say
 * that they stay, but there is nothing to ask when they are all that is left.
 */
export function undoable(changes: readonly ChangeView[]): ChangeView[] {
  const left = changes.filter(({ undone }) => !undone);
  return left.some(({ skippedReason }) => skippedReason === null) ? left : [];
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
