import { monotonicFactory } from "ulid";
import { z } from "zod";
import { type Db, transaction } from "./db.ts";
import { saveImages } from "./images.ts";
import { type Failure, PromptStatus, StepStatus } from "./model.ts";
import type { Chosen, PromptImage } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";
import { recordChosen } from "./setups.ts";

/** Ids give the order of the prompts, also of two in the same millisecond. */
const nextId = monotonicFactory();

const PromptRow = z.object({
  id: z.string(),
  number: z.number(),
  text: z.string(),
  session_id: z.string(),
  source: z.enum(["app", "terminal"]),
  status: PromptStatus,
  answer: z.string().nullable(),
  created_at: z.number(),
  finished_at: z.number().nullable(),
  imported: z.number().transform((imported) => imported === 1),
});
export type Prompt = z.infer<typeof PromptRow>;

export type Outcome =
  | { kind: "completed"; answer: string | null }
  | { kind: "interrupted" }
  | { kind: "failed"; failure: Failure };

/** Called by the app before it starts Claude. The returned id is the run id (`TRAMA_RUN_ID`). */
export function createAppPrompt(
  db: Db,
  sessionId: string,
  text: string,
  chosen: Chosen = { model: null, effort: null, auto: false, direct: false },
  attached: { root: string; images: readonly PromptImage[] } | null = null,
): string {
  return transaction(db, () => {
    const promptId = insertPrompt(db, { sessionId, text, source: "app", status: "queued" });
    recordChosen(db, promptId, chosen);
    if (attached) saveImages(db, attached.root, promptId, attached.images);
    return promptId;
  });
}

/** Called by the `UserPromptSubmit` hook. A prompt sent by the app already has a row. */
export function recordPrompt(
  db: Db,
  prompt: { sessionId: string; runId: string | null; text: string },
): string {
  return transaction(db, () => {
    // A step approved for an earlier prompt must not authorise edits for this one.
    releaseStep(db, prompt.sessionId);
    if (prompt.runId !== null) {
      const known = db
        .prepare("UPDATE prompts SET session_id = ? WHERE id = ?")
        .run(prompt.sessionId, prompt.runId);
      if (known.changes === 1) return prompt.runId;
    }
    // `Stop` did not close the earlier prompt, so the user interrupted it. A plan that still waits
    // for a decision stays open.
    interruptUnfinished(db, prompt.sessionId);
    return insertPrompt(db, { ...prompt, source: "terminal", status: "reading" });
  });
}

export function getPrompt(db: Db, promptId: string): Prompt | null {
  const row = db.prepare("SELECT * FROM prompts WHERE id = ?").get(promptId);
  return row ? PromptRow.parse(row) : null;
}

export function currentPrompt(db: Db, sessionId: string): Prompt | null {
  const row = db
    .prepare("SELECT * FROM prompts WHERE session_id = ? ORDER BY number DESC LIMIT 1")
    .get(sessionId);
  return row ? PromptRow.parse(row) : null;
}

/**
 * Newest first. `before` is the id of the last prompt of the previous page. The number would not do:
 * an old prompt that is imported gets a new one if its own is taken.
 */
export function listPrompts(db: Db, options: { before?: string; limit: number }): Prompt[] {
  return z.array(PromptRow).parse(
    db
      .prepare("SELECT * FROM prompts WHERE id < ? ORDER BY id DESC LIMIT ?")
      // Greater than every ULID.
      .all(options.before ?? "~", options.limit),
  );
}

export function setPromptStatus(db: Db, promptId: string, status: PromptStatus): void {
  db.prepare("UPDATE prompts SET status = ? WHERE id = ?").run(status, promptId);
}

/** Closes the prompt with the state that matches what happened to its steps. */
export function finishPrompt(db: Db, promptId: string, outcome: Outcome): void {
  transaction(db, () => {
    const prompt = getPrompt(db, promptId);
    if (!prompt) return;
    releaseStep(db, prompt.session_id);
    db.prepare(
      "UPDATE permission_requests SET status = 'expired' WHERE prompt_id = ? AND status = 'pending'",
    ).run(promptId);
    if (outcome.kind === "failed") {
      const detail = JSON.stringify(outcome.failure);
      recordEvent(db, { kind: "prompt.failed", detail, promptId });
    }
    const status = outcome.kind === "completed" ? completedStatus(db, prompt) : outcome.kind;
    const answer = outcome.kind === "completed" ? outcome.answer : null;
    db.prepare(
      "UPDATE prompts SET status = ?, answer = coalesce(?, answer), finished_at = ? WHERE id = ?",
    ).run(status, answer, Date.now(), promptId);
  });
}

/** Stops prompts that were being read or executed in this session. */
export function interruptUnfinished(db: Db, sessionId: string): void {
  db.prepare(
    `UPDATE prompts SET status = 'interrupted', finished_at = ?
     WHERE session_id = ? AND source = 'terminal' AND status IN ('reading', 'running')`,
  ).run(Date.now(), sessionId);
}

/** Takes the active step away from the session. An unfinished one can be started again. */
export function releaseStep(db: Db, sessionId: string): void {
  db.prepare(
    `UPDATE steps SET status = 'approved'
     WHERE status = 'running' AND id = (SELECT active_step_id FROM sessions WHERE id = ?)`,
  ).run(sessionId);
  db.prepare("UPDATE sessions SET active_step_id = NULL WHERE id = ?").run(sessionId);
}

/** States of the steps the user accepted, whatever happened to them later. */
export function acceptedStepStates(db: Db, promptId: string): StepStatus[] {
  return db
    .prepare(
      `SELECT status FROM steps
       WHERE prompt_id = ? AND status IN ('approved', 'running', 'done', 'failed')`,
    )
    .all(promptId)
    .map((row) => StepStatus.parse(row.status));
}

function completedStatus(db: Db, prompt: Prompt): PromptStatus {
  if (prompt.status === "rejected") return "rejected";
  const accepted = acceptedStepStates(db, prompt.id);
  if (accepted.includes("failed")) return "failed";
  if (accepted.some((status) => status !== "done")) return "interrupted";
  // Nobody is left to receive the decision.
  if (prompt.status === "awaiting_approval") return "interrupted";
  if (accepted.length > 0) return "done";
  const changed = db.prepare("SELECT 1 FROM changes WHERE prompt_id = ? LIMIT 1").get(prompt.id);
  return changed ? "done" : "answered";
}

function insertPrompt(
  db: Db,
  prompt: {
    sessionId: string;
    text: string;
    source: "app" | "terminal";
    status: PromptStatus;
  },
): string {
  const id = nextId();
  db.prepare(
    `INSERT INTO prompts (id, number, text, session_id, source, status, created_at)
     VALUES (?, (SELECT coalesce(max(number), 0) + 1 FROM prompts), ?, ?, ?, ?, ?)`,
  ).run(id, prompt.text, prompt.sessionId, prompt.source, prompt.status, Date.now());
  return id;
}
