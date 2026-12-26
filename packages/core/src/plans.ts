import { ulid } from "ulid";
import { z } from "zod";
import { type Db, transaction } from "./db.ts";
import {
  type CriterionResult,
  type PlanProposal,
  PlanStatus,
  RuleError,
  StepKind,
  StepStatus,
} from "./model.ts";
import {
  acceptedStepStates,
  currentPrompt,
  finishPrompt,
  getPrompt,
  setPromptStatus,
} from "./prompts.ts";
import { Asked } from "./protocol.ts";
import { checkScope } from "./scope.ts";
import { getSession, recordEvent } from "./sessions.ts";

const PlanRow = z.object({
  id: z.string(),
  prompt_id: z.string(),
  revision: z.number(),
  status: PlanStatus,
  summary: z.string(),
  feedback: z.string().nullable(),
});
export type Plan = z.infer<typeof PlanRow>;

export const StepRow = z.object({
  id: z.string(),
  prompt_id: z.string(),
  plan_id: z.string(),
  ordinal: z.number(),
  title: z.string(),
  description: z.string(),
  kind: StepKind,
  reason: z.string().nullable(),
  quote_start: z.number().nullable(),
  quote_end: z.number().nullable(),
  scope: z.string().transform((json) => z.array(z.string()).parse(JSON.parse(json))),
  status: StepStatus,
  started_at: z.number().nullable(),
  finished_at: z.number().nullable(),
});
export type Step = z.infer<typeof StepRow>;

const CriterionRow = z.object({
  id: z.string(),
  step_id: z.string(),
  text: z.string(),
  met: z
    .number()
    .nullable()
    .transform((met) => (met === null ? null : met === 1)),
  evidence: z.string().nullable(),
});
export type Criterion = z.infer<typeof CriterionRow>;

/** What Claude sees of a plan. */
export type PlanReport = {
  plan_id: string;
  status: PlanStatus;
  summary: string;
  feedback: string | null;
  /** Titles of the steps the user did not approve. */
  left_out: string[];
  steps: {
    id: string;
    label: string;
    title: string;
    kind: StepKind;
    status: StepStatus;
    depends_on: string[];
    scope: string[];
    criteria: { id: string; text: string; met: boolean | null }[];
  }[];
};

/** Stores a pending plan for the session's current prompt and returns its id. */
export function proposePlan(db: Db, proposal: PlanProposal): string {
  checkProposal(proposal);
  return transaction(db, () => {
    checkRunIsOpen(db, proposal.session_id);
    const prompt = currentPrompt(db, proposal.session_id);
    if (!prompt) {
      throw new RuleError(
        "This session has no prompt yet. Wait for the user to ask for something.",
      );
    }
    if (prompt.status === "rejected") {
      throw new RuleError(
        "The user rejected the plan for this prompt. Stop here and wait for a new prompt.",
      );
    }
    const waiting = plansOf(db, prompt.id).find((plan) => plan.status === "pending");
    if (waiting) {
      throw new RuleError(
        `This prompt already has a plan waiting for the user. Call plan_wait with plan_id "${waiting.id}".`,
      );
    }

    const planId = ulid();
    db.prepare(
      `INSERT INTO plans (id, prompt_id, revision, summary, status, created_at)
       VALUES (?, ?, (SELECT count(*) + 1 FROM plans WHERE prompt_id = ?), ?, 'pending', ?)`,
    ).run(planId, prompt.id, prompt.id, proposal.summary, Date.now());
    insertSteps(db, { id: planId, promptId: prompt.id, promptText: prompt.text }, proposal.steps);
    setPromptStatus(db, prompt.id, "awaiting_approval");
    return planId;
  });
}

