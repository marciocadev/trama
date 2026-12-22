import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { decidePlan } from "../src/decisions.ts";
import {
  activeStep,
  createAppPrompt,
  type Db,
  enableProject,
  finishStep,
  getPlan,
  isInScope,
  openProjectDb,
  type PlanProposal,
  proposePlan,
  recordPrompt,
  registerSession,
  startStep,
} from "../src/index.ts";

const SESSION = "session-1";
let root: string;
let db: Db;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "trama-core-"));
  enableProject(root, { history: true });
  db = openProjectDb(root);
  registerSession(db, SESSION, null);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function proposal(overrides: Partial<PlanProposal["steps"][number]> = {}): PlanProposal {
  return {
    session_id: SESSION,
    summary: "Greets the user",
    steps: [
      {
        ref: "greet",
        title: "Greeting",
        description: "Adds the greeting",
        kind: "asked",
        prompt_quote: "a greeting",
        ...overrides,
      },
    ],
  };
}

function propose(): { planId: string; stepId: string } {
  recordPrompt(db, { sessionId: SESSION, runId: null, text: "Add a greeting" });
  const planId = proposePlan(db, proposal());
  return { planId, stepId: getPlan(db, planId).steps[0]?.id ?? "" };
}

test("a step starts only after the user approves its plan", () => {
  const { planId, stepId } = propose();
  expect(() => startStep(db, SESSION, stepId)).toThrow(/is proposed/);

  decidePlan(db, planId, { kind: "approve" });
  startStep(db, SESSION, stepId);
  expect(activeStep(db, SESSION)?.id).toBe(stepId);

  finishStep(db, SESSION, stepId, []);
  expect(activeStep(db, SESSION)).toBeNull();
  expect(getPlan(db, planId).steps[0]?.status).toBe("done");
});

test("a rejected plan authorises nothing and cannot be decided again", () => {
  const { planId, stepId } = propose();
  decidePlan(db, planId, { kind: "reject" });
  expect(() => startStep(db, SESSION, stepId)).toThrow(/is proposed/);
  expect(() => decidePlan(db, planId, { kind: "approve" })).toThrow(/not waiting/);
});

test("a new prompt withdraws the active step", () => {
  const { planId, stepId } = propose();
  decidePlan(db, planId, { kind: "approve" });
  startStep(db, SESSION, stepId);
  recordPrompt(db, { sessionId: SESSION, runId: null, text: "Something else" });
  expect(activeStep(db, SESSION)).toBeNull();
});

test("the hook does not duplicate a prompt sent by the app", () => {
  const runId = createAppPrompt(db, SESSION, "Add a greeting");
  expect(recordPrompt(db, { sessionId: SESSION, runId, text: "Add a greeting" })).toBe(runId);
  expect(db.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(1);
});

test("a quote that is not in the prompt is accepted without a position", () => {
  recordPrompt(db, { sessionId: SESSION, runId: null, text: "Add a greeting" });
  proposePlan(db, proposal());
  proposePlan(db, proposal({ prompt_quote: "a farewell" }));
  const rows = db.prepare("SELECT quote_start, quote_end FROM steps ORDER BY ordinal").all();
  expect(rows.map((row) => [row.quote_start, row.quote_end])).toEqual([
    [4, 14],
    [null, null],
  ]);
});

test("an invalid plan is refused as a whole, with a way to fix it", () => {
  recordPrompt(db, { sessionId: SESSION, runId: null, text: "Add a greeting" });
  expect(() => proposePlan(db, proposal({ depends_on: ["ghost"] }))).toThrow(/Fix depends_on/);
  const { prompt_quote: _, ...unquoted } = proposal().steps[0] ?? {};
  expect(() =>
    proposePlan(db, { ...proposal(), steps: [unquoted as PlanProposal["steps"][number]] }),
  ).toThrow(/no prompt_quote/);
  expect(db.prepare("SELECT count(*) AS n FROM plans").get()?.n).toBe(0);
});

test("scope globs are relative to the project", () => {
  const step = { scope: ["src/**/*.ts"] };
  expect(isInScope(step, "src/a/b.ts")).toBe(true);
  expect(isInScope(step, "test/b.ts")).toBe(false);
  expect(isInScope(step, null)).toBe(false);
  expect(isInScope({ scope: [] }, "anything.md")).toBe(true);
});
