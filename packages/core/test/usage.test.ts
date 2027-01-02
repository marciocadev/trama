import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decidePermission } from "../src/decisions.ts";
import {
  createAppPrompt,
  type Db,
  expirePermission,
  finishPrompt,
  type Run,
  readGraph,
  recordUsed,
  requestPermission,
  type Spent,
  usageOf,
  usageSince,
} from "../src/index.ts";
import { createProject, OTHER_SESSION, SESSION, step } from "./project.ts";

const START = Date.UTC(2026, 11, 21, 9);
const SECOND = 1_000;
const at = (seconds: number) => vi.setSystemTime(START + seconds * SECOND);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => {
  vi.useRealTimers();
});

/** `times` what one answer of the model uses. */
const spent = (times: number, model = "claude-opus-5-6", more: Partial<Spent> = {}): Spent => ({
  model,
  input: 2 * times,
  cacheRead: 1_000 * times,
  cacheWrite: 100 * times,
  output: 30 * times,
  cost: 0.5 * times,
  priced: true,
  ...more,
});
const used = (times: number, name = "Opus 5.6") => {
  const { model: _, priced: __, ...counts } = spent(times);
  return { name, ...counts };
};

/** A prompt of the app whose run said that `total` was spent until then. */
function run(db: Db, total: Spent[] | null, more: Partial<Run> = {}, sessionId = SESSION): string {
  const promptId = createAppPrompt(db, sessionId, "Go");
  const now = Date.now();
  recordUsed(db, promptId, {
    startedAt: now,
    endedAt: now,
    spent: total,
    responses: [],
    addsUp: true,
    ...more,
  });
  finishPrompt(db, promptId, { kind: "completed", answer: "Done" });
  return promptId;
}
const modelsOf = (db: Db, promptId: string) => usageOf(db, promptId)?.models;

describe("the tokens and the cost of a prompt", () => {
  test("leave out what the conversation had spent before", () => {
    const { db, root } = createProject();
    const haiku = spent(4, "claude-haiku-5-5");
    const first = run(db, [spent(1)]);
    const other = run(db, [spent(7)], {}, OTHER_SESSION);
    const second = run(db, [spent(3), haiku]);
    // Only Haiku worked in this one.
    const third = run(db, [spent(3), spent(5, "claude-haiku-5-5")]);
    expect(modelsOf(db, first)).toEqual([used(1)]);
    expect(modelsOf(db, other)).toEqual([used(7)]);
    expect(modelsOf(db, second)).toEqual([used(4, "Haiku 5.5"), used(2)]);
    expect(modelsOf(db, third)).toEqual([used(1, "Haiku 5.5")]);
    expect(readGraph(db, root, second).prompts[0]?.usage).toEqual(usageOf(db, second));
  });

  test("are not known after a prompt of the terminal, and are known again after that", () => {
    const { db, prompt } = createProject();
    run(db, [spent(1)]);
    const terminal = prompt();
    finishPrompt(db, terminal, { kind: "completed", answer: null });
    expect(usageOf(db, terminal)).toBeNull();
    expect(usageOf(db, run(db, [spent(5)]))).toEqual({ worked: 0, models: [], parts: [] });
    expect(modelsOf(db, run(db, [spent(6)]))).toEqual([used(1)]);
  });

  test("are not known when an earlier version sent the first prompts", () => {
    const { db, root } = createProject();
    const old = createAppPrompt(db, SESSION, "Before");
    finishPrompt(db, old, { kind: "completed", answer: null });
    expect(readGraph(db, root, old).prompts[0]?.usage).toBeNull();
    expect(modelsOf(db, run(db, [spent(5)]))).toEqual([]);
  });

  test("skip a run that was killed, and a prompt that never ran", () => {
    const { db } = createProject();
    run(db, [spent(1)]);
    expect(modelsOf(db, run(db, null))).toEqual([]);
    const dismissed = createAppPrompt(db, SESSION, "Never mind");
    recordUsed(db, dismissed, null);
    finishPrompt(db, dismissed, { kind: "interrupted" });
    expect(usageOf(db, dismissed)).toBeNull();
    expect(modelsOf(db, run(db, [spent(3)]))).toEqual([used(2)]);
  });

  test("are the whole count when it started again", () => {
    const { db } = createProject();
    run(db, [spent(5), spent(1, "claude-haiku-5-5")]);
    // As after `/clear`: less than before, or without a model that was there.
    expect(modelsOf(db, run(db, [spent(2)]))).toEqual([used(2)]);
    expect(modelsOf(db, run(db, [spent(1)]))).toEqual([used(1)]);
    run(db, [spent(2), spent(1, "claude-haiku-5-5")]);
    expect(modelsOf(db, run(db, [spent(9)]))).toEqual([used(9)]);
  });

  test("are the whole count in a Claude Code that does not add up", () => {
    const { db } = createProject();
    const old = { addsUp: false };
    run(db, [spent(1)], old);
    expect(modelsOf(db, run(db, [spent(4)], old))).toEqual([used(4)]);
    // It did not save its count either, so the next version starts from nothing.
    expect(modelsOf(db, run(db, [spent(6)]))).toEqual([used(6)]);
    // And back to the old one.
    expect(modelsOf(db, run(db, [spent(7)], old))).toEqual([used(7)]);
  });

  test("are divided by its parts, which an earlier version did not keep", () => {
    const { db } = createProject();
    const response = {
      ...{ kind: "plan" as const, stepId: null, model: "claude-opus-5-6", cacheWriteHour: 0 },
      ...{ input: 2, cacheRead: 1_000, cacheWrite: 100, output: 30 },
      ...{ isFinal: true, bySubagent: false },
    };
    run(db, [spent(4)], { responses: [response] });
    const reply = run(db, [spent(6)], { responses: [response] });
    const parts = usageOf(db, reply)?.parts;
    expect(parts).toMatchObject([
      { kind: "plan", models: [{ output: 30 }] },
      { kind: "rest", models: [{ output: 30 }] },
    ]);
    expect(parts?.[0]?.models[0]?.cost).toBeCloseTo(0.5);

    db.exec("UPDATE events SET detail = json_remove(detail, '$.parts')");
    expect(usageOf(db, reply)).toMatchObject({ models: [used(2)], parts: [] });
  });

  test("are one line for each name, and have no cost without a price", () => {
    const { db } = createProject();
    const promptId = run(db, [
      spent(1, "my-model", { priced: false }),
      spent(1),
      spent(2, "claude-opus-5-6[1m]"),
      spent(4, "claude-haiku-5-5"),
    ]);
    expect(modelsOf(db, promptId)).toEqual([
      used(4, "Haiku 5.5"),
      used(3),
      { ...used(1, "my-model"), cost: null },
    ]);
    const guessed = spent(2, "claude-opus-5-6[1m]", { priced: false });
    expect(modelsOf(db, run(db, [spent(1), guessed], {}, OTHER_SESSION))).toEqual([
      { ...used(3), cost: null },
    ]);
  });
});

