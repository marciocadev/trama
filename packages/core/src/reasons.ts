/** Why a file is as it is: the steps that changed it, and the lines that are from each one. */
import { z } from "zod";
import { authorsOf, type Version } from "./authors.ts";
import { StoredText, UNDO_SESSION } from "./changes.ts";
import type { Db } from "./db.ts";
import { Operation, StepKind } from "./model.ts";
import type { FileReason, FileText } from "./protocol.ts";

const Row = z.object({
  operation: Operation,
  before: z.unknown(),
  after: z.unknown(),
  skipped_reason: z.string().nullable(),
  created_at: z.number(),
  prompt_id: z.string().nullable(),
  number: z.number().nullable(),
  prompt: z.string().nullable(),
  step_id: z.string().nullable(),
  ordinal: z.number().nullable(),
  title: z.string().nullable(),
  kind: StepKind.nullable(),
  reason: z.string().nullable(),
  quote_start: z.number().nullable(),
  quote_end: z.number().nullable(),
});
type Row = z.infer<typeof Row>;

/**
 * What changed a file and was not undone, newest first, and who wrote the lines of `text`, which is
 * the file as it is now: empty when it is gone, and null when nobody may read it. An undo leaves the text that was there before what it undid, so without
 * both of them the rest still fits together.
 */
export function readReasons(
  db: Db,
  file: string,
  text: string | null,
): Pick<FileText, "reasons" | "blocks"> {
  const rows = z.array(Row).parse(
    db
      .prepare(
        `SELECT operation, before, after, skipped_reason, changes.created_at, changes.prompt_id,
           number, text AS prompt, step_id, ordinal, title, kind, reason, quote_start, quote_end
         FROM changes
         JOIN change_contents ON change_id = changes.id
         LEFT JOIN prompts ON prompts.id = changes.prompt_id
         LEFT JOIN steps ON steps.id = step_id
         WHERE file = ? AND undone_at IS NULL AND changes.session_id <> ?
         ORDER BY changes.rowid`,
      )
      .all(file, UNDO_SESSION),
  );
  const settled =
    db.prepare(`SELECT 1 FROM prompts WHERE status IN (${WORKING})`).get() === undefined;
  const found = text === null ? null : authorsOf(versionsOf(rows), text, { settled });

  const reasons = new Map<string, FileReason>();
  for (const row of rows.toReversed()) {
    const key = authorOf(row);
    if (key === null || reasons.has(key)) continue;
    const isWhole = found && rows.every((other) => authorOf(other) !== key || hasTexts(other));
    const reason = toReason(row, isWhole ? 0 : null);
    if (reason) reasons.set(key, reason);
  }
  const position = new Map([...reasons.keys()].map((key, index) => [key, index]));
  const blocks = (found ?? []).map(({ first, last, by }) => {
    const reason = by === null ? undefined : reasons.get(by);
    if (reason && reason.lines !== null) reason.lines += last - first + 1;
    return { first, last, reason: by === null ? null : (position.get(by) ?? null) };
  });
  return { reasons: [...reasons.values()], blocks };
}

/** While one of these goes on, what is new in a file may be from a tool that is not over. */
const WORKING = "'reading', 'awaiting_approval', 'running'";

const authorOf = ({ step_id, prompt_id }: Row): string | null => step_id ?? prompt_id;

/** Reads each text only when its turn comes. */
function* versionsOf(rows: readonly Row[]): Generator<Version> {
  for (const row of rows) {
    // The history of someone else does not come in the order in which the file changed.
    const isImported = row.skipped_reason === "imported";
    const before = isImported || row.operation !== "created" ? StoredText.parse(row.before) : "";
    const after = isImported || row.operation !== "deleted" ? StoredText.parse(row.after) : "";
    yield { by: authorOf(row), before, after };
  }
}

const hasTexts = ({ operation, before, after }: Row): boolean =>
  (before !== null || operation === "created") && (after !== null || operation === "deleted");

function toReason(row: Row, lines: number | null): FileReason | null {
  const { prompt_id: promptId, number, step_id: id, ordinal, title, kind } = row;
  if (promptId === null || number === null) return null;
  const { prompt, quote_start: start, quote_end: end } = row;
  const hasStep = id !== null && ordinal !== null && title !== null && kind !== null;
  return {
    promptId,
    promptNumber: number,
    step: hasStep
      ? {
          id,
          ordinal,
          title,
          kind,
          quote: start === null || end === null ? null : (prompt?.slice(start, end) ?? null),
          reason: row.reason,
        }
      : null,
    lines,
    changedAt: row.created_at,
  };
}
