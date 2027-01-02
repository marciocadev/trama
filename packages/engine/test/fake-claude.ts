/**
 * Stands in for `claude -p` without a model. It runs the hooks and the MCP server of the plugin it
 * receives, as Claude Code does, and follows the scenario named at the start of the prompt:
 * "[complete] Add a greeting".
 */
import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const TRAMA = "mcp__plugin_trama_trama__";
const args = process.argv.slice(2);
/** Before 2.1.277, a conversation that continued did not count what it had spent. */
const OLD_VERSION = "2.1.276";
const VERSION = process.env.FAKE_VERSION ?? "2.1.356";

if (args[0] === "--version") {
  console.log(`${VERSION} (Claude Code)`);
  process.exit(0);
}
if (args[0] === "auth") {
  const loggedIn = !process.env.FAKE_LOGGED_OUT;
  console.log(JSON.stringify({ loggedIn, email: "someone@example.invalid" }));
  process.exit(loggedIn ? 0 : 1);
}

if (args.join(" ") === "plugin list --json") {
  console.log(process.env.FAKE_PLUGINS ?? "[]");
  process.exit(0);
}

// Strict: a flag that Claude Code does not have makes the run fail.
const { values: flags } = parseArgs({
  args,
  options: {
    print: { type: "boolean", short: "p" },
    "output-format": { type: "string" },
    verbose: { type: "boolean" },
    "include-partial-messages": { type: "boolean" },
    "plugin-dir": { type: "string", default: "" },
    "session-id": { type: "string" },
    resume: { type: "string" },
    "permission-mode": { type: "string" },
    disallowedTools: { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    "input-format": { type: "string" },
    settings: { type: "string" },
    "strict-mcp-config": { type: "boolean" },
    "no-session-persistence": { type: "boolean" },
  },
});

if (flags["input-format"] === "stream-json" && !flags["plugin-dir"]) {
  await answerModels();
  process.exit(0);
}

const HooksFile = z.object({
  hooks: z.record(
    z.string(),
    z.array(
      z.object({
        matcher: z.string().default(""),
        hooks: z.array(z.object({ command: z.string(), args: z.array(z.string()) })),
      }),
    ),
  ),
});
const HookOutput = z.object({
  decision: z.string().optional(),
  reason: z.string().default(""),
  hookSpecificOutput: z
    .object({
      permissionDecision: z.enum(["allow", "deny", "ask"]).optional(),
      permissionDecisionReason: z.string().default(""),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      decision: z
        .object({
          behavior: z.string(),
          message: z.string().optional(),
          updatedPermissions: z
            .array(
              z.discriminatedUnion("type", [
                z.object({ type: z.literal("setMode"), mode: z.string() }),
                z.object({
                  type: z.literal("addRules"),
                  behavior: z.literal("allow"),
                  destination: z.literal("localSettings"),
                  rules: z.array(
                    z.object({ toolName: z.string(), ruleContent: z.string().optional() }),
                  ),
                }),
              ]),
            )
            .default([]),
        })
        .optional(),
    })
    .optional(),
});
const ServersFile = z.object({
  mcpServers: z.object({ trama: z.object({ command: z.string(), args: z.array(z.string()) }) }),
});
const Plan = z.object({
  status: z.string(),
  feedback: z.string().nullable(),
  steps: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      criteria: z.array(z.object({ id: z.string() })),
    }),
  ),
});

const cwd = process.cwd();
const plugin = flags["plugin-dir"];
const sessionId = flags["session-id"] ?? flags.resume ?? "";
const read = (file: string) => JSON.parse(readFileSync(join(plugin, file), "utf8"));
// biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code replaces this text.
const inPlugin = (value: string) => value.replaceAll("${CLAUDE_PLUGIN_ROOT}", plugin);
const { hooks } = HooksFile.parse(read("hooks/hooks.json"));
let toolCount = 0;
/** What `manual` is called in the hooks, or `auto`, from the start or after one of them changed it. */
let mode = flags["permission-mode"] === "auto" && !process.env.FAKE_NO_AUTO ? "auto" : "default";
/** The rules of the user, such as `Bash(echo *)` or `Write`. */
const SETTINGS = join(cwd, ".claude/settings.local.json");
const Settings = z.object({ permissions: z.object({ allow: z.array(z.string()) }) });
const savedRules = () =>
  existsSync(SETTINGS)
    ? Settings.parse(JSON.parse(readFileSync(SETTINGS, "utf8"))).permissions.allow
    : [];
