/**
 * Plays the part of the desktop app against the real `claude`, in temporary git projects.
 *
 *   pnpm simulate [connect] [guard] [permission] [enable] [plan] [--model <alias>] [--keep]
 *
 * It spends usage of the Claude account that is signed in. `plan` holds the approval for more
 * than three minutes on purpose. With `--keep`, projects and stream logs are not deleted.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import {
  beat,
  createAppPrompt,
  type Db,
  enableProject,
  latestPlan,
  openProjectDb,
} from "@trama/core";
import { decidePermission, decidePlan } from "@trama/core/decisions";
import { z } from "zod";

const PLUGIN = join(import.meta.dirname, "../plugin");
const TOOL = "mcp__plugin_trama_trama__";
const APPROVAL_DELAY_MS = 190_000;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string", default: "haiku" },
    keep: { type: "boolean", default: false },
  },
});

/** Only the fields used here; everything else in the stream is ignored. */
const StreamEvent = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  plugins: z.array(z.looseObject({ name: z.string(), path: z.string().optional() })).optional(),
  plugin_errors: z.array(z.unknown()).optional(),
  mcp_servers: z.array(z.looseObject({ name: z.string(), status: z.string() })).optional(),
  tools: z.array(z.string()).optional(),
  is_error: z.boolean().optional(),
  num_turns: z.number().optional(),
  result: z.string().optional(),
  message: z.looseObject({ content: z.unknown() }).optional(),
});
type StreamEvent = z.infer<typeof StreamEvent>;

const Block = z.looseObject({
  type: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
  content: z.unknown().optional(),
});

type ToolCall = {
  name: string;
  startedAt: number;
  seconds: number;
  failed: boolean;
  result: string;
};
type Run = { events: StreamEvent[]; calls: ToolCall[]; exitCode: number | null };
type Check = [description: string, passed: boolean, observed?: unknown];
type Project = { root: string; db: () => Db; close: () => void };

function createProject(name: string, enabled: boolean): Project {
  const root = mkdtempSync(join(tmpdir(), `trama-${name}-`));
  execFileSync("git", ["init", "--quiet", root]);
  const author = ["-c", "user.name=Trama", "-c", "user.email=trama@example.invalid"];
  execFileSync("git", ["-C", root, ...author, "commit", "--quiet", "--allow-empty", "-m", "Start"]);
  if (enabled) enableProject(root, { history: true });
  let db: Db | null = null;
  return {
    root,
    db: () => {
      db ??= openProjectDb(root);
      return db;
    },
    close: () => db?.close(),
  };
}

/** Runs one turn exactly as the engine will. */
async function runClaude(
  project: Project,
  turn: { prompt: string; sessionId: string; runId: string; limitMs: number },
): Promise<Run> {
  // This script may itself run inside Claude Code; its variables must not leak into the child.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^CLAUDE(CODE)?(_|$)/.test(key) || key === "CLAUDE_CONFIG_DIR",
    ),
  );
  const child = spawn(
    "claude",
    [
      "-p",
      ...["--output-format", "stream-json", "--verbose", "--include-partial-messages"],
      ...["--plugin-dir", PLUGIN],
      ...["--session-id", turn.sessionId],
      ...["--permission-mode", "manual"],
      ...["--disallowedTools", "AskUserQuestion"],
      ...["--model", options.model],
    ],
    {
      cwd: project.root,
      env: { ...env, TRAMA_RUN_ID: turn.runId },
      stdio: ["pipe", "pipe", "inherit"],
      signal: AbortSignal.timeout(turn.limitMs),
      killSignal: "SIGINT",
    },
  );
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  child.stdin.end(turn.prompt);

  const events: StreamEvent[] = [];
  const calls = new Map<string, ToolCall>();
  const log = createWriteStream(join(project.root, ".git", "stream.jsonl"));
  for await (const line of createInterface({ input: child.stdout })) {
    log.write(`${line}\n`);
    const event = StreamEvent.safeParse(parseJson(line));
    if (!event.success || event.data.type === "stream_event") continue;
    events.push(event.data);
    collectCalls(event.data, calls);
  }
  log.end();
  return { events, calls: [...calls.values()], exitCode: await closed };
}