describe("the time of work", () => {
  const worked = (db: Db, promptId: string, endedAt: number) => {
    recordUsed(db, promptId, {
      startedAt: START,
      endedAt: START + endedAt * SECOND,
      spent: null,
      responses: [],
      addsUp: true,
    });
    return (usageOf(db, promptId)?.worked ?? 0) / SECOND;
  };
  const ask = (db: Db) =>
    requestPermission(db, { sessionId: SESSION, toolName: "Bash", input: { command: "ls" } });
  const allow = (db: Db, id: string) => decidePermission(db, id, { allow: true });

  test("leaves out the wait for a plan, and for permissions that overlap", () => {
    const { db, prompt, propose, approve } = createProject();
    const promptId = prompt();
    at(10);
    const { planId } = propose([step("work")]);
    at(110);
    approve(planId);
    at(120);
    const one = ask(db);
    at(125);
    const two = ask(db);
    at(130);
    allow(db, two);
    at(140);
    allow(db, one);
    at(150);
    const three = ask(db);
    at(155);
    allow(db, three);
    // 100 for the plan, 20 for the first two, 5 for the last.
    expect(worked(db, promptId, 160)).toBe(35);
  });

  test("goes on after a request that nobody answered", () => {
    const { db, prompt } = createProject();
    const promptId = prompt();
    at(10);
    const forgotten = ask(db);
    at(40);
    expirePermission(db, forgotten);
    expect(worked(db, promptId, 60)).toBe(30);
  });

  test("ends where the user cancelled a prompt that was waiting", () => {
    const { db, prompt, propose } = createProject();
    const promptId = prompt();
    at(10);
    propose([step("work")]);
    expect(worked(db, promptId, 60)).toBe(10);
  });
});

test("the total has what ended in that time, and says how many prompts are not in it", () => {
  const { db, prompt } = createProject();
  const seconds = (count: number) => ({ startedAt: Date.now() - count * SECOND });
  run(db, [spent(1)], seconds(3));
  at(100);
  run(db, [spent(3)], seconds(4));
  run(db, [spent(1, "claude-haiku-5-5")], seconds(5), OTHER_SESSION);
  // Killed: only the time is known.
  run(db, null, seconds(6), "33333333-3333-4333-8333-333333333333");
  finishPrompt(db, prompt("In the terminal"), { kind: "completed", answer: null });
  // Neither one that never ran, nor one that is not over, nor one of somebody else.
  const dismissed = createAppPrompt(db, SESSION, "Never mind");
  recordUsed(db, dismissed, null);
  finishPrompt(db, dismissed, { kind: "interrupted" });
  createAppPrompt(db, SESSION, "Later");
  finishPrompt(db, prompt("Of somebody else", OTHER_SESSION), { kind: "completed", answer: null });
  db.exec("UPDATE prompts SET imported = 1 WHERE text = 'Of somebody else'");

  expect(usageSince(db, START + 100 * SECOND)).toEqual({
    worked: 15 * SECOND,
    models: [used(2), used(1, "Haiku 5.5")],
    prompts: 2,
    missing: 2,
  });
  expect(usageSince(db, START)).toMatchObject({
    worked: 18 * SECOND,
    models: [used(3), used(1, "Haiku 5.5")],
    prompts: 3,
  });
});
