import {
  activeStep,
  closeSession,
  currentPrompt,
  type Db,
  describe,
  expirePermission,
  finishPrompt,
  interruptUnfinished,
  isEngineAlive,
  isInScope,
  isRunClosed,
  isTramaPath,
  markDelivered,
  markUndosDelivered,
  projectPath,
  readPermission,
  recordCutOffTools,
  recordPendingTools,
  recordPrompt,
  recordRan,
  recordToolChanges,
  recordUnexplained,
  registerSession,
  releaseStep,
  requestPermission,
  snapshotFile,
  snapshotGit,
  snapshotPrompt,
  type UndoReport,
  undeliveredPlans,
  undeliveredUndos,
  unfinishedSteps,
} from "@trama/core";
import { z } from "zod";
import { NEXT_AFTER_DECISION } from "./next.ts";
import { RULES } from "./rules.ts";
import { pollUntil } from "./wait.ts";

export const TRAMA_TOOL = "mcp__plugin_trama_trama__";
/** On Windows, Claude Code also has PowerShell, or only PowerShell. */
export const isShell = (toolName: string) => ["Bash", "PowerShell"].includes(toolName);
export const ENABLE_COMMAND = /^\/trama:on(?:\s+|$)/;
/** Claude Code submits this itself when a call it moved to the background ends. */
const BACKGROUND_RESULT = "<task-notification>";
/** Below the 1800 s of hooks.json, so the request is marked as expired before the hook is killed. */
const PERMISSION_LIMIT_MS = 1_790_000;

export const Input = z.object({
  session_id: z.string(),
  cwd: z.string(),
  prompt: z.string().default(""),
  tool_name: z.string().default(""),
  tool_input: z.record(z.string(), z.unknown()).default({}),
  tool_use_id: z.string().default(""),
  stop_hook_active: z.boolean().default(false),
  last_assistant_message: z.string().nullable().default(null),
  /** Only inside a subagent. */
  agent_id: z.string().nullable().catch(null).default(null),
  // Not in every event, version or model. They are only shown, so no edit may fail for them.
  model: z.string().nullable().catch(null).default(null),
  effort: z.object({ level: z.string() }).nullable().catch(null).default(null),
});
export type Input = z.infer<typeof Input>;

/** `runId` is the id of the prompt when the app started Claude, and null in the terminal. */
export type Context = { db: Db; root: string; input: Input; runId: string | null };

/** What the hook prints for Claude Code. `null` means "no opinion": print nothing. */
export type Output =
  | { hookSpecificOutput: { hookEventName: string } & Record<string, unknown> }
  | { decision: "block"; reason: string }
  | null;

export const HANDLERS: Record<string, (context: Context) => Output | Promise<Output>> = {
  "session-start": sessionStart,
  "user-prompt-submit": userPromptSubmit,
  "pre-tool-use": preToolUse,
  "post-tool-use": postToolUse,
  "permission-request": permissionRequest,
  stop,
  "session-end": sessionEnd,
};

function sessionStart({ db, input, runId }: Context): Output {
  registerSession(db, input.session_id, runId);
  return addContext("SessionStart", rulesFor(input.session_id));
}

function userPromptSubmit({ db, root, input, runId }: Context): Output {
  // `plan_propose` ends up here after two minutes in the terminal. It is not a new prompt.
  if (input.prompt.startsWith(BACKGROUND_RESULT)) return null;

  const context: string[] = [];
  const turnsOn = runId === null && ENABLE_COMMAND.test(input.prompt);
  if (turnsOn) {
    // SessionStart ran before `.trama/` existed, so this session is not registered yet.
    registerSession(db, input.session_id, runId);
    context.push(rulesFor(input.session_id));
  }

  const request = turnsOn ? input.prompt.replace(ENABLE_COMMAND, "").trim() : input.prompt;
  if (request) {
    recordPrompt(db, { sessionId: input.session_id, runId, text: request });
    snapshotPrompt(db, { root, sessionId: input.session_id });
  }

  for (const plan of undeliveredPlans(db, input.session_id)) {
    context.push(
      `While you were not waiting, the user decided on a plan. ${NEXT_AFTER_DECISION[plan.status]}\n${JSON.stringify(plan)}`,
    );
    markDelivered(db, plan.plan_id);
  }
  const undone = undeliveredUndos(db, input.session_id);
  if (undone.length > 0) {
    context.push(describeUndos(undone));
    markUndosDelivered(db, input.session_id);
  }
  return context.length > 0 ? addContext("UserPromptSubmit", context.join("\n\n")) : null;
}

/** A subagent has its own model and level, which say nothing about the prompt. */
function noteSetup({ db, input }: Context): void {
  const { model, effort, agent_id, session_id } = input;
  if (agent_id !== null || (model === null && effort === null)) return;
  const prompt = currentPrompt(db, session_id);
  if (prompt) recordRan(db, prompt, { model, effort: effort?.level ?? null });
}

