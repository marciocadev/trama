import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { currentPlans, type Decision, enableProject, getPrompt } from "@trama/core";
import { decidePlan } from "@trama/core/decisions";
import { expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import {
  createFolder,
  createProject,
  SESSION,
  step,
  type TestProject,
} from "../../core/test/project.ts";
import { bundlePlugin } from "../build.ts";
import { createServer } from "../src/server.ts";
import { pollUntil } from "../src/wait.ts";

const SERVER = join(import.meta.dirname, "../../../plugin/dist/mcp.mjs");
const TOOLS = ["plan_get", "plan_propose", "plan_wait", "step_finish", "step_start"];

async function connect(projectDir: string, waitLimitMs = 5_000): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const times = { pollMs: 10, progressMs: 30, waitLimitMs };
  await createServer({ version: "0", projectDir, times }).connect(theirs);
  await client.connect(ours);
  onTestFinished(() => client.close());
  return client;
}

async function call(
  client: Client,
  name: string,
  input: Record<string, unknown> = {},
  onprogress?: () => void,
) {
  const result = await client.callTool(
    { name, arguments: { session_id: SESSION, ...input } },
    undefined,
    onprogress ? { onprogress } : {},
  );
  const [content] = z.array(z.object({ text: z.string() })).parse(result.content);
  const reply = content?.text ?? "";
  return {
    failed: result.isError === true,
    reply,
    data: result.isError ? null : JSON.parse(reply),
  };
}

const pendingPlan = ({ db }: TestProject) =>
  pollUntil(() => currentPlans(db, SESSION).find(({ status }) => status === "pending") ?? null, {
    everyMs: 5,
    limitMs: 45_000,
  });

test("the published server offers five tools, and none of them decides", async () => {
  const client = new Client({ name: "test", version: "0" });
  const env = { PATH: process.env.PATH ?? "", CLAUDE_PROJECT_DIR: createFolder() };
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [SERVER], env, stderr: "ignore" }),
  );
  const { tools } = await client.listTools();
  await client.close();
  expect(tools.map(({ name }) => name).sort()).toEqual(TOOLS);
});

test("nothing that Claude can call has the decisions of the user inside", async () => {
  const { bundles, inputs } = await bundlePlugin();
  expect(inputs.map((path) => basename(path))).toContain("changes.ts");
  expect(inputs.filter((path) => /core.src.(?:decisions|undo)\.ts$/.test(path))).toEqual([]);
  // The published files too, whatever built them.
  const published = bundles.map(({ path }) => readFileSync(path, "utf8"));
  expect(published).toHaveLength(2);
  // The hooks tell Claude about an undo, but cannot do one.
  expect(published.some((code) => code.includes("undone_at IS NOT NULL"))).toBe(true);
  expect(published.some((code) => /SET (?:undone_at|reviewed_at)/.test(code))).toBe(false);
});

test("a plan goes from proposal to evidence", async () => {
  const project = createProject();
  const promptId = project.prompt();
  const client = await connect(project.root);
  let progress = 0;
  const steps = [step("a", { criteria: ["works"] }), step("b")];
  const proposed = call(client, "plan_propose", { summary: "Plan", steps }, () => {
    progress += 1;
  });
  const plan = await pendingPlan(project);
  await pollUntil(() => (progress > 0 ? true : null), { everyMs: 5, limitMs: 45_000 });
  decidePlan(project.db, plan?.plan_id ?? "", {
    kind: "approve",
    stepIds: [plan?.steps[0]?.id ?? ""],
    droppedCriteria: [],
  });

  const { data } = await proposed;
  expect(data).toMatchObject({ status: "approved", steps: [{ title: "a", status: "approved" }] });
  expect(data.steps).toHaveLength(1);
  const [{ id: stepId, criteria }] = data.steps;
  await call(client, "step_start", { step_id: stepId });
  const incomplete = await call(client, "step_finish", { step_id: stepId });
  expect(incomplete).toMatchObject({ failed: true });
  expect(incomplete.reply).toContain('"works"');
  const evidence = [{ id: criteria[0].id, met: true, evidence: "Ran the tests" }];
  const finished = await call(client, "step_finish", { step_id: stepId, criteria: evidence });
  expect(finished.data).toEqual({ step_id: stepId, status: "done" });
  expect(getPrompt(project.db, promptId)?.status).toBe("running");
});

const DECISIONS: [decision: Decision, status: string, feedback: string | null][] = [
  [
    { kind: "request_changes", feedback: "Smaller steps", notes: [] },
    "changes_requested",
    "Smaller steps",
  ],
  [{ kind: "reject" }, "rejected", null],
];
test.each(DECISIONS)("the decision %j reaches Claude", async (decision, status, feedback) => {
  const project = createProject();
  project.prompt();
  const client = await connect(project.root);
  const proposed = call(client, "plan_propose", { summary: "Plan", steps: [step("a")] });
  decidePlan(project.db, (await pendingPlan(project))?.plan_id ?? "", decision);
  expect((await proposed).data).toMatchObject({ status, feedback });
});

test("a long wait ends as pending, and plan_wait picks it up", async () => {
  const project = createProject();
  project.prompt();
  const client = await connect(project.root, 40);
  const first = await call(client, "plan_propose", { summary: "Plan", steps: [step("a")] });
  expect(first.data).toMatchObject({ status: "pending" });
  expect(first.data.next).toContain("plan_wait");
  project.approve(first.data.plan_id);
  const second = await call(client, "plan_wait", { plan_id: first.data.plan_id });
  expect(second.data.status).toBe("approved");
});

test("mistakes come back as errors that say what to do", async () => {
  const project = createProject();
  const client = await connect(project.root);
  const steps = [step("a", { depends_on: ["b"] }), step("b", { depends_on: ["a"] })];
  const cycle = await call(client, "plan_propose", { summary: "Plan", steps });
  expect(cycle).toMatchObject({ failed: true });
  expect(cycle.reply).toContain("a -> b -> a");
  const unchecked = [step("a"), step("b", { criteria: undefined })];
  const refused = await call(client, "plan_propose", { summary: "Plan", steps: unchecked });
  expect(refused).toMatchObject({ failed: true });
  expect(refused.reply).toContain('Step "b" has no criteria');
  const unknown = await call(client, "step_start", { step_id: "ghost" });
  expect(unknown.reply).toContain("Call plan_get");
});

test("the server finds .trama when it appears later", async () => {
  const root = createFolder();
  const client = await connect(root);
  expect((await call(client, "plan_get")).reply).toContain("/trama:on");
  enableProject(root, { history: true });
  expect((await call(client, "plan_get")).data).toEqual({ plans: [], related_steps: [] });
});
