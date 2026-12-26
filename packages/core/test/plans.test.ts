import { describe, expect, test } from "vitest";
import { decidePlan } from "../src/decisions.ts";
import {
  activeStep,
  createAppPrompt,
  criteriaOf,
  currentPlans,
  type Db,
  findStep,
  finishPrompt,
  finishStep,
  getPlan,
  getPrompt,
  markDelivered,
  type PlanProposal,
  proposePlan,
  readGraph,
  recordPrompt,
  relatedSteps,
  startStep,
  stepsOfPlan,
  undeliveredPlans,
  unfinishedSteps,
} from "../src/index.ts";
import { createProject, finish, OTHER_SESSION, SESSION, step } from "./project.ts";

const status = (db: Db, id: string) => findStep(db, id)?.status;

describe("proposal", () => {
  test.each<[string, PlanProposal["steps"], RegExp]>([
    ["repeated refs", [step("a"), step("a")], /own ref/],
    ["a dependency on nothing", [step("a", { depends_on: ["ghost"] })], /Fix depends_on/],
    ["a step that depends on itself", [step("a", { depends_on: ["a"] })], /circle: a -> a/],
    [
      "a cycle",
      [
        step("start", { depends_on: ["a"] }),
        step("a", { depends_on: ["b"] }),
        step("b", { depends_on: ["c"] }),
        step("c", { depends_on: ["a"] }),
      ],
      /circle: a -> b -> c -> a/,
    ],
    ["an asked step without a quote", [step("a", { kind: "asked" })], /no prompt_quote/],
    ["an inferred step without a reason", [step("a", { reason: " " })], /no reason/],
    ["a step without criteria", [step("a"), step("b", { criteria: undefined })], /"b" has no crit/],
    ["an empty list of criteria", [step("a", { criteria: [] })], /has no criteria/],
    ["a blank criterion", [step("a", { criteria: [" "] })], /has no criteria/],
    [
      "a constraint without criteria",
      [step("a"), step("limit", { kind: "constraint", criteria: [] })],
      /"limit" has no criteria/,
    ],
    ["only constraints", [step("a", { kind: "constraint" })], /only constraints/],
    ["a negated scope", [step("a", { scope: ["!secret/**"] })], /negated/],
    ["a scope outside the project", [step("a", { scope: ["src/../../x"] })], /relative/],
    ["an absolute scope", [step("a", { scope: ["/etc/**"] })], /relative/],
  ])("refuses %s and stores nothing", (_, steps, message) => {
    const { db, prompt, propose } = createProject();
    prompt();
    expect(() => propose(steps)).toThrow(message);
    expect(db.prepare("SELECT count(*) AS n FROM plans").get()?.n).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM steps").get()?.n).toBe(0);
  });

  test("accepts dependencies in any order, and repeated paths that are not cycles", () => {
    const { db, prompt, propose } = createProject();
    prompt();
    const plan = propose([
      step("end", { depends_on: ["left", "right"] }),
      step("left", { depends_on: ["start"] }),
      step("right", { depends_on: ["start"] }),
      step("start"),
    ]);
    expect(currentPlans(db, SESSION)[0]?.steps[0]?.depends_on).toEqual([
      plan.id("left"),
      plan.id("right"),
    ]);
  });

  test("a quote that is not in the prompt is accepted without a position", () => {
    const { prompt, propose } = createProject();
    prompt("Add a greeting");
    const { steps } = propose([
      step("found", { kind: "asked", prompt_quote: "a greeting" }),
      step("lost", { kind: "asked", prompt_quote: "a farewell" }),
    ]);
    expect(steps.map((added) => [added.quote_start, added.quote_end])).toEqual([
      [4, 14],
      [null, null],
    ]);
  });

  test("needs a prompt, and only one plan waits at a time", () => {
    const { db, prompt, propose } = createProject();
    expect(() => propose([step("a")])).toThrow(/no prompt yet/);
    const promptId = prompt();
    const { planId } = propose([step("a")]);
    expect(getPrompt(db, promptId)?.status).toBe("awaiting_approval");
    expect(() => propose([step("b")])).toThrow(planId);
  });
});