/** What Claude Code suggests: the first word of a command and anything after it. */
const suggested = (command: string) => ({
  toolName: "Bash",
  ruleContent: `${command.split(" ")[0]} *`,
});

function isAllowed(name: string, { command }: Record<string, unknown>): boolean {
  const { toolName, ruleContent } = suggested(String(command));
  return savedRules().some((rule) => rule === name || rule === `${toolName}(${ruleContent})`);
}

function save(rules: { toolName: string; ruleContent?: string | undefined }[]): void {
  const texts = rules.map(({ toolName, ruleContent: content }) =>
    content === undefined ? toolName : `${toolName}(${content})`,
  );
  const allow = [...savedRules(), ...texts];
  mkdirSync(dirname(SETTINGS), { recursive: true });
  writeFileSync(SETTINGS, JSON.stringify({ permissions: { allow } }));
}
/** What the hooks learn. The environment wins over the flag, as it does in Claude Code. */
const setup = {
  model: flags.model?.includes("-") ? flags.model : `claude-${flags.model ?? "opus"}-5-5`,
  effort: { level: process.env.FAKE_EFFORT ?? flags.effort ?? "medium" },
};

/** Which models there are. Asking must not run hooks, start servers or leave a session behind. */
async function answerModels(): Promise<void> {
  const quiet = JSON.parse(flags.settings ?? "{}").disableAllHooks;
  if (!quiet || !flags["strict-mcp-config"] || !flags["no-session-persistence"]) process.exit(1);
  const { type, request_id, request } = JSON.parse(await text(process.stdin));
  if (type !== "control_request" || request.subtype !== "initialize") process.exit(1);
  if (process.env.FAKE_NO_MODELS) process.exit(1);
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const models = [
    { value: "default", displayName: "Default (recommended)", supportedEffortLevels: levels },
    {
      value: "opus",
      displayName: "Opus 5.5",
      supportedEffortLevels: levels,
      supportsAutoMode: true,
    },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku" },
    {
      value: "claude-opus-4-6",
      displayName: "Opus 4.6",
      overflow: true,
      supportedEffortLevels: ["max", "low", "medium", "high", "a new one"],
    },
    { value: "gateway/opus@1", displayName: "Our Opus 1" },
    { value: "--settings", displayName: "Not a model 1" },
    { displayName: "Without a value" },
  ];
  console.log(JSON.stringify({ type: "system", subtype: "status" }));
  const response = { models, account: { email: "someone@example.invalid" } };
  console.log(
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id, response },
    }),
  );
}

// Claude does not end when nobody reads its output.
process.stdout.on("error", () => {});
const emit = (message: object) =>
  process.stdout.write(`${JSON.stringify({ session_id: sessionId, ...message })}\n`);

async function runHook(event: string, input: { tool_name?: string } & Record<string, unknown>) {
  if (process.env.FAKE_HOOKS_OFF) return null;
  for (const { matcher, hooks: commands } of hooks[event] ?? []) {
    if (matcher && !new RegExp(`^(?:${matcher})$`).test(input.tool_name ?? "")) continue;
    for (const { command, args: hookArgs } of commands) {
      const child = spawn(command, hookArgs.map(inPlugin), {
        env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
        stdio: ["pipe", "pipe", "inherit"],
      });
      child.stdin.end(JSON.stringify({ session_id: sessionId, cwd, ...input }));
      const output = await text(child.stdout);
      if (output) return HookOutput.parse(JSON.parse(output));
    }
  }
  return null;
}

const mcp = new Client({ name: "fake-claude", version: "0" });

type ToolResult = { ok: boolean; text: string };

const MAIN_ANSWER = {
  input_tokens: 0,
  output_tokens: 1,
  cache_read_input_tokens: 100,
  cache_creation_input_tokens: 10,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10 },
};
let answerCount = 0;
/** One answer of the API: a message for each block, which only says how the output began. */
function answerWith(content: object[], usage: object = MAIN_ANSWER) {
  answerCount += 1;
  const message = { id: `msg-${process.pid}-${answerCount}`, model: setup.model };
  const stream = (event: object) => emit({ type: "stream_event", parent_tool_use_id: null, event });
  stream({ type: "message_start", message: { ...message, usage } });
  for (const block of content) {
    emit({
      type: "assistant",
      parent_tool_use_id: null,
      message: { ...message, usage, content: [block] },
    });
  }
  stream({
    type: "message_delta",
    delta: { stop_reason: "tool_use" },
    usage: { output_tokens: 5 },
  });
}

