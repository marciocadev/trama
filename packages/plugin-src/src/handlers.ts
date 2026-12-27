import {
  activeStep,
  addReadOnlyTool,
  canStartStep,
  closeSession,
  currentPrompt,
  type Db,
  describe,
  expirePermission,
  finishPrompt,
  interruptUnfinished,
  isEngineAlive,
  isInScope,
  isReadOnlyTool,
  isRunClosed,
  isSensitive,
  isTramaPath,
  markDelivered,
  markUndosDelivered,
  projectPath,
  readPermission,
  recordAuto,
  recordCutOffTools,
  recordHookFailure,
  recordPendingTools,
  recordPrompt,
  recordRan,
  recordToolChanges,
  recordUnexplained,
  registerSession,
  releaseStep,
  requestPermission,
  setupsOf,
  snapshotFile,
  snapshotGit,
  snapshotPrompt,
  transaction,
  type UndoReport,
  undeliveredPlans,
  undeliveredUndos,
  unfinishedSteps,
} from "@trama/core";
import { z } from "zod";
import { nextFor } from "./next.ts";
import { RULES } from "./rules.ts";
import { pollUntil } from "./wait.ts";

export const TRAMA_TOOL = "mcp__plugin_trama_trama__";
/** A tool of any MCP server. The ones of Trama are looked for first. */
const MCP_TOOL = "mcp__";
/** On Windows, Claude Code also has PowerShell, or only PowerShell. */
export const isShell = (toolName: string) => ["Bash", "PowerShell"].includes(toolName);
export const ENABLE_COMMAND = /^\/trama:on(?:\s+|$)/;
/** Claude Code submits this itself when a call it moved to the background ends. */
const BACKGROUND_RESULT = "<task-notification>";
/** Below the 1800 s of hooks.json, so the request is marked as expired before the hook is killed. */
const PERMISSION_LIMIT_MS = 1_790_000;
/** No system opens a longer path, and looking one up takes a call for each folder in it. */
const MAX_PATH_LENGTH = 4_096;
const CLOSED = "This prompt was closed in Trama.";
const TRAMA_FOLDER = "The .trama folder belongs to Trama. Use the Trama tools instead.";
/** How Claude Code saves a rule in `.claude/settings.local.json`. */
const SAVED = { type: "addRules", behavior: "allow", destination: "localSettings" } as const;

const Rule = z.object({
  toolName: z.string().refine((name) => !["Edit", "Write", "NotebookEdit"].includes(name)),
  ruleContent: z.string().optional(),
});
type Rule = z.infer<typeof Rule>;
const SavedRules = z.object({
  type: z.literal(SAVED.type),
  behavior: z.literal(SAVED.behavior),
  destination: z.literal(SAVED.destination),
  rules: z.array(Rule),
});

