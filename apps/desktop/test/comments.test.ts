import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseDiff } from "../src/features/detail/diff.ts";
import { pick, rowsOf } from "../src/features/detail/pick.ts";
import { codeOf, type LineComment, locate, messageOf } from "../src/lib/comments.ts";
import { hasStatus, open, selected, until } from "./engine.ts";

const NEW: LineComment = {
  id: "a",
  promptId: "p",
  file: "src/a.ts",
  changeId: null,
  isOld: false,
  first: 2,
  last: 3,
  code: "two\nthree",
  isCut: false,
  text: "Join them.",
};

describe("the lines of a comment", () => {
  test("stay with it, without the line ends of Windows", () => {
    expect(codeOf(["one\r", "two"])).toEqual({ code: "one\ntwo", isCut: false });
    const long = codeOf(["x".repeat(20_000), "y"]);
    expect(long.isCut).toBe(true);
    expect(long.code.length).toBeLessThan(10_000);
  });

  test.each([
    ["where they were", ["one", "two", "three"], { first: 2, last: 3 }],
    ["lower, when lines were added above", ["new", "one", "two", "three"], { first: 3, last: 4 }],
    ["higher, when lines were taken out", ["two", "three", "four"], { first: 1, last: 2 }],
    ["nowhere, when one of them changed", ["one", "two", "3"], null],
    ["nowhere, when they are apart", ["two", "one", "three"], null],
    ["nowhere, when two places have them", ["two", "three", "two", "three"], null],
    ["nowhere, in a file that is gone", null, null],
  ])("are found %s", (_, file, place) => {
    expect(locate(file, NEW)).toEqual(place);
  });

  test("the same place counts even when there are others like it", () => {
    expect(locate(["two", "two", "two"], { ...NEW, last: 2, code: "two" })).toEqual({
      first: 2,
      last: 2,
    });
  });

  test("a part of them that is too long to keep is still found", () => {
    const line = "x".repeat(20_000);
    const comment = { ...NEW, first: 1, last: 2, ...codeOf([line, "y"]) };
    expect(locate(["new", line, "y"], comment)).toEqual({ first: 2, last: 3 });
  });
});

describe("the message for Claude", () => {
  const place = { first: 2, last: 3 };

  test("one comment has no number, and the reply goes first", () => {
    expect(messageOf(" Thanks. ", [{ comment: NEW, place }], 12)).toBe(
      "Thanks.\n\nJoin them.\n\nsrc/a.ts, lines 2-3:\n```\ntwo\nthree\n```",
    );
    expect(messageOf("Only this", [], 12)).toBe("Only this");
    expect(messageOf(" ", [], 12)).toBe("");
  });

  test("says which lines are old, which moved and which are gone", () => {
    const message = messageOf(
      "",
      [
        { comment: { ...NEW, first: 5, last: 5, code: "old", isOld: true }, place },
        { comment: NEW, place: { first: 7, last: 8 } },
        { comment: { ...NEW, file: "b.ts", isCut: true }, place: null },
      ],
      12,
    );
    expect(
      message.split("\n").filter((line) => line.startsWith("src/") || /^b/.test(line)),
    ).toEqual([
      "src/a.ts, lines 2-3 of an older version, before a change of P12:",
      "src/a.ts, lines 7-8:",
      "b.ts, lines 2-3 when I wrote this, and the file changed since then (only the beginning is here):",
    ]);
    expect(message).toMatch(/^1\. Join them\..*\n\n2\. Join.*\n\n3\. Join/s);
  });

  test("code with a fence does not end the block", () => {
    const comment = { ...NEW, code: "```ts\nconst a = `b`;\n```" };
    expect(messageOf("", [{ comment, place }], 1)).toContain(
      `\n\`\`\`\`\n${comment.code}\n\`\`\`\``,
    );
  });
});

