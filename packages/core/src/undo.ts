/**
 * Puts files back as they were before a change. Like the rest of `decisions.ts`, which exports it,
 * nothing that Claude can call may reach this module.
 *
 * A file goes back only when it is still exactly as the change left it, and all of them or none do.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { ulid } from "ulid";
import { z } from "zod";
import { insertContents } from "./changes.ts";
import { type FileState, isLink, isSameState, linkTarget, readState } from "./contents.ts";
import { type Db, transaction } from "./db.ts";
import { Operation, type PromptStatus, RuleError, SkippedReason } from "./model.ts";
import { findStep } from "./plans.ts";
import { isWritable } from "./project.ts";
import { finishPrompt, getPrompt, listPrompts } from "./prompts.ts";
import type { UndoFile, UndoPlan } from "./protocol.ts";

/**
 * An undo is recorded as one more change of the file, without a prompt, because the next change has
 * to start from the text that it left. `changes.ts` finds it there like any other.
 */
const UNDO_SESSION = "undo";

const Text = z
  .instanceof(Uint8Array)
  .nullable()
  .transform((blob) => (blob ? inflateSync(blob).toString("utf8") : null));

const LaterRow = z.object({
  position: z.number(),
  id: z.string(),
  prompt_id: z.string().nullable(),
  step_id: z.string().nullable(),
});
type LaterRow = z.infer<typeof LaterRow>;

const ChangeRow = LaterRow.extend({
  file: z.string(),
  operation: Operation,
  undone_at: z.number().nullable(),
  skipped_reason: SkippedReason.nullable(),
  before: Text,
  after: Text,
  before_mode: z.number().nullable(),
  after_mode: z.number().nullable(),
});
type ChangeRow = z.infer<typeof ChangeRow>;

/** What goes back in one file: from the state on the disk to the one before the first change. */
type FileUndo = UndoFile & { changes: ChangeRow[]; later: LaterRow[] } & (
    | { action: "keep" }
    | { action: "restore" | "delete" | "create"; from: FileState; to: FileState }
  );

/** A file that is about to be written, and what it takes to leave it as it was. */
type Written = { file: string; from: FileState; newFolders: string[] };

/** What an undo of these changes would do. It writes nothing. */
export function planUndo(db: Db, root: string, changeIds: readonly string[]): UndoPlan {
  const files = undoOf(db, root, changeIds);
  return {
    running: runningPrompt(db),
    files: files.map(({ file, action, kept, conflict }) => ({ file, action, kept, conflict })),
    changeIds: files
      .filter(({ kept }) => kept === null || kept === "same")
      .flatMap(({ changes }) => changes.map(({ id }) => id)),
    later: laterWork(
      db,
      files.flatMap(({ later }) => later),
    ),
  };
}

/** Undoes these changes, and no others. When one of the files cannot go back, none does. */
export function undoChanges(db: Db, root: string, changeIds: readonly string[]): void {
  const written: Written[] = [];
  try {
    // The hooks write to the database before a tool runs, so no tool can start meanwhile.
    transaction(db, () => {
      const running = runningPrompt(db);
      if (running) throw new RuleError(`P${running.number} is not over yet. Undo after it ends.`);
      const undos = undoOf(db, root, changeIds);
      for (const { file, kept, conflict } of undos) {
        if (conflict) throw new RuleError(`"${file}" changed since. Nothing was undone.`);
        if (kept && kept !== "same") {
          throw new RuleError(`Trama cannot put "${file}" back. Nothing was undone.`);
        }
      }
      const now = Date.now();
      const markUndone = db.prepare("UPDATE changes SET undone_at = ? WHERE id = ?");
      for (const undo of undos) {
        for (const { id } of undo.changes) markUndone.run(now, id);
        if (undo.action === "keep") continue;
        const { from, to } = undo;
        recordUndo(db, { file: undo.file, from, to, now });
        const file = resolve(root, undo.file);
        written.push({ file, from, newFolders: missingFolders(file) });
        writeState(file, from, to);
      }
    });
  } catch (error) {
    takeBack(written);
    if (error instanceof RuleError || !(error instanceof Error)) throw error;
    throw new RuleError(`Nothing was undone. ${error.message}`);
  }
}

/**
 * Closes a prompt of a terminal, because the user says that it is over. A terminal that ended by
 * force never tells. If Claude is still there after all, it has no step any more to edit files with.
 */
