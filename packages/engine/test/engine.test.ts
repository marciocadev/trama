/** Real engine, hooks, MCP server and database. Only Claude is replaced, by fake-claude.ts. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openProjectDb, recordPrompt } from "@trama/core";
import type { PromptGraph } from "@trama/core/protocol";
import { test as base, describe, expect } from "vitest";
import { createFolder, git, writeFile } from "../../core/test/project.ts";
import { EngineClient } from "./client.ts";

const FAKE = join(import.meta.dirname, "fake-claude.ts");
const PLUGIN = join(import.meta.dirname, "../../../plugin");

type Start = (root: string, env?: NodeJS.ProcessEnv, claude?: string) => EngineClient;

const test = base.extend<{
  createRepository: () => string;
  start: Start;
  /** A new project, already enabled. */
  open: (env?: NodeJS.ProcessEnv, claude?: string) => Promise<{ root: string; app: EngineClient }>;
}>({
  createRepository: async ({ onTestFinished }, use) => {
    await use(() => {
      const root = createFolder(onTestFinished);
      git(root, "init", "--quiet");
      return root;
    });
  },
  start: async ({ task: _ }, use) => {
    const clients: EngineClient[] = [];
    await use((root, env = {}, claude = FAKE) => {
      const args = ["--plugin", PLUGIN, "--claude", claude];
      const client = new EngineClient({ root, args, env: { ...process.env, ...env } });
      clients.push(client);
      return client;
    });
    await Promise.all(clients.map((client) => client.close()));
  },
  open: async ({ createRepository, start }, use) => {
    await use(async (env, claude) => {
      const root = createRepository();
      const app = start(root, env, claude);
      await app.request("project.enable", { history: true });
      return { root, app };
    });
  },
});

const ended = ({ finishedAt }: PromptGraph) => finishedAt !== null;
const pending = ({ status }: PromptGraph) => status === "awaiting_approval";
const states = (app: EngineClient, promptId: string) =>
  app.events.flatMap((event) =>
    event.event === "run.state" && event.promptId === promptId ? [event.status] : [],
  );

async function approve(app: EngineClient, prompt: PromptGraph, titles?: string[]) {
  const plan = prompt.plans.at(-1);
  await app.request("plan.decide", {
    planId: plan?.id ?? "",
    decision: {
      kind: "approve",
      stepIds: prompt.steps
        .filter((step) => step.planId === plan?.id && (titles?.includes(step.title) ?? true))
        .map(({ id }) => id),
      droppedCriteria: [],
    },
  });
}

