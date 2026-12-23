/** What the interface shows, read from the database. */
import { inflateSync } from "node:zlib";
import { z } from "zod";
import { previewEdit } from "./changes.ts";
import type { Db } from "./db.ts";
import { Failure, Operation, RuleError, SkippedReason } from "./model.ts";
import {
  criteriaOf,
  dependenciesOf,
  findStep,
  isUndone,
  plansOf,
  type Step,
  stepsOfPlan,
} from "./plans.ts";
import { getPrompt, listPrompts, type Prompt } from "./prompts.ts";
import type {
  ChangeContent,
  ChangeView,
  Graph,
  PermissionView,
  PromptGraph,
  PromptSummary,
  StepView,
} from "./protocol.ts";
import { getSession } from "./sessions.ts";

const ChangeRow = z
  .object({
    id: z.string(),
    step_id: z.string().nullable(),
    file: z.string(),
    operation: Operation,
    added: z.number().nullable(),
    removed: z.number().nullable(),
    out_of_scope: z.number(),
    reviewed_at: z.number().nullable(),
    undone_at: z.number().nullable(),
    skipped_reason: SkippedReason.nullable(),
    created_at: z.number(),
  })
  .transform(
    (row): ChangeView => ({
      id: row.id,
      stepId: row.step_id,
      file: row.file,
      operation: row.operation,
      added: row.added,
      removed: row.removed,
      outOfScope: row.out_of_scope === 1,
      reviewed: row.reviewed_at !== null,
      undone: row.undone_at !== null,
      skippedReason: row.skipped_reason,
      createdAt: row.created_at,
    }),
  );

const PermissionRow = z
  .object({ id: z.string(), tool_name: z.string(), input: z.string(), created_at: z.number() })
  .transform((row) => ({
    id: row.id,
    toolName: row.tool_name,
    input: z.record(z.string(), z.unknown()).parse(JSON.parse(row.input)),
    createdAt: row.created_at,
  }));

const Blob = z
  .instanceof(Uint8Array)
  .nullable()
  .transform((blob) => (blob ? inflateSync(blob).toString("utf8") : null));

const ContentRow = z.object({
  patch: z.string().nullable(),
  before: Blob,
  after: Blob,
  skipped_reason: SkippedReason.nullable(),
});

/** `null` returns every prompt of the project, oldest first. */
export function readGraph(db: Db, root: string, promptId: string | null): Graph {
  const prompts = promptId === null ? allPrompts(db) : [requirePrompt(db, promptId)];
  const graphs = prompts.map((prompt) => toPromptGraph(db, root, prompt));

  const shown = new Set(graphs.flatMap(({ steps }) => steps.map(({ id }) => id)));
  const external = new Set(
    graphs
      .flatMap(({ steps }) => steps.flatMap(({ dependsOn }) => dependsOn))
      .filter((id) => !shown.has(id)),
  );
  return {
    prompts: graphs,
    externalSteps: [...external].flatMap((id) => {
      const step = findStep(db, id);
      const prompt = step && getPrompt(db, step.prompt_id);
      if (!step || !prompt) return [];
      return {
        id,
        promptId: prompt.id,
        promptNumber: prompt.number,
        ordinal: step.ordinal,
        title: step.title,
        status: step.status,
        undone: isUndone(db, id),
      };
    }),
  };
}

export function readChangeContent(db: Db, changeId: string): ChangeContent {
  const row = db
    .prepare(
      `SELECT patch, before, after, skipped_reason FROM changes
       JOIN change_contents ON change_id = id WHERE id = ?`,
    )
    .get(changeId);
  if (!row) throw new RuleError(`There is no change "${changeId}".`);
  const { skipped_reason: skippedReason, ...content } = ContentRow.parse(row);
  return { ...content, skippedReason };
}

/** Prompts that changed after `since`, and the value to pass the next time. */
export function touchedSince(db: Db, since: number): { prompts: Prompt[]; touched: number } {
  const rows = db
    .prepare("SELECT id, touched FROM prompts WHERE touched > ? ORDER BY touched")
    .all(since);
  return {
    prompts: rows.flatMap((row) => getPrompt(db, String(row.id)) ?? []),
    touched: Number(rows.at(-1)?.touched ?? since),
  };
}

export function toSummary(prompt: Prompt): PromptSummary {
  return {
    id: prompt.id,
    number: prompt.number,
    text: prompt.text,
    status: prompt.status,
    source: prompt.source,
    createdAt: prompt.created_at,
  };
}

function toPromptGraph(db: Db, root: string, prompt: Prompt): PromptGraph {
  const plans = plansOf(db, prompt.id).filter(
    (plan, index, all) => plan.status === "approved" || index === all.length - 1,
  );
  const steps = plans.flatMap(({ id }) => stepsOfPlan(db, id));
  const activeScope = steps.find(({ status }) => status === "running")?.scope ?? [];
  return {
    ...toSummary(prompt),
    sessionId: prompt.session_id,
    resumable: getSession(db, prompt.session_id)?.hooks_seen_at != null,
    imported: prompt.imported,
    answer: prompt.answer,
    failure: prompt.status === "failed" ? readFailure(db, prompt.id) : null,
    finishedAt: prompt.finished_at,
    plans: plans.map(({ id, revision, summary, status, feedback }) => ({
      id,
      revision,
      summary,
      status,
      feedback,
    })),
    steps: steps.map((step) => toStepView(db, step)),
    changes: z.array(ChangeRow).parse(
      db
        .prepare(
          `SELECT changes.*, skipped_reason FROM changes
           JOIN change_contents ON change_id = id WHERE prompt_id = ? ORDER BY changes.rowid`,
        )
        .all(prompt.id),
    ),
    permissions: pendingPermissions(db, prompt.id).map((request) => ({
      ...request,
      edit: previewEdit(root, request, activeScope),
    })),
  };
}

function pendingPermissions(db: Db, promptId: string): Omit<PermissionView, "edit">[] {
  return z.array(PermissionRow).parse(
    db
      .prepare(
        `SELECT * FROM permission_requests
         WHERE prompt_id = ? AND status = 'pending' ORDER BY rowid`,
      )
      .all(promptId),
  );
}

function toStepView(db: Db, step: Step): StepView {
  const { quote_start: start, quote_end: end } = step;
  return {
    id: step.id,
    planId: step.plan_id,
    ordinal: step.ordinal,
    title: step.title,
    description: step.description,
    kind: step.kind,
    reason: step.reason,
    quote: start === null || end === null ? null : { start, end },
    scope: step.scope,
    status: step.status,
    dependsOn: dependenciesOf(db, step.id).map(({ id }) => id),
    criteria: criteriaOf(db, step.id).map(({ id, text, met, evidence }) => ({
      id,
      text,
      met,
      evidence,
    })),
    startedAt: step.started_at,
    finishedAt: step.finished_at,
  };
}

function readFailure(db: Db, promptId: string): Failure | null {
  const row = db
    .prepare(
      `SELECT detail FROM events WHERE prompt_id = ? AND kind = 'prompt.failed'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(promptId);
  return row ? Failure.parse(JSON.parse(String(row.detail))) : null;
}

function requirePrompt(db: Db, promptId: string): Prompt {
  const prompt = getPrompt(db, promptId);
  if (!prompt) throw new RuleError(`There is no prompt "${promptId}".`);
  return prompt;
}

function allPrompts(db: Db): Prompt[] {
  return listPrompts(db, { limit: -1 }).reverse();
}