function insertSteps(
  db: Db,
  plan: { id: string; promptId: string; promptText: string },
  steps: PlanProposal["steps"],
): void {
  // Steps of plans that were sent back or rejected do not use up numbers.
  const first =
    Number(
      db
        .prepare(
          `SELECT count(*) AS n FROM steps JOIN plans ON plans.id = steps.plan_id
           WHERE steps.prompt_id = ? AND plans.status = 'approved'`,
        )
        .get(plan.promptId)?.n,
    ) + 1;

  const added = steps.map((step) => ({ ...step, id: ulid() }));
  const idByRef = new Map(added.map((step) => [step.ref, step.id]));
  for (const [index, step] of added.entries()) {
    const quote = locateQuote(plan.promptText, step.prompt_quote);
    db.prepare(
      `INSERT INTO steps (id, prompt_id, plan_id, ordinal, title, description, kind, reason,
         quote_start, quote_end, scope, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed')`,
    ).run(
      step.id,
      plan.promptId,
      plan.id,
      first + index,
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
        step.id,
        text,
      );
    }
  }

  // Second pass: a step may depend on one that comes later in the list.
  for (const step of added) {
    for (const dependency of step.depends_on ?? []) {
      const dependsOn = idByRef.get(dependency) ?? earlierStep(db, step.ref, dependency);
      db.prepare("INSERT OR IGNORE INTO step_deps (step_id, depends_on_id) VALUES (?, ?)").run(
        step.id,
        dependsOn,
      );
    }
  }
}

function earlierStep(db: Db, ref: string, id: string): string {
  const step = findStep(db, id);
  if (!step) {
    throw new RuleError(
      `Step "${ref}" depends on "${id}", which is neither a ref in this plan nor the id of an earlier step. Fix depends_on and call plan_propose again.`,
    );
  }
  const isImported = getPrompt(db, step.prompt_id)?.imported;
  if (!(isImported ? ["done"] : ["approved", "running", "done"]).includes(step.status)) {
    throw new RuleError(
      `Step "${ref}" depends on "${step.title}", which is ${step.status} and will not be completed. Remove it from depends_on, or include that work in this plan.`,
    );
  }
  if (isUndone(db, step.id)) {
    throw new RuleError(
      `Step "${ref}" depends on "${step.title}", but the user undid it, so its code is gone. Remove it from depends_on, or include that work in this plan.`,
    );
  }
  return step.id;
}

export function getPlan(db: Db, planId: string): Plan {
  const row = db.prepare("SELECT * FROM plans WHERE id = ?").get(planId);
  if (!row) {
    throw new RuleError(`There is no plan "${planId}". Call plan_get to see the current one.`);
  }
  return PlanRow.parse(row);
}

/** Oldest first. */
export function plansOf(db: Db, promptId: string): Plan[] {
  return z
    .array(PlanRow)
    .parse(db.prepare("SELECT * FROM plans WHERE prompt_id = ? ORDER BY revision").all(promptId));
}

const AskedEvent = Asked.extend({ planId: z.string() });

/** The text that Claude reads is in the plan. This keeps each note with its step, for the app. */
export function recordAsked(db: Db, plan: Plan, asked: Asked): void {
  const detail: z.infer<typeof AskedEvent> = { planId: plan.id, ...asked };
  recordEvent(db, {
    kind: "plan.asked",
    detail: JSON.stringify(detail),
    promptId: plan.prompt_id,
  });
}

/** What the user asked to change in each plan of a prompt, by plan. */
export function askedOf(db: Db, promptId: string): Map<string, Asked> {
  return new Map(
    db
      .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = 'plan.asked'")
      .all(promptId)
      .map((row) => {
        const { planId, ...asked } = AskedEvent.parse(JSON.parse(String(row.detail)));
        return [planId, asked];
      }),
  );
}

export function stepsOfPlan(db: Db, planId: string): Step[] {
  return z
    .array(StepRow)
    .parse(db.prepare("SELECT * FROM steps WHERE plan_id = ? ORDER BY ordinal").all(planId));
}

export function findStep(db: Db, stepId: string): Step | null {
  const row = db.prepare("SELECT * FROM steps WHERE id = ?").get(stepId);
  return row ? StepRow.parse(row) : null;
}

/** Whether the user undid everything that the step changed. */
export function isUndone(db: Db, stepId: string): boolean {
  const row = db
    .prepare("SELECT count(*) AS n, count(undone_at) AS undone FROM changes WHERE step_id = ?")
    .get(stepId);
  return Number(row?.n) > 0 && row?.n === row?.undone;
}

export function dependenciesOf(db: Db, stepId: string): Step[] {
  return z.array(StepRow).parse(
    db
      .prepare(
        `SELECT steps.* FROM step_deps JOIN steps ON steps.id = depends_on_id
           WHERE step_id = ? ORDER BY step_deps.rowid`,
      )
      .all(stepId),
  );
}