const reportTool = (id: string, ok: boolean, more: object = {}) =>
  emit({
    type: "user",
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: !ok }] },
    ...more,
  });

async function useTool(...call: Parameters<typeof runTool>): Promise<ToolResult> {
  toolCount += 1;
  const id = `tool-${process.pid}-${toolCount}`;
  const [name, input] = call;
  answerWith([{ type: "thinking" }, { type: "tool_use", id, name, input }]);
  const result = await runTool(...call);
  reportTool(id, result.ok);
  return result;
}

/** A subagent that answers twice. As in Claude Code, the last answer is only in its result. */
function delegate() {
  const id = `agent-${process.pid}`;
  const model = "claude-haiku-4-5";
  const usage = { input_tokens: 2, output_tokens: 1, cache_creation_input_tokens: 200 };
  answerWith([{ type: "tool_use", id, name: "Agent", input: {} }]);
  const content = [{ type: "tool_use", id: `${id}-read`, name: "Read", input: {} }];
  const message = { id: `msg-${id}`, model, usage, content };
  emit({ type: "assistant", parent_tool_use_id: id, message });
  const last = { ...usage, output_tokens: 8, cache_creation_input_tokens: 250 };
  reportTool(id, true, {
    tool_use_result: { status: "completed", resolvedModel: model, usage: last },
  });
}

/** The way of a tool call: hook, permission, execution, hook. */
async function runTool(
  name: string,
  input: Record<string, unknown>,
  execute: (input: Record<string, unknown>) => ToolResult | Promise<ToolResult>,
): Promise<ToolResult> {
  const call = {
    ...setup,
    permission_mode: mode,
    tool_name: name,
    tool_input: input,
    tool_use_id: `tool-${process.pid}-${toolCount}`,
  };

  const before = (await runHook("PreToolUse", call))?.hookSpecificOutput;
  if (before?.permissionDecision === "deny") {
    return { ok: false, text: before.permissionDecisionReason };
  }
  // Without a terminal nobody is asked, not even by `PermissionRequest`.
  if (before?.permissionDecision === "ask") {
    return { ok: false, text: before.permissionDecisionReason };
  }
  if (before?.permissionDecision !== "allow" && mode !== "auto" && !isAllowed(name, input)) {
    const isMcp = name.startsWith("mcp__");
    const suggestion =
      name === "Bash" || isMcp
        ? {
            type: "addRules",
            rules: [isMcp ? { toolName: name } : suggested(String(input.command))],
            behavior: "allow",
            destination: "localSettings",
          }
        : { type: "setMode", mode: "acceptEdits", destination: "session" };
    const request = { ...call, permission_suggestions: [suggestion] };
    const asked = (await runHook("PermissionRequest", request))?.hookSpecificOutput?.decision;
    if (asked?.behavior !== "allow") {
      return { ok: false, text: asked?.message ?? "Permission was not granted" };
    }
    // Where auto mode is not available, the answer counts and the mode stays.
    for (const update of asked.updatedPermissions) {
      if (update.type === "addRules") save(update.rules);
      else if (!process.env.FAKE_NO_AUTO) mode = update.mode;
    }
  }
  const result = await execute(before?.updatedInput ?? input);
  await runHook(result.ok ? "PostToolUse" : "PostToolUseFailure", call);
  return result;
}

const trama = (tool: string, input: Record<string, unknown> = {}) =>
  // The session id is wrong on purpose: the hook has to correct it.
  useTool(`${TRAMA}${tool}`, { session_id: "wrong", ...input }, async (corrected) => {
    const result = await mcp.callTool({ name: tool, arguments: corrected }, undefined, {
      timeout: 60_000,
    });
    const [content] = z.array(z.object({ text: z.string() })).parse(result.content);
    return { ok: !result.isError, text: content?.text ?? "" };
  });

const write = (path: string, content: string) =>
  useTool("Write", { file_path: resolve(cwd, path), content }, () => {
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    writeFileSync(resolve(cwd, path), content);
    return { ok: true, text: "written" };
  });