describe("decision", () => {
  test("approving part of a plan skips the rest and drops criteria", () => {
    const { db, prompt, propose } = createProject();
    const promptId = prompt();
    const plan = propose([step("a", { criteria: ["one", "two"] }), step("b")]);
    const dropped = criteriaOf(db, plan.id("a"))[0]?.id ?? "";
    decidePlan(db, plan.planId, {
      kind: "approve",
      stepIds: [plan.id("a")],
      droppedCriteria: [dropped],
    });
    expect(status(db, plan.id("a"))).toBe("approved");
    expect(status(db, plan.id("b"))).toBe("skipped");
    expect(criteriaOf(db, plan.id("a")).map(({ text }) => text)).toEqual(["two"]);
    expect(getPrompt(db, promptId)?.status).toBe("running");
    const [report] = currentPlans(db, SESSION);
    expect(report?.steps.map(({ title }) => title)).toEqual(["a"]);
    expect(report?.left_out).toEqual(["b"]);
  });

  test("a step cannot be approved without the ones it depends on", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt();
    const plan = propose([step("a"), step("b", { depends_on: ["a"] })]);
    expect(() => approve(plan.planId, [{ id: plan.id("b") }])).toThrow(/not approved/);
    expect(getPlan(db, plan.planId).status).toBe("pending");
    expect(status(db, plan.id("b"))).toBe("proposed");
  });

  test("a dependency from an earlier plan counts when it is approved or done", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt();
    const first = propose([step("a"), step("left out")]);
    approve(first.planId, [{ id: first.id("a") }]);
    expect(() => propose([step("b", { depends_on: [first.id("left out")] })])).toThrow(/skipped/);
    const second = propose([step("b", { depends_on: [first.id("a")] })]);
    approve(second.planId);
    expect(status(db, second.id("b"))).toBe("approved");
    expect(stepsOfPlan(db, second.planId)[0]?.ordinal).toBe(3);
  });

  test("approving needs a step that does work, and only steps of the plan", () => {
    const { prompt, propose, approve } = createProject();
    prompt();
    const plan = propose([step("a"), step("limit", { kind: "constraint" })]);
    expect(() => approve(plan.planId, [])).toThrow(/at least one/);
    expect(() => approve(plan.planId, [{ id: plan.id("limit") }])).toThrow(/at least one/);
    expect(() => approve(plan.planId, [{ id: "ghost" }])).toThrow(/not part of this plan/);
  });

  test("changes requested: the revised plan starts its numbers again", () => {
    const { db, prompt, propose } = createProject();
    const promptId = prompt();
    const { planId } = propose([step("a"), step("b")]);
    decidePlan(db, planId, { kind: "request_changes", feedback: "Smaller", notes: [] });
    expect(getPrompt(db, promptId)?.status).toBe("reading");
    expect(currentPlans(db, SESSION)[0]?.feedback).toBe("Smaller");
    const revised = propose([step("c")]);
    expect(revised.steps[0]?.ordinal).toBe(1);
    expect(currentPlans(db, SESSION).map((plan) => plan.plan_id)).toEqual([revised.planId]);
  });

  test("a rejected plan is final", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    const plan = propose([step("a")]);
    decidePlan(db, plan.planId, { kind: "reject" });
    expect(() => approve(plan.planId)).toThrow(/already rejected/);
    expect(() => startStep(db, SESSION, plan.id("a"))).toThrow(/is proposed/);
    expect(() => propose([step("b")])).toThrow(/rejected the plan/);
    finishPrompt(db, promptId, { kind: "completed", answer: "Fine" });
    expect(getPrompt(db, promptId)).toMatchObject({ status: "rejected", answer: "Fine" });
  });

  test("rejecting more work keeps the work already approved", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    approve(propose([step("a")]).planId);
    decidePlan(db, propose([step("b")]).planId, { kind: "reject" });
    expect(getPrompt(db, promptId)?.status).toBe("running");
  });

  test("nobody can decide after Claude stopped waiting", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    const { planId } = propose([step("a")]);
    finishPrompt(db, promptId, { kind: "interrupted" });
    expect(() => approve(planId)).toThrow(/no longer waiting/);
  });

  test("a decision made while Claude was away is delivered once", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt();
    const { planId } = propose([step("a")]);
    expect(undeliveredPlans(db, SESSION)).toEqual([]);
    approve(planId);
    expect(undeliveredPlans(db, SESSION).map((plan) => plan.plan_id)).toEqual([planId]);
    markDelivered(db, planId);
    expect(undeliveredPlans(db, SESSION)).toEqual([]);
  });
});