export const Input = z.object({
  session_id: z.string(),
  cwd: z.string(),
  prompt: z.string().default(""),
  tool_name: z.string().default(""),
  tool_input: z.record(z.string(), z.unknown()).default({}),
  tool_use_id: z.string().default(""),
  stop_hook_active: z.boolean().default(false),
  last_assistant_message: z.string().nullable().default(null),
  /** `default` is the manual one. */
  permission_mode: z.string().nullable().catch(null).default(null),
  /** Only when it asks for a permission. */
  permission_suggestions: z.array(z.unknown()).catch([]).default([]),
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
      `While you were not waiting, the user decided on a plan. ${nextFor(db, plan)}\n${JSON.stringify(plan)}`,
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
  const { model, effort, agent_id, session_id, permission_mode } = input;
  const prompt = currentPrompt(db, session_id);
  if (agent_id !== null || !prompt) return;
  if (model !== null || effort !== null) {
    recordRan(db, prompt, { model, effort: effort?.level ?? null });
  }
  const chosen = setupsOf(db, prompt.id).chosen;
  const counts = chosen?.auto && (chosen.direct || activeStep(db, session_id));
  if (permission_mode !== null && counts) {
    recordAuto(db, prompt, permission_mode === "auto");
  }
}

function choseAuto(db: Db, sessionId: string): boolean {
  const prompt = currentPrompt(db, sessionId);
  return prompt !== null && setupsOf(db, prompt.id).chosen?.auto === true;
}

function choseDirect(db: Db, sessionId: string): boolean {
  const prompt = currentPrompt(db, sessionId);
  return prompt !== null && setupsOf(db, prompt.id).chosen?.direct === true;
}

/**
 * Whether this call is the one that turns auto mode on. Until the user has approved a step, commands
 * ask as always: one of them could change files, and no plan would explain it. A prompt that starts
 * right away is in auto mode already, and gets here only where Claude Code did not allow that.
 */
function turnsAutoOn({ db, input }: Context): boolean {
  return (
    input.tool_name === `${TRAMA_TOOL}step_start` &&
    input.permission_mode !== "auto" &&
    choseAuto(db, input.session_id) &&
    canStartStep(db, input.session_id, String(input.tool_input.step_id))
  );
}

async function preToolUse(context: Context): Promise<Output> {
  const { db, root, input, runId } = context;
  noteSetup(context);
  const sessionId = input.session_id;
  if (input.tool_name.startsWith(TRAMA_TOOL)) {
    const updatedInput = { ...input.tool_input, session_id: sessionId };
    // Only the answer to a permission request can change the mode. Without a decision, there is one.
    return turnsAutoOn(context)
      ? { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } }
      : decide("allow", "Trama tool", { updatedInput });
  }

  const isAuto = input.permission_mode === "auto";
  // Nothing else stops Claude in auto mode when the app is gone, because nothing asks.
  if (isAuto && runId !== null && (isRunClosed(db, sessionId) || !isEngineAlive(db))) {
    return decide("deny", CLOSED);
  }

  if (isShell(input.tool_name)) {
    if (/\.trama\b/i.test(String(input.tool_input.command ?? ""))) {
      return decide("deny", TRAMA_FOLDER);
    }
    snapshotProject(context);
    return null;
  }
  if (input.tool_name.startsWith(MCP_TOOL)) return beforeMcpTool(context);

  const file = editedFile(input);
  const path = projectPath(root, file);
  if (path !== null && isTramaPath(path)) return decide("deny", TRAMA_FOLDER);
  const step = activeStep(db, sessionId);
  if (!step) {
    return decide(
      "deny",
      "No approved step is active, so Trama blocked this edit. If the plan is approved, call step_start with the step you are working on. Otherwise call plan_propose and wait for the user.",
    );
  }
  snapshotFile(db, { root, sessionId, toolUseId: input.tool_use_id, file });
  if (path !== null && isInScope(step.scope, path)) {
    return decide("allow", `Within the step "${step.title}"`);
  }
  // Outside the scope the user decides. In a terminal, Claude Code asks. It would not in auto mode.
  if (runId === null) {
    return isAuto ? decide("ask", `Outside the scope of the step "${step.title}"`) : null;
  }
  // The user chose not to be asked, and the change is marked. Silent, so that Claude Code still
  // checks its own protected files. It has to be on: in the manual mode a saved rule would answer.
  if (isAuto && path !== null && !isSensitive(path) && choseDirect(db, sessionId)) return null;
  // In a run of the app "ask" is a denial, and with a silent hook a saved rule could allow the edit.
  const answer = await askInTrama(context, []);
  if (answer === null) return decide("deny", "Nobody answered in Trama, so this edit was blocked.");
  return answer.allowed
    ? decide("allow", "The user allowed this in Trama.")
    : decide("deny", answer.message);
}

/** What the tool changes in the project belongs to the step that is active now. */
function snapshotProject({ db, root, input }: Context): void {
  recordPendingTools(db, { root, sessionId: input.session_id });
  snapshotGit(db, { root, sessionId: input.session_id, toolUseId: input.tool_use_id });
}

/**
 * A tool of another MCP server. Claude Code does not tell a hook whether it only reads, and its name
 * proves nothing, so before a step is active the user decides, whatever rule was saved.
 */
async function beforeMcpTool(context: Context): Promise<Output> {
  const { db, root, input, runId } = context;
  const tool = input.tool_name;
  if (namesTrama(root, input.tool_input)) return decide("deny", TRAMA_FOLDER);
  if (isReadOnlyTool(root, tool))
    return decide("allow", "The user said that this tool only reads.");
  if (activeStep(db, input.session_id)) {
    snapshotProject(context);
    return null;
  }
  if (runId === null) {
    snapshotProject(context);
    return decide(
      "ask",
      `No approved step is active, and Trama cannot tell whether this tool only reads. If it changes something, it needs a plan that the user approved. If it only reads, the user can add "${tool}" to "readOnlyTools" in .trama/local/config.json, and Trama stops asking.`,
    );
  }
  if (isRunClosed(db, input.session_id)) return decide("deny", CLOSED);
  // As with an edit outside the scope: "ask" would be a denial, and silence could let it through.
  const answer = await askInTrama(context, [tool], { beforeStep: true });
  if (answer === null) return decide("deny", "Nobody answered in Trama, so this tool did not run.");
  if (!answer.allowed) {
    return decide(
      "deny",
      `${answer.message} No approved step is active. If this tool changes something, call plan_propose and wait for the user.`,
    );
  }
  if (answer.always.includes(tool)) rememberReadOnly(context);
  snapshotProject(context);
  return decide("allow", "The user allowed this in Trama.");
}