describe.concurrent("a prompt", () => {
  test("goes from submission to completion", async ({ open }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete] Add a greeting" });
    const waiting = await app.until(promptId, pending);
    expect(waiting.steps.map(({ title, ordinal }) => [ordinal, title])).toEqual([
      [1, "model"],
      [2, "route"],
      [3, "docs"],
    ]);
    expect(existsSync(join(root, "src"))).toBe(false);

    await approve(app, waiting, ["model", "route"]);
    const done = await app.until(promptId, ended);
    expect(done).toMatchObject({ number: 1, source: "app", status: "done", answer: "All done." });
    expect(done.steps.map(({ status }) => status)).toEqual(["done", "done", "skipped"]);
    expect(done.steps[1]?.dependsOn).toEqual([done.steps[0]?.id]);
    expect(done.steps[0]?.criteria).toMatchObject([{ met: true, evidence: "Checked" }]);
    expect(done.changes.map(({ file, stepId, added }) => [file, stepId, added])).toEqual([
      ["src/model.txt", done.steps[0]?.id, 1],
      ["src/route.txt", done.steps[1]?.id, 1],
    ]);
    expect(existsSync(join(root, "docs"))).toBe(false);

    const content = await app.request("change.content", { changeId: done.changes[0]?.id ?? "" });
    expect(content).toMatchObject({ before: null, after: "model\n" });
    expect(states(app, promptId)).toEqual(["reading", "awaiting_approval", "running", "done"]);
    expect(app.events).toContainEqual({ event: "run.text", promptId, delta: "All done." });
    expect(app.events).toContainEqual({
      event: "run.activity",
      promptId,
      label: "Editing src/model.txt",
    });
  });

  test("written by another process is announced to the app", async ({ open }) => {
    const { root, app } = await open();
    const db = openProjectDb(root);
    const text = "From the terminal";
    const promptId = recordPrompt(db, { sessionId: "terminal", runId: null, text });
    db.close();
    await app.event(({ event, promptId: id }) => event === "graph.changed" && id === promptId);
    expect(await app.prompt(promptId)).toMatchObject({ source: "terminal", status: "reading" });
  });

  test("is revised with the user's feedback", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[revise]" });
    const first = await app.until(promptId, pending);
    await app.request("plan.decide", {
      planId: first.plans[0]?.id ?? "",
      decision: { kind: "request_changes", feedback: "Only the docs" },
    });
    const second = await app.until(
      promptId,
      (prompt) => pending(prompt) && prompt.plans[0]?.revision === 2,
    );
    expect(second.steps.map(({ title }) => title)).toEqual(["Only the docs"]);
    await app.request("plan.decide", {
      planId: second.plans[0]?.id ?? "",
      decision: { kind: "reject" },
    });
    const done = await app.until(promptId, ended);
    expect(done).toMatchObject({
      status: "rejected",
      answer: "changes_requested, then rejected",
      changes: [],
    });
  });

  test("asks the user for permission, one request at a time", async ({ open }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[permissions]" });
    await approve(app, await app.until(promptId, pending));

    const command = await app.until(promptId, ({ permissions }) => permissions.length > 0);
    expect(command.permissions[0]).toMatchObject({
      toolName: "Bash",
      input: { command: "echo generated > generated.txt" },
    });
    const first = command.permissions[0]?.id ?? "";
    await app.request("permission.decide", { requestId: first, allow: true });

    const edit = await app.until(
      promptId,
      ({ permissions }) => permissions.length > 0 && permissions[0]?.id !== first,
    );
    expect(edit.permissions[0]).toMatchObject({ toolName: "Write" });
    await app.request("permission.decide", {
      requestId: edit.permissions[0]?.id ?? "",
      allow: false,
      message: "Leave it",
    });

    const done = await app.until(promptId, ended);
    expect(done.answer).toContain("Leave it");
    expect(existsSync(join(root, "outside.txt"))).toBe(false);
    expect(done.changes).toMatchObject([
      { file: "generated.txt", outOfScope: true, stepId: done.steps[0]?.id },
    ]);
  });

  test("cannot edit without a plan, and what slips through is shown outside it", async ({
    open,
  }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[unplanned]" });
    const done = await app.until(promptId, ended);
    expect(done.answer).toContain("No approved step is active");
    expect(existsSync(join(root, "blocked.txt"))).toBe(false);
    expect(done.changes).toMatchObject([{ file: "sneaky.txt", stepId: null }]);
  });

  test("that stops too early is asked once to go on", async ({ open }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[lazy]" });
    await approve(app, await app.until(promptId, pending));
    const done = await app.until(promptId, ended);
    expect(readFileSync(join(root, ".git/nudge.txt"), "utf8")).toContain('S1 "work"');
    expect(done).toMatchObject({ status: "interrupted", steps: [{ status: "approved" }] });
  });

  test("continues a conversation, with the model the user chose", async ({ open }) => {
    const { app } = await open();
    const first = await app.request("prompt.submit", { text: "[resumed]" });
    const { sessionId, answer, status } = await app.until(first.promptId, ended);
    expect([answer, status]).toEqual(["new", "answered"]);
    const second = await app.request("prompt.submit", {
      text: "[resumed]",
      resume: sessionId,
      model: "sonnet",
    });
    const next = await app.until(second.promptId, ended);
    expect(next).toMatchObject({ number: 2, sessionId, answer: "resumed sonnet" });
  });
});

