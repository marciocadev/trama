import type { PromptGraph, StepView } from "@trama/core/protocol";
import { groupByFile } from "../detail/files.ts";
import { foldersOf } from "./tree.ts";

/** What a prompt did to a file: the steps that changed it, in order, and the lines they added. */
export type FileMark = {
  steps: { id: string; ordinal: number; kind: StepView["kind"] }[];
  added: number | null;
  /** The node of the graph that has the last change. Null when it was outside of the plan. */
  lastStepId: string | null;
  deleted: boolean;
};

/** The files that a prompt changed and that still have something of it. */
export function marksOf(prompt: PromptGraph | undefined): Map<string, FileMark> {
  const marks = new Map<string, FileMark>();
  if (!prompt) return marks;
  for (const { file, changes, lines, operation, undone } of groupByFile(prompt.changes)) {
    if (undone) continue;
    const left = changes.filter((change) => !change.undone);
    const ids = new Set(left.map(({ stepId }) => stepId));
    marks.set(file, {
      steps: prompt.steps
        .filter(({ id }) => ids.has(id))
        .map(({ id, ordinal, kind }) => ({ id, ordinal, kind })),
      added: lines?.added ?? null,
      lastStepId: left.at(-1)?.stepId ?? null,
      deleted: operation === "deleted",
    });
  }
  return marks;
}

/** The folders with something marked inside, however deep. */
export function markedFolders(marks: ReadonlyMap<string, FileMark>): Set<string> {
  return new Set([...marks.keys()].flatMap(foldersOf));
}
