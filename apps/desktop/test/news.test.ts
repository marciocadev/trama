import { expect, test } from "vitest";
import { describeNews } from "../src/app/news.ts";

const PROMPT = {
  number: 12,
  text: "Add a login",
  status: "done",
  failure: null,
  answer: "All done.",
  imported: false,
} as const;

test.each([
  ["done", "P12 is done", "Add a login"],
  ["answered", "P12 has an answer", "Add a login"],
  // A criterion was not met. Nothing broke, so there is no message.
  ["failed", "P12 failed", "Add a login"],
  ["interrupted", "P12 stopped before the end", "All done."],
] as const)("a prompt that ends as %s", (status, title, body) => {
  expect(describeNews({ ...PROMPT, status }, "end")).toEqual({ title, body });
});

test("a failure says why", () => {
  const fail = (code: "claude_error" | "usage_limit", message: string) =>
    describeNews({ ...PROMPT, status: "failed", failure: { code, message } }, "end");
  expect(fail("claude_error", "It broke.")).toEqual({ title: "P12 failed", body: "It broke." });
  expect(fail("usage_limit", "It resets at 3 pm.")).toEqual({
    title: "P12 reached the usage limit",
    body: "It resets at 3 pm.",
  });
});

test("what the user stopped, and what came from the history, is not news", () => {
  expect(describeNews({ ...PROMPT, status: "rejected" }, "end")).toBeNull();
  expect(describeNews({ ...PROMPT, status: "interrupted", answer: null }, "end")).toBeNull();
  expect(describeNews({ ...PROMPT, imported: true }, "end")).toBeNull();
  // The user already sent it on its way again.
  expect(describeNews({ ...PROMPT, status: "running" }, "end")).toBeNull();
});

test("a long text is cut", () => {
  const news = describeNews({ ...PROMPT, text: "a".repeat(200) }, "approval");
  expect(news?.body).toBe(`${"a".repeat(140)}…`);
});