describe.concurrent("queue and cancellation", () => {
  test("one prompt runs at a time, and the queue goes on after a cancellation", async ({
    open,
  }) => {
    const { app } = await open();
    const [running, waiting, dropped] = [
      await app.request("prompt.submit", { text: "[hang]" }),
      await app.request("prompt.submit", { text: "[answer]" }),
      await app.request("prompt.submit", { text: "[answer]" }),
    ];
    expect((await app.prompt(waiting.promptId)).status).toBe("queued");
    await app.request("prompt.cancel", { promptId: dropped.promptId });
    await app.request("prompt.cancel", { promptId: running.promptId });

    expect((await app.until(running.promptId, ended)).status).toBe("interrupted");
    expect((await app.until(waiting.promptId, ended)).status).toBe("answered");
    expect((await app.prompt(dropped.promptId)).status).toBe("interrupted");
    await expect(app.request("prompt.cancel", { promptId: waiting.promptId })).rejects.toThrow(
      "This prompt is not running.",
    );
  });

  test("Claude is ended by force when it does not stop", async ({ open }) => {
    const { app } = await open({ FAKE_IGNORE_SIGINT: "1" });
    const { promptId } = await app.request("prompt.submit", { text: "[hang]" });
    await app.event(({ event }) => event === "run.text");
    const startedAt = Date.now();
    await app.request("prompt.cancel", { promptId });
    expect((await app.until(promptId, ended)).status).toBe("interrupted");
    expect(Date.now() - startedAt).toBeGreaterThan(4_500);
  });

  test("closing the app interrupts the run", async ({ open, start }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete]" });
    await app.until(promptId, pending);
    await app.close();
    const next = start(root);
    await next.request("project.open", {});
    expect((await next.prompt(promptId)).status).toBe("interrupted");
  });

  test("a Claude that outlives a crash cannot go on after the app is back", async ({
    open,
    start,
  }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[orphan]" });
    await approve(app, await app.until(promptId, pending));
    await app.event(({ event }) => event === "run.text");
    app.process.kill("SIGKILL");
    await new Promise((resolve) => app.process.on("close", resolve));

    const next = start(root);
    await next.request("project.open", {});
    expect(await next.prompt(promptId)).toMatchObject({
      status: "interrupted",
      steps: [{ status: "approved" }],
    });
    writeFile(root, ".git/continue", "");
    const report = join(root, ".git/orphan.json");
    await expect.poll(() => existsSync(report), { timeout: 45_000 }).toBe(true);
    expect(JSON.parse(readFileSync(report, "utf8"))).toMatchObject([
      { ok: false, text: expect.stringContaining("No approved step is active") },
      { ok: false, text: expect.stringContaining("closed in Trama") },
      { ok: false, text: expect.stringContaining("closed in Trama") },
    ]);
    expect(existsSync(join(root, "late.txt"))).toBe(false);
    expect((await next.prompt(promptId)).permissions).toEqual([]);
  });
});

describe.concurrent("a run that cannot be trusted or fails", () => {
  test.for<[string, NodeJS.ProcessEnv, string]>([
    ["without the plugin", { FAKE_NO_PLUGIN: "1" }, "did not load the Trama plugin"],
    ["without its server", { FAKE_MCP_STATUS: "failed" }, "(failed)"],
    ["without its hooks", { FAKE_HOOKS_OFF: "1" }, "did not run the Trama hooks"],
  ])("is stopped %s", async ([_, env, message], { open }) => {
    const { root, app } = await open(env);
    const { promptId } = await app.request("prompt.submit", { text: "[hang]" });
    const done = await app.until(promptId, ended);
    expect(done).toMatchObject({ status: "failed", failure: { code: "plugin_not_loaded" } });
    expect(done.failure?.message).toContain(message);
    expect(existsSync(join(root, "src"))).toBe(false);
  });

  test.for<[string, string, string]>([
    ["[limit]", "usage_limit", "You've hit your limit"],
    ["[crash]", "claude_error", "Something broke inside"],
  ])("says why: %s", async ([text, code, message], { open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text });
    const { status, failure } = await app.until(promptId, ended);
    expect(status).toBe("failed");
    expect(failure?.code).toBe(code);
    expect(failure?.message).toContain(message);
  });

  test("says that Claude Code is not installed", async ({ open }) => {
    const { app } = await open({}, "/nonexistent/claude");
    const project = await app.request("project.open", {});
    expect(project.claude).toEqual({ status: "missing", version: null });
    const { promptId } = await app.request("prompt.submit", { text: "Hi" });
    expect((await app.until(promptId, ended)).failure?.code).toBe("claude_missing");
  });
});

