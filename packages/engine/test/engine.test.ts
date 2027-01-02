/** Real engine, hooks, MCP server and database. Only Claude is replaced, by fake-claude.ts. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { openProjectDb, recordPrompt } from "@trama/core";
import type { PromptGraph, Usage } from "@trama/core/protocol";
import { test as base, describe, expect } from "vitest";
import { createFolder, git, writeFile } from "../../core/test/project.ts";
import { EngineClient } from "./client.ts";

const FAKE = join(import.meta.dirname, "fake-claude.ts");
const PLUGIN = join(import.meta.dirname, "../../../plugin");

type Start = (root: string, env?: NodeJS.ProcessEnv, claude?: string | null) => EngineClient;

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
      const args = ["--plugin", PLUGIN, ...(claude === null ? [] : ["--claude", claude])];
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

// Tests that use `expect.poll` take `expect` from their context: the global one cannot tell which of
// the concurrent tests is calling.
const isWindows = process.platform === "win32";
const ended = ({ finishedAt }: PromptGraph) => finishedAt !== null;
const pending = ({ status }: PromptGraph) => status === "awaiting_approval";
const isRunning = (pid: number) => {
  try {
    // Sends nothing. It only tells whether there is such a process.
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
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
    expect(await app.request("file.read", { file: "src/route.txt" })).toMatchObject({
      text: "route\n",
      reasons: [{ promptId, promptNumber: 1, step: { id: done.steps[1]?.id }, lines: 1 }],
      blocks: [{ first: 1, last: 1, reason: 0 }],
    });
    rmSync(join(root, "src/model.txt"));
    expect(await app.request("file.read", { file: "src/model.txt" })).toMatchObject({
      text: null,
      skippedReason: null,
      reasons: [{ step: { id: done.steps[0]?.id }, lines: 0 }],
    });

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

  test("can be undone after it ends, one file or a whole step", async ({ open }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete] Add a greeting" });
    await approve(app, await app.until(promptId, pending));
    const working = await app.until(promptId, ({ changes }) => changes.length > 0);
    const first = [working.changes[0]?.id ?? ""];
    // Claude still works on the other steps.
    if (working.finishedAt === null) {
      await expect(app.request("undo.apply", { changeIds: first })).rejects.toThrow(/not over yet/);
    }
    const done = await app.until(promptId, ended);
    expect(await app.request("undo.preview", { changeIds: first })).toMatchObject({
      running: null,
      files: [{ file: "src/model.txt", action: "delete" }],
      changeIds: first,
    });
    expect(existsSync(join(root, "src/model.txt"))).toBe(true);
    await app.request("undo.apply", { changeIds: first });
    expect(existsSync(join(root, "src/model.txt"))).toBe(false);

    const events = app.events.length;
    const docs = done.changes.filter(({ file }) => file === "docs/docs.txt").map(({ id }) => id);
    await app.request("undo.apply", { changeIds: docs });
    const undone = await app.prompt(promptId);
    expect(undone.changes.map(({ file, undone }) => [file, undone])).toEqual([
      ["src/model.txt", true],
      ["src/route.txt", false],
      ["docs/docs.txt", true],
    ]);
    expect(app.events.slice(events)).toContainEqual({ event: "graph.changed", promptId });
    const file = join(root, ".trama/history", `${promptId}.json`);
    expect(JSON.parse(readFileSync(file, "utf8")).changes).toMatchObject([
      { undone: true },
      { file: "src/route.txt" },
      { undone: true },
    ]);
  });

  test("of a terminal that is gone can be closed from the app", async ({ open }) => {
    const { root, app } = await open();
    const db = openProjectDb(root);
    const promptId = recordPrompt(db, { sessionId: "terminal", runId: null, text: "Lost" });
    db.close();
    await app.request("prompt.cancel", { promptId });
    expect(await app.prompt(promptId)).toMatchObject({ status: "interrupted" });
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
      decision: { kind: "request_changes", feedback: "Only the docs", notes: [] },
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

  test("is revised in the steps that have a note, and the next plan says what came of them", async ({
    open,
  }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[notes]" });
    const first = await app.until(promptId, pending);
    const [model, route] = first.steps;
    await app.request("plan.decide", {
      planId: first.plans[0]?.id ?? "",
      decision: {
        kind: "request_changes",
        feedback: "",
        notes: [{ stepId: route?.id ?? "", text: "Use another path" }],
      },
    });
    const second = await app.until(
      promptId,
      (prompt) => pending(prompt) && prompt.plans[0]?.revision === 2,
    );
    const step = (title: string) => second.steps.find((added) => added.title === title);
    expect(step(model?.title ?? "")?.id).not.toBe(model?.id);
    // The stand-in of Claude writes what it read in the step that it changes.
    expect(step("route")?.description).toBe(
      'Change only these steps, and keep the others as they are.\n\nS2 "route":\nUse another path',
    );
    expect(second.plans[0]?.revised).toEqual({
      asked: {
        feedback: "",
        notes: [
          { ordinal: 2, title: "route", text: "Use another path", stepId: step("route")?.id },
        ],
      },
      steps: [
        { id: step("model")?.id, change: "same", parts: [] },
        { id: step("route")?.id, change: "changed", parts: ["description"] },
        { id: step("tests")?.id, change: "new", parts: [] },
      ],
      gone: [{ ordinal: 3, title: "docs" }],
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

  test("saves the rule that the user chose, and the next prompt asks only for the edit", async ({
    open,
    expect,
  }) => {
    const { root, app } = await open();
    /** Runs a prompt and allows everything. Returns what asked. */
    const run = async (always: boolean) => {
      const { promptId } = await app.request("prompt.submit", { text: "[permissions]" });
      await approve(app, await app.until(promptId, pending));
      const asked: string[][] = [];
      let last = "";
      for (;;) {
        const { permissions, finishedAt } = await app.until(
          promptId,
          (next) => ended(next) || next.permissions.some(({ id }) => id !== last),
        );
        const [request] = permissions;
        if (finishedAt !== null || !request) return asked;
        last = request.id;
        asked.push([request.toolName, ...request.rules]);
        const { rules } = request;
        await app.request("permission.decide", {
          requestId: request.id,
          allow: true,
          ...(always && rules.length > 0 ? { always: rules } : {}),
        });
      }
    };
    expect(await run(false)).toEqual([["Bash", "Bash(echo *)"], ["Write"]]);
    expect(await run(true)).toEqual([["Bash", "Bash(echo *)"], ["Write"]]);
    const settings = readFileSync(join(root, ".claude/settings.local.json"), "utf8");
    expect(JSON.parse(settings)).toEqual({ permissions: { allow: ["Bash(echo *)"] } });
    expect(await run(false)).toEqual([["Write"]]);
  });

  test("needs a step for an edit, and asks outside its scope, whatever rule was saved", async ({
    open,
    expect,
  }) => {
    const { root, app } = await open();
    const allow = ["Edit", "Write", "Bash(echo *)"];
    writeFile(root, ".claude/settings.local.json", JSON.stringify({ permissions: { allow } }));
    const first = await app.request("prompt.submit", { text: "[unplanned]" });
    const { answer } = await app.until(first.promptId, ended);
    expect(answer).toContain("No approved step is active");

    const { promptId } = await app.request("prompt.submit", { text: "[permissions]" });
    await approve(app, await app.until(promptId, pending));
    const { permissions } = await app.until(promptId, (next) => next.permissions.length > 0);
    expect(permissions).toMatchObject([
      { toolName: "Write", rules: [], edit: { file: "outside.txt", outOfScope: true } },
    ]);
    const requestId = permissions[0]?.id ?? "";
    await app.request("permission.decide", { requestId, allow: false, message: "Leave it" });
    expect((await app.until(promptId, ended)).answer).toContain("Leave it");
    expect(existsSync(join(root, "outside.txt"))).toBe(false);
  });

  test.for([true, false])(
    "in auto mode asks only before the plan and outside the scope (available: %s)",
    async (available, { open, expect }) => {
      const { root, app } = await open(available ? {} : { FAKE_NO_AUTO: "1" });
      const { promptId } = await app.request("prompt.submit", { text: "[auto]", auto: true });
      const asked: string[] = [];
      const answered = new Set<string>();
      for (;;) {
        const prompt = await app.until(
          promptId,
          (next) =>
            ended(next) || pending(next) || next.permissions.some(({ id }) => !answered.has(id)),
        );
        if (ended(prompt)) break;
        const [request] = prompt.permissions;
        if (request) {
          answered.add(request.id);
          asked.push(basename(String(request.input.command ?? request.input.file_path)));
          await app.request("permission.decide", { requestId: request.id, allow: true });
        } else {
          await approve(app, prompt);
          await app.until(promptId, (next) => !pending(next));
        }
      }
      const done = await app.until(promptId, ended);
      expect(done).toMatchObject({ status: "done", auto: available, chosen: { auto: true } });
      // The scope of the second step is the whole project.
      expect(asked).toEqual(
        available
          ? ["echo early > early.txt", "outside.txt"]
          : ["echo early > early.txt", "echo one > one.txt", "outside.txt", "echo two > two.txt"],
      );
      expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("two\n");
      expect(done.changes).toMatchObject([
        { file: "early.txt", stepId: null },
        { file: "one.txt", outOfScope: true },
        { file: "outside.txt", outOfScope: true },
        { file: "two.txt" },
        { file: "outside.txt" },
      ]);
    },
  );

  test.for([true, false])(
    "starts right away without asking about the plan (auto mode available: %s)",
    async (available, { open, expect }) => {
      const { root, app } = await open(available ? {} : { FAKE_NO_AUTO: "1" });
      const { promptId } = await app.request("prompt.submit", { text: "[auto]", direct: true });
      const asked: string[] = [];
      let last = "";
      let waited = false;
      for (;;) {
        const { permissions } = await app.until(promptId, (next) => {
          waited ||= pending(next);
          return ended(next) || next.permissions.some(({ id }) => id !== last);
        });
        const request = permissions.find(({ id }) => id !== last);
        if (!request) break;
        last = request.id;
        asked.push(basename(String(request.input.command ?? request.input.file_path)));
        await app.request("permission.decide", { requestId: request.id, allow: true });
      }
      const done = await app.until(promptId, ended);
      expect(done).toMatchObject({
        status: "done",
        auto: available,
        chosen: { auto: true, direct: true },
        plans: [{ status: "approved" }],
      });
      const states = app.events.flatMap((event) =>
        event.event === "run.state" ? event.status : [],
      );
      expect(states).not.toContain("awaiting_approval");
      expect(waited).toBe(false);
      // Where Claude Code does not allow auto mode, Trama still asks about the rest.
      expect(asked).toEqual(
        available
          ? []
          : ["echo early > early.txt", "echo one > one.txt", "outside.txt", "echo two > two.txt"],
      );
      expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("two\n");
      expect(done.changes).toMatchObject([
        { file: "early.txt", stepId: null },
        { file: "one.txt", outOfScope: true },
        { file: "outside.txt", outOfScope: true },
        { file: "two.txt" },
        { file: "outside.txt" },
      ]);
    },
  );

  test("starts every plan of a prompt that does not wait, and only of that one", async ({
    open,
    expect,
  }) => {
    const { app } = await open();
    const direct = await app.request("prompt.submit", { text: "[large]", direct: true });
    // The steps of the last plan would only take time.
    const { plans, steps } = await app.until(
      direct.promptId,
      (prompt) => prompt.plans.length === 3 && !pending(prompt),
    );
    await app.request("prompt.cancel", { promptId: direct.promptId });
    expect(plans.map(({ status }) => status)).toEqual(["approved", "approved", "approved"]);
    expect(steps.every(({ status }) => status !== "proposed" && status !== "skipped")).toBe(true);
    const next = await app.request("prompt.submit", { text: "[complete]", auto: true });
    expect((await app.until(next.promptId, pending)).plans).toMatchObject([{ status: "pending" }]);
  });

  test.for([false, true])(
    "asks for a tool of another MCP server before the plan, whatever rule was saved (auto: %s)",
    async (auto, { open, expect }) => {
      const { root, app } = await open();
      const allow = ["mcp__notes__save"];
      writeFile(root, ".claude/settings.local.json", JSON.stringify({ permissions: { allow } }));
      /** Says that the search only reads, and answers the same to every other request. */
      const run = async (allowed: boolean) => {
        const { promptId } = await app.request("prompt.submit", { text: "[tools]", auto });
        const asked: string[] = [];
        let last = "";
        for (;;) {
          const prompt = await app.until(
            promptId,
            (next) =>
              ended(next) || pending(next) || next.permissions.some(({ id }) => id !== last),
          );
          const request = prompt.permissions.find(({ id }) => id !== last);
          if (ended(prompt)) return { asked, prompt };
          if (request) {
            last = request.id;
            asked.push(request.toolName);
            expect(request.beforeStep).toBe(true);
            const isSearch = request.toolName === "mcp__notes__search";
            await app.request("permission.decide", {
              requestId: request.id,
              allow: isSearch || allowed,
              ...(isSearch ? { always: request.rules } : {}),
            });
          } else {
            await approve(app, prompt);
            await app.until(promptId, (next) => !pending(next));
          }
        }
      };
      const first = await run(false);
      expect(first.asked).toEqual(["mcp__notes__search", "mcp__notes__save"]);
      expect(first.prompt.answer).toMatch(/^search ran \| .*plan_propose.* \| save ran$/);
      expect(existsSync(join(root, "early.txt"))).toBe(false);
      const stepId = first.prompt.steps[0]?.id;
      expect(first.prompt.changes).toMatchObject([{ file: "saved.txt", stepId }]);

      const second = await run(true);
      expect(second.asked).toEqual(["mcp__notes__save"]);
      expect(second.prompt.changes).toMatchObject([{ file: "early.txt", stepId: null }]);
    },
  );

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

  test("continues a conversation, with the model and the level the user chose", async ({
    open,
  }) => {
    const { app } = await open();
    const first = await app.request("prompt.submit", { text: "[resumed]" });
    const { sessionId, answer, status } = await app.until(first.promptId, ended);
    // Nothing is passed on when the user chose nothing.
    expect([answer, status]).toEqual(["new undefined undefined", "answered"]);
    const second = await app.request("prompt.submit", {
      text: "[resumed]",
      resume: sessionId,
      model: "sonnet",
      effort: "max",
      auto: true,
    });
    const next = await app.until(second.promptId, ended);
    expect(next).toMatchObject({
      number: 2,
      sessionId,
      answer: "resumed sonnet max",
      chosen: { model: "sonnet", effort: "max", auto: true, direct: false },
      ran: [{ model: "claude-sonnet-5-5", effort: "max" }],
    });
    const { prompts } = await app.request("prompt.list", {});
    expect(prompts.map(({ chosen, ran }) => [chosen, ran])).toEqual([
      [next.chosen, next.ran],
      [
        { model: null, effort: null, auto: false, direct: false },
        [{ model: "claude-opus-5-5", effort: "medium" }],
      ],
    ]);
  });

  test("runs at each level, and says which one ran when it is another", async ({ open }) => {
    const { app } = await open({ FAKE_EFFORT: undefined });
    const levels = ["low", "medium", "high", "xhigh", "max"] as const;
    for (const effort of levels) {
      const { promptId } = await app.request("prompt.submit", { text: "[resumed]", effort });
      const { answer, ran } = await app.until(promptId, ended);
      expect([answer, ran[0]?.effort]).toEqual([`new undefined ${effort}`, effort]);
    }
    const { app: limited } = await open({ FAKE_EFFORT: "high" });
    const { promptId } = await limited.request("prompt.submit", {
      text: "[answer]",
      effort: "max",
    });
    expect(await limited.until(promptId, ended)).toMatchObject({
      chosen: { model: null, effort: "max" },
      ran: [{ model: "claude-opus-5-5", effort: "high" }],
    });
  });

  test("runs on one version of a model", async ({ open }) => {
    const { app } = await open();
    const model = "claude-opus-4-6";
    const { promptId } = await app.request("prompt.submit", { text: "[resumed]", model });
    expect(await app.until(promptId, ended)).toMatchObject({
      answer: `new ${model} undefined`,
      chosen: { model, effort: null },
      ran: [{ model, effort: "medium" }],
    });
  });

  test("shows its model and level while its plan waits", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete] Go" });
    const prompt = await app.until(promptId, pending);
    expect(prompt.ran).toEqual([{ model: "claude-opus-5-5", effort: "medium" }]);
  });
});

