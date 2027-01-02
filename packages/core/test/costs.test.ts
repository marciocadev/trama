import { describe, expect, test } from "vitest";
import { type Response, splitUsage } from "../src/index.ts";
import type { ModelUsage } from "../src/protocol.ts";

const PLAN = { kind: "plan", stepId: null } as const;
const REST = { kind: "rest", stepId: null } as const;
const step = (stepId: string) => ({ kind: "step", stepId }) as const;

const response = (more: Partial<Response>): Response => ({
  ...PLAN,
  model: "claude-haiku-5-5",
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWriteHour: 0,
  output: 0,
  isFinal: true,
  bySubagent: false,
  ...more,
});
const total = (more: Partial<ModelUsage>): ModelUsage => ({
  name: "Haiku 5.5",
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  cost: 1,
  ...more,
});
const costOf = (parts: ReturnType<typeof splitUsage>) =>
  parts.flatMap(({ models }) => models).reduce((sum, { cost }) => sum + (cost ?? 0), 0);

describe("the cost of a prompt", () => {
  test("is divided as Claude Code adds it up", () => {
    // A real run of 2.1.358, with a subagent whose first answer did not say its whole output.
    const all = { input: 10, cacheRead: 87_135, cacheWrite: 44_126, output: 599 };
    const main = [
      { input: 2, cacheRead: 9_502, cacheWrite: 19_072, cacheWriteHour: 19_072, output: 194 },
      { input: 2, cacheRead: 28_574, cacheWrite: 230, cacheWriteHour: 230, output: 196 },
      { input: 2, cacheRead: 28_804, cacheWrite: 463, cacheWriteHour: 463, output: 36 },
    ];
    const helper = { ...step("one"), bySubagent: true };
    const parts = splitUsage(
      [total({ ...all, cost: 0.008169975 })],
      [
        ...main.map((counts) => response(counts)),
        response({ ...helper, input: 2, cacheWrite: 20_255, output: 21, isFinal: false }),
        response({ ...helper, input: 2, cacheRead: 20_255, cacheWrite: 4_106, output: 96 }),
      ],
    );
    expect(parts).toMatchObject([PLAN, step("one")]);
    expect(parts[1]?.models[0]).toMatchObject({ output: 173, cacheWrite: 24_361 });
    // By the prices of the documentation: 0.10, 0.01, 0.125 and 0.50 for a million.
    const million = 1_000_000;
    const costs = parts[1]?.models[0]?.costs;
    expect(costs?.input).toBeCloseTo((4 * 0.1) / million, 10);
    expect(costs?.cacheRead).toBeCloseTo((20_255 * 0.01) / million, 10);
    expect(costs?.cacheWrite).toBeCloseTo((24_361 * 0.125) / million, 10);
    expect(costs?.output).toBeCloseTo((173 * 0.5) / million, 10);
    expect(parts[1]?.subagents).toBeCloseTo(parts[1]?.models[0]?.cost ?? 0, 10);
    expect(parts[0]?.subagents).toBeNull();
    expect(costOf(parts)).toBeCloseTo(0.008169975, 10);
  });

  test("keeps what no answer said in the rest", () => {
    const parts = splitUsage(
      [total({ input: 100, output: 20 }), total({ name: "Opus 5.6", input: 50, cost: 3 })],
      [response({ input: 40, output: 20 })],
    );
    expect(parts).toMatchObject([
      { ...PLAN, models: [{ name: "Haiku 5.5", input: 40, output: 20 }] },
      {
        ...REST,
        models: [
          { input: 60, output: 0 },
          { name: "Opus 5.6", input: 50, cost: 3 },
        ],
      },
    ]);
    expect(costOf(parts)).toBeCloseTo(4);
  });

  test("puts a step that started twice in one part, and the plan first", () => {
    const parts = splitUsage(
      [total({ input: 10 })],
      [
        response({ ...step("one"), input: 1 }),
        response({ ...REST, input: 2 }),
        response({ ...step("two"), input: 3 }),
        response({ ...step("one"), input: 4 }),
      ],
    );
    expect(parts.map(({ kind, stepId, models }) => [kind, stepId, models[0]?.input])).toEqual([
      ["step", "one", 5],
      ["step", "two", 3],
      ["rest", null, 2],
    ]);
  });

  test("counts a long prompt at its price", () => {
    const parts = splitUsage(
      [total({ input: 200_002 })],
      [response({ input: 100_001 }), response({ ...REST, input: 100_000 })],
    );
    expect((parts[0]?.models[0]?.cost ?? 0) / (parts[1]?.models[0]?.cost ?? 1)).toBeCloseTo(5, 3);
  });

  test("is not divided without a price, and the tokens still are", () => {
    const own = { ...step("one"), model: "claude-opus-9", input: 5, bySubagent: true };
    const unknown = splitUsage([total({ name: "Opus 9", input: 5 })], [response(own)]);
    expect(unknown).toMatchObject([
      { stepId: "one", models: [{ input: 5, cost: null, costs: null }], subagents: null },
    ]);
    const free = splitUsage([total({ input: 5, cost: null })], [response({ input: 5 })]);
    expect(free).toMatchObject([{ models: [{ cost: null, costs: null }] }]);
  });

  test("has no parts when no answer is known", () => {
    expect(splitUsage([total({ input: 5 })], [])).toEqual([]);
    expect(splitUsage([], [response({ input: 5 })])).toEqual([]);
  });
});