describe("steps", () => {
  test("a step starts only when it is approved, alone, and after its dependencies", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt();
    const plan = propose([step("a"), step("b", { depends_on: ["a"] }), step("c")]);
    expect(() => startStep(db, SESSION, plan.id("a"))).toThrow(/is proposed/);
    approve(plan.planId);
    expect(() => startStep(db, SESSION, plan.id("b"))).toThrow(/not done: S1/);
    startStep(db, SESSION, plan.id("a"));
    expect(() => startStep(db, SESSION, plan.id("c"))).toThrow(/still active/);
    finish(db, plan.id("a"));
    startStep(db, SESSION, plan.id("b"));
    expect(activeStep(db, SESSION)?.id).toBe(plan.id("b"));
    expect(unfinishedSteps(db, SESSION).map(({ title }) => title)).toEqual(["b", "c"]);
  });

  test("finishing needs evidence for every criterion, and an unmet one fails the step", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    const plan = propose([step("a", { criteria: ["works", "is fast"] })]);
    approve(plan.planId);
    const id = plan.id("a");
    expect(() => finishStep(db, SESSION, id, [])).toThrow(/not the active step/);
    startStep(db, SESSION, id);
    const [works, fast] = criteriaOf(db, id).map((criterion) => criterion.id);
    const met = { id: works ?? "", met: true, evidence: "Ran it" };
    expect(() => finishStep(db, SESSION, id, [met])).toThrow(/"is fast"/);
    finishStep(db, SESSION, id, [met, { id: fast ?? "", met: false, evidence: "Took 9 s" }]);
    expect(status(db, id)).toBe("failed");
    expect(activeStep(db, SESSION)).toBeNull();
    // Another attempt is possible.
    startStep(db, SESSION, id);
    finish(db, id);
    finishPrompt(db, promptId, { kind: "completed", answer: null });
    expect(getPrompt(db, promptId)?.status).toBe("done");
  });

  test("a step whose criteria the user dropped still closes", () => {
    const { db, prompt, propose } = createProject();
    prompt();
    const { planId, id } = propose([step("a")]);
    const droppedCriteria = criteriaOf(db, id("a")).map((criterion) => criterion.id);
    decidePlan(db, planId, { kind: "approve", stepIds: [id("a")], droppedCriteria });
    startStep(db, SESSION, id("a"));
    expect(finishStep(db, SESSION, id("a"), [])).toBe("done");
  });

  test("a plan stored before criteria were required still opens, and its steps close", () => {
    const { db, root, prompt, propose, approve } = createProject();
    const promptId = prompt();
    const { planId, id } = propose([step("a")]);
    db.exec("DELETE FROM criteria");
    expect(readGraph(db, root, promptId).prompts[0]?.steps).toMatchObject([
      { title: "a", criteria: [] },
    ]);
    approve(planId);
    expect(currentPlans(db, SESSION)[0]?.steps).toMatchObject([{ title: "a", criteria: [] }]);
    startStep(db, SESSION, id("a"));
    expect(finishStep(db, SESSION, id("a"), [])).toBe("done");
  });

  test("a constraint authorises nothing, holds nothing back, and closes with evidence", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt();
    const plan = propose([
      step("limit", { kind: "constraint", criteria: ["API unchanged"] }),
      step("a", { depends_on: ["limit"] }),
    ]);
    approve(plan.planId);
    expect(() => startStep(db, SESSION, plan.id("limit"))).toThrow(/is a constraint/);
    startStep(db, SESSION, plan.id("a"));
    finish(db, plan.id("a"));
    expect(unfinishedSteps(db, SESSION).map(({ title }) => title)).toEqual(["limit"]);
    finish(db, plan.id("limit"));
    expect(unfinishedSteps(db, SESSION)).toEqual([]);
  });
});