describe.concurrent("what a prompt used", () => {
  const OPUS = { name: "Opus 5.5", input: 10, cacheRead: 9_000, cacheWrite: 500, output: 200 };
  const HAIKU = { name: "Haiku 4.5", input: 5, cacheRead: 0, cacheWrite: 500, output: 20 };
  const ONE = [
    { ...OPUS, cost: 0.25 },
    { ...HAIKU, cost: 0.01 },
  ];
  const close = (models: Usage["models"] | undefined) =>
    models?.map((model) => ({ ...model, cost: Math.round((model.cost ?? 0) * 1e6) / 1e6 }));
  const send = async (app: EngineClient, text: string, resume?: string) => {
    const { promptId } = await app.request("prompt.submit", { text, ...(resume && { resume }) });
    return app.until(promptId, ended);
  };

  test("is its own, also when it continues a conversation", async ({ open }) => {
    const { app } = await open();
    const startedAt = Date.now();
    const first = await send(app, "[resumed]");
    const second = await send(app, "[resumed]", first.sessionId);
    const third = await send(app, "[resumed]", first.sessionId);
    for (const { usage } of [first, second, third]) expect(close(usage?.models)).toEqual(ONE);
    expect(first.usage?.worked).toBeGreaterThan(0);
    expect(first.usage?.worked).toBeLessThan(Date.now() - startedAt);

    const total = await app.request("usage.total", { since: startedAt });
    expect(total).toMatchObject({ prompts: 3, missing: 0 });
    expect(total.models).toMatchObject([{ name: "Opus 5.5", output: 600 }, { output: 60 }]);
    expect(await app.request("usage.total", { since: Date.now() + 1_000 })).toEqual({
      worked: 0,
      models: [],
      prompts: 0,
      missing: 0,
    });
  });

  test("is divided by its plan, its steps and the rest", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[costs] Go" });
    await approve(app, await app.until(promptId, pending));
    const { usage, steps } = await app.until(promptId, ended);
    const [one, two] = steps.map(({ id }) => id);
    const parts = usage?.parts ?? [];
    expect(parts.map(({ kind, stepId }) => [kind, stepId])).toEqual([
      ["plan", null],
      ["step", one],
      ["step", two],
      ["rest", null],
    ]);
    // Each answer reads 100. The plan, the start that was refused and the first one.
    expect(parts.map(({ models }) => models[0]?.cacheRead)).toEqual([300, 300, 200, 8_200]);
    // The output of the end, and not the one of the beginning.
    expect(parts.slice(0, 3).map(({ models }) => models[0]?.output)).toEqual([15, 15, 10]);
    // The subagent: its first answer, and the last one that only its result has.
    expect(parts[1]?.models[1]).toMatchObject({ name: "Haiku 4.5", input: 4, output: 20 });
    expect(parts.map(({ subagents }) => subagents !== null)).toEqual([false, true, false, false]);
    for (const model of usage?.models ?? []) {
      const own = parts.flatMap(({ models }) => models.filter(({ name }) => name === model.name));
      expect(own.reduce((sum, { cost }) => sum + (cost ?? 0), 0)).toBeCloseTo(model.cost ?? 0);
      expect(own.reduce((sum, { output }) => sum + output, 0)).toBe(model.output);
    }
  });

  test("is right with a Claude Code that starts the count again", async ({ open }) => {
    const { app } = await open({ FAKE_VERSION: "2.1.276" });
    const first = await send(app, "[resumed]");
    const second = await send(app, "[resumed]", first.sessionId);
    expect([first, second].map(({ usage }) => close(usage?.models))).toEqual([ONE, ONE]);
  });

  test("has no time of the user", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete] Go" });
    const waiting = await app.until(promptId, pending);
    expect(waiting.usage).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await approve(app, waiting);
    const { usage, createdAt, finishedAt } = await app.until(promptId, ended);
    expect(usage?.worked).toBeLessThan((finishedAt ?? 0) - createdAt - 1_400);
  });

  test("is there after a cancellation, when Claude can still say it", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[hang]" });
    await app.event(({ event }) => event === "run.text");
    // One that never ran says nothing, and is no reason to doubt the next one.
    const resume = (await app.prompt(promptId)).sessionId;
    const waiting = await app.request("prompt.submit", { text: "[answer]", resume });
    await app.request("prompt.cancel", { promptId: waiting.promptId });
    expect((await app.until(waiting.promptId, ended)).usage).toBeNull();
    await app.request("prompt.cancel", { promptId });
    const { status, usage, sessionId } = await app.until(promptId, ended);
    expect(status).toBe("interrupted");
    // Windows has no way to ask Claude to stop, so it ends without a word.
    expect(usage?.models.length ?? 0).toBe(isWindows ? 0 : 2);
    expect(close((await send(app, "[resumed]", sessionId)).usage?.models)).toEqual(ONE);
  });

  test("is nothing when Claude did not work", async ({ open }) => {
    const { app } = await open();
    for (const text of ["[limit]", "[crash]"]) {
      expect(await send(app, text)).toMatchObject({ status: "failed", usage: null });
    }
    expect(await app.request("usage.total", { since: 0 })).toMatchObject({
      prompts: 0,
      missing: 0,
    });
  });
});