/** The answer counts for this call also when it cannot be saved. */
function rememberReadOnly({ db, root, input }: Context): void {
  try {
    // Two tools may be answered at the same time.
    transaction(db, () => addReadOnlyTool(root, input.tool_name));
  } catch (error) {
    recordHookFailure(db, `Could not save ${input.tool_name} as read-only: ${error}`);
  }
}

/** Whether one of the values is a path in `.trama`. A text that only mentions the folder is not. */
function namesTrama(root: string, value: unknown): boolean {
  if (typeof value === "string") {
    if (value.length > MAX_PATH_LENGTH) return false;
    const path = projectPath(root, value);
    return path !== null && isTramaPath(path);
  }
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some((inner) => namesTrama(root, inner));
}

function postToolUse({ db, root, input }: Context): Output {
  recordToolChanges(db, { root, sessionId: input.session_id, toolUseId: input.tool_use_id });
  return null;
}

async function permissionRequest(context: Context): Promise<Output> {
  const { db, input, runId } = context;
  // Prompts sent from the terminal are answered in the terminal.
  if (runId === null || !isEngineAlive(db)) return null;
  if (isRunClosed(db, input.session_id)) {
    return answerPermission({ behavior: "deny", message: CLOSED });
  }
  if (turnsAutoOn(context)) {
    // Where auto mode is not available, Claude Code stays in the manual one and goes on asking.
    return answerPermission({
      behavior: "allow",
      updatedPermissions: [{ type: "setMode", mode: "auto", destination: "session" }],
    });
  }
  const rules = rulesToSave(input);
  const answer = await askInTrama(context, [...new Set(rules.map(ruleText))]);
  if (answer === null) return null;
  if (!answer.allowed) return answerPermission({ behavior: "deny", message: answer.message });
  const saved = rules.filter((rule) => answer.always.includes(ruleText(rule)));
  return answerPermission({
    behavior: "allow",
    ...(saved.length > 0 ? { updatedPermissions: [{ ...SAVED, rules: saved }] } : {}),
  });
}

/**
 * The rules that would stop this question, as Claude Code suggests them. None when they would not be
 * enough, or when one is for edits: those need a step, and a rule must not open its scope.
 */
function rulesToSave({ permission_suggestions: suggestions }: Input): Rule[] {
  const rules = suggestions.flatMap((suggestion) => {
    const saved = SavedRules.safeParse(suggestion);
    return saved.success ? [saved.data.rules] : [];
  });
  return rules.length === suggestions.length ? rules.flat() : [];
}

/** As in the settings of Claude Code. */
const ruleText = ({ toolName, ruleContent }: Rule): string =>
  ruleContent === undefined ? toolName : `${toolName}(${ruleContent})`;

/** Shows the request in the app and waits. Null when nobody answered. */
async function askInTrama(
  { db, input }: Context,
  rules: readonly string[],
  { beforeStep = false } = {},
): Promise<{ allowed: boolean; message: string; always: string[] } | null> {
  const requestId = requestPermission(db, {
    sessionId: input.session_id,
    toolName: input.tool_name,
    input: input.tool_input,
    rules,
    beforeStep,
  });
  const answer = await pollUntil(
    () => {
      const current = readPermission(db, requestId);
      if (current.status !== "pending") return current;
      return isEngineAlive(db) ? null : { status: "expired" as const, message: null, always: [] };
    },
    { everyMs: 250, limitMs: PERMISSION_LIMIT_MS },
  );

  if (answer?.status !== "allowed" && answer?.status !== "denied") {
    expirePermission(db, requestId);
    return null;
  }
  return {
    allowed: answer.status === "allowed",
    message: answer.message ?? "The user declined this in Trama.",
    always: answer.always,
  };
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
  permissionDecision: "allow" | "deny" | "ask",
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

function answerPermission(decision: {
  behavior: "allow" | "deny";
  message?: string;
  updatedPermissions?: object[];
}): Output {
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

const block = (reason: string): Output => ({ decision: "block", reason });

const rulesFor = (sessionId: string) => `${RULES}\n\nTrama session_id: ${sessionId}`;

function addContext(hookEventName: string, additionalContext: string): Output {
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}
