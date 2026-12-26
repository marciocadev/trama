/** When the engine checks a project, and what it does with a failure. Only Claude is replaced. */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openProjectDb, recordEvent } from "@trama/core";
import type { PromptGraph } from "@trama/core/protocol";
import { test as base, describe, expect } from "vitest";
import { createFolder, git, writeFile } from "../../core/test/project.ts";
import { EngineClient } from "./client.ts";

const FAKE = join(import.meta.dirname, "fake-claude.ts");
const PLUGIN = join(import.meta.dirname, "../../../plugin");

/** Counts its runs, waits while `.git/hold` is there, and passes when `.git/pass` is. */
const CHECK = `
  import { appendFileSync, existsSync } from "node:fs";
  appendFileSync(".git/runs.txt", "x");
  while (existsSync(".git/hold")) await new Promise((resolve) => setTimeout(resolve, 20));
  console.log(existsSync(".git/pass") ? "all good" : "TOKEN=secret");
  process.exitCode = existsSync(".git/pass") ? 0 : 1;
`;

const test = base.extend<{
  open: (checks?: { limit?: number; attempts?: number } | null) => Promise<{
    root: string;
    app: EngineClient;
    /** Another engine for the same project, after the first one is closed. */
    again: () => EngineClient;
  }>;
}>({
  open: async ({ onTestFinished }, use) => {
    const clients: EngineClient[] = [];
    await use(async (checks = {}) => {
      const root = createFolder(onTestFinished);
      git(root, "init", "--quiet");
      writeFile(root, "check.mjs", CHECK);
      const start = () => {
        const client = new EngineClient({ root, args: ["--plugin", PLUGIN, "--claude", FAKE] });
        clients.push(client);
        return client;
      };
      const app = start();
      await app.request("project.enable", { history: true });
      if (checks) {
        const set = { command: "node check.mjs", limit: 60_000, attempts: 0, ...checks };
        await app.request("checks.set", set);
      }
      return { root, app, again: start };
    });
    await Promise.all(clients.map((client) => client.close()));
  },
});

/** For what follows by itself. A small machine takes seconds for it. */
const SOON = { timeout: 20_000 };

const pending = ({ status }: PromptGraph) => status === "awaiting_approval";
const ended = ({ finishedAt }: PromptGraph) => finishedAt !== null;
const checking = ({ checks }: PromptGraph) => checks?.status === "running";
const checked = ({ checks }: PromptGraph) => checks !== null && checks.status !== "running";
const flag = (root: string, name: string) => writeFileSync(join(root, ".git", name), "");
const runs = (root: string) => {
  const file = join(root, ".git/runs.txt");
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
};
const unflag = (root: string, name: string) => unlinkSync(join(root, ".git", name));
const promptsOf = async (app: EngineClient) =>
  (await app.request("graph.get", { promptId: null })).prompts;

async function approve(app: EngineClient, promptId: string) {
  const prompt = await app.until(promptId, pending);
  const stepIds = prompt.steps.map(({ id }) => id);
  const decision = { kind: "approve" as const, stepIds, droppedCriteria: [] };
  await app.request("plan.decide", { planId: prompt.plans.at(-1)?.id ?? "", decision });
}

/** Sends a prompt that changes files, and approves its plan. */
async function work(app: EngineClient) {
  // One step is enough here, and each process counts on a slow machine.
  const { promptId } = await app.request("prompt.submit", { text: "[fix] Add a greeting" });
  await approve(app, promptId);
  return promptId;
}

/**
 * Runs Claude as the terminal does, without the engine. It goes on for a moment after its prompt
 * ends, and Windows cannot remove the folder before `closed`.
 */
function runInTerminal(root: string, text: string, onFinished: (stop: () => void) => void) {
  const args = [FAKE, "-p", "--plugin-dir", PLUGIN, "--session-id", randomUUID()];
  const child = spawn(process.execPath, args, { cwd: root, stdio: ["pipe", "ignore", "inherit"] });
  const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
  onFinished(() => void child.kill());
  child.stdin.end(text);
  return { closed };
}

