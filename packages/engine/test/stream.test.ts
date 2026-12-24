import { expect, test } from "vitest";
import { parseMessage, spentIn } from "../src/stream.ts";

/** The fields of a model, as Claude Code 2.1.357 writes them. */
const usage = {
  inputTokens: 2,
  outputTokens: 3,
  cacheReadInputTokens: 9502,
  cacheCreationInputTokens: 7933,
  webSearchRequests: 0,
  costUSD: 0.00168,
  contextWindow: 1_000_000,
  costBasis: "list",
};
const NOTHING = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  costUSD: 0,
};

function spentWith(modelUsage?: unknown) {
  const message = parseMessage(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Hi",
      modelUsage,
    }),
  );
  if (message?.type !== "result") throw new Error("The result was not read.");
  // Whatever it says about tokens, the answer is there.
  expect(message.result).toBe("Hi");
  return spentIn(message);
}

test("a result says what each model used, and whether it has a price", () => {
  const spent = { input: 2, output: 3, cacheRead: 9502, cacheWrite: 7933, cost: 0.00168 };
  expect(
    spentWith({
      "claude-haiku-5-5": usage,
      // Of an earlier run of the conversation. The price is only known for what ran now.
      "claude-opus-5-6": { ...usage, costBasis: undefined },
      "my-model": { ...usage, costBasis: "unknown" },
      "claude-sonnet-5-6": NOTHING,
    }),
  ).toEqual([
    { model: "claude-haiku-5-5", ...spent, priced: true },
    { model: "claude-opus-5-6", ...spent, priced: true },
    { model: "my-model", ...spent, priced: false },
  ]);
});

test("a result without tokens, or that says them in another way, says nothing", () => {
  expect(spentWith()).toEqual([]);
  expect(spentWith({ "claude-haiku-5-5": NOTHING })).toEqual([]);
  expect(spentWith({ "claude-haiku-5-5": { tokens: 5 } })).toEqual([]);
  expect(spentWith("none")).toEqual([]);
});
