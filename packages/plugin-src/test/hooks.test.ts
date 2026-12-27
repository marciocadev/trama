/** Runs the published bundle as Claude Code does: one process per event. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  beat,
  createAppPrompt,
  finishPrompt,
  getPrompt,
  getSession,
  openProjectDb,
  readGraph,
  registerSession,
  startStep,
} from "@trama/core";
import { decidePermission, undoChanges } from "@trama/core/decisions";
import { describe, expect, test } from "vitest";
import {
  createFolder,
  createProject,
  SESSION,
  step,
  type TestProject,
  writeFile,
} from "../../core/test/project.ts";
import { pollUntil } from "../src/wait.ts";
import { before, hook, write } from "./hook.ts";

const bash = (command: string) => ({
  tool_name: "Bash",
  tool_use_id: `bash ${command}`,
  tool_input: { command },
});
/** A tool of another MCP server. */
const tool = (name: string, tool_input: Record<string, unknown> = {}) => ({
  tool_name: `mcp__notes__${name}`,
  tool_use_id: `tool ${name}`,
  tool_input,
});
const changes = ({ db, root }: TestProject) =>
  readGraph(db, root, null).prompts.flatMap((prompt) => prompt.changes);

describe("without .trama", () => {
  test.each([
    ["session-start", {}],
    ["user-prompt-submit", { prompt: "talk about /trama:on" }],
    ["pre-tool-use", write("/", "a.txt")],
    ["pre-tool-use", bash("ls")],
    ["pre-tool-use", tool("save")],
    ["post-tool-use", write("/", "a.txt")],
    ["permission-request", bash("ls")],
    ["stop", {}],
    ["session-end", {}],
  ])("%s says nothing and creates nothing", async (event, input) => {
    const root = createFolder();
    expect(await hook(root, event, input)).toEqual({ code: 0, output: null });
    expect(existsSync(join(root, ".trama"))).toBe(false);
  });
});

describe("/trama:on", () => {
  test("creates .trama, registers the session and injects the rules", async () => {
    const root = createFolder();
    const { output } = await hook(root, "user-prompt-submit", { prompt: "/trama:on" });
    expect(output.hookSpecificOutput.additionalContext).toContain("call plan_propose once");
    expect(output.hookSpecificOutput.additionalContext).toContain(SESSION);
    const db = openProjectDb(root);
    expect(getSession(db, SESSION)?.hooks_seen_at).toBeTypeOf("number");
    expect(readGraph(db, root, null).prompts).toEqual([]);
    db.close();
  });

  test("records what the user wrote after the command", async () => {
    const root = createFolder();
    await hook(root, "user-prompt-submit", { prompt: "/trama:on Add a login" });
    const db = openProjectDb(root);
    expect(readGraph(db, root, null).prompts.map((prompt) => prompt.text)).toEqual(["Add a login"]);
    db.close();
  });
});

describe("prompts", () => {
  test("the result of a background call is not a new prompt", async () => {
    const project = createProject();
    project.work();
    await hook(project.root, "user-prompt-submit", {
      prompt: "<task-notification>\n<status>completed</status>\n</task-notification>",
    });
    expect(readGraph(project.db, project.root, null).prompts).toHaveLength(1);
    expect(await before(project.root, write(project.root, "a.md"))).toBe("allow");
  });

  test("a decision made while Claude was away arrives with the next prompt, once", async () => {
    const { root, prompt, propose, approve } = createProject();
    prompt("First");
    const plan = propose([step("Login route")]);
    approve(plan.planId);
    const next = () => hook(root, "user-prompt-submit", { prompt: "Go on" });
    const { additionalContext } = (await next()).output.hookSpecificOutput;
    expect(additionalContext).toContain("The user approved it");
    expect(additionalContext).toContain(plan.id("Login route"));
    expect((await next()).output).toBeNull();
  });

  test("what the user undid arrives with the next prompt, once", async () => {
    const project = createProject();
    const { root, db } = project;
    const { promptId, stepId } = project.work();
    await hook(root, "pre-tool-use", write(root, "a.txt"));
    writeFile(root, "a.txt", "hi\n");
    await hook(root, "post-tool-use", write(root, "a.txt"));
    finishPrompt(db, promptId, { kind: "interrupted" });
    undoChanges(
      db,
      root,
      changes(project).map(({ id }) => id),
    );
    const next = () => hook(root, "user-prompt-submit", { prompt: "Go on" });
    const { additionalContext } = (await next()).output.hookSpecificOutput;
    expect(additionalContext).toContain("the user undid work of yours");
    const work = JSON.parse(additionalContext.split("\n").at(-1) ?? "");
    expect(work).toEqual([
      {
        prompt: "P1",
        step: { id: stepId, title: "work" },
        files: [{ file: "a.txt", now: "deleted" }],
      },
    ]);
    expect((await next()).output).toBeNull();
  });
});