/** A tool of an MCP server of the user. The hooks do not learn whether it only reads. */
const notes = (tool: string, file: string) =>
  useTool(`mcp__notes__${tool}`, { file }, () => {
    if (tool === "save") writeFileSync(join(cwd, file), `${file}\n`);
    return { ok: true, text: `${tool} ran` };
  });

const bash = (command: string) =>
  useTool("Bash", { command }, () => {
    try {
      // `sh`, or `cmd` on Windows. The commands here mean the same in both.
      return { ok: true, text: execSync(command, { cwd, encoding: "utf8" }) };
    } catch {
      return { ok: false, text: "The command failed" };
    }
  });

function say(words: string): string {
  const event = { type: "content_block_delta", delta: { type: "text_delta", text: words } };
  emit({ type: "stream_event", parent_tool_use_id: null, event });
  return words;
}

async function propose(steps: { ref: string; [key: string]: unknown }[]) {
  const answer = await trama("plan_propose", {
    summary: "The plan",
    steps: steps.map((step) => ({
      title: step.ref,
      description: `Does ${step.ref}`,
      kind: "inferred",
      reason: "The scenario needs it",
      criteria: [`${step.ref} works`],
      ...step,
    })),
  });
  if (!answer.ok) throw new Error(answer.text);
  return Plan.parse(JSON.parse(answer.text));
}

async function doStep(step: z.infer<typeof Plan>["steps"][number], work: () => Promise<unknown>) {
  await trama("step_start", { step_id: step.id });
  await work();
  const criteria = step.criteria.map(({ id }) => ({ id, met: true, evidence: "Checked" }));
  await trama("step_finish", { step_id: step.id, criteria });
}

async function hang(): Promise<never> {
  say("Working");
  // Ends with the test, even when nobody is left to stop it.
  while (existsSync(cwd)) await sleep(200);
  process.exit(1);
}