export function criteriaOf(db: Db, stepId: string): Criterion[] {
  return z
    .array(CriterionRow)
    .parse(db.prepare("SELECT * FROM criteria WHERE step_id = ? ORDER BY rowid").all(stepId));
}

export function reportPlan(db: Db, planId: string): PlanReport {
  const plan = getPlan(db, planId);
  const steps = stepsOfPlan(db, planId);
  return {
    plan_id: plan.id,
    status: plan.status,
    summary: plan.summary,
    feedback: plan.feedback,
    left_out: steps.filter(({ status }) => status === "skipped").map(({ title }) => title),
    steps: steps
      .filter(({ status }) => status !== "skipped")
      .map((step) => ({
        id: step.id,
        label: `S${step.ordinal}`,
        title: step.title,
        kind: step.kind,
        status: step.status,
        depends_on: dependenciesOf(db, step.id).map(({ id }) => id),
        scope: step.scope,
        criteria: criteriaOf(db, step.id).map(({ id, text, met }) => ({ id, text, met })),
      })),
  };
}

/** Every plan of the session's current prompt that still counts: the approved ones and the last. */
export function currentPlans(db: Db, sessionId: string): PlanReport[] {
  const prompt = currentPrompt(db, sessionId);
  if (!prompt) return [];
  return plansOf(db, prompt.id)
    .filter((plan, index, all) => plan.status === "approved" || index === all.length - 1)
    .map((plan) => reportPlan(db, plan.id));
}

const RelatedRow = z.object({
  id: z.string(),
  prompt: z.number(),
  title: z.string(),
  description: z.string(),
  status: StepStatus,
  files: z.string().nullable(),
});
export type RelatedStep = { id: string; prompt: string; title: string; status: StepStatus };

/** Accepted steps of earlier prompts that share words with the current one, best match first. */
export function relatedSteps(db: Db, sessionId: string): RelatedStep[] {
  const prompt = currentPrompt(db, sessionId);
  if (!prompt) return [];
  const wanted = words(prompt.text);
  const rows = db
    .prepare(
      `SELECT steps.id, prompts.number AS prompt, steps.title, steps.description, steps.status,
         (SELECT group_concat(DISTINCT file) FROM changes WHERE step_id = steps.id) AS files
       FROM steps JOIN prompts ON prompts.id = steps.prompt_id
       WHERE prompts.id < ?
         AND (steps.status = 'done' OR (steps.status IN ('approved', 'running') AND NOT imported))
         -- What the user undid is not there any more.
         AND (NOT EXISTS (SELECT 1 FROM changes WHERE step_id = steps.id)
           OR EXISTS (SELECT 1 FROM changes WHERE step_id = steps.id AND undone_at IS NULL))
       ORDER BY prompts.id DESC, steps.rowid DESC LIMIT 200`,
    )
    .all(prompt.id);
  return z
    .array(RelatedRow)
    .parse(rows)
    .map((step) => {
      const own = words(`${step.title} ${step.description} ${step.files ?? ""}`);
      return { step, shared: [...wanted].filter((word) => own.has(word)).length };
    })
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, 10)
    .map(({ step }) => ({
      id: step.id,
      prompt: `P${step.prompt}`,
      title: step.title,
      status: step.status,
    }));
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
}

export function startStep(db: Db, sessionId: string, stepId: string): void {
  transaction(db, () => {
    const step = checkCanStart(db, sessionId, stepId);
    db.prepare(
      `UPDATE steps SET status = 'running', started_at = coalesce(started_at, ?), finished_at = NULL
       WHERE id = ?`,
    ).run(Date.now(), step.id);
    db.prepare("UPDATE sessions SET active_step_id = ? WHERE id = ?").run(step.id, sessionId);
  });
}

/** Whether `startStep` would accept it: the user approved it, and it is its turn. */
export function canStartStep(db: Db, sessionId: string, stepId: string): boolean {
  try {
    checkCanStart(db, sessionId, stepId);
    return true;
  } catch (error) {
    if (error instanceof RuleError) return false;
    throw error;
  }
}