describe("before a tool", () => {
  test("an edit without an active step is denied, with a way out", async () => {
    const { root, prompt } = createProject();
    prompt();
    const { output } = await hook(root, "pre-tool-use", write(root, "a.txt"));
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("step_start");
  });

  test("an active step allows edits in its scope and leaves the others to the user", async () => {
    const project = createProject();
    const { root } = project;
    const { stepId } = project.work(["docs/**"]);
    expect(await before(root, write(root, "docs/a.md"))).toBe("allow");
    expect(await before(root, write(root, "src/a.ts"))).toBeNull();
    expect(await before(root, write(root, "../a.md"))).toBeNull();

    writeFile(root, "docs/a.md", "hi\n");
    await hook(root, "post-tool-use", write(root, "docs/a.md"));
    expect(changes(project)).toMatchObject([
      { file: "docs/a.md", operation: "created", stepId, added: 1, outOfScope: false },
    ]);
  });

  test(".trama is closed to edits and shell commands", async () => {
    const { root, work } = createProject();
    work();
    expect(await before(root, write(root, ".trama/config.json"))).toBe("deny");
    expect(await before(root, bash("sqlite3 .trama/local/trama.db"))).toBe("deny");
    expect(await before(root, bash("ls"))).toBeNull();
  });

  test("Trama tools always receive the real session id", async () => {
    const { root } = createProject();
    const { output } = await hook(root, "pre-tool-use", {
      tool_name: "mcp__plugin_trama_trama__step_start",
      tool_input: { session_id: "made up", step_id: "x" },
    });
    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "allow",
      updatedInput: { session_id: SESSION, step_id: "x" },
    });
  });
});

describe("the model and the level", () => {
  const OPUS = { model: "claude-opus-5-5", effort: { level: "high" } };
  const setups = ({ db, root }: TestProject) =>
    readGraph(db, root, null).prompts.map(({ ran }) => ran);

  test("come with the first tool, and again when they change", async () => {
    const project = createProject();
    const { root, prompt } = project;
    prompt();
    await before(root, { ...bash("ls"), ...OPUS });
    await before(root, { ...write(root, "a.txt"), ...OPUS });
    await hook(root, "stop", { ...OPUS, effort: { level: "xhigh" } });
    expect(setups(project)).toEqual([
      [
        { model: "claude-opus-5-5", effort: "high" },
        { model: "claude-opus-5-5", effort: "xhigh" },
      ],
    ]);
  });

  test("come with the answer when no tool was used", async () => {
    const project = createProject();
    project.prompt("Question");
    await hook(project.root, "stop", { ...OPUS, last_assistant_message: "Answer" });
    expect(setups(project)).toEqual([[{ model: "claude-opus-5-5", effort: "high" }]]);
  });

  test("of a subagent are not the ones of the prompt", async () => {
    const project = createProject();
    project.prompt();
    const inside = { agent_id: "a1", model: "claude-haiku-5-5", effort: { level: "low" } };
    await before(project.root, { ...bash("ls"), ...inside });
    expect(setups(project)).toEqual([[]]);
  });

  test("may be missing: a model without levels, or an earlier Claude Code", async () => {
    const project = createProject();
    const { root } = project;
    project.work(["docs/**"]);
    expect(await before(root, write(root, "docs/a.md"))).toBe("allow");
    expect(setups(project)).toEqual([[]]);
    await before(root, { ...bash("ls"), model: "claude-haiku-4-5" });
    expect(setups(project)).toEqual([[{ model: "claude-haiku-4-5", effort: null }]]);
  });

  test("in a form that Trama does not know block no edit", async () => {
    const project = createProject();
    const { root } = project;
    project.work(["docs/**"]);
    const strange = { ...write(root, "docs/a.md"), model: { id: "x" }, effort: "high" };
    expect(await before(root, strange)).toBe("allow");
    expect(setups(project)).toEqual([[]]);
  });
});