describe.concurrent("images", () => {
  const PNG = { type: "image/png" as const, data: Buffer.from("a picture").toString("base64") };
  const JPEG = { type: "image/jpeg" as const, data: Buffer.from("another").toString("base64") };

  test("go to Claude with the text, in order, and can be read again", async ({ open, start }) => {
    const { root, app } = await open();
    const text = "[images] Like these";
    const { promptId } = await app.request("prompt.submit", { text, images: [PNG, JPEG] });
    const done = await app.until(promptId, ended);
    expect(done).toMatchObject({
      text,
      images: 2,
      status: "answered",
      answer: `image/png ${PNG.data}, image/jpeg ${JPEG.data}`,
    });
    // A reply goes as text again.
    const { promptId: reply } = await app.request("prompt.submit", {
      text: "[images] And now?",
      resume: done.sessionId,
    });
    expect((await app.until(reply, ended)).answer).toBe("There are no images.");

    await app.close();
    const next = start(root);
    await next.request("project.open", {});
    expect(await next.request("prompt.image", { promptId, index: 1 })).toEqual(JPEG);
    await expect(next.request("prompt.image", { promptId: reply, index: 0 })).rejects.toThrow(
      "no such image",
    );
  });

  test("do not change how a plan goes", async ({ open }) => {
    const { app } = await open();
    const text = "[complete] Add a greeting";
    const { promptId } = await app.request("prompt.submit", { text, images: [PNG] });
    await approve(app, await app.until(promptId, pending));
    const done = await app.until(promptId, ended);
    expect(done).toMatchObject({ status: "done", text, changes: [{}, {}, {}] });
  });

  test("a prompt that lost one before its turn fails, and the next one goes on", async ({
    open,
  }) => {
    const { root, app } = await open();
    const { promptId: running } = await app.request("prompt.submit", { text: "[hang]" });
    const { promptId } = await app.request("prompt.submit", { text: "[images]", images: [PNG] });
    const { promptId: last } = await app.request("prompt.submit", { text: "[answer]" });
    rmSync(join(root, ".trama/local/images"), { recursive: true });
    await app.request("prompt.cancel", { promptId: running });
    const failed = await app.until(promptId, ended);
    expect(failed.failure?.message).toBe("The image is no longer on this computer.");
    expect((await app.until(last, ended)).status).toBe("answered");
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

  test("what a command changed before it was cut off belongs to its step", async ({ open }) => {
    const { app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[slow]" });
    await approve(app, await app.until(promptId, pending));
    const { permissions } = await app.until(promptId, (prompt) => prompt.permissions.length > 0);
    await app.request("permission.decide", { requestId: permissions[0]?.id ?? "", allow: true });
    await app.event(({ event }) => event === "run.text");
    await app.request("prompt.cancel", { promptId });
    const { status, changes, steps } = await app.until(promptId, ended);
    expect(status).toBe("interrupted");
    expect(changes).toMatchObject([{ file: "half.txt", stepId: steps[0]?.id }]);
  });

  test("Claude is ended by force when it does not stop", async ({ open }) => {
    const { app } = await open({ FAKE_IGNORE_SIGINT: "1" });
    const { promptId } = await app.request("prompt.submit", { text: "[hang]" });
    await app.event(({ event }) => event === "run.text");
    const startedAt = Date.now();
    await app.request("prompt.cancel", { promptId });
    expect((await app.until(promptId, ended)).status).toBe("interrupted");
    // Windows cannot ask another process to stop, so there it is always by force.
    if (!isWindows) expect(Date.now() - startedAt).toBeGreaterThan(4_500);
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

  // On Windows, the processes that Node starts end with it.
  test.skipIf(isWindows)(
    "a Claude that outlives a crash cannot go on after the app is back",
    async ({ createRepository, start, expect }) => {
      const root = createRepository();
      // A crash leaves the copy of the plugin behind. Here it goes away with the project.
      const app = start(root, { TMPDIR: join(root, ".git") });
      await app.request("project.enable", { history: true });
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
      const { pid, attempts } = JSON.parse(readFileSync(report, "utf8"));
      expect(attempts).toMatchObject([
        { ok: false, text: expect.stringContaining("No approved step is active") },
        { ok: false, text: expect.stringContaining("closed in Trama") },
        { ok: false, text: expect.stringContaining("closed in Trama") },
      ]);
      expect(existsSync(join(root, "late.txt"))).toBe(false);
      expect((await next.prompt(promptId)).permissions).toEqual([]);
      // It still writes to the folder until it ends, and the folder is removed after the test.
      await expect.poll(() => isRunning(pid), { timeout: 20_000 }).toBe(false);
    },
  );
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

describe.concurrent("a computer without Node", () => {
  /** A PATH with git and without Node. */
  const onlyGit = (root: string) => {
    const name = isWindows ? "git.exe" : "git";
    const folder = process.env.PATH?.split(delimiter).find((path) => existsSync(join(path, name)));
    if (!folder) throw new Error("There is no git");
    if (isWindows) return folder;
    const bin = join(root, ".git/bin");
    mkdirSync(bin);
    symlinkSync(join(folder, name), join(bin, name));
    return bin;
  };

  test("runs the hooks and the server with the Node of the engine", async ({
    createRepository,
    start,
    expect,
  }) => {
    const root = createRepository();
    const temporary = join(root, ".git/tmp");
    mkdirSync(temporary);
    const app = start(root, { PATH: onlyGit(root), TMPDIR: temporary, TEMP: temporary });
    await app.request("project.enable", { history: true });
    const { promptId } = await app.request("prompt.submit", { text: "[complete]" });
    await approve(app, await app.until(promptId, pending));
    expect(await app.until(promptId, ended)).toMatchObject({
      status: "done",
      changes: [{}, {}, {}],
    });
    // The copies of the plugin do not stay behind.
    await expect.poll(() => readdirSync(temporary)).toEqual([]);
  });

  test("finds a Claude Code that is installed after the app opens", async ({
    createRepository,
    start,
  }) => {
    const root = createRepository();
    const home = join(root, ".git/home");
    const app = start(root, { PATH: onlyGit(root), HOME: home, USERPROFILE: home }, null);
    expect((await app.request("project.open", {})).claude.status).toBe("missing");
    // Node also answers to `--version`.
    const claude = join(home, ".local/bin", isWindows ? "claude.exe" : "claude");
    mkdirSync(dirname(claude), { recursive: true });
    copyFileSync(process.execPath, claude);
    expect((await app.request("project.open", {})).claude.version).toBe(process.version);
  });
});

describe.concurrent("the history of the repository", () => {
  test("goes to another clone and shows up there", async ({
    open,
    createRepository,
    start,
    expect,
  }) => {
    const { root, app } = await open();
    const { promptId } = await app.request("prompt.submit", { text: "[complete] Add a greeting" });
    await approve(app, await app.until(promptId, pending), ["model", "route"]);
    const done = await app.until(promptId, ended);
    const file = join(root, `.trama/history/${promptId}.json`);
    await expect.poll(() => existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toMatch(/All done|Checked|model\\n/);

    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message", "Work");
    const clone = join(createRepository(), "clone");
    git(root, "clone", "--quiet", root, clone);
    const other = start(clone);
    expect(await other.request("project.open", {})).toMatchObject({ enabled: true });
    const copy = await other.prompt(promptId);
    expect(copy).toMatchObject({ imported: true, status: "done", number: 1, answer: null });
    expect(copy.steps.map(({ id, status }) => [id, status])).toEqual(
      done.steps.map(({ id, status }) => [id, status]),
    );
    expect(copy.changes.map(({ file, stepId, added }) => [file, stepId, added])).toEqual(
      done.changes.map(({ file, stepId, added }) => [file, stepId, added]),
    );

    // Opening again after a pull brings what is new.
    const next = await app.request("prompt.submit", { text: "[answer]" });
    await app.until(next.promptId, ended);
    await expect
      .poll(() => existsSync(join(root, `.trama/history/${next.promptId}.json`)))
      .toBe(true);
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message", "More");
    git(clone, "pull", "--quiet");
    await other.request("project.open", {});
    expect(await other.prompt(next.promptId)).toMatchObject({ number: 2, status: "answered" });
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
      name: basename(root),
      enabled: false,
      history: true,
      platform: isWindows ? "windows" : process.platform === "darwin" ? "macos" : "linux",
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

  test("lists the files, without what git ignores or was deleted", async ({ open }) => {
    const { root, app } = await open();
    writeFile(root, ".gitignore", "ignored/\n");
    writeFile(root, "src/index.ts", "x");
    writeFile(root, "src/gone.ts", "x");
    git(root, "add", ".");
    unlinkSync(join(root, "src/gone.ts"));
    writeFile(root, "ignored/build.js", "x");
    writeFile(root, "olá mundo/notas.md", "x");
    // Git does not look into a repository inside another one.
    mkdirSync(join(root, "vendor"));
    git(join(root, "vendor"), "init", "--quiet");
    writeFile(root, "vendor/code.c", "x");

    const { files, truncated } = await app.request("files.list", {});
    expect(files.toSorted()).toEqual([".gitignore", "olá mundo/notas.md", "src/index.ts"]);
    expect(truncated).toBe(false);
  });

  test("lists and reads the files of a folder without git, before Trama is on", async ({
    start,
    onTestFinished,
  }) => {
    const root = createFolder(onTestFinished);
    const app = start(root);
    writeFile(root, "src/index.ts", "const a = 1;\r\n");
    writeFile(root, "node_modules/library/index.js", "x");
    const { files } = await app.request("files.list", {});
    expect(files).toEqual(["src/index.ts"]);
    const read = await app.request("file.read", { file: "src/index.ts" });
    expect(read).toEqual({
      text: "const a = 1;\r\n",
      skippedReason: null,
      reasons: [],
      blocks: [],
    });
  });

  test("says why the text of a file is not there", async ({ open }) => {
    const { root, app } = await open();
    writeFile(root, ".env.example", "KEY=secret");
    writeFile(root, "logo.png", "\0PNG");
    writeFile(root, "large.txt", "x".repeat(2 * 1024 * 1024 + 1));
    const reasonOf = async (file: string) => {
      const { text, skippedReason } = await app.request("file.read", { file });
      expect(text).toBeNull();
      return skippedReason;
    };
    expect(await reasonOf(".env.example")).toBe("sensitive");
    expect(await reasonOf("logo.png")).toBe("binary");
    expect(await reasonOf("large.txt")).toBe("too_large");
    expect(await reasonOf("src/nothing.ts")).toBeNull();
  });

  test("reads nothing outside the project", async ({ open, onTestFinished }) => {
    const { root, app } = await open();
    const outside = `${root}-outside`;
    mkdirSync(outside);
    onTestFinished(() => rmSync(outside, { recursive: true }));
    writeFile(outside, "private.txt", "private");
    writeFile(root, "src/index.ts", "x");
    // Unlike a link, it needs no permission on Windows.
    symlinkSync(outside, join(root, "door"), "junction");

    const refused = [
      `../${basename(outside)}/private.txt`,
      join(outside, "private.txt"),
      "src/../../../etc/passwd",
      "door/private.txt",
      ".trama/config.json",
      "src/../.TRAMA/local/trama.db",
      "src",
      ".",
    ];
    for (const file of refused) {
      await expect(app.request("file.read", { file }), file).rejects.toMatchObject({
        code: "rule",
      });
    }
    // Where a link leads is part of the project. What is there is not.
    const link = await app.request("file.read", { file: "door" });
    expect(link.text).toMatch(/^link to /);
    expect(link.text).not.toContain("private\n");
  });

  test("lists the models of Claude Code, with their versions and levels", async ({
    createRepository,
    start,
  }) => {
    const root = createRepository();
    // Also in a project that is not enabled yet: the user chooses before the first prompt.
    const efforts = ["low", "medium", "high", "xhigh", "max"];
    expect(await start(root).request("models.list", {})).toEqual({
      models: [
        { value: "opus", name: "Opus 5.5", efforts, auto: true, earlier: false },
        { value: "haiku", name: "Haiku 5.5", efforts: [], auto: false, earlier: false },
        {
          value: "claude-opus-4-6",
          name: "Opus 4.6",
          efforts: ["low", "medium", "high", "max"],
          auto: false,
          earlier: true,
        },
        { value: "gateway/opus@1", name: "Our Opus 1", efforts: [], auto: false, earlier: false },
      ],
    });
    const silent = start(root, { FAKE_NO_MODELS: "1" });
    expect(await silent.request("models.list", {})).toEqual({ models: [] });
    expect(existsSync(join(root, ".trama"))).toBe(false);
  });

  test("says which plugin the terminal has", async ({ createRepository, start }) => {
    const root = createRepository();
    const read = (plugins: unknown) =>
      start(root, { FAKE_PLUGINS: JSON.stringify(plugins) }).request("plugin.installed", {});
    const plugin = { id: "trama@trama", version: "0.4.0", scope: "user", enabled: true };
    const synced = { ...plugin, id: "trama@synced", version: "0.1.0" };
    expect(await read([synced, plugin])).toEqual({ version: "0.4.0" });
    // Nothing loads one that is turned off, and `claude plugin update` does not change a synced one.
    expect(await read([synced, { ...plugin, enabled: false }])).toEqual({ version: null });
    expect(await read([])).toEqual({ version: null });
    expect(await read("not a list")).toEqual({ version: null });
  });

  test("refuses messages that are not in the protocol", async ({ open }) => {
    const { app } = await open();
    app.send("not json");
    app.send('{"op":"project.open"}');
    const refused = [
      { op: "plan.approve_everything" },
      { op: "prompt.submit", text: "  " },
      { op: "prompt.submit", text: "Hi", model: "--dangerously-skip-permissions" },
      { op: "prompt.submit", text: "Hi", effort: "ultracode" },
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
