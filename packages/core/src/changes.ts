/**
 * Records what each tool changed. A snapshot keeps the files as they were before the tool, and the
 * difference to the files afterwards becomes the change.
 */
import { lstatSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { ulid } from "ulid";
import { z } from "zod";
import {
  type Diff,
  diffStates,
  FileState,
  isLink,
  isSameState,
  isSensitive,
  linkState,
  readState,
  toState,
  withLineEndingsOf,
} from "./contents.ts";
import { type Db, transaction } from "./db.ts";
import {
  dirtyFiles,
  fileAtCommit,
  filesChangedBetween,
  hasLinks,
  headCommit,
  isGitProject,
  modesAtCommit,
} from "./git.ts";
import { Operation, SkippedReason as Reason, type SkippedReason } from "./model.ts";
import { activeStep, findStep } from "./plans.ts";
import { isTramaPath, projectPath, readConfig } from "./project.ts";
import { currentPrompt } from "./prompts.ts";
import type { PermissionView } from "./protocol.ts";
import { isInScope, matches } from "./scope.ts";

/** A command that touches more files than this gets the rest recorded without their text. */
const MAX_FILES_WITH_TEXT = 200;
const MAX_TEXT_LENGTH = 16 * 1024 * 1024;

/**
 * The session of an undo. It is recorded as one more change of the file, without a prompt, because
 * the next change has to start from the text that it left.
 */
export const UNDO_SESSION = "undo";

const SnapshotState = z.object({
  /** `file`: only the listed files matter. `git`: any file that git sees may have changed. */
  kind: z.enum(["file", "git"]),
  head: z.string().nullable(),
  files: z.record(z.string(), FileState),
  takenAt: z.number().default(0),
});
type SnapshotState = z.infer<typeof SnapshotState>;

const SnapshotRow = z.object({
  id: z.string(),
  session_id: z.string(),
  step_id: z.string().nullable(),
  last_change: z.number(),
  state: z
    .instanceof(Uint8Array)
    .transform((state) => SnapshotState.parse(JSON.parse(inflateSync(state).toString("utf8")))),
});
type Snapshot = z.infer<typeof SnapshotRow>;

/** Before an edit tool. */
export function snapshotFile(
  db: Db,
  at: { root: string; sessionId: string; toolUseId: string; file: string },
): void {
  const path = projectPath(at.root, at.file) ?? resolve(at.root, at.file);
  saveSnapshot(db, at.toolUseId, at.sessionId, {
    kind: "file",
    head: null,
    files: { [path]: readState(at.root, path) },
    takenAt: Date.now(),
  });
}

/** Before a shell command. Without git there is nothing to compare with. */
export function snapshotGit(
  db: Db,
  at: { root: string; sessionId: string; toolUseId: string },
): void {
  if (!isGitProject(at.root)) return;
  const takenAt = Date.now();
  const reader = createReader(at.root);
  const files = dirtyFiles(at.root).filter((path) => !isTramaPath(path));
  saveSnapshot(db, at.toolUseId, at.sessionId, {
    kind: "git",
    head: headCommit(at.root),
    files: Object.fromEntries(files.map((path) => [path, reader(path)])),
    takenAt,
  });
}

/** What an edit that waits for permission would do to its file. Null for other tools. */
export function previewEdit(
  root: string,
  { toolName, input }: Pick<PermissionView, "toolName" | "input">,
  scope: readonly string[],
): PermissionView["edit"] {
  const target = input.file_path ?? input.notebook_path;
  if (!["Edit", "Write", "NotebookEdit"].includes(toolName) || typeof target !== "string") {
    return null;
  }
  const file = projectPath(root, target) ?? resolve(root, target);
  const outOfScope = !isInScope(scope, file);
  // Also when it does not exist yet.
  if (isSensitive(file)) return { file, patch: null, skippedReason: "sensitive", outOfScope };
  const before = readState(root, file);
  if (before.kind === "skipped") {
    return { file, patch: null, skippedReason: before.reason, outOfScope };
  }
  const text = editedText(before.kind === "text" ? before.text : "", toolName, input);
  const after: FileState | null = text === null ? null : { kind: "text", text, mode: null };
  const patch = after && diffStates(file, before, after).patch;
  return { file, patch, skippedReason: null, outOfScope };
}

/** The text of the file after the edit, or null when it cannot be told. */
function editedText(
  before: string,
  toolName: string,
  { content, old_string: old, new_string: next, replace_all: all }: Record<string, unknown>,
): string | null {
  if (toolName === "Write") return typeof content === "string" ? content : null;
  if (typeof old !== "string" || typeof next !== "string" || !before.includes(old)) return null;
  // A function, because `$&` and the like have a meaning in a replacement text.
  return all === true ? before.replaceAll(old, () => next) : before.replace(old, () => next);
}

/** Marks the start of a prompt, so `recordUnexplained` knows what changed since then. */
export function snapshotPrompt(db: Db, at: { root: string; sessionId: string }): void {
  snapshotGit(db, { ...at, toolUseId: baselineId(at.sessionId) });
}

/** After a tool: records its changes under the step that was active when it started. */
export function recordToolChanges(
  db: Db,
  at: { root: string; sessionId: string; toolUseId: string },
): void {
  const snapshot = loadSnapshots(db, at.sessionId).find(({ id }) => id === at.toolUseId);
  if (!snapshot) return;
  recordDifferences(db, at.root, snapshot);
  db.prepare("DELETE FROM snapshots WHERE id = ?").run(snapshot.id);
}

/**
 * Records what is left in the session. Claude Code does not call `PostToolUse` when a command
 * fails, and a failed command may have changed files too. Safe to call while tools still run:
 * what is already recorded is not recorded again.
 */
export function recordPendingTools(db: Db, at: { root: string; sessionId: string }): void {
  for (const snapshot of loadSnapshots(db, at.sessionId)) {
    if (snapshot.id !== baselineId(at.sessionId)) recordDifferences(db, at.root, snapshot);
  }
}

/** After Claude ended, maybe in the middle of a tool. What it had changed until then still counts. */
export function recordCutOffTools(db: Db, at: { root: string; sessionId: string }): void {
  recordPendingTools(db, at);
  deleteToolSnapshots(db, at.sessionId);
}

/** At the end of a turn: changes since the prompt that no tool accounts for, outside the plan. */
export function recordUnexplained(db: Db, at: { root: string; sessionId: string }): void {
  recordPendingTools(db, at);
  const baseline = loadSnapshots(db, at.sessionId).find(
    ({ id }) => id === baselineId(at.sessionId),
  );
  if (baseline) recordDifferences(db, at.root, { ...baseline, step_id: null });
  deleteToolSnapshots(db, at.sessionId);
}

function deleteToolSnapshots(db: Db, sessionId: string): void {
  db.prepare("DELETE FROM snapshots WHERE session_id = ? AND id <> ?").run(
    sessionId,
    baselineId(sessionId),
  );
}

const baselineId = (sessionId: string) => `prompt:${sessionId}`;

function saveSnapshot(db: Db, id: string, sessionId: string, state: SnapshotState): void {
  db.prepare(
    `INSERT OR REPLACE INTO snapshots (id, session_id, step_id, last_change, state)
     VALUES (?, ?, ?, (SELECT coalesce(max(rowid), 0) FROM changes), ?)`,
  ).run(id, sessionId, activeStep(db, sessionId)?.id ?? null, deflateSync(JSON.stringify(state)));
}

function loadSnapshots(db: Db, sessionId: string): Snapshot[] {
  return z
    .array(SnapshotRow)
    .parse(
      db.prepare("SELECT * FROM snapshots WHERE session_id = ? ORDER BY rowid").all(sessionId),
    );
}

function recordDifferences(db: Db, root: string, snapshot: Snapshot): void {
  const { ignore } = readConfig(root);
  const read = createReader(root);
  const committed = createCommitReader(root, snapshot.state.head);
  const files = candidates(root, snapshot.state).filter(
    (path) => !isTramaPath(path) && !matches(path, ignore),
  );
  for (const [index, file] of files.entries()) {
    const after = read(file);
    const hasText = index < MAX_FILES_WITH_TEXT;
    // One transaction per file: another session may record the same file at the same time.
    transaction(db, () => {
      const before = stateBefore(db, root, snapshot, file, { after, hasText, committed });
      if (!isSameState(before, after)) insertChange(db, snapshot, file, before, after);
    });
  }
}

function candidates(root: string, state: SnapshotState): string[] {
  const files = new Set(Object.keys(state.files));
  if (state.kind === "git") {
    for (const path of dirtyFiles(root)) files.add(path);
    const head = headCommit(root);
    if (state.head && head && state.head !== head) {
      for (const path of filesChangedBetween(root, state.head, head)) files.add(path);
    }
  }
  return [...files].sort();
}

/** The last known state: what another tool recorded since the snapshot, or the snapshot itself. */
function stateBefore(
  db: Db,
  root: string,
  snapshot: Snapshot,
  file: string,
  {
    after,
    hasText,
    committed,
  }: { after: FileState; hasText: boolean; committed: (file: string) => FileState },
): FileState {
  const recorded = db
    .prepare(
      `SELECT operation, after, after_mode, skipped_reason, created_at FROM changes
       JOIN change_contents ON change_id = changes.id
       WHERE file = ? AND changes.rowid > ? ORDER BY changes.rowid DESC LIMIT 1`,
    )
    .get(file, snapshot.last_change);
  if (recorded) {
    if (recorded.operation === "deleted") return { kind: "absent" };
    if (recorded.after instanceof Uint8Array) {
      const mode = recorded.after_mode === null ? null : Number(recorded.after_mode);
      return { kind: "text", text: inflateSync(recorded.after).toString("utf8"), mode };
    }
    // The text was not stored. The file is the same if nobody wrote to it since.
    const modifiedAt = statSync(resolve(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (after.kind === "skipped" && modifiedAt <= Number(recorded.created_at)) return after;
    return { kind: "skipped", reason: Reason.parse(recorded.skipped_reason), stamp: "recorded" };
  }

  const known = snapshot.state.files[file];
  if (known) return known;
  // Git did not list the file before, so it was as in the commit, or it did not exist.
  const { head, takenAt } = snapshot.state;
  if (head && !hasText) return { kind: "skipped", reason: "too_many", stamp: "commit" };
  const before = head ? committed(file) : ({ kind: "absent" } as const);
  // Git ignored it until now, so nobody knows what it had. It is not a new file.
  if (before.kind === "absent" && isOlder(resolve(root, file), takenAt)) return UNKNOWN;
  return withLineEndingsOf(after, before);
}

const UNKNOWN: FileState = { kind: "skipped", reason: "unknown", stamp: "" };
/** The clock of the disk may be a little behind. */
const CLOCK_MARGIN = 2_000;

/** Whether a file was already there, with this name. Moving it counts as a change of its status. */
function isOlder(file: string, time: number): boolean {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat !== undefined && stat.ctimeMs < time - CLOCK_MARGIN;
}

/** Reads files as they were in a commit. Git tells all the modes at once, and only when needed. */
function createCommitReader(root: string, commit: string | null): (path: string) => FileState {
  let modes: Map<string, number> | null | undefined;
  let links: boolean | undefined;
  return (path) => {
    if (!commit) return { kind: "absent" };
    if (modes === undefined) modes = modesAtCommit(root, commit);
    const mode = modes?.get(path) ?? null;
    const content = fileAtCommit(root, commit, path);
    // An undo deletes a file that was not there before, so "absent" has to be certain. A filter
    // that is not installed, such as the one of Git LFS, also leaves a file without content.
    if (!content) return modes && mode === null ? { kind: "absent" } : UNKNOWN;
    if (mode === null || !isLink(mode)) return toState(path, content, "commit", mode);
    links ??= hasLinks(root);
    // Without links, git wrote a file with the path as its text.
    return links ? linkState(content.toString("utf8")) : toState(path, content, "commit", 0o100644);
  };
}

function insertChange(
  db: Db,
  snapshot: Snapshot,
  file: string,
  before: FileState,
  after: FileState,
): void {
  const step = snapshot.step_id ? findStep(db, snapshot.step_id) : null;
  const promptId = step?.prompt_id ?? currentPrompt(db, snapshot.session_id)?.id ?? null;
  const operation: Operation =
    before.kind === "absent" ? "created" : after.kind === "absent" ? "deleted" : "modified";
  const diff: Diff = diffStates(file, before, after);
  const id = ulid();
  db.prepare(
    `INSERT INTO changes (id, prompt_id, step_id, session_id, tool_use_id, file, operation, patch,
       added, removed, out_of_scope, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    promptId,
    step?.id ?? null,
    snapshot.session_id,
    snapshot.id === baselineId(snapshot.session_id) ? null : snapshot.id,
    file,
    operation,
    diff.patch,
    diff.added,
    diff.removed,
    step && !isInScope(step.scope, file) ? 1 : 0,
    Date.now(),
  );
  insertContents(db, id, before, after);
}

export function insertContents(db: Db, id: string, before: FileState, after: FileState): void {
  db.prepare(
    `INSERT INTO change_contents (change_id, before, after, before_mode, after_mode, skipped_reason)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    storedText(before),
    storedText(after),
    storedMode(before),
    storedMode(after),
    skippedReason(before, after),
  );
}

/** A text as `change_contents` has it. */
export const StoredText = z
  .instanceof(Uint8Array)
  .nullable()
  .transform((blob) => (blob ? inflateSync(blob).toString("utf8") : null));

function storedText(state: FileState): Uint8Array | null {
  return state.kind === "text" ? deflateSync(state.text) : null;
}

const storedMode = (state: FileState) => (state.kind === "text" ? state.mode : null);

function skippedReason(before: FileState, after: FileState): SkippedReason | null {
  if (after.kind === "skipped") return after.reason;
  return before.kind === "skipped" ? before.reason : null;
}

const UndoneRow = z.object({
  file: z.string(),
  operation: Operation,
  prompt: z.number().nullable(),
  step: z.string().nullable(),
  title: z.string().nullable(),
});
/** What the user undid, by step. `step` is null for changes outside the plan. */
export type UndoReport = {
  prompt: string | null;
  step: { id: string; title: string } | null;
  files: { file: string; now: "as before" | "deleted" | "there again" }[];
};

/** Changes of this session that the user undid since Claude last heard about it. */
export function undeliveredUndos(db: Db, sessionId: string): UndoReport[] {
  const rows = z.array(UndoneRow).parse(
    db
      .prepare(
        `SELECT file, operation, number AS prompt, steps.id AS step, title FROM changes
         LEFT JOIN prompts ON prompts.id = changes.prompt_id
         LEFT JOIN steps ON steps.id = changes.step_id
         WHERE changes.session_id = ? AND undone_at IS NOT NULL AND undo_delivered_at IS NULL
         ORDER BY changes.rowid`,
      )
      .all(sessionId),
  );
  const reports = new Map<string, UndoReport>();
  for (const { file, operation, prompt, step, title } of rows) {
    const key = `${prompt} ${step}`;
    const report = reports.get(key) ?? {
      prompt: prompt === null ? null : `P${prompt}`,
      step: step === null ? null : { id: step, title: title ?? "" },
      files: [],
    };
    reports.set(key, report);
    // The first change of the file says how it was before all of them.
    if (report.files.some((other) => other.file === file)) continue;
    const now = { created: "deleted", modified: "as before", deleted: "there again" } as const;
    report.files.push({ file, now: now[operation] });
  }
  return [...reports.values()];
}

export function markUndosDelivered(db: Db, sessionId: string): void {
  db.prepare(
    `UPDATE changes SET undo_delivered_at = ?
     WHERE session_id = ? AND undone_at IS NOT NULL AND undo_delivered_at IS NULL`,
  ).run(Date.now(), sessionId);
}

/** Reads files until a budget is spent; after that, only their size and time. */
function createReader(root: string): (path: string) => FileState {
  let files = 0;
  let length = 0;
  return (path) => {
    const spent = files >= MAX_FILES_WITH_TEXT || length >= MAX_TEXT_LENGTH;
    const state = readState(root, path, { namesOnly: spent });
    files += 1;
    if (state.kind === "text") length += state.text.length;
    return state;
  };
}