describe("auto mode", () => {
  const AUTO = { permission_mode: "auto" };
  const start = (step_id: string) => ({
    tool_name: "mcp__plugin_trama_trama__step_start",
    tool_input: { session_id: "made up", step_id },
    permission_mode: "default",
  });

  /** A prompt of the app with an approved step that did not start. */
  function approved({ auto = true, direct = false, scope = ["docs/**"] } = {}) {
    const project = createProject();
    const { db, root } = project;
    registerSession(db, SESSION, null);
    const chosen = { model: null, effort: null, auto, direct };
    const runId = createAppPrompt(db, SESSION, "Work", chosen);
    beat(db, process.pid);
    const plan = project.propose([step("docs", { scope })]);
    project.approve(plan.planId);
    const stepId = plan.id("docs");
    const run = (event: string, input: Record<string, unknown>) =>
      hook(root, event, input, { TRAMA_RUN_ID: runId });
    const decision = async (input: Record<string, unknown>) =>
      (await run("pre-tool-use", input)).output?.hookSpecificOutput ?? null;
    const request = () =>
      pollUntil(() => readGraph(db, root, runId).prompts[0]?.permissions[0] ?? null, {
        everyMs: 25,
        limitMs: 45_000,
      });
    const isAuto = () => readGraph(db, root, runId).prompts[0]?.auto;
    return { ...project, runId, stepId, run, decision, request, isAuto };
  }

  test("starts with an approved step, through the answer to its permission", async () => {
    const { run, decision, stepId } = approved();
    // Silent, so that Claude Code asks: only the answer can change the mode.
    expect(await decision(start(stepId))).toEqual({
      hookEventName: "PreToolUse",
      updatedInput: { session_id: SESSION, step_id: stepId },
    });
    const { output } = await run("permission-request", start(stepId));
    expect(output.hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedPermissions: [{ type: "setMode", mode: "auto", destination: "session" }],
    });
    // It is on already.
    expect(await decision({ ...start(stepId), ...AUTO })).toMatchObject({
      permissionDecision: "allow",
    });
  });

  test("does not start without the choice, or with a step that cannot start", async () => {
    const manual = approved({ auto: false });
    expect(await manual.decision(start(manual.stepId))).toMatchObject({
      permissionDecision: "allow",
    });
    const { db, decision, stepId } = approved();
    expect(await decision(start("ghost"))).toMatchObject({ permissionDecision: "allow" });
    db.prepare("UPDATE steps SET status = 'proposed' WHERE id = ?").run(stepId);
    expect(await decision(start(stepId))).toMatchObject({ permissionDecision: "allow" });
  });

  test("still needs an approved step for an edit, and closes .trama", async () => {
    const { decision, db, root, stepId } = approved();
    const edit = { ...write(root, "docs/a.md"), ...AUTO };
    expect((await decision(edit)).permissionDecision).toBe("deny");
    startStep(db, SESSION, stepId);
    expect((await decision(edit)).permissionDecision).toBe("allow");
    expect(await decision({ ...bash("ls"), ...AUTO })).toBeNull();
    const closed = { ...write(root, ".trama/config.json"), ...AUTO };
    expect((await decision(closed)).permissionDecision).toBe("deny");
  });

  test.each([true, false])("asks in the app outside the scope (allow: %s)", async (allow) => {
    const { decision, db, root, stepId, request } = approved();
    startStep(db, SESSION, stepId);
    const waiting = decision({ ...write(root, "src/a.ts"), ...AUTO });
    const asked = await request();
    expect(asked).toMatchObject({ edit: { file: "src/a.ts", outOfScope: true } });
    decidePermission(db, asked?.id ?? "", { allow, message: "Not there" });
    expect(await waiting).toMatchObject(
      allow
        ? { permissionDecision: "allow" }
        : { permissionDecision: "deny", permissionDecisionReason: "Not there" },
    );
  });

  test("does not ask outside the scope when the prompt starts right away", async () => {
    const { decision, db, root, stepId, request } = approved({ direct: true });
    const outside = { ...write(root, "src/a.ts"), ...AUTO };
    expect(await decision(outside)).toMatchObject({ permissionDecision: "deny" });
    startStep(db, SESSION, stepId);
    // Silent, so that Claude Code still protects its own files.
    expect(await decision(outside)).toBeNull();
    const closed = { ...write(root, ".trama/config.json"), ...AUTO };
    expect(await decision(closed)).toMatchObject({ permissionDecision: "deny" });

    const elsewhere = write(createFolder(), "a.ts");
    for (const input of [
      { ...write(root, ".env"), ...AUTO },
      { ...elsewhere, ...AUTO },
      { ...write(root, "src/a.ts"), permission_mode: "default" },
    ]) {
      const waiting = decision(input);
      const asked = await request();
      decidePermission(db, asked?.id ?? "", { allow: false, message: "Not there" });
      expect(await waiting).toMatchObject({ permissionDecision: "deny" });
    }
  });

  test("of a prompt that starts right away is known from the first tool on", async () => {
    const { decision, isAuto } = approved({ direct: true });
    await decision({ ...bash("ls"), ...AUTO });
    expect(isAuto()).toBe(true);
  });

  test("blocks everything when the app is gone, because nothing else asks", async () => {
    const { decision, db, root, stepId, request } = approved();
    startStep(db, SESSION, stepId);
    const waiting = decision({ ...write(root, "src/a.ts"), ...AUTO });
    await request();
    db.prepare("UPDATE engine_heartbeat SET updated_at = ?").run(Date.now() - 60_000);
    expect(await waiting).toMatchObject({ permissionDecision: "deny" });
    for (const input of [write(root, "docs/a.md"), write(root, "src/a.ts"), bash("make")]) {
      expect(await decision({ ...input, ...AUTO })).toMatchObject({ permissionDecision: "deny" });
    }
  });

  test("blocks everything when the prompt is over", async () => {
    const { decision, db, runId } = approved();
    finishPrompt(db, runId, { kind: "interrupted" });
    expect(await decision({ ...bash("make"), ...AUTO })).toMatchObject({
      permissionDecision: "deny",
    });
  });

  test("in a terminal asks there for an edit outside the scope, and says nothing of it", async () => {
    const project = createProject();
    const { root } = project;
    project.work(["docs/**"]);
    expect(await before(root, { ...write(root, "src/a.ts"), ...AUTO })).toBe("ask");
    expect(await before(root, { ...write(root, "docs/a.md"), ...AUTO })).toBe("allow");
    expect(await before(root, { ...bash("make"), ...AUTO })).toBeNull();
    expect(readGraph(project.db, root, null).prompts[0]?.auto).toBeNull();
  });

  test("is known only from the work on a step on", async () => {
    const { decision, db, stepId, isAuto } = approved();
    await decision({ ...bash("ls"), permission_mode: "default" });
    expect(isAuto()).toBeNull();
    startStep(db, SESSION, stepId);
    await decision({ ...bash("ls"), permission_mode: "default" });
    expect(isAuto()).toBe(false);
    await decision({ ...bash("ls"), ...AUTO });
    expect(isAuto()).toBe(true);
  });
});

