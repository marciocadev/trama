import picomatch from "picomatch";
import { ulid } from "ulid";
import { z } from "zod";
import { type Db, transaction } from "./db.ts";
import {
  type CriterionResult,
  type PlanProposal,
  PlanStatus,
  type PlanView,
  RuleError,
  StepStatus,
} from "./model.ts";
import { currentPrompt, getSession } from "./sessions.ts";

const PlanRow = z.object({
  id: z.string(),
  status: PlanStatus,
  summary: z.string(),
  feedback: z.string().nullable(),
});

const StepRow = z.object({
  id: z.string(),
  prompt_id: z.string(),
  ordinal: z.number(),
  title: z.string(),
  status: StepStatus,
  scope: z.string().transform((json) => z.array(z.string()).parse(JSON.parse(json))),
});
type Step = z.infer<typeof StepRow>;

const CriterionRow = z.object({
  id: z.string(),
  text: z.string(),
  met: z.number().transform((met) => met === 1),
});

/** Stores a pending plan for the session's current prompt and returns its id. */
export function proposePlan(db: Db, proposal: PlanProposal): string {
  checkProposal(proposal);
  return transaction(db, () => {
    const prompt = currentPrompt(db, proposal.session_id);
    if (!prompt) {
      throw new RuleError(
        "This session has no prompt yet. Wait for the user to ask for something.",
      );
    }

    const planId = ulid();
    const now = Date.now();
    db.prepare(
      `INSERT INTO plans (id, prompt_id, revision, summary, status, created_at)
       VALUES (?, ?, (SELECT count(*) + 1 FROM plans WHERE prompt_id = ?), ?, 'pending', ?)`,
    ).run(planId, prompt.id, prompt.id, proposal.summary, now);

    const idByRef = new Map(proposal.steps.map((step) => [step.ref, ulid()]));
    for (const step of proposal.steps) {
      const quote = locateQuote(prompt.text, step.prompt_quote);
      const stepId = idByRef.get(step.ref) ?? ulid();
      db.prepare(
        `INSERT INTO steps (id, prompt_id, plan_id, ordinal, title, description, kind, reason,
           quote_start, quote_end, scope, status)
         VALUES (?, ?, ?, (SELECT count(*) + 1 FROM steps WHERE prompt_id = ?), ?, ?, ?, ?, ?, ?, ?,
           'proposed')`,
      ).run(
        stepId,
        prompt.id,
        planId,
        prompt.id,
        step.title,
        step.description,
        step.kind,
        step.reason ?? null,
        quote?.start ?? null,
        quote?.end ?? null,
        JSON.stringify(step.scope ?? []),
      );
      for (const text of step.criteria ?? []) {
        db.prepare("INSERT INTO criteria (id, step_id, text) VALUES (?, ?, ?)").run(
          ulid(),
          stepId,
          text,
        );
      }
    }

    // Second pass: a step may depend on one that comes later in the list.
    for (const step of proposal.steps) {
      for (const dependency of step.depends_on ?? []) {
        const dependsOn = idByRef.get(dependency) ?? findStep(db, dependency)?.id;
        if (!dependsOn) {
          throw new RuleError(
            `Step "${step.ref}" depends on "${dependency}", which is neither a ref in this plan nor the id of an earlier step. Fix depends_on and call plan_propose again.`,
          );
        }
        db.prepare("INSERT OR IGNORE INTO step_deps (step_id, depends_on_id) VALUES (?, ?)").run(
          idByRef.get(step.ref) ?? null,
          dependsOn,
        );
      }
    }

    db.prepare("UPDATE prompts SET status = 'awaiting_approval' WHERE id = ?").run(prompt.id);
    return planId;
  });
}

export function getPlan(db: Db, planId: string): PlanView {
  const row = db.prepare("SELECT * FROM plans WHERE id = ?").get(planId);
  if (!row)
    throw new RuleError(`There is no plan "${planId}". Call plan_get to see the current one.`);
  const plan = PlanRow.parse(row);
  const steps = z
    .array(StepRow)
    .parse(db.prepare("SELECT * FROM steps WHERE plan_id = ? ORDER BY ordinal").all(planId));
  return {
    plan_id: plan.id,
    status: plan.status,
    summary: plan.summary,
    feedback: plan.feedback,
    steps: steps.map((step) => ({
      id: step.id,
      label: `S${step.ordinal}`,
      title: step.title,
      status: step.status,
      scope: step.scope,
      criteria: z
        .array(CriterionRow)
        .parse(db.prepare("SELECT * FROM criteria WHERE step_id = ? ORDER BY id").all(step.id)),
    })),
  };
}

