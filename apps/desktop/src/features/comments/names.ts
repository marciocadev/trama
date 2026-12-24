import type { LineComment, Lines } from "../../lib/comments.ts";
import { nameOfLines } from "../../lib/comments.ts";
import { nameOf } from "../code/tree.ts";

/** "line 5 of tokens.ts". */
export function placeOf({ file, isOld, ...comment }: LineComment, place?: Lines | null): string {
  return `${isOld ? "old " : ""}${nameOfLines(place ?? comment)} of ${nameOf(file)}`;
}

export const countComments = (count: number): string =>
  count === 1 ? "1 comment" : `${count} comments`;