describe("prompts", () => {
  test("a new prompt withdraws the active step", () => {
    const { db, prompt, work } = createProject();
    const { promptId, stepId } = work();
    prompt("Something else");
    expect(activeStep(db, SESSION)).toBeNull();
    expect(status(db, stepId)).toBe("approved");
    expect(getPrompt(db, promptId)?.status).toBe("interrupted");
    // Picked up again: the earlier prompt closes with its last step.
    startStep(db, SESSION, stepId);
    finish(db, stepId);
    expect(getPrompt(db, promptId)?.status).toBe("done");
  });

  test("a plan keeps waiting when the user writes something else in the terminal", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    const { planId } = propose([step("a")]);
    prompt("Something else");
    expect(getPrompt(db, promptId)?.status).toBe("awaiting_approval");
    approve(planId);
    expect(getPlan(db, planId).status).toBe("approved");
  });

  test("the hook does not duplicate a prompt sent by the app", () => {
    const { db } = createProject();
    const runId = createAppPrompt(db, SESSION, "Add a greeting");
    expect(recordPrompt(db, { sessionId: SESSION, runId, text: "Add a greeting" })).toBe(runId);
    expect(db.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(1);
  });

  test("the final state tells what happened", () => {
    const { db, prompt, propose, approve } = createProject();
    const close = (promptId: string) => {
      finishPrompt(db, promptId, { kind: "completed", answer: "Text" });
      return getPrompt(db, promptId)?.status;
    };
    expect(close(prompt("A question"))).toBe("answered");
    const unfinished = prompt("Work");
    approve(propose([step("a")]).planId);
    expect(close(unfinished)).toBe("interrupted");
  });

  test("plan_get finds earlier steps that share words with the prompt", () => {
    const { db, prompt, propose, approve } = createProject();
    prompt("Login");
    approve(propose([step("Login route with JWT"), step("Unrelated palette")]).planId);
    prompt("Rate limit the login route", OTHER_SESSION);
    expect(
      relatedSteps(db, OTHER_SESSION).map(({ title, prompt: label }) => [label, title]),
    ).toEqual([["P1", "Login route with JWT"]]);
  });
});

test("two sessions keep their own prompt, plan and active step", () => {
  const { db, work, prompt } = createProject();
  const one = work(["a/**"], SESSION);
  const two = work(["b/**"], OTHER_SESSION);
  expect(activeStep(db, SESSION)?.id).toBe(one.stepId);
  expect(activeStep(db, OTHER_SESSION)?.id).toBe(two.stepId);
  expect(() => finish(db, two.stepId, SESSION)).toThrow(/not the active step/);
  prompt("Next", SESSION);
  expect(activeStep(db, OTHER_SESSION)?.id).toBe(two.stepId);
  expect(getPrompt(db, two.promptId)?.status).toBe("running");
});

test("proposePlan is atomic when a later step is invalid", () => {
  const { db, prompt } = createProject();
  prompt();
  const steps = [step("a"), step("b", { depends_on: ["ghost"] })];
  expect(() => proposePlan(db, { session_id: SESSION, summary: "Plan", steps })).toThrow();
  expect(db.prepare("SELECT count(*) AS n FROM steps").get()?.n).toBe(0);
});
