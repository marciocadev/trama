import type { PromptGraph } from "@trama/core/protocol";

/** What the user wants to know while they look at something else. */
export type News = "approval" | "permission" | "end";

const LONGEST = 140;

/** The text of a system notification, or null when there is nothing to tell. */
export function describeNews(
  prompt: Pick<PromptGraph, "number" | "text" | "status" | "failure" | "answer" | "imported">,
  news: News,
): { title: string; body: string } | null {
  const { number, text, status, failure, answer, imported } = prompt;
  const say = (what: string, body = text) => ({
    title: `P${number} ${what}`,
    body: body.length > LONGEST ? `${body.slice(0, LONGEST)}…` : body,
  });
  if (news === "approval") return say("has a plan for you");
  if (news === "permission") return say("asks for permission");
  // It ended long ago, on another computer.
  if (imported) return null;
  switch (status) {
    case "done":
      return say("is done");
    case "answered":
      return say("has an answer");
    case "failed":
      return failure?.code === "usage_limit"
        ? say("reached the usage limit", failure.message)
        : say("failed", failure?.message);
    case "interrupted":
      // With an answer, Claude is the one who stopped, and it says why. Without one, it was the user.
      return answer === null ? null : say("stopped before the end", answer);
    default:
      return null;
  }
}
