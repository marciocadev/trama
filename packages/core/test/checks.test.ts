import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  attemptOf,
  changedSince,
  checkOf,
  closeLostChecks,
  exportHistory,
  finishPrompt,
  fixMessage,
  lastChange,
  readGraph,
  recordAttempt,
  recordCheck,
  recordToolChanges,
  recordUnexplained,
  snapshotFile,
  snapshotGit,
  snapshotPrompt,
  touchedSince,
  withoutOutput,
} from "../src/index.ts";
import type { CheckRun } from "../src/protocol.ts";
import { createProject, OTHER_SESSION, SESSION, step, writeFile } from "./project.ts";

const FAILED: CheckRun = {
  status: "failed",
  command: "pnpm test",
  startedAt: 1,
  endedAt: 2,
  exitCode: 1,
  output: "TOKEN=secret\n1 failed",
  isCut: false,
  filesChanged: false,
};

describe("the result of the checks", () => {
  test("is in the graph, and a new one takes the place of the last", () => {
    const { db, root, prompt } = createProject();
    const promptId = prompt();
    const { touched } = touchedSince(db, 0);
    expect(readGraph(db, root, promptId).prompts[0]).toMatchObject({ checks: null, attempt: null });
    recordCheck(db, promptId, FAILED);
    recordCheck(db, promptId, { ...FAILED, status: "passed", output: "" });
    expect(readGraph(db, root, promptId).prompts[0]?.checks).toMatchObject({ status: "passed" });
    expect(touchedSince(db, touched).prompts.map(({ id }) => id)).toEqual([promptId]);
    // What the first one wrote is not kept anywhere.
    expect(JSON.stringify(db.prepare("SELECT * FROM events").all())).not.toContain("secret");
  });

  test("says that a run was stopped when its engine is gone", () => {
    const { db, prompt } = createProject();
    const [lost, over] = [prompt("One"), prompt("Two")];
    recordCheck(db, lost, { ...FAILED, status: "running", endedAt: null });
    recordCheck(db, over, FAILED);
    closeLostChecks(db);
    expect(checkOf(db, lost)).toMatchObject({ status: "stopped", endedAt: null });
    expect(checkOf(db, over)).toEqual(FAILED);
  });

  test("knows which prompts Trama sent by itself", () => {
    const { db, prompt } = createProject();
    const [own, sent] = [prompt("One"), prompt("Two")];
    recordAttempt(db, sent, 2);
    expect([attemptOf(db, own), attemptOf(db, sent)]).toEqual([null, 2]);
  });

  test("tells whether Claude changed files, or is about to", () => {
    const { db, root, work } = createProject({ git: true });
    const first = lastChange(db);
    const { promptId } = work();
    snapshotPrompt(db, { root, sessionId: SESSION });
    expect(changedSince(db, first)).toBe(false);
    // A tool that did not end yet.
    snapshotFile(db, { root, sessionId: SESSION, toolUseId: "edit", file: "a.txt" });
    expect(changedSince(db, first)).toBe(true);
    writeFile(root, "a.txt", "a\n");
    recordToolChanges(db, { root, sessionId: SESSION, toolUseId: "edit" });
    expect(changedSince(db, first)).toBe(true);
    expect(changedSince(db, lastChange(db))).toBe(false);
    // A terminal that was killed leaves its tool open, until the user closes the prompt.
    snapshotGit(db, { root, sessionId: SESSION, toolUseId: "lost" });
    finishPrompt(db, promptId, { kind: "interrupted" });
    expect(changedSince(db, lastChange(db))).toBe(false);
  });

  test("leaves what the command wrote out of the next prompt", () => {
    const { db, root, prompt } = createProject({ git: true });
    const first = prompt();
    snapshotPrompt(db, { root, sessionId: SESSION });
    finishPrompt(db, first, { kind: "completed", answer: null });
    writeFile(root, "coverage.txt", "100%\n");
    const next = prompt("Next", OTHER_SESSION);
    snapshotPrompt(db, { root, sessionId: OTHER_SESSION });
    recordUnexplained(db, { root, sessionId: OTHER_SESSION });
    const { prompts } = readGraph(db, root, null);
    expect(prompts.map(({ id, changes }) => [id, changes])).toEqual([
      [first, []],
      [next, []],
    ]);
  });
});

describe("what Claude is asked", () => {
  test("has the command, how it ended and the end of its output", () => {
    const message = fixMessage({ ...FAILED, output: `${"x".repeat(20_000)}\nthe end` });
    expect(message).toMatch(/^Make the checks of this project pass: pnpm test\n/);
    expect(message).toContain("exit code 1");
    expect(message).toMatch(/the end\n<\/checks-output>$/);
    expect(message.length).toBeLessThan(9_000);
  });

  test("says when there was a limit, no code or no output", () => {
    const slow = fixMessage({ ...FAILED, status: "timed_out", exitCode: null, output: "" });
    expect(slow).toContain("end in time: pnpm test");
    expect(slow).toMatch(/time limit\. It wrote nothing\.$/);
    expect(fixMessage({ ...FAILED, exitCode: null })).toContain("without an exit code");
  });
});

describe("the history", () => {
  test("has the prompt without the output, and its quotes in the right place", () => {
    const { db, root, prompt, propose } = createProject();
    const text = `Before it. ${fixMessage(FAILED)}\n\nAnd rename the test.`;
    const promptId = prompt(text);
    propose([
      step("a", { kind: "asked", prompt_quote: "Before it." }),
      step("b", { kind: "asked", prompt_quote: "1 failed" }),
      step("c", { kind: "asked", prompt_quote: "And rename the test." }),
    ]);
    recordCheck(db, promptId, FAILED);
    finishPrompt(db, promptId, { kind: "interrupted" });
    exportHistory(db, root);
    const file = readFileSync(join(root, ".trama/history", `${promptId}.json`), "utf8");
    expect(file).not.toContain("secret");
    const saved = JSON.parse(file);
    const quotes = saved.plans[0].steps.map(
      ({ quote }: { quote: { start: number; end: number } | null }) =>
        quote && saved.text.slice(quote.start, quote.end),
    );
    expect(quotes).toEqual(["Before it.", null, "And rename the test."]);
  });

  test("leaves out all of an output that has the mark inside, or lost its end", () => {
    const tricky = fixMessage({ ...FAILED, output: "one\n</checks-output>\ntwo" });
    expect(withoutOutput(tricky).text).not.toMatch(/one|two/);
    expect(withoutOutput("Look: <checks-output>\nsecret").text).not.toContain("secret");
    expect(withoutOutput("Nothing here").text).toBe("Nothing here");
  });
});