export function closeTerminalPrompt(db: Db, promptId: string): void {
  transaction(db, () => {
    const prompt = getPrompt(db, promptId);
    if (prompt?.source !== "terminal" || !ACTIVE.includes(prompt.status)) {
      throw new RuleError("This prompt is not running.");
    }
    finishPrompt(db, promptId, { kind: "interrupted" });
  });
}

const ACTIVE: readonly PromptStatus[] = ["queued", "reading", "awaiting_approval", "running"];

/** Claude would go on with files that are not what it read. */
function runningPrompt(db: Db): UndoPlan["running"] {
  const prompt = listPrompts(db, { limit: -1 }).findLast(({ status }) => ACTIVE.includes(status));
  return prompt ? { id: prompt.id, number: prompt.number, source: prompt.source } : null;
}

function undoOf(db: Db, root: string, changeIds: readonly string[]): FileUndo[] {
  const find = db.prepare(
    `SELECT changes.rowid AS position, * FROM changes
     JOIN change_contents ON change_id = id WHERE id = ?`,
  );
  const files = new Map<string, ChangeRow[]>();
  for (const id of new Set(changeIds)) {
    const row = find.get(id);
    if (!row) throw new RuleError(`There is no change "${id}".`);
    const change = ChangeRow.parse(row);
    if (change.undone_at !== null) throw new RuleError(`"${change.file}" was already undone.`);
    files.set(change.file, [...(files.get(change.file) ?? []), change]);
  }
  return [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, changes]) =>
      undoFile(
        db,
        root,
        file,
        changes.toSorted((a, b) => a.position - b.position),
      ),
    );
}

function undoFile(db: Db, root: string, file: string, changes: ChangeRow[]): FileUndo {
  const base = { file, changes, later: [], kept: null, conflict: null };
  const [first] = changes;
  const last = changes.at(-1);
  if (!first || !last) throw new Error("There is nothing to undo.");

  const reason = changes.find((change) => change.skipped_reason)?.skipped_reason;
  if (reason) return { ...base, action: "keep", kept: reason };
  if (!isWritable(root, file)) return { ...base, action: "keep", kept: "outside" };
  const left = stateOf(last, "after");
  const to = stateOf(first, "before");
  // Written back as text, a link would become a file.
  if (mayBeLink(left) || mayBeLink(to)) return { ...base, action: "keep", kept: "link" };

  const chosen = new Set(changes.map(({ id }) => id));
  const later = changesSince(db, first).filter(({ id }) => !chosen.has(id));
  if (later.length > 0) return { ...base, action: "keep", conflict: "later", later };
  const isWhole = changes.every((change, index) => {
    const next = changes[index + 1];
    return !next || isSameFile(stateOf(change, "after"), stateOf(next, "before"));
  });
  const from = readState(root, file);
  if (!isWhole || !isSameFile(from, left)) return { ...base, action: "keep", conflict: "edited" };
  if (isSameFile(from, to)) return { ...base, action: "keep", kept: "same" };
  if (to.kind === "absent") return { ...base, action: "delete", from, to };
  if (from.kind === "absent") return { ...base, action: "create", from, to };
  // Only permissions that the change touched go back. The user may have changed them later.
  const isTouched = isExecutable(left) !== isExecutable(to);
  return { ...base, action: "restore", from, to: isTouched ? to : { ...to, mode: modeOf(from) } };
}

const modeOf = (state: FileState) => (state.kind === "text" ? state.mode : null);

/** All that git knows about permissions. Null when nothing is known. */
function isExecutable(state: FileState): boolean | null {
  const mode = modeOf(state);
  return mode === null ? null : (mode & 0o100) !== 0;
}

/** What Trama knows that happened to the file after a change, and is still there. */
function changesSince(db: Db, { file, position }: ChangeRow): LaterRow[] {
  return z.array(LaterRow).parse(
    db
      .prepare(
        `SELECT changes.rowid AS position, id, prompt_id, step_id FROM changes
         JOIN change_contents ON change_id = id
         WHERE file = ? AND changes.rowid > ? AND undone_at IS NULL AND session_id <> ?
           -- It happened on another computer. If it is here too, the text is not the same.
           AND skipped_reason IS NOT 'imported'`,
      )
      .all(file, position, UNDO_SESSION),
  );
}

