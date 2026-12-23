import { describe, expect, test } from "vitest";
import { decidePlan } from "../src/decisions.ts";
import { currentPlans, getPlan, readGraph, writeFeedback } from "../src/index.ts";
import type { Asked } from "../src/protocol.ts";
import { createProject, type ProposedStep, SESSION, step } from "./project.ts";

type Notes = Record<string, string>;

/** Proposes a plan, sends it back with a note on some steps, by title, and proposes another. */
function revise(
  before: ProposedStep[],
  after: ProposedStep[],
  { feedback = "", notes = {} }: { feedback?: string; notes?: Notes } = {},
) {
  const project = createProject();
  const { db, root, prompt, propose } = project;
  const promptId = prompt("Add a login and protect the admin routes");
  const first = propose(before);
  decidePlan(db, first.planId, {
    kind: "request_changes",
    feedback: feedback || (Object.keys(notes).length === 0 ? "Again" : ""),
    notes: Object.entries(notes).map(([title, text]) => ({ stepId: first.id(title), text })),
  });
  const second = propose(after);
  const graph = () => readGraph(db, root, promptId).prompts[0];
  const revised = graph()?.plans.at(-1)?.revised;
  const change = (title: string) => {
    const found = revised?.steps.find(({ id }) => id === second.id(title));
    return found && [found.change, ...found.parts];
  };
  return { ...project, promptId, first, second, graph, revised, change };
}

describe("what Claude reads", () => {
  const note = (ordinal: number, title: string, text: string): Asked["notes"][number] => ({
    ordinal,
    title,
    text,
    stepId: null,
  });

  test("only the text when no step has a note", () => {
    expect(writeFeedback({ feedback: "Smaller", notes: [] })).toBe("Smaller");
  });

  test("each note with its step, and the others stay when there is nothing else", () => {
    const notes = [note(2, "Login", "Use a cookie\nand not a header"), note(4, "Docs", "Shorter")];
    expect(writeFeedback({ feedback: "", notes })).toBe(
      `Change only these steps, and keep the others as they are.

S2 "Login":
Use a cookie
and not a header

S4 "Docs":
Shorter`,
    );
  });

  test("with a text about the whole plan, nothing says that the others stay", () => {
    expect(writeFeedback({ feedback: "Smaller steps", notes: [note(1, "Login", "Split")] })).toBe(
      'Smaller steps\n\nAbout single steps:\n\nS1 "Login":\nSplit',
    );
  });
});

describe("a plan that is sent back", () => {
  test("keeps each note with its step, in the order of the plan", () => {
    const { db, root, prompt, propose } = createProject();
    const promptId = prompt();
    const plan = propose([step("a"), step("b"), step("c")]);
    decidePlan(db, plan.planId, {
      kind: "request_changes",
      feedback: "Faster",
      notes: [
        { stepId: plan.id("c"), text: "Third" },
        { stepId: plan.id("a"), text: "First" },
      ],
    });
    const [view] = readGraph(db, root, promptId).prompts[0]?.plans ?? [];
    expect(view).toMatchObject({ status: "changes_requested", revised: null });
    expect(view?.asked).toEqual({
      feedback: "Faster",
      notes: [
        { ordinal: 1, title: "a", text: "First", stepId: plan.id("a") },
        { ordinal: 3, title: "c", text: "Third", stepId: plan.id("c") },
      ],
    });
    expect(currentPlans(db, SESSION)[0]?.feedback).toBe(
      'Faster\n\nAbout single steps:\n\nS1 "a":\nFirst\n\nS3 "c":\nThird',
    );
  });

  test("a note on a step of another plan changes nothing", () => {
    const { db, prompt, propose } = createProject();
    prompt();
    const plan = propose([step("a")]);
    const notes = [{ stepId: "ghost", text: "Boo" }];
    expect(() =>
      decidePlan(db, plan.planId, { kind: "request_changes", feedback: "", notes }),
    ).toThrow(/not part of this plan/);
    expect(getPlan(db, plan.planId).status).toBe("pending");
    expect(db.prepare("SELECT count(*) AS n FROM events").get()?.n).toBe(0);
  });

  test("one of version 0.4.0, which kept only the text, still says what was asked", () => {
    const { db, graph } = revise([step("a")], [step("a")]);
    db.exec("DELETE FROM events");
    expect(graph()?.plans[0]?.revised?.asked).toEqual({ feedback: "Again", notes: [] });
  });
});

