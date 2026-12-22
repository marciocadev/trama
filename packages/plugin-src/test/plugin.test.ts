/** Runs the published bundles as Claude Code does: hooks as processes, the server over stdio. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  beat,
  createAppPrompt,
  type Db,
  enableProject,
  latestPlan,
  openProjectDb,
  type PlanProposal,
  proposePlan,
  startStep,
} from "@trama/core";
import { decidePermission, decidePlan } from "@trama/core/decisions";
import { afterEach, beforeEach, expect, test } from "vitest";
import { pollUntil } from "../src/wait.ts";

const DIST = join(import.meta.dirname, "../../../plugin/dist");
const SESSION = "11111111-1111-4111-8111-111111111111";

let root: string;
let db: Db | null;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "trama-plugin-"));
  db = null;
});

afterEach(() => {
  db?.close();
  rmSync(root, { recursive: true, force: true });
});

function enable(): Db {
  enableProject(root, { history: true });
  db = openProjectDb(root);
  return db;
}

async function hook(event: string, input: object, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [join(DIST, "hook.mjs"), event], {
    env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: root, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  child.stdin.end(JSON.stringify({ session_id: SESSION, cwd: root, ...input }));
  const stdout = await text(child.stdout);
  return {
    code: await closed,
    output: stdout ? JSON.parse(stdout).hookSpecificOutput : null,
  };
}

async function appears<T>(read: () => T | null): Promise<T> {
  const value = await pollUntil(read, { everyMs: 25, limitMs: 5_000 });
  if (value === null) throw new Error("Nothing appeared in the database within 5 s");
  return value;
}

const write = (file: string) => ({
  tool_name: "Write",
  tool_use_id: "tool-1",
  tool_input: { file_path: join(root, file), content: "hi" },
});

const STEP: PlanProposal["steps"][number] = {
  ref: "a",
  title: "Docs",
  description: "",
  kind: "inferred",
  reason: "Needed",
  scope: ["docs/**"],
};

/** A project whose session is working on an approved step limited to `docs/`. */
async function withActiveStep(): Promise<Db> {
  const project = enable();
  await hook("session-start", {});
  await hook("user-prompt-submit", { prompt: "Write docs" });
  const planId = proposePlan(project, { session_id: SESSION, summary: "Docs", steps: [STEP] });
  decidePlan(project, planId, { kind: "approve" });
  startStep(project, SESSION, latestPlan(project, SESSION)?.steps[0]?.id ?? "");
  return project;
}

test("hooks stay silent in a project without .trama", async () => {
  for (const [event, input] of [
    ["session-start", {}],
    ["user-prompt-submit", { prompt: "talk about /trama:on" }],
    ["pre-tool-use", write("a.txt")],
    ["post-tool-use", write("a.txt")],
    ["stop", {}],
  ] as const) {
    expect(await hook(event, input)).toEqual({ code: 0, output: null });
  }
  expect(existsSync(join(root, ".trama"))).toBe(false);
});

