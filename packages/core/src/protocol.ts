/**
 * Messages between the app and the engine: one JSON object per line over stdin and stdout.
 * Described in docs/protocol.md. No Node imports: the interface uses it too.
 */
import { z } from "zod";
import {
  Decision,
  Effort,
  Failure,
  mcpTool,
  modelName,
  Operation,
  PlanStatus,
  PromptStatus,
  SkippedReason,
  StepKind,
  StepStatus,
} from "./model.ts";

export { Effort, mcpTool, modelName };

const id = z.number().int();

/** A name for `claude --model`: "opus", "claude-opus-5-5", or the one of another provider. */
const ModelValue = z
  .string()
  // It becomes a command line argument and must not be read as another flag.
  .regex(/^[a-z0-9][\w.:/@[\]-]*$/i);

/** The formats that Claude reads. */
export const ImageType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageType = z.infer<typeof ImageType>;

/** Together they stay below the 32 MB that Claude Code sends at once. */
export const MAX_IMAGES = 10;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export const PromptImage = z.object({
  type: ImageType,
  data: z
    .base64()
    .min(1)
    .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
});
export type PromptImage = z.infer<typeof PromptImage>;

/** The limits of the checks, which the engine and the form of the app share. */
export const MAX_CHECK_MINUTES = 240;
export const MAX_ATTEMPTS = 10;

export const Request = z.discriminatedUnion("op", [
  z.object({ id, op: z.literal("project.open") }),
  z.object({ id, op: z.literal("project.enable"), history: z.boolean() }),
  z.object({
    id,
    op: z.literal("prompt.submit"),
    text: z.string().refine((text) => text.trim() !== "", "The prompt is empty"),
    images: z.array(PromptImage).max(MAX_IMAGES).optional(),
    model: ModelValue.optional(),
    effort: Effort.optional(),
    auto: z.boolean().optional(),
    direct: z.boolean().optional(),
    resume: z.uuid().optional(),
  }),
  z.object({ id, op: z.literal("prompt.cancel"), promptId: z.string() }),
  z.object({ id, op: z.literal("prompt.list"), cursor: z.string().optional() }),
  z.object({
    id,
    op: z.literal("prompt.image"),
    promptId: z.string(),
    /** From zero up to the `images` of the prompt. */
    index: z.number().int().nonnegative(),
  }),
  z.object({ id, op: z.literal("graph.get"), promptId: z.string().nullable() }),
  z.object({ id, op: z.literal("plan.decide"), planId: z.string(), decision: Decision }),
  z.object({
    id,
    op: z.literal("permission.decide"),
    requestId: z.string(),
    allow: z.boolean(),
    message: z.string().optional(),
    /** Which `rules` of the request Claude Code saves, so that it does not ask again. */
    always: z.array(z.string()).min(1).optional(),
  }),
  z.object({ id, op: z.literal("change.content"), changeId: z.string() }),
  z.object({
    id,
    op: z.literal("change.review"),
    changeIds: z.array(z.string()),
    reviewed: z.boolean(),
  }),
  z.object({
    id,
    op: z.literal("change.assign"),
    changeId: z.string(),
    stepId: z.string(),
  }),
  z.object({ id, op: z.literal("undo.preview"), changeIds: z.array(z.string()).min(1) }),
  z.object({ id, op: z.literal("undo.apply"), changeIds: z.array(z.string()).min(1) }),
  z.object({
    id,
    op: z.literal("checks.set"),
    /** Only what the user wrote in the app. Empty for none. */
    command: z
      .string()
      .max(4_000)
      .refine((text) => !text.includes("\0"), "Not a command"),
    /** In milliseconds. A command that takes longer is stopped. */
    limit: z
      .number()
      .int()
      .positive()
      .max(MAX_CHECK_MINUTES * 60_000),
    /** How many times in a row Trama may send a failure to Claude by itself. */
    attempts: z.number().int().nonnegative().max(MAX_ATTEMPTS),
  }),
  z.object({ id, op: z.literal("checks.run"), promptId: z.string() }),
  z.object({ id, op: z.literal("checks.stop") }),
  z.object({ id, op: z.literal("models.list") }),
  z.object({ id, op: z.literal("plugin.installed") }),
  z.object({ id, op: z.literal("usage.total"), since: z.number().int() }),
  z.object({ id, op: z.literal("files.search"), query: z.string() }),
  z.object({ id, op: z.literal("files.list") }),
  z.object({ id, op: z.literal("file.read"), file: z.string().min(1) }),
]);
export type Request = z.infer<typeof Request>;
export type Op = Request["op"];