/** Each one returns the final answer. */
const SCENARIOS: Record<string, (prompt: string) => Promise<string>> = {
  answer: async () => say("It is a greeting app."),

  /** Repeats what came with the text. */
  images: async () => say(images.join(", ") || "There are no images."),

  /** Two chained steps and an optional one, each writing a file named after it. */
  complete: async () => {
    const plan = await propose([
      { ref: "model", scope: ["src/**"] },
      { ref: "route", scope: ["src/**"], depends_on: ["model"] },
      { ref: "docs", scope: ["docs/**"] },
    ]);
    if (plan.status !== "approved") return say(`The plan was ${plan.status}.`);
    for (const step of plan.steps) {
      const folder = step.title === "docs" ? "docs" : "src";
      await doStep(step, () => write(`${folder}/${step.title}.txt`, `${step.title}\n`));
    }
    return say("All done.");
  },

  /** A start that the rules refuse, a step with a subagent, and one without. */
  costs: async () => {
    const plan = await propose([{ ref: "one" }, { ref: "two" }]);
    await trama("step_start", { step_id: "ghost" });
    for (const step of plan.steps) {
      await doStep(step, async () => {
        if (step.title === "one") delegate();
        await write(`${step.title}.txt`, `${step.title}\n`);
      });
    }
    return say("All done.");
  },

  /** What Claude does when the checks fail: a plan again, and one more change. */
  fix: async () => {
    const plan = await propose([{ ref: "fix" }]);
    if (plan.status !== "approved") return say(`The plan was ${plan.status}.`);
    for (const step of plan.steps) await doStep(step, () => write("fix.txt", `${Date.now()}\n`));
    return say("Fixed.");
  },

  /** Revises the plan with the user's feedback as the title of the step. */
  revise: async () => {
    const plan = await propose([{ ref: "first" }]);
    const revised = await propose([{ ref: "second", title: plan.feedback ?? "" }]);
    return say(`${plan.status}, then ${revised.status}`);
  },

  /** Revises one step of three, takes one out and adds another. */
  notes: async () => {
    const model = { ref: "model" };
    const route = { ref: "route", depends_on: ["model"] };
    const plan = await propose([model, route, { ref: "docs" }]);
    const revised = await propose([
      model,
      { ...route, description: plan.feedback ?? "" },
      { ref: "tests" },
    ]);
    return say(`${plan.status}, then ${revised.status}`);
  },

  /** Asks for permission twice: a command, and an edit outside the scope. */
  permissions: async () => {
    const plan = await propose([{ ref: "docs", scope: ["docs/**"] }]);
    const results: string[] = [];
    for (const step of plan.steps) {
      await doStep(step, async () => {
        results.push((await bash("echo generated > generated.txt")).text);
        results.push((await write("outside.txt", "outside\n")).text);
      });
    }
    return say(results.join(" | "));
  },

  /** The same around the approval: a command before it, one after it, and an edit outside the scope. */
  auto: async () => {
    const early = await bash("echo early > early.txt");
    const plan = await propose([{ ref: "one", scope: ["docs/**"] }, { ref: "two" }]);
    const tooSoon = await trama("step_start", { step_id: "ghost" });
    const results = [early.text, String(tooSoon.ok)];
    for (const step of plan.steps) {
      await doStep(step, async () => {
        results.push((await bash(`echo ${step.title} > ${step.title}.txt`)).text);
        results.push((await write("outside.txt", `${step.title}\n`)).text);
      });
    }
    return say(results.map((result) => result.trim()).join(" | "));
  },

  /** Tools of another MCP server: two before the plan, and one that writes a file in a step. */
  tools: async () => {
    const results = [await notes("search", "x"), await notes("save", "early.txt")];
    const plan = await propose([{ ref: "work" }]);
    for (const step of plan.steps) {
      await doStep(step, async () => results.push(await notes("save", "saved.txt")));
    }
    return say(results.map((result) => result.text).join(" | "));
  },

  /** Skips the plan and changes a file through a tool that Trama does not see. */
  unplanned: async () => {
    const edit = await write("blocked.txt", "blocked\n");
    writeFileSync(join(cwd, "sneaky.txt"), "sneaky\n");
    return say(edit.text);
  },

  /** Three plans of twenty steps, in chains of five. Each step changes one file. */
  large: async () => {
    const steps = Array.from({ length: 20 }, (_, index) => ({
      ref: `step-${index}`,
      title: `Step number ${index}`,
      ...(index % 5 ? { depends_on: [`step-${index - 1}`] } : {}),
    }));
    for (const round of ["one", "two", "three"]) {
      const plan = await propose(steps);
      if (plan.status !== "approved") return say(`The plan was ${plan.status}.`);
      if (round !== "three") continue;
      for (const [index, step] of plan.steps.entries()) {
        await doStep(step, () => write(`src/${index}.txt`, `${index}\n`));
      }
    }
    return say("All done.");
  },

  /** Stops before the approved step is done. */
  lazy: async () => {
    await propose([{ ref: "work" }]);
    return say("I am tired.");
  },

  /** Outlives the engine, as Claude does, and then tries to go on with its approved step. */
  orphan: async () => {
    const plan = await propose([{ ref: "work" }]);
    const step_id = plan.steps[0]?.id;
    await trama("step_start", { step_id });
    say("Working");
    while (!existsSync(join(cwd, ".git/continue"))) {
      // The test ended without letting it go on.
      if (!existsSync(cwd)) process.exit(1);
      await sleep(50);
    }
    const attempts = [
      await write("late.txt", "x"),
      await trama("step_start", { step_id }),
      await bash("touch late.txt"),
    ];
    const report = { pid: process.pid, attempts };
    writeFileSync(join(cwd, ".git/orphan.json"), JSON.stringify(report));
    return "";
  },

  hang,

  /** A command that never ends, and already changed a file. */
  slow: async () => {
    const plan = await propose([{ ref: "work" }]);
    await trama("step_start", { step_id: plan.steps[0]?.id });
    await useTool("Bash", { command: "make" }, () => {
      writeFileSync(join(cwd, "half.txt"), "half\n");
      return hang();
    });
    return "";
  },

  resumed: async () => say(`${flags.resume ? "resumed" : "new"} ${flags.model} ${flags.effort}`),

  limit: async () => {
    emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
    // Claude Code writes the error as if Claude had said it.
    const content = [{ type: "text", text: "You've hit your limit" }];
    emit({ type: "assistant", error: "rate_limit", message: { content } });
    throw new Error("You've hit your limit");
  },

  crash: async () => {
    process.stderr.write("Something broke inside\n");
    process.exit(7);
  },
};

/** What each run uses. What no message says is in here too. */
const USED = {
  [setup.model]: { inputTokens: 10, outputTokens: 200, cacheReadInputTokens: 9_000, costUSD: 0.25 },
  "claude-haiku-4-5": { inputTokens: 5, outputTokens: 20, cacheReadInputTokens: 0, costUSD: 0.01 },
};

