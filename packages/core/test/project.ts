/** A temporary Trama project for the tests of this package and of the plugin. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { decidePlan } from "../src/decisions.ts";
import {
  criteriaOf,
  type Db,
  enableProject,
  finishStep,
  openProjectDb,
  type PlanProposal,
  proposePlan,
  recordPrompt,
  registerSession,
  type Step,
  startStep,
  stepsOfPlan,
} from "../src/index.ts";

export const SESSION = "11111111-1111-4111-8111-111111111111";
export const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";

export type ProposedStep = PlanProposal["steps"][number];
export type TestProject = ReturnType<typeof createProject>;

/** Concurrent tests must pass their own `onFinished`: Vitest cannot tell which one is calling. */
export function createFolder(onFinished: (clean: () => void) => void = onTestFinished): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trama-test-")));
  onFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export function git(root: string, ...args: string[]): string {
  const author = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
  return execFileSync("git", ["-C", root, ...author, ...args], { encoding: "utf8" });
}

export function writeFile(root: string, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export function step(ref: string, more: Partial<ProposedStep> = {}): ProposedStep {
  return {
    ref,
    title: ref,
    description: "",
    kind: "inferred",
    reason: "Needed",
    criteria: ["Works"],
    ...more,
  };
}

/** Closes a step with all of its criteria met. */
export const finish = (db: Db, id: string, sessionId = SESSION) =>
  finishStep(
    db,
    sessionId,
    id,
    criteriaOf(db, id).map((criterion) => ({ id: criterion.id, met: true, evidence: "Seen" })),
  );

export function createProject(options: { git?: boolean } = {}) {
  const root = createFolder();
  if (options.git) git(root, "init", "--quiet");
  enableProject(root, { history: true });
  const db: Db = openProjectDb(root);
  onTestFinished(() => db.close());

  const prompt = (text = "Do the work", sessionId = SESSION) => {
    registerSession(db, sessionId, null);
    return recordPrompt(db, { sessionId, runId: null, text });
  };
  const propose = (steps: ProposedStep[], sessionId = SESSION) => {
    const planId = proposePlan(db, { session_id: sessionId, summary: "Plan", steps });
    const byTitle = new Map(stepsOfPlan(db, planId).map((added) => [added.title, added]));
    return {
      planId,
      steps: [...byTitle.values()],
      id: (title: string) => byTitle.get(title)?.id ?? "",
    };
  };
  const approve = (planId: string, steps: Pick<Step, "id">[] = stepsOfPlan(db, planId)) =>
    decidePlan(db, planId, {
      kind: "approve",
      stepIds: steps.map(({ id }) => id),
      droppedCriteria: [],
    });
  /** A session that is working on an approved step. */
  const work = (scope: string[] = [], sessionId = SESSION) => {
    const promptId = prompt("Do the work", sessionId);
    const plan = propose([step("work", { scope })], sessionId);
    approve(plan.planId);
    startStep(db, sessionId, plan.id("work"));
    return { promptId, stepId: plan.id("work") };
  };
  return { root, db, prompt, propose, approve, work };
}