export const ProjectView = z.object({
  root: z.string(),
  name: z.string(),
  /** False until `project.enable` creates `.trama/`. */
  enabled: z.boolean(),
  /** Whether finished prompts are written to `.trama/history/`. */
  history: z.boolean(),
  /** Where the engine runs: in WSL it is "linux", also when the app is on Windows. */
  platform: z.enum(["windows", "macos", "linux"]),
  claude: z.object({
    status: z.enum(["ready", "missing", "logged_out"]),
    version: z.string().nullable(),
  }),
});
export type ProjectView = z.infer<typeof ProjectView>;

/** A model that Claude Code offers to this user. */
export const Model = z.object({
  /** An alias follows the newest version, and a full name stays on its own. */
  value: ModelValue,
  /** With the version, such as "Opus 5.6". */
  name: z.string(),
  /** The levels that it accepts, from the lowest. Haiku 4.5 has none. */
  efforts: z.array(Effort),
  /** Whether it has the auto mode of Claude Code. */
  auto: z.boolean(),
  /** Whether a newer version of it is in the list too. */
  earlier: z.boolean(),
});
export type Model = z.infer<typeof Model>;

/** A model and its effort level. */
export const Setup = z.object({
  model: z.string().nullable(),
  /** Not `Effort`: a level that ran may be one that this version does not know. */
  effort: z.string().nullable(),
});
export type Setup = z.infer<typeof Setup>;

export const Chosen = Setup.extend({
  /** Whether Claude Code may decide on commands, once an approved step starts. */
  auto: z.boolean().default(false),
  /** Whether plans start without waiting for the user. It includes `auto`, from the beginning. */
  direct: z.boolean().default(false),
});
export type Chosen = z.infer<typeof Chosen>;

export const PromptSummary = z.object({
  id: z.string(),
  number: z.number(),
  text: z.string(),
  /** How many images went with the text. Zero in the terminal, where Trama does not see them. */
  images: z.number(),
  status: PromptStatus,
  source: z.enum(["app", "terminal"]),
  createdAt: z.number(),
  /**
   * What the user chose in the app, where a null leaves it to Claude Code. The whole is null when
   * that is not known: in the terminal, and in prompts of version 0.4.0.
   */
  chosen: Chosen.nullable(),
  /**
   * What ran, from the first tool or the answer on. More than one when it changed on the way. A null
   * `effort` is a model without levels, and a null `model` an earlier Claude Code.
   */
  ran: z.array(Setup),
  /**
   * Whether auto mode was on while Claude worked on a step, or since the first tool of a `direct`
   * prompt. False when it was chosen and Claude Code did not allow it, and null when it was not
   * chosen or nothing of that has happened yet.
   */
  auto: z.boolean().nullable(),
});
export type PromptSummary = z.infer<typeof PromptSummary>;

/** What the user asked to change in a plan. */
export const Asked = z.object({
  /** About the whole plan. Empty when only steps have notes. */
  feedback: z.string(),
  notes: z.array(
    z.object({
      /** The step that the user read. */
      ordinal: z.number(),
      title: z.string(),
      text: z.string(),
      /** Where it is in the plan on screen. Null when no step there is certainly the same one. */
      stepId: z.string().nullable(),
    }),
  ),
});
export type Asked = z.infer<typeof Asked>;

const PlanChange = z.object({
  id: z.string(),
  /** Null when it is not certain. */
  change: z.enum(["new", "changed", "same"]).nullable(),
  /** What is different in a step that changed. */
  parts: z.array(z.enum(["title", "description", "kind", "scope", "criteria", "dependencies"])),
});
export type PlanChange = z.infer<typeof PlanChange>;

/** A plan next to the one before it, which the user sent back. */
export const Revised = z.object({
  asked: Asked,
  steps: z.array(PlanChange),
  /** Steps that are not in this plan any more. */
  gone: z.array(z.object({ ordinal: z.number(), title: z.string() })),
});
export type Revised = z.infer<typeof Revised>;