function checkCanStart(db: Db, sessionId: string, stepId: string): Step {
  const step = requireStep(db, stepId);
  if (!getSession(db, sessionId)) {
    throw new RuleError("Trama does not know this session. Ask the user to type /trama:on.");
  }
  checkRunIsOpen(db, sessionId);
  if (step.kind === "constraint") {
    throw new RuleError(
      `"${step.title}" is a constraint: respect it while you work on the other steps, then call step_finish on it with the evidence.`,
    );
  }
  if (!["approved", "running", "failed"].includes(step.status)) {
    throw new RuleError(
      `Step "${step.title}" is ${step.status}. Only an approved step can start: call plan_propose for new work, or plan_wait if the plan is still pending.`,
    );
  }
  const active = activeStep(db, sessionId);
  if (active && active.id !== step.id) {
    throw new RuleError(
      `Step "${active.title}" (${active.id}) is still active. Call step_finish on it before you start another one.`,
    );
  }
  const missing = dependenciesOf(db, step.id).filter(
    // A constraint is only checked at the end, so it cannot hold back other steps.
    (dependency) => dependency.kind !== "constraint" && dependency.status !== "done",
  );
  if (missing.length > 0) {
    throw new RuleError(
      `Step "${step.title}" depends on steps that are not done: ${missing.map(describe).join(", ")}. Finish them first.`,
    );
  }
  return step;
}

/** Closes a step. It is `failed` when a criterion was not met. */
export function finishStep(
  db: Db,
  sessionId: string,
  stepId: string,
  results: readonly CriterionResult[],
): StepStatus {
  return transaction(db, () => {
    const step = requireStep(db, stepId);
    const ready =
      step.kind === "constraint"
        ? ["approved", "failed"].includes(step.status)
        : activeStep(db, sessionId)?.id === step.id;
    if (!ready) {
      throw new RuleError(
        step.kind === "constraint"
          ? `Constraint "${step.title}" is ${step.status}, so there is nothing to finish.`
          : `Step "${step.title}" is not the active step. Call step_start on it first.`,
      );
    }

    const evidence = new Map(results.map((result) => [result.id, result]));
    const criteria = criteriaOf(db, step.id);
    const unanswered = criteria.filter(({ id }) => !evidence.has(id));
    if (unanswered.length > 0) {
      const list = unanswered.map(({ id, text }) => `"${text}" (${id})`).join(", ");
      throw new RuleError(`Say whether these criteria were met, with evidence: ${list}.`);
    }

    let status: StepStatus = "done";
    for (const { id } of criteria) {
      const result = evidence.get(id);
      if (!result) continue;
      if (!result.met) status = "failed";
      db.prepare("UPDATE criteria SET met = ?, evidence = ? WHERE id = ?").run(
        result.met ? 1 : 0,
        result.evidence,
        id,
      );
    }
    db.prepare("UPDATE steps SET status = ?, finished_at = ? WHERE id = ?").run(
      status,
      Date.now(),
      step.id,
    );
    if (step.kind !== "constraint") {
      db.prepare("UPDATE sessions SET active_step_id = NULL WHERE id = ?").run(sessionId);
    }
    closeEarlierPrompt(db, sessionId, step.prompt_id);
    return status;
  });
}

/** `Stop` closes the current prompt. One that was picked up again later closes with its last step. */
function closeEarlierPrompt(db: Db, sessionId: string, promptId: string): void {
  if (currentPrompt(db, sessionId)?.id === promptId) return;
  if (getPrompt(db, promptId)?.status === "awaiting_approval") return;
  if (acceptedStepStates(db, promptId).every((status) => status === "done")) {
    finishPrompt(db, promptId, { kind: "completed", answer: null });
  }
}

/** The step that authorises edits in this session, or null. */
export function activeStep(db: Db, sessionId: string): Step | null {
  const stepId = getSession(db, sessionId)?.active_step_id;
  const step = stepId ? findStep(db, stepId) : null;
  return step?.status === "running" ? step : null;
}

/** Accepted work that Claude has not closed: from the current prompt, plus the active step. */
export function unfinishedSteps(db: Db, sessionId: string): Step[] {
  return z.array(StepRow).parse(
    db
      .prepare(
        `SELECT * FROM steps
           WHERE (prompt_id = ? AND status IN ('approved', 'running')) OR (id = ? AND status = 'running')
           ORDER BY rowid`,
      )
      .all(currentPrompt(db, sessionId)?.id ?? null, activeStep(db, sessionId)?.id ?? null),
  );
}