describe("shell commands", () => {
  test("their changes belong to the active step, also when the command fails", async () => {
    const project = createProject({ git: true });
    const { root } = project;
    const { stepId } = project.work();
    await hook(root, "pre-tool-use", bash("generate"));
    writeFile(root, "generated.txt", "x\n");
    await hook(root, "post-tool-use", bash("generate"));
    // Claude Code sends no `PostToolUse` for this one.
    await hook(root, "pre-tool-use", bash("failing test"));
    writeFile(root, "coverage.txt", "x\n");
    await hook(root, "pre-tool-use", bash("ls"));
    expect(changes(project).map(({ file, stepId: owner }) => [file, owner])).toEqual([
      ["generated.txt", stepId],
      ["coverage.txt", stepId],
    ]);
  });
});

describe("tools of other MCP servers", () => {
  const LOCAL = ".trama/local/config.json";
  const readOnly = (root: string, ...readOnlyTools: string[]) =>
    writeFile(root, LOCAL, JSON.stringify({ readOnlyTools, other: 1 }));

  /** The same calls with a prompt of the app, which may answer. */
  function inApp() {
    const project = createProject({ git: true });
    const { db, root } = project;
    registerSession(db, SESSION, null);
    const runId = createAppPrompt(db, SESSION, "Work");
    beat(db, process.pid);
    const decision = async (input: Record<string, unknown>) =>
      (await hook(root, "pre-tool-use", input, { TRAMA_RUN_ID: runId })).output
        ?.hookSpecificOutput ?? null;
    const request = async () => {
      const read = () => readGraph(db, root, runId).prompts[0]?.permissions[0] ?? null;
      const found = await pollUntil(read, { everyMs: 25, limitMs: 45_000 });
      if (!found) throw new Error("Nothing was asked");
      return found;
    };
    const start = () => {
      const plan = project.propose([step("work")]);
      project.approve(plan.planId);
      startStep(db, SESSION, plan.id("work"));
      return plan.id("work");
    };
    return { ...project, runId, decision, request, start };
  }

  describe.each(["default", "auto"])("in %s mode", (permission_mode) => {
    test("ask in the terminal without a step, and are left to Claude Code with one", async () => {
      const { root, prompt, work } = createProject();
      prompt();
      const save = { ...tool("save"), permission_mode };
      const { output } = await hook(root, "pre-tool-use", save);
      expect(output.hookSpecificOutput.permissionDecision).toBe("ask");
      expect(output.hookSpecificOutput.permissionDecisionReason).toContain('"mcp__notes__save"');
      work();
      expect(await before(root, save)).toBeNull();
    });

    test("ask in the app without a step, and are left to Claude Code with one", async () => {
      const { root, db, decision, request, start } = inApp();
      const save = { ...tool("save", { text: "x" }), permission_mode };
      const denied = decision(save);
      const first = await request();
      expect(first).toMatchObject({
        toolName: "mcp__notes__save",
        input: { text: "x" },
        beforeStep: true,
        rules: ["mcp__notes__save"],
      });
      decidePermission(db, first.id, { allow: false, message: "Not now." });
      expect(await denied).toMatchObject({
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringMatching(/^Not now\. .*plan_propose/),
      });

      const allowed = decision(save);
      decidePermission(db, (await request()).id, { allow: true });
      expect(await allowed).toMatchObject({ permissionDecision: "allow" });
      // Once is once.
      expect(existsSync(join(root, LOCAL))).toBe(false);
      start();
      expect(await decision(save)).toBeNull();
    });

    test("do not run when the app is gone or the prompt is over", async () => {
      const { db, runId, decision } = inApp();
      const save = { ...tool("save"), permission_mode };
      db.prepare("UPDATE engine_heartbeat SET updated_at = ?").run(Date.now() - 60_000);
      expect(await decision(save)).toMatchObject({ permissionDecision: "deny" });
      beat(db, process.pid);
      finishPrompt(db, runId, { kind: "interrupted" });
      expect(await decision(save)).toMatchObject({ permissionDecision: "deny" });
    });
  });

  test("run before the plan when the user said that they only read", async () => {
    const { root, db, decision, request } = inApp();
    readOnly(root, "mcp__docs__*");
    const waiting = decision(tool("search"));
    const { id, rules } = await request();
    decidePermission(db, id, { allow: true, always: rules });
    expect(await waiting).toMatchObject({ permissionDecision: "allow" });
    expect(JSON.parse(readFileSync(join(root, LOCAL), "utf8"))).toEqual({
      readOnlyTools: ["mcp__docs__*", "mcp__notes__search"],
      other: 1,
    });
    expect(await decision(tool("search"))).toMatchObject({ permissionDecision: "allow" });
    // In the terminal too, by tool or by server.
    expect(await before(root, tool("search"))).toBe("allow");
    expect(await before(root, tool("search_and_replace"))).toBe("ask");
    expect(await before(root, { ...tool("x"), tool_name: "mcp__docs__find" })).toBe("allow");
  });

  test("ask when only a file of the repository says that they read, or the list is broken", async () => {
    const { root, db, decision, request } = inApp();
    writeFile(root, ".trama/config.json", JSON.stringify({ readOnlyTools: ["mcp__notes__*"] }));
    expect(await before(root, tool("save"))).toBe("ask");
    writeFile(root, LOCAL, "{ not json");
    expect(await before(root, tool("save"))).toBe("ask");
    // The answer still counts, and the file of the user stays as it is.
    const waiting = decision(tool("save"));
    const { id, rules } = await request();
    decidePermission(db, id, { allow: true, always: rules });
    expect(await waiting).toMatchObject({ permissionDecision: "allow" });
    expect(readFileSync(join(root, LOCAL), "utf8")).toBe("{ not json");
  });

  test("their changes belong to the active step, also when the tool fails", async () => {
    const project = createProject({ git: true });
    const { root } = project;
    const { stepId } = project.work();
    await before(root, tool("save"));
    writeFile(root, "saved.txt", "x\n");
    await hook(root, "post-tool-use", tool("save"));
    await before(root, tool("fail"));
    writeFile(root, "half.txt", "x\n");
    await before(root, tool("save"));
    expect(changes(project).map(({ file, stepId: owner }) => [file, owner])).toEqual([
      ["saved.txt", stepId],
      ["half.txt", stepId],
    ]);
  });

  test("cannot reach .trama by a path, and may mention it in a text", async () => {
    const { root, work } = createProject();
    work();
    readOnly(root, "mcp__notes__read");
    const local = join(root, LOCAL);
    expect(await before(root, tool("save", { path: LOCAL }))).toBe("deny");
    expect(await before(root, tool("save", { edits: [{ path: local }] }))).toBe("deny");
    expect(await before(root, tool("read", { paths: ["a.txt", local] }))).toBe("deny");
    expect(await before(root, tool("save", { body: "What is in .trama/local?" }))).toBeNull();
    expect(await before(root, tool("save", { body: "a/".repeat(100_000) }))).toBeNull();
  });
});