describe("the next plan", () => {
  test("says which steps are new, different, the same and gone", () => {
    const { revised, change, second } = revise(
      [step("model"), step("route", { criteria: ["one"] }), step("docs")],
      [
        step("model", { reason: "In other words" }),
        step("route", { criteria: ["one", "two"], scope: ["src/**"] }),
        step("tests"),
      ],
      { notes: { route: "Two criteria", docs: "Not now" } },
    );
    expect(change("model")).toEqual(["same"]);
    expect(change("route")).toEqual(["changed", "scope", "criteria"]);
    expect(change("tests")).toEqual(["new"]);
    expect(revised?.gone).toEqual([{ ordinal: 3, title: "docs" }]);
    expect(revised?.asked.notes).toEqual([
      { ordinal: 2, title: "route", text: "Two criteria", stepId: second.id("route") },
      { ordinal: 3, title: "docs", text: "Not now", stepId: null },
    ]);
  });

  test("spaces, capitals and the order of the scope are not a difference", () => {
    const { change } = revise(
      [step("a", { title: "Add  a login", description: "One\nroute", scope: ["b", "a"] })],
      [step("a", { title: "add a Login", description: "one route ", scope: ["a", "b"] })],
    );
    expect(change("add a Login")).toEqual(["same"]);
  });

  test("a dependency is the same when it goes to the step that took the place", () => {
    const { change } = revise(
      [step("a"), step("b"), step("c", { depends_on: ["a"] }), step("d", { depends_on: ["a"] })],
      [step("b"), step("a"), step("c", { depends_on: ["a"] }), step("d", { depends_on: ["b"] })],
    );
    expect(change("c")).toEqual(["same"]);
    expect(change("d")).toEqual(["changed", "dependencies"]);
  });

  test("a step with another title is found by its words of the prompt or its description", () => {
    const quoted = { kind: "asked", prompt_quote: "Add a login" } as const;
    const { change, revised } = revise(
      [step("Login", quoted), step("Hashes", { description: "Adds a column" }), step("Docs")],
      [step("Sign in", quoted), step("Columns", { description: "Adds a column" }), step("Guide")],
      { notes: { Login: "Call it sign in" } },
    );
    expect(change("Sign in")).toEqual(["changed", "title"]);
    expect(change("Columns")).toEqual(["changed", "title"]);
    // Nothing says that the guide is what the docs were.
    expect(change("Guide")).toEqual(["new"]);
    expect(revised?.gone).toEqual([{ ordinal: 3, title: "Docs" }]);
    expect(revised?.asked.notes[0]).toMatchObject({
      title: "Login",
      stepId: revised?.steps[0]?.id,
    });
  });

  test("two steps with the same title say nothing, instead of a guess", () => {
    const { revised } = revise(
      [step("a", { title: "Tests" }), step("b", { title: "Tests" })],
      [step("a", { title: "Tests" }), step("c")],
    );
    expect(revised?.steps.map(({ change }) => change)).toEqual([null, "new"]);
    expect(revised?.gone).toEqual([]);
  });

  test("is compared with the last one only, and only after changes were asked for", () => {
    const { db, second, propose, approve, graph } = revise([step("a")], [step("b")]);
    decidePlan(db, second.planId, { kind: "request_changes", feedback: "Once more", notes: [] });
    const third = propose([step("b"), step("c")]);
    expect(graph()?.plans[0]?.revised).toMatchObject({
      asked: { feedback: "Once more" },
      steps: [{ change: "same" }, { change: "new" }],
      gone: [],
    });
    approve(third.planId);
    propose([step("more")]);
    expect(graph()?.plans.map(({ revised }) => revised === null)).toEqual([false, true]);
  });
});