export const PlanView = z.object({
  id: z.string(),
  revision: z.number(),
  summary: z.string(),
  status: PlanStatus,
  /** Null unless the user sent the plan back. */
  asked: Asked.nullable(),
  /** Null unless the plan is the answer to one that the user sent back. */
  revised: Revised.nullable(),
});
export type PlanView = z.infer<typeof PlanView>;

export const StepView = z.object({
  id: z.string(),
  planId: z.string(),
  ordinal: z.number(),
  title: z.string(),
  description: z.string(),
  kind: StepKind,
  reason: z.string().nullable(),
  /** Position in the prompt text. Null when the quote was not found there. */
  quote: z.object({ start: z.number(), end: z.number() }).nullable(),
  scope: z.array(z.string()),
  status: StepStatus,
  dependsOn: z.array(z.string()),
  criteria: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      /** Null until Claude reports on it. */
      met: z.boolean().nullable(),
      evidence: z.string().nullable(),
    }),
  ),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
});
export type StepView = z.infer<typeof StepView>;

export const ChangeView = z.object({
  id: z.string(),
  /** Null when no step accounts for the change. */
  stepId: z.string().nullable(),
  file: z.string(),
  operation: Operation,
  /** Null when the text was not stored or is too different to compare. */
  added: z.number().nullable(),
  removed: z.number().nullable(),
  outOfScope: z.boolean(),
  reviewed: z.boolean(),
  /** Whether the user put the file back as it was before the change. */
  undone: z.boolean(),
  skippedReason: SkippedReason.nullable(),
  createdAt: z.number(),
});
export type ChangeView = z.infer<typeof ChangeView>;

export const PermissionView = z.object({
  id: z.string(),
  toolName: z.string(),
  input: z.record(z.string(), z.unknown()),
  /** What an edit would do to the file. Null for tools that are not edits. */
  edit: z
    .object({
      /** Relative to the project, or absolute when it is outside. */
      file: z.string(),
      /** Null when the difference cannot be shown. `input` still says what Claude asked for. */
      patch: z.string().nullable(),
      skippedReason: SkippedReason.nullable(),
      /** Whether the active step did not announce this file. */
      outOfScope: z.boolean(),
    })
    .nullable(),
  /**
   * What Claude Code offers to save for the project, as it writes them: `Bash(npm test *)`. With all
   * of them it does not ask for this again. Empty when it offers none.
   */
  rules: z.array(z.string()),
  /**
   * Whether a tool of an MCP server asks because no approved step is active. Then `rules` has only
   * its name, and saving it tells Trama that the tool only reads.
   */
  beforeStep: z.boolean(),
  createdAt: z.number(),
});
export type PermissionView = z.infer<typeof PermissionView>;

/** What a model used. The cache has other prices, so its tokens are never added to the others. */
export const ModelUsage = z.object({
  /** "Opus 5.6". */
  name: z.string(),
  input: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
  /** An estimate of Claude Code, in dollars. Null when it has no price for the model. */
  cost: z.number().nullable(),
});
export type ModelUsage = z.infer<typeof ModelUsage>;

/** What one part of a prompt used of a model. */
export const ModelShare = ModelUsage.extend({
  /** What is inside `cost`. Null when Trama does not know the prices of the model, as `cost` is. */
  costs: z
    .object({
      input: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
      output: z.number(),
    })
    .nullable(),
});
export type ModelShare = z.infer<typeof ModelShare>;

export const UsagePart = z.object({
  /** `plan`: before the first step. `rest`: between steps, the final answer and what has no place. */
  kind: z.enum(["plan", "step", "rest"]),
  /** Null when it is not a step. It may be one of an earlier prompt. */
  stepId: z.string().nullable(),
  /** With the subagents that started there. */
  models: z.array(ModelShare),
  /** How much of the cost is from subagents. Null when there were none, or it is not known. */
  subagents: z.number().nullable(),
});
export type UsagePart = z.infer<typeof UsagePart>;

