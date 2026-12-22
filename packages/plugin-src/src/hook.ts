import { text } from "node:stream/consumers";
import {
  activeStep,
  type Db,
  enableProject,
  endSession,
  expirePermission,
  findProject,
  isEngineAlive,
  isInScope,
  isTramaPath,
  openProjectDb,
  projectPath,
  readPermission,
  recordChange,
  recordEvent,
  recordPrompt,
  registerSession,
  requestPermission,
} from "@trama/core";
import { z } from "zod";
import { RULES } from "./rules.ts";
import { pollUntil } from "./wait.ts";

const TRAMA_TOOL = "mcp__plugin_trama_trama__";
const EDIT_TOOLS = ["Edit", "Write", "NotebookEdit"];
const ENABLE_COMMAND = /^\/trama:on(?:\s+|$)/;
/** Claude Code submits this itself when a call it moved to the background ends. */
const BACKGROUND_RESULT = "<task-notification>";
/** Below the 1800 s of hooks.json, so the request is marked as expired before the hook is killed. */
const PERMISSION_LIMIT_MS = 1_790_000;

const Input = z.object({
  session_id: z.string(),
  cwd: z.string(),
  prompt: z.string().default(""),
  tool_name: z.string().default(""),
  tool_input: z.record(z.string(), z.unknown()).default({}),
  tool_use_id: z.string().default(""),
  tool_response: z.unknown().optional(),
});
type Input = z.infer<typeof Input>;

type Context = { db: Db; root: string; input: Input; runId: string | null };
/** What the hook prints for Claude Code. `null` means "no opinion": print nothing. */
type Output = { hookSpecificOutput: { hookEventName: string } & Record<string, unknown> } | null;

const HANDLERS: Record<string, (context: Context) => Output | Promise<Output>> = {
  "session-start": sessionStart,
  "user-prompt-submit": userPromptSubmit,
  "pre-tool-use": preToolUse,
  "post-tool-use": postToolUse,
  "permission-request": permissionRequest,
  "session-end": ({ db, input }) => {
    endSession(db, input.session_id);
    return null;
  },
  // Unexplained changes and unfinished steps arrive in phase 1.
  stop: () => null,
};

function sessionStart({ db, input, runId }: Context): Output {
  registerSession(db, input.session_id, runId);
  return addContext("SessionStart", input.session_id);
}

function userPromptSubmit({ db, input, runId }: Context): Output {
  // `plan_propose` ends up here after two minutes in the terminal. It is not a new prompt.
  if (input.prompt.startsWith(BACKGROUND_RESULT)) return null;

  const turnsOn = ENABLE_COMMAND.test(input.prompt);
  // SessionStart ran before `.trama/` existed, so this session is not registered yet.
  if (turnsOn) registerSession(db, input.session_id, runId);

  const request = input.prompt.replace(ENABLE_COMMAND, "").trim();
  if (request) recordPrompt(db, { sessionId: input.session_id, runId, text: request });
  return turnsOn ? addContext("UserPromptSubmit", input.session_id) : null;
}

function preToolUse({ db, root, input }: Context): Output {
  if (input.tool_name.startsWith(TRAMA_TOOL)) {
    return decide("allow", "Trama tool", {
      updatedInput: { ...input.tool_input, session_id: input.session_id },
    });
  }

  if (input.tool_name === "Bash") {
    return /\.trama\b/.test(String(input.tool_input.command ?? ""))
      ? decide("deny", "The .trama folder belongs to Trama. Use the Trama tools instead.")
      : null;
  }

  const path = projectPath(root, editedFile(input));
  if (path !== null && isTramaPath(path)) {
    return decide("deny", "The .trama folder belongs to Trama. Use the Trama tools instead.");
  }
  const step = activeStep(db, input.session_id);
  if (!step) {
    return decide(
      "deny",
      "No approved step is active, so Trama blocked this edit. If the plan is approved, call step_start with the step you are working on. Otherwise call plan_propose and wait for the user.",
    );
  }
  // Outside the scope the hook stays silent, and Claude Code asks the user.
  return isInScope(step, path) ? decide("allow", `Within the step "${step.title}"`) : null;
}