function preToolUse(context: Context): Output {
  const { db, root, input } = context;
  noteSetup(context);
  const sessionId = input.session_id;
  if (input.tool_name.startsWith(TRAMA_TOOL)) {
    return decide("allow", "Trama tool", {
      updatedInput: { ...input.tool_input, session_id: sessionId },
    });
  }

  if (isShell(input.tool_name)) {
    if (/\.trama\b/i.test(String(input.tool_input.command ?? ""))) {
      return decide("deny", "The .trama folder belongs to Trama. Use the Trama tools instead.");
    }
    recordPendingTools(db, { root, sessionId });
    snapshotGit(db, { root, sessionId, toolUseId: input.tool_use_id });
    return null;
  }

  const file = editedFile(input);
  const path = projectPath(root, file);
  if (path !== null && isTramaPath(path)) {
    return decide("deny", "The .trama folder belongs to Trama. Use the Trama tools instead.");
  }
  const step = activeStep(db, sessionId);
  if (!step) {
    return decide(
      "deny",
      "No approved step is active, so Trama blocked this edit. If the plan is approved, call step_start with the step you are working on. Otherwise call plan_propose and wait for the user.",
    );
  }
  snapshotFile(db, { root, sessionId, toolUseId: input.tool_use_id, file });
  // Outside the scope the hook stays silent, and Claude Code asks the user.
  return path !== null && isInScope(step.scope, path)
    ? decide("allow", `Within the step "${step.title}"`)
    : null;
}

function postToolUse({ db, root, input }: Context): Output {
  recordToolChanges(db, { root, sessionId: input.session_id, toolUseId: input.tool_use_id });
  return null;
}

async function permissionRequest({ db, input, runId }: Context): Promise<Output> {
  // Prompts sent from the terminal are answered in the terminal.
  if (runId === null || !isEngineAlive(db)) return null;
  if (isRunClosed(db, input.session_id)) {
    return answerPermission({ behavior: "deny", message: "This prompt was closed in Trama." });
  }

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
  return answerPermission(
    answer.status === "allowed"
      ? { behavior: "allow" }
      : { behavior: "deny", message: answer.message ?? "The user declined this in Trama." },
  );
}

function stop(context: Context): Output {
  const { db, root, input, runId } = context;
  noteSetup(context);
  const sessionId = input.session_id;
  recordUnexplained(db, { root, sessionId });
  const prompt = currentPrompt(db, sessionId);
  if (!prompt) return null;

  const waiting = prompt.status === "awaiting_approval";
  // In the terminal the wait goes on in the background, and its result starts a new turn.
  if (waiting && runId === null) return null;
  if (!input.stop_hook_active) {
    if (waiting) return block("The user has not decided on your plan yet. Call plan_wait.");
    const steps = unfinishedSteps(db, sessionId);
    if (steps.length > 0) {
      return block(
        `These approved steps are not finished: ${steps.map(describe).join(", ")}. Continue with them and call step_finish on each one, constraints included. If you cannot, tell the user why.`,
      );
    }
  }
  // The engine closes the prompts of the app, because it also knows how the process ended.
  if (runId === null) {
    finishPrompt(db, prompt.id, { kind: "completed", answer: input.last_assistant_message });
  }
  return null;
}

function sessionEnd({ db, root, input, runId }: Context): Output {
  recordCutOffTools(db, { root, sessionId: input.session_id });
  releaseStep(db, input.session_id);
  if (runId === null) interruptUnfinished(db, input.session_id);
  closeSession(db, input.session_id);
  return null;
}

/** A command may have changed hundreds of files. */
const MAX_UNDONE_FILES = 50;

function describeUndos(undone: UndoReport[]): string {
  const work = undone.map(({ files, ...step }) => ({
    ...step,
    files: files.slice(0, MAX_UNDONE_FILES),
    ...(files.length > MAX_UNDONE_FILES ? { more_files: files.length - MAX_UNDONE_FILES } : {}),
  }));
  return `Since your last turn, the user undid work of yours in Trama. These files are as they were before it, so do not count on that code, and read a file again before you change it. Do not do that work again unless the user asks for it. If they do, propose it in a new plan.\n${JSON.stringify(work)}`;
}

function editedFile(input: Input): string {
  return z.string().parse(input.tool_input.file_path ?? input.tool_input.notebook_path);
}

export function decide(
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

function answerPermission(decision: { behavior: "allow" | "deny"; message?: string }): Output {
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

const block = (reason: string): Output => ({ decision: "block", reason });

const rulesFor = (sessionId: string) => `${RULES}\n\nTrama session_id: ${sessionId}`;

function addContext(hookEventName: string, additionalContext: string): Output {
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}