describe.concurrent("the checks", () => {
  test("run after a prompt that changed files, and their result stays", async ({ open }) => {
    const { root, app } = await open();
    const promptId = await work(app);
    const { checks } = await app.until(promptId, checked);
    expect(checks).toMatchObject({
      status: "failed",
      command: "node check.mjs",
      exitCode: 1,
      output: "TOKEN=secret",
      filesChanged: false,
    });
    // Without the option, nothing goes to Claude.
    expect(await promptsOf(app)).toHaveLength(1);
    const history = join(root, ".trama/history", `${promptId}.json`);
    expect(readFileSync(history, "utf8")).not.toContain("secret");
  });

  test("are still there after a restart, and a run that was cut off was stopped", async ({
    open,
    expect,
  }) => {
    const { root, app, again } = await open();
    const first = await work(app);
    await app.until(first, checked);
    flag(root, "hold");
    await app.request("checks.run", { promptId: first });
    await app.until(first, checking);
    await expect.poll(() => runs(root), SOON).toBe(2);
    await app.close();

    const next = again();
    await next.request("project.open", {});
    expect((await next.prompt(first)).checks).toMatchObject({ status: "stopped" });
    // The command is not in the project, so the app has to say it again.
    await expect(next.request("checks.run", { promptId: first })).rejects.toThrow(/first/);
    unflag(root, "hold");
    flag(root, "pass");
    const set = { command: "node check.mjs", limit: 60_000, attempts: 0 };
    await next.request("checks.set", set);
    await next.request("checks.run", { promptId: first });
    const { checks } = await next.until(first, (prompt) => prompt.checks?.status === "passed");
    expect(checks).toMatchObject({ exitCode: 0, output: "all good" });
  });

  test("do not run after an answer, a rejection or a cancellation", async ({ open }) => {
    const { root, app } = await open();
    const answer = await app.request("prompt.submit", { text: "[answer] What is this?" });
    await app.until(answer.promptId, ended);
    const rejected = await app.request("prompt.submit", { text: "[complete]" });
    const { plans } = await app.until(rejected.promptId, pending);
    const planId = plans[0]?.id ?? "";
    await app.request("plan.decide", { planId, decision: { kind: "reject" } });
    await app.until(rejected.promptId, ended);
    const { promptId } = await app.request("prompt.submit", { text: "[complete]" });
    await app.until(promptId, pending);
    await app.request("prompt.cancel", { promptId });
    await app.until(promptId, ended);
    expect((await promptsOf(app)).map(({ checks }) => checks)).toEqual([null, null, null]);
    expect(runs(root)).toBe(0);
  });

  test("never run a command that only the project has", async ({ open }) => {
    const { root, app } = await open(null);
    const command = "node check.mjs";
    const checks = { command, limit: 60_000, attempts: 3 };
    const config = { history: true, ignore: [], checks, command };
    writeFile(root, ".trama/config.json", JSON.stringify(config));
    const db = openProjectDb(root);
    recordEvent(db, { kind: "checks.set", detail: JSON.stringify(checks) });
    db.close();
    const promptId = await work(app);
    await app.until(promptId, ended);
    await expect(app.request("checks.run", { promptId })).rejects.toThrow(/Write the command/);
    expect((await app.prompt(promptId)).checks).toBeNull();
    expect(runs(root)).toBe(0);
  });

  test("hold back the next prompt and an undo, until the user stops them", async ({ open }) => {
    const { root, app } = await open();
    flag(root, "hold");
    const first = await work(app);
    const { changes } = await app.until(first, checking);
    const next = await app.request("prompt.submit", { text: "[answer] And now?" });
    const changeIds = changes.map(({ id }) => id);
    await expect(app.request("undo.apply", { changeIds })).rejects.toThrow(/checks of P1/);
    await expect(app.request("checks.run", { promptId: first })).rejects.toThrow(/already/);
    expect(await app.prompt(next.promptId)).toMatchObject({ status: "queued" });

    await app.request("checks.stop", {});
    expect((await app.until(first, checked)).checks).toMatchObject({ status: "stopped" });
    await app.until(next.promptId, ended);
    await app.request("undo.apply", { changeIds });
    unflag(root, "hold");
    await app.request("checks.run", { promptId: first });
    await app.until(first, ({ checks }) => checks?.status === "failed");
  });

  test("stop at the limit", async ({ open }) => {
    const { root, app } = await open({ limit: 1_500 });
    flag(root, "hold");
    const { checks } = await app.until(await work(app), checked);
    expect(checks).toMatchObject({ status: "timed_out", exitCode: null });
  });
});