export const Usage = z.object({
  /** In milliseconds, without the time that Claude waited for the user. */
  worked: z.number(),
  /** With the subagents. The dearest comes first. Empty when that is not known. */
  models: z.array(ModelUsage),
  /** Where that went. They add up to `models`. Empty when it is not known. */
  parts: z.array(UsagePart),
});
export type Usage = z.infer<typeof Usage>;

export const UsageTotal = Usage.omit({ parts: true }).extend({
  /** How many prompts are in `models`. */
  prompts: z.number(),
  /** How many ended and are not there, such as the ones of the terminal. */
  missing: z.number(),
});
export type UsageTotal = z.infer<typeof UsageTotal>;

/** What the command that checks the project said after a prompt. */
export const CheckRun = z.object({
  /**
   * `failed`: it ended with an error. `not_found`: the shell did not find a program. `timed_out`: it
   * reached the limit. `stopped`: by the user, or because the project was closed.
   */
  status: z.enum(["running", "passed", "failed", "not_found", "timed_out", "stopped"]),
  command: z.string(),
  startedAt: z.number(),
  /** Null while it runs, and when Trama ended before it. */
  endedAt: z.number().nullable(),
  exitCode: z.number().nullable(),
  /** The end of what it wrote, without the colours of the terminal. */
  output: z.string(),
  /** Whether it wrote more than `output`. */
  isCut: z.boolean(),
  /** Whether Claude changed files after the prompt and before the end of the command. */
  filesChanged: z.boolean(),
});
export type CheckRun = z.infer<typeof CheckRun>;

export const PromptGraph = PromptSummary.extend({
  /** Send it as `resume` to continue the conversation. */
  sessionId: z.string(),
  /** Whether Claude Code knows the session. It does not if Claude never started. */
  resumable: z.boolean(),
  /** Whether it came from `.trama/history/`, which has no code, answers or evidence. */
  imported: z.boolean(),
  answer: z.string().nullable(),
  failure: Failure.nullable(),
  finishedAt: z.number().nullable(),
  /** What only this prompt used, once it is over. Null when nothing is known. */
  usage: Usage.nullable(),
  /** Null when the project was not checked after this prompt. */
  checks: CheckRun.nullable(),
  /** Which attempt at a fix it is, when Trama sent it by itself. Null when the user wrote it. */
  attempt: z.number().nullable(),
  /** Approved plans and the last one, oldest first. */
  plans: z.array(PlanView),
  steps: z.array(StepView),
  changes: z.array(ChangeView),
  /** Only the ones that wait for an answer. */
  permissions: z.array(PermissionView),
});
export type PromptGraph = z.infer<typeof PromptGraph>;

export const ExternalStep = z.object({
  id: z.string(),
  promptId: z.string(),
  promptNumber: z.number(),
  ordinal: z.number(),
  title: z.string(),
  status: StepStatus,
  /** Whether the user undid everything that the step changed. */
  undone: z.boolean(),
});
export type ExternalStep = z.infer<typeof ExternalStep>;

export const Graph = z.object({
  prompts: z.array(PromptGraph),
  /** Steps of other prompts that these ones depend on. */
  externalSteps: z.array(ExternalStep),
});
export type Graph = z.infer<typeof Graph>;

export const ChangeContent = z.object({
  patch: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  skippedReason: SkippedReason.nullable(),
});
export type ChangeContent = z.infer<typeof ChangeContent>;

export const FileList = z.object({
  files: z.array(z.string()),
  /** Whether the project has more files than these. */
  truncated: z.boolean(),
});
export type FileList = z.infer<typeof FileList>;