export function markDelivered(db: Db, planId: string): void {
  db.prepare(
    "UPDATE plans SET delivered_at = ? WHERE id = ? AND status <> 'pending' AND delivered_at IS NULL",
  ).run(Date.now(), planId);
}

/** Plans the user decided while Claude was not waiting for them. */
export function undeliveredPlans(db: Db, sessionId: string): PlanReport[] {
  return db
    .prepare(
      `SELECT plans.id FROM plans JOIN prompts ON prompts.id = plans.prompt_id
       WHERE prompts.session_id = ? AND plans.status <> 'pending' AND plans.delivered_at IS NULL
       ORDER BY plans.rowid`,
    )
    .all(sessionId)
    .map((row) => reportPlan(db, String(row.id)));
}

export function describe(step: Pick<Step, "id" | "ordinal" | "title">): string {
  return `S${step.ordinal} "${step.title}" (${step.id})`;
}

/** Claude survives a crash of the app. Once the app has closed its prompt, it must not go on. */
function checkRunIsOpen(db: Db, sessionId: string): void {
  if (isRunClosed(db, sessionId)) {
    throw new RuleError("This prompt was closed in Trama. Stop here and do not change any file.");
  }
}

export function isRunClosed(db: Db, sessionId: string): boolean {
  const prompt = currentPrompt(db, sessionId);
  return prompt?.source === "app" && prompt.finished_at !== null;
}

/** A step to work on. The files of the history may say "approved", but the user did not say it here. */
function requireStep(db: Db, stepId: string): Step {
  const step = findStep(db, stepId);
  if (!step) throw new RuleError(`There is no step "${stepId}". Call plan_get to see the ids.`);
  if (getPrompt(db, step.prompt_id)?.imported) {
    throw new RuleError(
      `Step "${step.title}" comes from the history of the repository, and the user did not approve it here. Call plan_propose for this work.`,
    );
  }
  return step;
}

function checkProposal(proposal: PlanProposal): void {
  const steps = new Map<string, PlanProposal["steps"][number]>();
  for (const step of proposal.steps) {
    if (steps.has(step.ref)) {
      throw new RuleError(`Two steps use the ref "${step.ref}". Give each step its own ref.`);
    }
    steps.set(step.ref, step);
    if (step.kind === "asked" && !step.prompt_quote?.trim()) {
      throw new RuleError(
        `Step "${step.ref}" is "asked" but has no prompt_quote. Copy the exact words from the prompt, or use kind "inferred" with a reason.`,
      );
    }
    if (step.kind === "inferred" && !step.reason?.trim()) {
      throw new RuleError(
        `Step "${step.ref}" is "inferred" but has no reason. Say why it is needed.`,
      );
    }
    if (!step.criteria?.some((text) => text.trim())) {
      throw new RuleError(
        `Step "${step.ref}" has no criteria. Add at least one outcome that you can verify when the step ends, and call plan_propose again.`,
      );
    }
    checkScope(step.ref, step.scope ?? []);
  }
  if (proposal.steps.every((step) => step.kind === "constraint")) {
    throw new RuleError("The plan has only constraints. Add the steps that do the work.");
  }

  const cycle = findCycle(new Map([...steps].map(([ref, step]) => [ref, step.depends_on ?? []])));
  if (cycle) {
    throw new RuleError(
      `These steps depend on each other in a circle: ${cycle.join(" -> ")}. Remove one of the dependencies.`,
    );
  }
}

/** Keys of a dependency cycle, starting and ending with the same one, or null. */
export function findCycle(steps: ReadonlyMap<string, readonly string[]>): string[] | null {
  const finished = new Set<string>();
  const visit = (ref: string, trail: string[]): string[] | null => {
    const start = trail.indexOf(ref);
    if (start !== -1) return [...trail.slice(start), ref];
    if (finished.has(ref)) return null;
    for (const dependency of steps.get(ref) ?? []) {
      const cycle = visit(dependency, [...trail, ref]);
      if (cycle) return cycle;
    }
    finished.add(ref);
    return null;
  };
  for (const ref of steps.keys()) {
    const cycle = visit(ref, []);
    if (cycle) return cycle;
  }
  return null;
}

/** Null when the quote is not in the prompt: the interface must never mark the wrong place. */
function locateQuote(text: string, quote: string | undefined) {
  if (!quote) return null;
  const start = text.indexOf(quote);
  return start === -1 ? null : { start, end: start + quote.length };
}