describe("the lines of a diff", () => {
  const lines = parseDiff(
    "--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n-c\n+B\n+C\n@@ -9,2 +9,2 @@\n i\n j\n",
  );
  const at = (text: string) => lines.findIndex((line) => line.text === text);
  const picked = (from: string, to: string) => pick(lines, at(from), at(to));

  test("a removed line is old, and any other is of the file as it is now", () => {
    expect(picked("b", "b")).toEqual({ isOld: true, first: 2, last: 2, lines: ["b"] });
    expect(picked("B", "B")).toEqual({ isOld: false, first: 2, last: 2, lines: ["B"] });
    expect(picked("a", "a")).toEqual({ isOld: false, first: 1, last: 1, lines: ["a"] });
  });

  test("a choice is of one side, in both directions", () => {
    expect(picked("a", "c")).toEqual({ isOld: true, first: 1, last: 3, lines: ["a", "b", "c"] });
    expect(picked("C", "a")).toEqual({ isOld: false, first: 1, last: 3, lines: ["a", "B", "C"] });
    expect(picked("b", "C")).toEqual({ isOld: false, first: 2, last: 3, lines: ["B", "C"] });
  });

  test("it ends where the diff jumps to another part of the file", () => {
    expect(picked("C", "j")).toEqual({ isOld: false, first: 3, last: 3, lines: ["C"] });
    expect(picked("j", "a")).toEqual({ isOld: false, first: 9, last: 10, lines: ["i", "j"] });
  });

  test("the rows of a comment are found again, if the diff has all of them", () => {
    const old = { isOld: true, first: 2, last: 3 };
    expect(rowsOf(lines, old)).toEqual([at("b"), at("c")]);
    expect(rowsOf(lines, { ...old, isOld: false })).toEqual([at("B"), at("C")]);
    expect(rowsOf(lines, { isOld: false, first: 3, last: 9 })).toBeNull();
  });
});

test("the comments go to Claude with the reply, after the user hears of lines that are gone", async () => {
  const { root, controller, project, send } = await open();
  await send("[unplanned] Go");
  const first = selected(
    await until(project, ({ graphs, selectedId }) => {
      const prompt = graphs[selectedId ?? ""];
      return prompt !== undefined && prompt.finishedAt !== null && prompt.changes.length > 0;
    }),
  );
  if (!first) return;
  const [file, other] = ["sneaky.txt", "other.txt"];
  writeFileSync(join(root, file), "one\ntwo\n");
  writeFileSync(join(root, other), "three\r\nfour\r\n");
  const { comments } = controller;
  const about = { promptId: first.id, changeId: null, isOld: false };
  comments.start({ ...about, file, first: 2, last: 2, lines: ["two"] });
  comments.write(comments.store.get().wanted ?? "", "Say 2.");
  comments.start({ ...about, file: other, first: 1, last: 2, lines: ["three", "four"] });
  comments.write(comments.store.get().wanted ?? "", "Say 3 and 4.");
  const written = () => controller.store.get().settings.comments[root]?.length ?? 0;
  expect(written()).toBe(2);

  writeFileSync(join(root, file), "one\n2\n");
  writeFileSync(join(root, other), "zero\r\nthree\r\nfour\r\n");
  controller.changeView(first.id, { reply: "[resumed] Numbers." });
  await controller.reply(first);
  expect(comments.store.get().isListOpen).toBe(true);
  expect(project.store.get().prompts).toHaveLength(1);
  expect(written()).toBe(2);

  await controller.reply(first);
  expect(controller.store.get()).toMatchObject({ error: null, tab: "graph" });
  const second = selected(await until(project, hasStatus("answered")));
  expect(second).toMatchObject({ number: 2, sessionId: first.sessionId });
  const fence = "```";
  expect(second?.text).toBe(
    [
      "[resumed] Numbers.",
      `1. Say 2.\n\n${file}, line 2 when I wrote this, and the file changed since then:\n${fence}\ntwo\n${fence}`,
      `2. Say 3 and 4.\n\n${other}, lines 2-3:\n${fence}\nthree\nfour\n${fence}`,
    ].join("\n\n"),
  );
  expect(written()).toBe(0);
  expect(controller.viewOf(first.id).reply).toBe("");
});