function postToolUse({ db, root, input }: Context): Output {
  // Files changed by shell commands arrive in phase 1.
  if (!EDIT_TOOLS.includes(input.tool_name)) return null;
  const path = projectPath(root, editedFile(input));
  const step = activeStep(db, input.session_id);
  const response = z.object({ type: z.literal("create") }).safeParse(input.tool_response);
  recordChange(db, {
    step,
    sessionId: input.session_id,
    toolUseId: input.tool_use_id,
    file: path ?? editedFile(input),
    operation: response.success ? "created" : "modified",
    outOfScope: step !== null && !isInScope(step, path),
  });
  return null;
}

async function permissionRequest({ db, input, runId }: Context): Promise<Output> {
  // Prompts sent from the terminal are answered in the terminal.
  if (runId === null || !isEngineAlive(db)) return null;

  const requestId = requestPermission(db, {
    sessionId: input.session_id,
    toolName: input.tool_name,
    input: input.tool_input,
  });
  const answer = await pollUntil(
    () => {
      const current = readPermission(db, requestId);
      if (current.status !== "pending") return current;
      return isEngineAlive(db) ? null : { status: "expired" as const, message: null };
    },
    { everyMs: 250, limitMs: PERMISSION_LIMIT_MS },
  );

  if (answer?.status !== "allowed" && answer?.status !== "denied") {
    expirePermission(db, requestId);
    return null;
  }
  const decision =
    answer.status === "allowed"
      ? { behavior: "allow" }
      : { behavior: "deny", message: answer.message ?? "The user declined this in Trama." };
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

function editedFile(input: Input): string {
  return z.string().parse(input.tool_input.file_path ?? input.tool_input.notebook_path);
}

function decide(
  permissionDecision: "allow" | "deny",
  permissionDecisionReason: string,
  extra: Record<string, unknown> = {},
): Output {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision,
      permissionDecisionReason,
      ...extra,
    },
  };
}

function addContext(hookEventName: string, sessionId: string): Output {
  const additionalContext = `${RULES}\n\nTrama session_id: ${sessionId}`;
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}

async function main(): Promise<void> {
  const event = process.argv[2] ?? "";
  const handler = HANDLERS[event];
  if (!handler) throw new Error(`Unknown hook event "${event}"`);

  let db: Db | null = null;
  let toolName = "";
  try {
    const input = Input.parse(JSON.parse(await text(process.stdin)));
    toolName = input.tool_name;
    // Claude may change `cwd` during the session; the project folder does not change.
    const start = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
    let root = findProject(start);
    if (root === null && event === "user-prompt-submit" && ENABLE_COMMAND.test(input.prompt)) {
      enableProject(start, { history: true });
      root = start;
    }
    if (root === null) return;

    db = openProjectDb(root);
    const output = await handler({ db, root, input, runId: process.env.TRAMA_RUN_ID || null });
    if (output) process.stdout.write(JSON.stringify(output));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (event === "pre-tool-use" && toolName !== "Bash" && !toolName.startsWith(TRAMA_TOOL)) {
      // An edit that Trama cannot check must not go through.
      const denial = decide(
        "deny",
        `Trama could not check this edit, so it was blocked: ${message}`,
      );
      process.stdout.write(JSON.stringify(denial));
      return;
    }
    process.stderr.write(`trama ${event}: ${message}\n`);
    if (db) logFailure(db, event, message);
  } finally {
    db?.close();
  }
}

function logFailure(db: Db, event: string, message: string): void {
  try {
    recordEvent(db, "hook.failed", `${event}: ${message}`);
  } catch {
    // The database itself failed. stderr already has the reason.
  }
}

await main();
