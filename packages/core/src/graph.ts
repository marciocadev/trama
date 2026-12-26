/** What the interface shows, read from the database. */
import { z } from "zod";
import { previewEdit, StoredText } from "./changes.ts";
import { attemptOf, checkOf } from "./checks.ts";
import type { Db } from "./db.ts";
import { imagesOf } from "./images.ts";
import { Failure, Operation, RuleError, SkippedReason } from "./model.ts";
import { offeredRules } from "./permissions.ts";
import {
  askedOf,
  criteriaOf,
  dependenciesOf,
  findStep,
  isUndone,
  type Plan,
  plansOf,
  type Step,
  stepsOfPlan,
} from "./plans.ts";
import { getPrompt, listPrompts, type Prompt } from "./prompts.ts";
import type {
  Asked,
  ChangeContent,
  ChangeView,
  Graph,
  PermissionView,
  PromptGraph,
  PromptSummary,
  Revised,
  StepView,
} from "./protocol.ts";
import { compareWithSentBack } from "./revision.ts";
import { getSession } from "./sessions.ts";
import { setupsOf } from "./setups.ts";
import { usageOf } from "./usage.ts";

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

const ContentRow = z.object({
  patch: z.string().nullable(),
  before: StoredText,
  after: StoredText,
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

export function toSummary(db: Db, prompt: Prompt): PromptSummary {
  return {
    id: prompt.id,
    number: prompt.number,
    text: prompt.text,
    images: imagesOf(db, prompt.id).length,
    status: prompt.status,
    source: prompt.source,
    createdAt: prompt.created_at,
    ...setupsOf(db, prompt.id),
  };
}

function toPromptGraph(db: Db, root: string, prompt: Prompt): PromptGraph {
  const all = plansOf(db, prompt.id);
  const plans = all.filter(
    ({ status }, index) => status === "approved" || index === all.length - 1,
  );
  const asked = askedOf(db, prompt.id);
  const steps = plans.flatMap(({ id }) => stepsOfPlan(db, id));
  const activeScope = steps.find(({ status }) => status === "running")?.scope ?? [];
  return {
    ...toSummary(db, prompt),
    sessionId: prompt.session_id,
    resumable: getSession(db, prompt.session_id)?.hooks_seen_at != null,
    imported: prompt.imported,
    answer: prompt.answer,
    failure: prompt.status === "failed" ? readFailure(db, prompt.id) : null,
    finishedAt: prompt.finished_at,
    usage: usageOf(db, prompt.id),
    checks: checkOf(db, prompt.id),
    attempt: attemptOf(db, prompt.id),
    plans: plans.map((plan) => ({
      id: plan.id,
      revision: plan.revision,
      summary: plan.summary,
      status: plan.status,
      asked: askedIn(plan, asked),
      revised: compareWithLast(db, all[all.indexOf(plan) - 1], plan, asked),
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

function askedIn(plan: Plan, asked: ReadonlyMap<string, Asked>): Asked | null {
  if (plan.status !== "changes_requested") return null;
  // Version 0.4.0 kept only the text.
  return asked.get(plan.id) ?? { feedback: plan.feedback ?? "", notes: [] };
}

/** Null when the plan is not the answer to one that the user sent back. */
function compareWithLast(
  db: Db,
  last: Plan | undefined,
  plan: Plan,
  all: ReadonlyMap<string, Asked>,
): Revised | null {
  const asked = last && askedIn(last, all);
  if (!asked) return null;
  const stepsOf = ({ id }: Plan) => stepsOfPlan(db, id).map((step) => toStepView(db, step));
  return compareWithSentBack({ steps: stepsOf(last), asked }, stepsOf(plan));
}

function pendingPermissions(db: Db, promptId: string): Omit<PermissionView, "edit">[] {
  const rows = z.array(PermissionRow).parse(
    db
      .prepare(
        `SELECT * FROM permission_requests
         WHERE prompt_id = ? AND status = 'pending' ORDER BY rowid`,
      )
      .all(promptId),
  );
  return rows.map((request) => ({ ...request, rules: offeredRules(db, request.id) }));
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