/** The latest plan of the session's current prompt. */
export function latestPlan(db: Db, sessionId: string): PlanView | null {
  const prompt = currentPrompt(db, sessionId);
  if (!prompt) return null;
  const row = db
    .prepare("SELECT id FROM plans WHERE prompt_id = ? ORDER BY revision DESC LIMIT 1")
    .get(prompt.id);
  return row ? getPlan(db, z.object({ id: z.string() }).parse(row).id) : null;
}

export function startStep(db: Db, sessionId: string, stepId: string): void {
  transaction(db, () => {
    if (!getSession(db, sessionId)) {
      throw new RuleError("Trama does not know this session. Ask the user to type /trama:on.");
    }
    const step = findStep(db, stepId);
    if (!step) throw new RuleError(`There is no step "${stepId}". Call plan_get to see the ids.`);
    if (step.status !== "approved" && step.status !== "running") {
      throw new RuleError(
        `Step "${step.title}" is ${step.status}. Only an approved step can start: call plan_propose for new work, or plan_wait if the plan is still pending.`,
      );
    }
    db.prepare(
      "UPDATE steps SET status = 'running', started_at = coalesce(started_at, ?) WHERE id = ?",
    ).run(Date.now(), step.id);
    db.prepare("UPDATE sessions SET active_step_id = ? WHERE id = ?").run(step.id, sessionId);
  });
}

export function finishStep(
  db: Db,
  sessionId: string,
  stepId: string,
  results: readonly CriterionResult[],
): void {
  transaction(db, () => {
    const step = activeStep(db, sessionId);
    if (step?.id !== stepId) {
      throw new RuleError(`Step "${stepId}" is not the active step. Call step_start on it first.`);
    }
    for (const result of results) {
      db.prepare("UPDATE criteria SET met = ?, evidence = ? WHERE id = ? AND step_id = ?").run(
        result.met ? 1 : 0,
        result.evidence,
        result.id,
        stepId,
      );
    }
    db.prepare("UPDATE steps SET status = 'done', finished_at = ? WHERE id = ?").run(
      Date.now(),
      stepId,
    );
    db.prepare("UPDATE sessions SET active_step_id = NULL WHERE id = ?").run(sessionId);
  });
}

/** The step that authorises edits in this session, or null. */
export function activeStep(db: Db, sessionId: string): Step | null {
  const stepId = getSession(db, sessionId)?.active_step_id;
  const step = stepId ? findStep(db, stepId) : null;
  return step?.status === "running" ? step : null;
}

/** `path` is relative to the project. A step without a scope covers the whole project. */
export function isInScope(step: Pick<Step, "scope">, path: string | null): boolean {
  if (path === null) return false;
  return step.scope.length === 0 || picomatch.isMatch(path, step.scope, { dot: true });
}

export function recordChange(
  db: Db,
  change: {
    step: Step | null;
    sessionId: string;
    toolUseId: string;
    file: string;
    operation: "created" | "modified";
    outOfScope: boolean;
  },
): void {
  const promptId = change.step?.prompt_id ?? currentPrompt(db, change.sessionId)?.id ?? null;
  db.prepare(
    `INSERT INTO changes (id, prompt_id, step_id, session_id, tool_use_id, file, operation,
       out_of_scope, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ulid(),
    promptId,
    change.step?.id ?? null,
    change.sessionId,
    change.toolUseId,
    change.file,
    change.operation,
    change.outOfScope ? 1 : 0,
    Date.now(),
  );
}

function findStep(db: Db, stepId: string): Step | null {
  const row = db.prepare("SELECT * FROM steps WHERE id = ?").get(stepId);
  return row ? StepRow.parse(row) : null;
}

function checkProposal(proposal: PlanProposal): void {
  const refs = new Set<string>();
  for (const step of proposal.steps) {
    if (refs.has(step.ref)) {
      throw new RuleError(`Two steps use the ref "${step.ref}". Give each step its own ref.`);
    }
    refs.add(step.ref);
    if (step.kind === "asked" && !step.prompt_quote) {
      throw new RuleError(
        `Step "${step.ref}" is "asked" but has no prompt_quote. Copy the exact words from the prompt, or use kind "inferred" with a reason.`,
      );
    }
    if (step.kind === "inferred" && !step.reason) {
      throw new RuleError(
        `Step "${step.ref}" is "inferred" but has no reason. Say why it is needed.`,
      );
    }
  }
}

/** Null when the quote is not in the prompt: the interface must never mark the wrong place. */
function locateQuote(text: string, quote: string | undefined) {
  if (!quote) return null;
  const start = text.indexOf(quote);
  return start === -1 ? null : { start, end: start + quote.length };
}