export const FileReason = z.object({
  promptId: z.string(),
  promptNumber: z.number(),
  /** Null when no step accounts for the change. */
  step: z
    .object({
      id: z.string(),
      ordinal: z.number(),
      title: z.string(),
      kind: StepKind,
      /** The part of the prompt that asked for it. */
      quote: z.string().nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
  /** How many lines of the file are from it. Null when the text of its changes was not kept. */
  lines: z.number().nullable(),
  /** When it last changed the file. */
  changedAt: z.number(),
});
export type FileReason = z.infer<typeof FileReason>;

/** The text of a file as it is on disk. Both are null when there is no file. */
export const FileText = z.object({
  text: z.string().nullable(),
  /** Why the text is not here. */
  skippedReason: SkippedReason.nullable(),
  /** What changed the file and was not undone, newest first. */
  reasons: z.array(FileReason),
  /**
   * Who wrote each line, from 1, in order. `reason` is a position in `reasons`, or null when the
   * line changed after the first recorded change and none of them wrote it. Trama does not know
   * about the lines that are in no block.
   */
  blocks: z.array(z.object({ first: z.number(), last: z.number(), reason: z.number().nullable() })),
});
export type FileText = z.infer<typeof FileText>;

export const UndoFile = z.object({
  file: z.string(),
  /**
   * What the undo does to the file. `restore` puts the text before the change back, and `keep` leaves
   * the file as it is.
   */
  action: z.enum(["restore", "delete", "create", "keep"]),
  /**
   * Why a file is kept. The ones without a stored text have the reason for that. `same`: it is
   * already as it was.
   */
  kept: z.enum([...SkippedReason.options, "outside", "link", "same"]).nullable(),
  /**
   * Why nothing can be undone yet. `later`: another change that Trama knows. `edited`: something
   * else wrote to the file.
   */
  conflict: z.enum(["later", "edited"]).nullable(),
});
export type UndoFile = z.infer<typeof UndoFile>;

export const UndoPlan = z.object({
  /** The prompt that has to end first. Nothing can be undone while Claude works. */
  running: z
    .object({ id: z.string(), number: z.number(), source: z.enum(["app", "terminal"]) })
    .nullable(),
  /** By name. */
  files: z.array(UndoFile),
  /** What to send in `undo.apply`: every change that can go back. */
  changeIds: z.array(z.string()),
  /** Who changed the files later, newest first. Their changes can go back together with these. */
  later: z.array(
    z.object({
      promptNumber: z.number().nullable(),
      /** Null when no step accounts for the change. */
      step: z.object({ ordinal: z.number(), title: z.string() }).nullable(),
      changeIds: z.array(z.string()),
    }),
  ),
});
export type UndoPlan = z.infer<typeof UndoPlan>;

const Done = z.object({});

/** What `data` holds in a successful response to each operation. */
export const RESPONSE_DATA = {
  "project.open": ProjectView,
  "project.enable": ProjectView,
  "prompt.submit": z.object({ promptId: z.string() }),
  "prompt.cancel": Done,
  "prompt.list": z.object({ prompts: z.array(PromptSummary), nextCursor: z.string().nullable() }),
  "prompt.image": PromptImage,
  "graph.get": Graph,
  "plan.decide": Done,
  "permission.decide": Done,
  "change.content": ChangeContent,
  "change.review": Done,
  "change.assign": Done,
  "undo.preview": UndoPlan,
  "undo.apply": Done,
  "checks.set": Done,
  "checks.run": Done,
  "checks.stop": Done,
  "models.list": z.object({ models: z.array(Model) }),
  "plugin.installed": z.object({ version: z.string().nullable() }),
  "usage.total": UsageTotal,
  "files.search": z.object({ files: z.array(z.string()) }),
  "files.list": FileList,
  "file.read": FileText,
} as const satisfies Record<Op, z.ZodType>;
export type ResponseData<O extends Op> = z.infer<(typeof RESPONSE_DATA)[O]>;

export const ErrorCode = z.enum([
  /** The message is not in the protocol. */
  "bad_request",
  /** The project has no `.trama/` yet. */
  "not_enabled",
  /** Another engine has the project open. */
  "already_open",
  /** A rule of Trama refused the operation. The message can be shown to the user. */
  "rule",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const Response = z.discriminatedUnion("ok", [
  z.object({ id, ok: z.literal(true), data: z.unknown() }),
  z.object({
    id,
    ok: z.literal(false),
    error: z.object({ code: ErrorCode, message: z.string() }),
  }),
]);
export type Response = z.infer<typeof Response>;

export const Event = z.discriminatedUnion("event", [
  z.object({ event: z.literal("graph.changed"), promptId: z.string() }),
  z.object({ event: z.literal("run.text"), promptId: z.string(), delta: z.string() }),
  z.object({ event: z.literal("run.activity"), promptId: z.string(), label: z.string() }),
  z.object({ event: z.literal("run.state"), promptId: z.string(), status: PromptStatus }),
]);
export type Event = z.infer<typeof Event>;