/** Adds this run to what the conversation had spent, and saves it for the next one, as Claude does. */
function addUp(): Record<string, object> {
  const saved = join(cwd, `.git/spent-${sessionId}.json`);
  const continues = flags.resume && VERSION !== OLD_VERSION && existsSync(saved);
  const total: Record<string, Record<string, unknown>> = continues
    ? JSON.parse(readFileSync(saved, "utf8"))
    : {};
  for (const [model, used] of Object.entries(USED)) {
    const before = total[model] ?? {};
    const sum = Object.entries(used).map(([key, value]) => [key, value + Number(before[key] ?? 0)]);
    total[model] = {
      ...Object.fromEntries(sum),
      cacheCreationInputTokens: 500 + Number(before.cacheCreationInputTokens ?? 0),
      webSearchRequests: 0,
      contextWindow: 1_000_000,
      costBasis: "list",
    };
  }
  if (existsSync(dirname(saved))) writeFileSync(saved, JSON.stringify(total));
  return total;
}

async function finish(result: { subtype: string; is_error: boolean; [key: string]: unknown }) {
  await runHook("SessionEnd", { reason: "other" });
  // An error of the API has used nothing. A run that the user interrupts has.
  const modelUsage = result.is_error && result.subtype === "success" ? {} : addUp();
  const costs = Object.values(modelUsage).map((used) => ("costUSD" in used ? used.costUSD : 0));
  const total_cost_usd = costs.reduce((sum: number, cost) => sum + Number(cost), 0);
  const usage = { input_tokens: 10, output_tokens: 200 };
  emit({ type: "result", num_turns: 1, usage, modelUsage, total_cost_usd, ...result });
  await mcp.close();
}

process.on("SIGINT", () => {
  if (process.env.FAKE_IGNORE_SIGINT) return;
  void finish({ subtype: "error_during_execution", is_error: true, errors: ["aborted"] }).then(() =>
    process.exit(130),
  );
});

/** Claude Code takes the prompt as it is, or as a message, which may have images. */
const Sent = z.object({
  type: z.literal("user"),
  message: z.object({
    role: z.literal("user"),
    content: z.array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({
          type: z.literal("image"),
          source: z.object({
            type: z.literal("base64"),
            media_type: z.string(),
            data: z.base64(),
          }),
        }),
      ]),
    ),
  }),
});
const input = await text(process.stdin);
const sent = flags["input-format"] === "stream-json" ? Sent.parse(JSON.parse(input)) : null;
const images = (sent?.message.content ?? []).flatMap((part) =>
  part.type === "image" ? [`${part.source.media_type} ${part.source.data}`] : [],
);
const prompt = sent
  ? sent.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  : input;
await runHook("SessionStart", { source: flags.resume ? "resume" : "startup" });
const { trama: server } = ServersFile.parse(read(".mcp.json")).mcpServers;
const env = { PATH: process.env.PATH ?? "", CLAUDE_PROJECT_DIR: cwd };
await mcp.connect(
  new StdioClientTransport({ command: server.command, args: server.args.map(inPlugin), env }),
);
emit({
  type: "system",
  subtype: "init",
  claude_code_version: VERSION,
  plugins: process.env.FAKE_NO_PLUGIN ? [] : [{ name: "trama", path: plugin }],
  mcp_servers: [{ name: "plugin:trama:trama", status: process.env.FAKE_MCP_STATUS ?? "connected" }],
});
// The engine must ignore what it does not know.
emit({ type: "something_new", field: 1 });
process.stdout.write("not json\n\n");

await runHook("UserPromptSubmit", { prompt });
const isFix = prompt.includes("<checks-output>");
const name = /^\[(\w+)\]/.exec(prompt)?.[1] ?? (isFix ? "fix" : "answer");
try {
  const answer = (await SCENARIOS[name]?.(prompt)) ?? "Unknown scenario";
  const nudge = await runHook("Stop", {
    ...setup,
    stop_hook_active: false,
    last_assistant_message: answer,
  });
  if (nudge?.decision === "block") {
    writeFileSync(join(cwd, ".git/nudge.txt"), nudge.reason);
    await runHook("Stop", { ...setup, stop_hook_active: true, last_assistant_message: answer });
  }
  await finish({ subtype: "success", is_error: false, result: answer });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  await finish({ subtype: "success", is_error: true, result: message });
}