describe.concurrent("project", () => {
  test("opening creates nothing, and nothing works before it is enabled", async ({
    createRepository,
    start,
  }) => {
    const root = createRepository();
    const app = start(root, { FAKE_LOGGED_OUT: "1" });
    expect(await app.request("project.open", {})).toEqual({
      root,
      name: root.split("/").at(-1),
      enabled: false,
      history: true,
      claude: { status: "logged_out", version: "2.1.356" },
    });
    await expect(app.request("prompt.submit", { text: "Hi" })).rejects.toMatchObject({
      code: "not_enabled",
    });
    expect(existsSync(join(root, ".trama"))).toBe(false);
    expect(await app.request("project.enable", { history: false })).toMatchObject({
      enabled: true,
      history: false,
    });
  });

  test("a folder inside the project opens the project", async ({ open, start }) => {
    const { root, app } = await open();
    await app.close();
    writeFile(root, "packages/a/x.txt", "x");
    const inner = start(join(root, "packages/a"));
    expect(await inner.request("project.open", {})).toMatchObject({ root, enabled: true });
  });

  test("is open in one window only", async ({ open, start }) => {
    const { root, app } = await open();
    const second = start(root);
    await expect(second.request("project.open", {})).rejects.toMatchObject({
      code: "already_open",
    });
    await app.close();
    expect(await second.request("project.open", {})).toMatchObject({ enabled: true });
  });

  test("lists prompts in pages, newest first", async ({ open }) => {
    const { app } = await open();
    for (let n = 0; n < 52; n += 1) await app.request("prompt.submit", { text: "[hang]" });
    const first = await app.request("prompt.list", {});
    expect([first.prompts[0]?.number, first.prompts.length]).toEqual([52, 50]);
    const second = await app.request("prompt.list", { cursor: first.nextCursor ?? "" });
    expect(second).toMatchObject({ prompts: [{ number: 2 }, { number: 1 }], nextCursor: null });
  });

  test("finds files by name", async ({ open }) => {
    const { root, app } = await open();
    writeFile(root, ".gitignore", "ignored/\n");
    for (const file of ["src/search-files.ts", "src/files/index.ts", "ignored/files.ts"]) {
      writeFile(root, file, "x");
    }
    const search = async (query: string) => (await app.request("files.search", { query })).files;
    expect(await search("FILES")).toEqual(["src/search-files.ts", "src/files/index.ts"]);
    expect(await search("srchfl")).toEqual(["src/search-files.ts"]);
    expect(await search("config.json")).toEqual([]);
  });

  test("refuses messages that are not in the protocol", async ({ open }) => {
    const { app } = await open();
    app.send("not json");
    app.send('{"op":"project.open"}');
    const refused = [
      { op: "plan.approve_everything" },
      { op: "prompt.submit", text: "  " },
      { op: "prompt.submit", text: "Hi", model: "--dangerously-skip-permissions" },
      { op: "prompt.submit", text: "Hi", resume: "../../etc" },
    ];
    for (const [index, message] of refused.entries()) {
      const id = 1_000 + index;
      expect(await app.respond(id, { id, ...message })).toMatchObject({
        id,
        ok: false,
        error: { code: "bad_request" },
      });
    }
    await expect(app.request("graph.get", { promptId: "ghost" })).rejects.toMatchObject({
      code: "rule",
    });
  });
});