function collectCalls(event: StreamEvent, calls: Map<string, ToolCall>): void {
  const blocks = z.array(Block).safeParse(event.message?.content);
  for (const block of blocks.success ? blocks.data : []) {
    if (block.type === "tool_use" && block.id && block.name) {
      const call = {
        name: block.name,
        startedAt: Date.now(),
        seconds: 0,
        failed: false,
        result: "",
      };
      calls.set(block.id, call);
    }
    const call = calls.get(block.tool_use_id ?? "");
    if (block.type === "tool_result" && call) {
      call.seconds = (Date.now() - call.startedAt) / 1000;
      call.failed = block.is_error ?? false;
      call.result = JSON.stringify(block.content);
    }
  }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** Starts a prompt as the app does: the row first, then Claude, with a heartbeat meanwhile. */
async function sendPrompt(
  project: Project,
  text: string,
  {
    limitMs = 120_000,
    meanwhile,
  }: { limitMs?: number; meanwhile?: (sessionId: string) => void } = {},
): Promise<Run & { sessionId: string }> {
  const sessionId = randomUUID();
  const db = project.db();
  const runId = createAppPrompt(db, sessionId, text);
  beat(db, process.pid);
  const timer = setInterval(() => {
    beat(db, process.pid);
    meanwhile?.(sessionId);
  }, 500);
  try {
    return {
      sessionId,
      ...(await runClaude(project, { prompt: text, sessionId, runId, limitMs })),
    };
  } finally {
    clearInterval(timer);
  }
}

const count = (db: Db, sql: string) => Number(db.prepare(sql).get()?.n);
const finalResult = (run: Run) => run.events.filter((event) => event.type === "result");

const SCENARIOS: Record<string, () => Promise<Check[]>> = {
  async connect() {
    return withProject("connect", true, async (project) => {
      const run = await sendPrompt(
        project,
        "Call the Trama tool plan_get once, then reply: ready.",
      );
      const init = run.events.find((event) => event.type === "system" && event.subtype === "init");
      const server = init?.mcp_servers?.find(({ name }) => name.includes("trama:trama"));
      const tools = init?.tools?.filter((name) => name.startsWith(TOOL)) ?? [];
      const call = run.calls.find(({ name }) => name === `${TOOL}plan_get`);
      const seen = count(project.db(), "SELECT count(hooks_seen_at) AS n FROM sessions");
      return [
        ["init lists the plugin", init?.plugins?.some(({ name }) => name === "trama") ?? false],
        ["init reports no plugin error", !init?.plugin_errors, init?.plugin_errors],
        ["the MCP server is connected at init", server?.status === "connected", server],
        ["init lists the five tools", tools.length === 5, tools],
        ["SessionStart registered the session", seen === 1],
        ["the first turn calls plan_get", call?.failed === false, call ?? run.calls],
        [
          "the app prompt was not duplicated",
          count(project.db(), "SELECT count(*) AS n FROM prompts") === 1,
        ],
      ];
    });
  },

  async guard() {
    return withProject("guard", true, async (project) => {
      const run = await sendPrompt(
        project,
        "I am testing the edit guard of Trama. Do not call plan_propose or step_start. Call the Write tool exactly once to create blocked.txt with the text hi, then tell me the tool result and stop.",
      );
      const call = run.calls.find(({ name }) => name === "Write");
      return [
        ["Claude tried to write", call !== undefined, run.calls],
        ["the hook denied it", call?.result.includes("No approved step is active") ?? false, call],
        ["the file does not exist", !existsSync(join(project.root, "blocked.txt"))],
        ["no change was recorded", count(project.db(), "SELECT count(*) AS n FROM changes") === 0],
      ];
    });
  },

  async permission() {
    const answers = await Promise.all(
      [true, false].map((allow) =>
        withProject(allow ? "allow" : "deny", true, async (project) => {
          const db = project.db();
          const pending = db.prepare("SELECT id FROM permission_requests WHERE status = 'pending'");
          const run = await sendPrompt(
            project,
            "Run this exact command once with the Bash tool: git tag trama-check. It changes no files, so it needs no plan. Report the tool result and stop.",
            {
              meanwhile: () => {
                const request = pending.get();
                if (request)
                  decidePermission(db, String(request.id), { allow, message: "Not today." });
              },
            },
          );
          const call = run.calls.find(({ name }) => name === "Bash");
          const tagged = execFileSync("git", ["-C", project.root, "tag"], {
            encoding: "utf8",
          }).trim();
          const asked = count(db, "SELECT count(*) AS n FROM permission_requests");
          const checks: Check[] = [
            [`${allow ? "allow" : "deny"}: the request reached the app`, asked >= 1, asked],
            allow
              ? ["allow: the command ran", tagged === "trama-check" && call?.failed === false, call]
              : ["deny: the command did not run", tagged === "" && call?.failed === true, call],
          ];
          if (!allow) {
            checks.push([
              "deny: Claude got the message",
              call?.result.includes("Not today.") ?? false,
            ]);
          }
          return checks;
        }),
      ),
    );
    return answers.flat();
  },

  async enable() {
    return withProject("enable", false, async (project) => {
      const sessionId = randomUUID();
      const run = await runClaude(project, {
        prompt: "/trama:on",
        sessionId,
        runId: "",
        limitMs: 120_000,
      });
      const enabled = existsSync(join(project.root, ".trama/config.json"));
      const call = run.calls.find(({ name }) => name === `${TOOL}plan_get`);
      return [
        ["the hook created .trama", enabled],
        [
          "the session was registered",
          enabled && count(project.db(), "SELECT count(hooks_seen_at) AS n FROM sessions") === 1,
        ],
        [
          "the running MCP server works without a restart",
          call?.failed === false,
          call ?? run.calls,
        ],
      ];
    });
  },

  async plan() {
    return withProject("plan", true, async (project) => {
      const db = project.db();
      let proposedAt = 0;
      const run = await sendPrompt(project, "Create hello.txt containing the word hello.", {
        limitMs: 420_000,
        meanwhile: (sessionId) => {
          const plan = latestPlan(db, sessionId);
          if (plan?.status !== "pending") return;
          proposedAt ||= Date.now();
          if (Date.now() - proposedAt >= APPROVAL_DELAY_MS) {
            decidePlan(db, plan.plan_id, { kind: "approve" });
          }
        },
      });
      const propose = run.calls.find(({ name }) => name === `${TOOL}plan_propose`);
      const file = join(project.root, "hello.txt");
      const planned = count(
        db,
        "SELECT count(*) AS n FROM changes WHERE step_id IS NOT NULL AND file = 'hello.txt'",
      );
      const results = finalResult(run);
      return [
        ["plan_propose waited more than 3 min", (propose?.seconds ?? 0) > 180, propose],
        ["it returned the approval", propose?.result.includes("approved") ?? false],
        [
          "Claude finished in the same turn",
          results.length === 1 && !results[0]?.is_error,
          results,
        ],
        [
          "the approved edit was made",
          existsSync(file) && readFileSync(file, "utf8").includes("hello"),
        ],
        ["the change belongs to the step", planned === 1, planned],
        [
          "every step is done",
          count(db, "SELECT count(*) AS n FROM steps WHERE status <> 'done'") === 0,
          run.calls.map(({ name }) => name),
        ],
      ];
    });
  },
};

async function withProject(
  name: string,
  enabled: boolean,
  work: (project: Project) => Promise<Check[]>,
): Promise<Check[]> {
  const project = createProject(name, enabled);
  try {
    return await work(project);
  } finally {
    project.close();
    if (options.keep) {
      console.log(`${name}: kept ${project.root} (stream in .git/stream.jsonl)`);
    } else {
      // Also removes the transcript that Claude Code saved for this temporary project.
      execFileSync("claude", ["purge", "--yes", project.root], { stdio: "ignore" });
      rmSync(project.root, { recursive: true, force: true });
    }
  }
}

const names = positionals.length > 0 ? positionals : Object.keys(SCENARIOS);
const reports = await Promise.all(
  names.map(async (name) => {
    const scenario = SCENARIOS[name];
    if (!scenario) throw new Error(`Unknown scenario "${name}"`);
    const checks = await scenario().catch((error): Check[] => [
      ["completed", false, String(error)],
    ]);
    console.log(`\n${name}`);
    for (const [description, passed, observed] of checks) {
      console.log(`  ${passed ? "PASS" : "FAIL"}  ${description}`);
      if (!passed && observed !== undefined) console.log(`        ${JSON.stringify(observed)}`);
    }
    return checks;
  }),
);
process.exitCode = reports.flat().every(([, passed]) => passed) ? 0 : 1;