/** A step goes back as a whole. Outside the plan, only the changes that are in the way. */
function laterWork(db: Db, changes: readonly LaterRow[]): UndoPlan["later"] {
  const work = new Map<string, { change: LaterRow; ids: Set<string> }>();
  for (const change of changes.toSorted((a, b) => b.position - a.position)) {
    const key = change.step_id ?? `outside ${change.prompt_id}`;
    const entry = work.get(key) ?? { change, ids: new Set() };
    entry.ids.add(change.id);
    work.set(key, entry);
  }
  return [...work.values()].map(({ change, ids }) => {
    const step = change.step_id === null ? null : findStep(db, change.step_id);
    const prompt = change.prompt_id === null ? null : getPrompt(db, change.prompt_id);
    const whole = step
      ? db.prepare("SELECT id FROM changes WHERE step_id = ? AND undone_at IS NULL").all(step.id)
      : [];
    return {
      promptNumber: prompt?.number ?? null,
      step: step && { ordinal: step.ordinal, title: step.title },
      changeIds: [...new Set([...ids, ...whole.map(({ id }) => String(id))])],
    };
  });
}

function stateOf(
  change: ChangeRow,
  side: "before" | "after",
): Exclude<FileState, { kind: "skipped" }> {
  const text = change[side];
  if (text === null) return { kind: "absent" };
  return { kind: "text", text, mode: change[`${side}_mode`] };
}

/** Earlier versions of Trama did not store what kind of file it was. */
function mayBeLink(state: FileState): boolean {
  if (state.kind !== "text" || state.mode !== null) return false;
  // A link that came from git had only the path that it leads to.
  return linkTarget(state.text) !== null || (state.text !== "" && !state.text.includes("\n"));
}

function isLinkState(state: FileState): boolean {
  const mode = modeOf(state);
  return mode !== null && isLink(mode);
}

const isSameFile = (a: FileState, b: FileState) =>
  isSameState(a, b) && isLinkState(a) === isLinkState(b);

function recordUndo(
  db: Db,
  { file, from, to, now }: { file: string; from: FileState; to: FileState; now: number },
): void {
  const id = ulid();
  const operation: Operation =
    from.kind === "absent" ? "created" : to.kind === "absent" ? "deleted" : "modified";
  db.prepare(
    `INSERT INTO changes (id, session_id, file, operation, out_of_scope, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
  ).run(id, UNDO_SESSION, file, operation, now);
  insertContents(db, id, from, to);
}

function writeState(file: string, from: FileState, to: FileState): void {
  if (from.kind === "text" && to.kind === "text" && !isLinkState(from) && !isLinkState(to)) {
    // In place, so the file keeps its owner and its other permissions.
    writeFileSync(file, to.text);
    const executable = isExecutable(to);
    if (from.mode === null || executable === null || executable === isExecutable(from)) return;
    // Whoever may read it may also run it, as git does.
    chmodSync(
      file,
      (executable ? from.mode | ((from.mode & 0o444) >> 2) : from.mode & ~0o111) & 0o777,
    );
    return;
  }
  if (from.kind !== "absent") unlinkSync(file);
  if (to.kind !== "text") return;
  mkdirSync(dirname(file), { recursive: true });
  if (isLinkState(to)) {
    symlinkSync(linkTarget(to.text) ?? "", file);
    return;
  }
  // It fails when something is there by now.
  writeFileSync(file, to.text, { flag: "wx" });
  if (to.mode !== null) chmodSync(file, to.mode & 0o777);
}

/** The last one may be half written, so what counts is what is on the disk now. */
function takeBack(written: readonly Written[]): void {
  const lost: string[] = [];
  for (const { file, from, newFolders } of written.toReversed()) {
    try {
      const now = readState(dirname(file), file);
      if (!isSameFile(now, from)) writeState(file, now, from);
      for (const folder of newFolders) if (existsSync(folder)) rmdirSync(folder);
    } catch {
      lost.push(file);
    }
  }
  if (lost.length === 0) return;
  throw new RuleError(
    `The undo stopped in the middle, and Trama could not leave these files as they were: ${lost.join(", ")}. Their diffs have the text.`,
  );
}

/** The folders that have to be created for a file, the deepest one first. */
function missingFolders(file: string): string[] {
  const missing: string[] = [];
  for (let folder = dirname(file); !existsSync(folder); folder = dirname(folder)) {
    missing.push(folder);
  }
  return missing;
}