describe("when the database fails", () => {
  test("a damaged one denies edits and does not disturb other events", async () => {
    const { root, db } = createProject();
    db.close();
    writeFileSync(join(root, ".trama/local/trama.db"), "this is not a database, just text");
    const { output } = await hook(root, "pre-tool-use", write(root, "a.txt"));
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain("could not check");
    const others = ["session-start", "user-prompt-submit", "post-tool-use", "stop", "session-end"];
    for (const event of others) {
      expect(await hook(root, event, { prompt: "hi" })).toEqual({ code: 0, output: null });
    }
    expect(await hook(root, "pre-tool-use", bash("ls"))).toEqual({ code: 0, output: null });
    expect(await before(root, tool("save"))).toBe("deny");
    db.open();
  });

  test("a failure in another event is kept in the project", async () => {
    const { root, db } = createProject();
    await hook(root, "pre-tool-use", { tool_name: "Write", tool_input: {} });
    const event = db.prepare("SELECT kind, detail FROM events").get();
    expect(event?.kind).toBe("hook.failed");
    expect(event?.detail).toContain("pre-tool-use");
  });
});

describe("permission requests", () => {
  test.each([true, false])("wait for the app (allow: %s)", async (allow) => {
    const { root, db } = createProject();
    const runId = createAppPrompt(db, SESSION, "Run it");
    beat(db, process.pid);
    const waiting = hook(root, "permission-request", bash("make"), { TRAMA_RUN_ID: runId });
    const request = await pollUntil(
      () => readGraph(db, root, runId).prompts[0]?.permissions[0] ?? null,
      {
        everyMs: 25,
        limitMs: 45_000,
      },
    );
    expect(request).toMatchObject({ toolName: "Bash", input: { command: "make" } });
    decidePermission(db, request?.id ?? "", { allow, message: "Not now" });
    expect((await waiting).output.hookSpecificOutput.decision).toEqual(
      allow ? { behavior: "allow" } : { behavior: "deny", message: "Not now" },
    );
  });

  test("are left to Claude Code without the app or its heartbeat", async () => {
    const { root, db } = createProject();
    expect((await hook(root, "permission-request", bash("make"))).output).toBeNull();
    db.prepare("INSERT INTO engine_heartbeat VALUES (1, ?)").run(Date.now() - 11_000);
    const env = { TRAMA_RUN_ID: "x" };
    expect((await hook(root, "permission-request", bash("make"), env)).output).toBeNull();
  });
});