describe.concurrent("a failure", () => {
  test("goes to Claude by itself until the attempts end, and each plan waits", async ({
    open,
    expect,
  }) => {
    const { root, app } = await open({ attempts: 2 });
    const first = await work(app);
    const { sessionId } = await app.until(first, checked);
    const written = () => readFileSync(join(root, "fix.txt"), "utf8");
    for (const attempt of [1, 2]) {
      await expect.poll(async () => (await promptsOf(app)).length, SOON).toBe(attempt + 1);
      const sent = (await promptsOf(app)).at(-1);
      expect(sent).toMatchObject({ attempt, sessionId, source: "app" });
      expect(sent?.text).toContain("TOKEN=secret");
      await app.until(sent?.id ?? "", pending);
      const before = written();
      expect((await app.prompt(sent?.id ?? "")).changes).toEqual([]);
      await approve(app, sent?.id ?? "");
      await app.until(sent?.id ?? "", checked);
      expect(written()).not.toBe(before);
    }
    // The text of the last ones has the output, and the history does not.
    const { prompts } = await app.request("graph.get", { promptId: null });
    for (const { id } of prompts) {
      const file = join(root, ".trama/history", `${id}.json`);
      expect(readFileSync(file, "utf8")).not.toContain("secret");
    }
    expect(prompts).toHaveLength(3);
  });

  test("is not sent again when the plan is rejected, and the next prompt counts from the start", async ({
    open,
    expect,
  }) => {
    const { app } = await open({ attempts: 1 });
    await app.until(await work(app), checked);
    await expect.poll(async () => (await promptsOf(app)).length, SOON).toBe(2);
    const rejected = (await promptsOf(app)).at(-1)?.id ?? "";
    const { plans } = await app.until(rejected, pending);
    const planId = plans[0]?.id ?? "";
    await app.request("plan.decide", { planId, decision: { kind: "reject" } });
    expect(await app.until(rejected, ended)).toMatchObject({ status: "rejected", checks: null });

    await app.until(await work(app), checked);
    await expect
      .poll(async () => (await promptsOf(app)).map(({ attempt }) => attempt), SOON)
      .toEqual([null, 1, null, 1]);
  });

  test("is the only thing that is sent, so nothing goes when the checks pass", async ({ open }) => {
    const { root, app } = await open({ attempts: 5 });
    flag(root, "pass");
    const passed = await app.until(await work(app), checked);
    expect(passed.checks).toMatchObject({ status: "passed" });
    expect(await promptsOf(app)).toHaveLength(1);
  });

  test("is not sent when the user already wrote the next prompt, or ran them again", async ({
    open,
  }) => {
    const { root, app } = await open({ attempts: 5 });
    flag(root, "hold");
    const first = await work(app);
    await app.until(first, checking);
    const next = await app.request("prompt.submit", { text: "[answer] And now?" });
    unflag(root, "hold");
    await app.until(next.promptId, ended);
    const { checks } = await app.prompt(first);
    await app.request("checks.run", { promptId: first });
    await app.until(first, (now) => checked(now) && now.checks?.endedAt !== checks?.endedAt);
    expect(await promptsOf(app)).toHaveLength(2);
  });
});

describe.concurrent("a prompt of the terminal", () => {
  test("is checked while the app is open, and nothing is sent to it", async ({
    open,
    expect,
    onTestFinished,
  }) => {
    const { root, app } = await open({ attempts: 5 });
    const terminal = runInTerminal(root, "[fix] From the terminal", onTestFinished);
    await app.event(({ event }) => event === "graph.changed");
    const promptId = (await promptsOf(app))[0]?.id ?? "";
    await approve(app, promptId);
    const { source, checks } = await app.until(promptId, checked);
    expect([source, checks?.status, checks?.filesChanged]).toEqual(["terminal", "failed", false]);
    expect(await promptsOf(app)).toHaveLength(1);
    expect(runs(root)).toBe(1);
    await terminal.closed;
  });

  test("that changes files during the checks is noted in their result", async ({
    open,
    expect,
    onTestFinished,
  }) => {
    const { root, app } = await open({ attempts: 5 });
    flag(root, "hold");
    const first = await work(app);
    await app.until(first, checking);
    const terminal = runInTerminal(root, "[unplanned] From the terminal", onTestFinished);
    await expect.poll(async () => (await promptsOf(app)).length, SOON).toBe(2);
    const other = (await promptsOf(app))[1]?.id ?? "";
    await app.until(other, ended);
    unflag(root, "hold");
    const { checks } = await app.until(first, checked);
    expect(checks).toMatchObject({ status: "failed", filesChanged: true });
    // Then it is the turn of the other one, and the failure of the first is not sent.
    expect((await app.until(other, checked)).checks).toMatchObject({ status: "failed" });
    expect(await promptsOf(app)).toHaveLength(2);
    await terminal.closed;
  });
});
