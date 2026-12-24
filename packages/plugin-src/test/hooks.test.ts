/** Runs the published bundle as Claude Code does: one process per event. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  beat,
  createAppPrompt,
  finishPrompt,
  getPrompt,
  getSession,
  openProjectDb,
  readGraph,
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
const changes = ({ db, root }: TestProject) =>
  readGraph(db, root, null).prompts.flatMap((prompt) => prompt.changes);

describe("without .trama", () => {
  test.each([
    ["session-start", {}],
    ["user-prompt-submit", { prompt: "talk about /trama:on" }],
    ["pre-tool-use", write("/", "a.txt")],
    ["pre-tool-use", bash("ls")],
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