describe("rules that a permission may save", () => {
  const rule = (ruleContent: string, toolName = "Bash") => ({ toolName, ruleContent });
  const save = (...rules: object[]) => ({
    type: "addRules",
    rules,
    behavior: "allow",
    destination: "localSettings",
  });

  /** Asks for a permission of the app, which shows these rules. */
  async function ask(...permission_suggestions: object[]) {
    const { root, db } = createProject();
    const runId = createAppPrompt(db, SESSION, "Run it");
    beat(db, process.pid);
    const input = { ...bash("npm test && git tag x"), permission_suggestions };
    const waiting = hook(root, "permission-request", input, { TRAMA_RUN_ID: runId });
    const read = () => readGraph(db, root, runId).prompts[0]?.permissions[0] ?? null;
    const request = await pollUntil(read, { everyMs: 25, limitMs: 45_000 });
    if (!request) throw new Error("Nothing was asked");
    const answer = async (decision: { allow: boolean; always?: string[] }) => {
      decidePermission(db, request.id, decision);
      return (await waiting).output.hookSpecificOutput.decision;
    };
    return { rules: request.rules, answer, read };
  }

  test("go back to Claude Code as it suggested them, for the project", async () => {
    const { rules, answer } = await ask(save(rule("npm test *")));
    expect(rules).toEqual(["Bash(npm test *)"]);
    expect(await answer({ allow: true, always: rules })).toEqual({
      behavior: "allow",
      updatedPermissions: [save(rule("npm test *"))],
    });
  });

  test("are only the ones that the user left on", async () => {
    const { rules, answer } = await ask(
      save(rule("npm test *"), rule("git tag *")),
      save({ toolName: "mcp__github__get_issue" }),
    );
    expect(rules).toEqual(["Bash(npm test *)", "Bash(git tag *)", "mcp__github__get_issue"]);
    const always = ["Bash(git tag *)", "mcp__github__get_issue"];
    expect(await answer({ allow: true, always })).toEqual({
      behavior: "allow",
      updatedPermissions: [save(rule("git tag *"), { toolName: "mcp__github__get_issue" })],
    });
  });

  test("are not saved by an answer for once", async () => {
    const { answer } = await ask(save(rule("npm test *")));
    expect(await answer({ allow: true })).toEqual({ behavior: "allow" });
  });

  test("have to be offered, and the request goes on waiting", async () => {
    const { answer, read } = await ask(save(rule("npm test *")));
    await expect(answer({ allow: true, always: ["Bash(rm *)"] })).rejects.toThrow(
      'did not offer the rule "Bash(rm *)"',
    );
    await expect(answer({ allow: false, always: ["Bash(npm test *)"] })).rejects.toThrow("denied");
    expect(read()).toMatchObject({ rules: ["Bash(npm test *)"] });
    expect(await answer({ allow: true })).toEqual({ behavior: "allow" });
  });

  test.each([
    ["nothing is suggested", []],
    ["they would not be enough", [save(rule("npm test *")), { type: "setMode", mode: "auto" }]],
    [
      "they last only for the session",
      [{ ...save(rule("//etc/**", "Read")), destination: "session" }],
    ],
    ["one is for edits", [save(rule("npm test *"), rule("//tmp/**", "Edit"))]],
    ["they deny", [{ ...save(rule("npm test *")), behavior: "deny" }]],
    ["Trama does not know them", [save({ tool: "Bash" }), "npm test"]],
  ] as [string, object[]][])("are not offered when %s", async (_, suggestions) => {
    const { rules, answer } = await ask(...suggestions);
    expect(rules).toEqual([]);
    expect(await answer({ allow: true })).toEqual({ behavior: "allow" });
  });
});