test("/trama:on creates .trama, registers the session and injects the rules", async () => {
  const { output } = await hook("user-prompt-submit", { prompt: "/trama:on" });
  expect(output.additionalContext).toContain("call plan_propose once");
  expect(output.additionalContext).toContain(SESSION);
  db = openProjectDb(root);
  expect(db.prepare("SELECT hooks_seen_at FROM sessions").get()?.hooks_seen_at).toBeTypeOf(
    "number",
  );
  expect(db.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(0);
});

test("the result of a background call is not a new prompt", async () => {
  const project = await withActiveStep();
  await hook("user-prompt-submit", {
    prompt: "<task-notification>\n<status>completed</status>\n</task-notification>",
  });
  expect(project.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(1);
  expect((await hook("pre-tool-use", write("docs/a.md"))).output.permissionDecision).toBe("allow");
});

test("an edit without an active step is denied", async () => {
  enable();
  const { output } = await hook("pre-tool-use", write("a.txt"));
  expect(output.permissionDecision).toBe("deny");
  expect(output.permissionDecisionReason).toContain("step_start");
});

test("an active step allows edits in its scope and leaves the others to the user", async () => {
  const project = await withActiveStep();
  expect((await hook("pre-tool-use", write("docs/a.md"))).output.permissionDecision).toBe("allow");
  expect((await hook("pre-tool-use", write("src/a.ts"))).output).toBeNull();
  expect((await hook("pre-tool-use", write("../a.md"))).output).toBeNull();

  await hook("post-tool-use", { ...write("docs/a.md"), tool_response: { type: "create" } });
  const change = project
    .prepare("SELECT file, operation, out_of_scope, step_id IS NOT NULL AS planned FROM changes")
    .get();
  expect({ ...change }).toEqual({
    file: "docs/a.md",
    operation: "created",
    out_of_scope: 0,
    planned: 1,
  });
});

test(".trama is closed to edits and shell commands", async () => {
  await withActiveStep();
  const edit = await hook("pre-tool-use", write(".trama/config.json"));
  const shell = (command: string) =>
    hook("pre-tool-use", { tool_name: "Bash", tool_input: { command } });
  expect(edit.output.permissionDecision).toBe("deny");
  expect((await shell("sqlite3 .trama/local/trama.db")).output.permissionDecision).toBe("deny");
  expect((await shell("ls")).output).toBeNull();
});

test("an internal failure denies edits and does not disturb other events", async () => {
  enable().close();
  db = null;
  writeFileSync(join(root, ".trama/local/trama.db"), "this is not a database, just text");
  const { output } = await hook("pre-tool-use", write("a.txt"));
  expect(output.permissionDecision).toBe("deny");
  expect(output.permissionDecisionReason).toContain("could not check");
  expect(await hook("user-prompt-submit", { prompt: "hi" })).toEqual({ code: 0, output: null });
});

test("Trama tools always receive the real session id", async () => {
  enable();
  const { output } = await hook("pre-tool-use", {
    tool_name: "mcp__plugin_trama_trama__step_start",
    tool_input: { session_id: "made up", step_id: "x" },
  });
  expect(output.permissionDecision).toBe("allow");
  expect(output.updatedInput).toEqual({ session_id: SESSION, step_id: "x" });
});

test.each([true, false])("a permission request waits for the app (allow: %s)", async (allow) => {
  const project = enable();
  const runId = createAppPrompt(project, SESSION, "Run it");
  beat(project, 1);
  const request = { tool_name: "Bash", tool_input: { command: "make" } };
  const waiting = hook("permission-request", request, { TRAMA_RUN_ID: runId });

  const pending = project.prepare("SELECT id FROM permission_requests WHERE status = 'pending'");
  const { id } = await appears(() => pending.get() ?? null);
  decidePermission(project, String(id), { allow, message: "Not now" });

  expect((await waiting).output.decision).toEqual(
    allow ? { behavior: "allow" } : { behavior: "deny", message: "Not now" },
  );
});

test("a permission request is left to Claude Code without the app or its heartbeat", async () => {
  const project = enable();
  const request = { tool_name: "Bash", tool_input: { command: "make" } };
  expect((await hook("permission-request", request)).output).toBeNull();
  project.prepare("INSERT INTO engine_heartbeat VALUES (1, ?)").run(Date.now() - 11_000);
  expect((await hook("permission-request", request, { TRAMA_RUN_ID: "x" })).output).toBeNull();
});

test("the server exposes no way to approve, and plan_propose waits for the user", async () => {
  const project = enable();
  await hook("session-start", {});
  await hook("user-prompt-submit", { prompt: "Write docs" });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(DIST, "mcp.mjs")],
      env: { PATH: process.env.PATH ?? "", CLAUDE_PROJECT_DIR: root },
      stderr: "ignore",
    }),
  );
  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "plan_get",
      "plan_propose",
      "plan_wait",
      "step_finish",
      "step_start",
    ]);

    let settled = false;
    const call = client
      .callTool({
        name: "plan_propose",
        arguments: { session_id: SESSION, summary: "Docs", steps: [STEP] },
      })
      .finally(() => {
        settled = true;
      });
    const plan = await appears(() => latestPlan(project, SESSION));
    await sleep(1_500);
    expect(settled).toBe(false);

    decidePlan(project, plan.plan_id, { kind: "approve" });
    expect(JSON.stringify((await call).content)).toContain("approved");
  } finally {
    await client.close();
  }
});