describe("stop", () => {
  test("asks once to go on with approved steps, then closes the prompt", async () => {
    const { root, db, work } = createProject({ git: true });
    const { promptId, stepId } = work();
    const { output } = await hook(root, "stop", { stop_hook_active: false });
    expect(output.decision).toBe("block");
    expect(output.reason).toContain(stepId);
    expect(getPrompt(db, promptId)?.status).toBe("running");

    const again = { stop_hook_active: true, last_assistant_message: "I cannot" };
    expect((await hook(root, "stop", again)).output).toBeNull();
    expect(getPrompt(db, promptId)).toMatchObject({ status: "interrupted", answer: "I cannot" });
  });

  test("records what no tool explained", async () => {
    const project = createProject({ git: true });
    const { root } = project;
    await hook(root, "session-start");
    await hook(root, "user-prompt-submit", { prompt: "Question" });
    writeFile(root, "sneaky.txt", "x\n");
    await hook(root, "stop", { last_assistant_message: "Answer" });
    expect(changes(project)).toMatchObject([{ file: "sneaky.txt", stepId: null }]);
    expect(readGraph(project.db, project.root, null).prompts[0]).toMatchObject({
      status: "done",
      answer: "Answer",
    });
  });

  test("a pending plan keeps the app waiting, and not the terminal", async () => {
    const { root, db, propose } = createProject();
    const runId = createAppPrompt(db, SESSION, "Work");
    await hook(root, "user-prompt-submit", { prompt: "Work" }, { TRAMA_RUN_ID: runId });
    propose([step("a")]);
    expect((await hook(root, "stop", {}, { TRAMA_RUN_ID: runId })).output.reason).toContain(
      "plan_wait",
    );
    expect((await hook(root, "stop")).output).toBeNull();
    expect(getPrompt(db, runId)?.status).toBe("awaiting_approval");
  });
});

test("the end of the session interrupts its work and frees the step", async () => {
  const { root, db, work } = createProject();
  const { promptId } = work();
  await hook(root, "session-end", { reason: "other" });
  expect(getPrompt(db, promptId)?.status).toBe("interrupted");
  expect(getSession(db, SESSION)).toMatchObject({ active_step_id: null });
  expect(getSession(db, SESSION)?.ended_at).toBeTypeOf("number");
});
