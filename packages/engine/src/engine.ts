import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  beat,
  createAppPrompt,
  type Db,
  dataVersion,
  enableProject,
  exportHistory,
  findProject,
  finishPrompt,
  getPrompt,
  imagesOf,
  importHistory,
  listPrompts,
  openProjectDb,
  type PromptStatus,
  RuleError,
  readChangeContent,
  readConfig,
  readGraph,
  readImage,
  recentEngines,
  recordCutOffTools,
  recordUsed,
  setPromptStatus,
  stopBeating,
  toSummary,
  touchedSince,
  usageSince,
} from "@trama/core";
import {
  assignChange,
  closeTerminalPrompt,
  decidePermission,
  decidePlan,
  planUndo,
  reviewChanges,
  undoChanges,
} from "@trama/core/decisions";
import {
  type ErrorCode,
  Event,
  type Op,
  type ProjectView,
  RESPONSE_DATA,
  Request,
  Response,
  type ResponseData,
} from "@trama/core/protocol";
import { z } from "zod";
import { type ClaudeOptions, ClaudeRun, type ClaudeTurn, checkClaude } from "./claude.ts";
import { listFiles, readText, searchFiles } from "./files.ts";
import { installedPlugin } from "./installed.ts";
import { listModels } from "./models.ts";
import { describeTool, type Message, textDelta } from "./stream.ts";

const POLL_MS = 300;
const BEAT_MS = 2_000;
const PAGE = 50;
const PLATFORMS: Partial<Record<NodeJS.Platform, ProjectView["platform"]>> = {
  win32: "windows",
  darwin: "macos",
};

type Turn = Omit<ClaudeTurn, "prompt" | "images" | "runId"> & { promptId: string };
type Handlers = {
  [O in Op]: (request: Extract<Request, { op: O }>) => ResponseData<O> | Promise<ResponseData<O>>;
};

class EngineError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Serves one project: answers the app, runs one prompt at a time and reports what changes. */
export class Engine {
  readonly #options: ClaudeOptions;
  readonly #write: (line: string) => void;
  readonly #queue: Turn[] = [];
  readonly #statuses = new Map<string, PromptStatus>();
  #db: Db | null = null;
  #active: { promptId: string; run: ClaudeRun; closed: Promise<void> } | null = null;
  #timers: NodeJS.Timeout[] = [];
  #dataVersion = 0;
  #touched = 0;
  #closing = false;

  constructor(
    options: { cwd: string; claude: string | null; plugin: string },
    write: (line: string) => void,
  ) {
    // The hooks look for `.trama/` in the same way, so both use the same folder.
    const root = findProject(options.cwd) ?? options.cwd;
    this.#options = { root, claude: options.claude, plugin: options.plugin };
    this.#write = write;
  }

  async handle(line: string): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      console.error("Ignored a line that is not JSON");
      return;
    }
    const id = z.object({ id: z.number().int() }).safeParse(value);
    if (!id.success) {
      console.error("Ignored a request without an id");
      return;
    }
    const request = Request.safeParse(value);
    if (!request.success) {
      this.#respondError(id.data.id, "bad_request", z.prettifyError(request.error));
      return;
    }
    try {
      const data = await this.#dispatch(request.data);
      this.#send(Response, { id: request.data.id, ok: true, data });
    } catch (error) {
      this.#respondError(request.data.id, errorCode(error), errorMessage(error));
    }
    this.#publish();
  }

  /** Stops the current run and closes the database. Nothing is left running. */
  async close(): Promise<void> {
    this.#closing = true;
    for (const { promptId } of this.#queue.splice(0)) this.#dismiss(promptId);
    this.#active?.run.cancel();
    await this.#active?.closed;
    for (const timer of this.#timers) clearInterval(timer);
    if (this.#db) {
      stopBeating(this.#db, process.pid);
      this.#db.close();
      this.#db = null;
    }
  }

  readonly #handlers: Handlers = {
    "project.open": () => {
      if (!this.#db && this.#isEnabled()) this.#connect();
      if (!this.#db && this.#timers.length === 0) {
        this.#timers = [setInterval(() => this.#guarded(() => this.#noticeTerminal()), POLL_MS)];
      }
      this.#importHistory();
      return this.#describeProject();
    },
    "project.enable": ({ history }) => {
      enableProject(this.#options.root, { history });
      if (!this.#db) this.#connect();
      return this.#describeProject();
    },
    "prompt.submit": ({ text, images = [], model = null, effort = null, auto = false, resume }) => {
      const sessionId = resume ?? randomUUID();
      const { root } = this.#options;
      const chosen = { model, effort, auto };
      const attached = { root, images };
      const promptId = createAppPrompt(this.#database, sessionId, text, chosen, attached);
      this.#queue.push({ promptId, sessionId, resume: resume !== undefined, model, effort });
      this.#startNext();
      return { promptId };
    },
    "prompt.cancel": ({ promptId }) => {
      const queued = this.#queue.findIndex((turn) => turn.promptId === promptId);
      if (queued !== -1) {
        this.#queue.splice(queued, 1);
        this.#dismiss(promptId);
      } else if (this.#active?.promptId === promptId) {
        this.#active.run.cancel();
      } else {
        closeTerminalPrompt(this.#database, promptId);
      }
      return {};
    },
    "prompt.list": ({ cursor }) => {
      const before = cursor === undefined ? {} : { before: cursor };
      const prompts = listPrompts(this.#database, { ...before, limit: PAGE + 1 });
      const page = prompts.slice(0, PAGE);
      const more = prompts.length > PAGE;
      return {
        prompts: page.map((prompt) => toSummary(this.#database, prompt)),
        nextCursor: more ? (page.at(-1)?.id ?? null) : null,
      };
    },
    "prompt.image": ({ promptId, index }) =>
      readImage(this.#database, this.#options.root, promptId, index),
    "graph.get": ({ promptId }) => readGraph(this.#database, this.#options.root, promptId),
    "plan.decide": ({ planId, decision }) => {
      decidePlan(this.#database, planId, decision);
      return {};
    },
    "permission.decide": ({ requestId, ...answer }) => {
      decidePermission(this.#database, requestId, answer);
      return {};
    },
    "change.content": ({ changeId }) => readChangeContent(this.#database, changeId),
    "change.review": ({ changeIds, reviewed }) => {
      reviewChanges(this.#database, changeIds, reviewed);
      return {};
    },
    "change.assign": ({ changeId, stepId }) => {
      assignChange(this.#database, changeId, stepId);
      return {};
    },
    "undo.preview": ({ changeIds }) => planUndo(this.#database, this.#options.root, changeIds),
    "undo.apply": ({ changeIds }) => {
      undoChanges(this.#database, this.#options.root, changeIds);
      return {};
    },
    "usage.total": ({ since }) => usageSince(this.#database, since),
    "models.list": async () => ({ models: await listModels(this.#options) }),
    "plugin.installed": async () => ({ version: await installedPlugin(this.#options) }),
    "files.search": ({ query }) => ({ files: searchFiles(this.#options.root, query) }),
    "files.list": () => listFiles(this.#options.root),
    "file.read": ({ file }) => readText(this.#options.root, this.#db, file),
  };

  async #dispatch<O extends Op>(request: Extract<Request, { op: O }>): Promise<unknown> {
    const op: O = request.op;
    const data = await this.#handlers[op](request);
    return RESPONSE_DATA[op].parse(data);
  }

  get #database(): Db {
    if (!this.#db) {
      throw new EngineError("not_enabled", "Turn on Trama for this project first.");
    }
    return this.#db;
  }

  #isEnabled(): boolean {
    return findProject(this.#options.root) === this.#options.root;
  }

  /** `/trama:on` in a terminal turns on a project that the app already has open. */
  #noticeTerminal(): void {
    if (!this.#isEnabled()) return;
    this.#connect();
    // The app does not know about the prompts that were recorded before this moment.
    this.#touched = 0;
    this.#statuses.clear();
    this.#publish();
  }

  #connect(): void {
    for (const timer of this.#timers.splice(0)) clearInterval(timer);
    const db = openProjectDb(this.#options.root);
    if (recentEngines(db).some((pid) => pid !== process.pid && isRunning(pid))) {
      db.close();
      throw new EngineError("already_open", "This project is already open in another window.");
    }
    this.#db = db;
    // The process that was running these is gone.
    for (const prompt of listPrompts(db, { limit: -1 })) {
      const open = ["queued", "reading", "awaiting_approval", "running"].includes(prompt.status);
      if (prompt.source !== "app" || !open) continue;
      if (prompt.status === "queued") recordUsed(db, prompt.id, null);
      finishPrompt(db, prompt.id, { kind: "interrupted" });
    }
    const { prompts, touched } = touchedSince(db, 0);
    for (const { id, status } of prompts) this.#statuses.set(id, status);
    this.#touched = touched;
    this.#dataVersion = dataVersion(db);
    this.#guarded(() => exportHistory(db, this.#options.root));
    beat(db, process.pid);
    this.#timers = [
      setInterval(() => this.#guarded(() => this.#poll()), POLL_MS),
      setInterval(() => this.#guarded(() => this.#db && beat(this.#db, process.pid)), BEAT_MS),
    ];
  }

  #importHistory(): void {
    if (!this.#db) return;
    for (const { file, problem } of importHistory(this.#db, this.#options.root)) {
      console.error(`Ignored .trama/history/${file}: ${problem}`);
    }
  }

  async #describeProject(): Promise<ProjectView> {
    const { root } = this.#options;
    return {
      root,
      name: basename(root),
      enabled: this.#db !== null,
      history: readConfig(root).history,
      platform: PLATFORMS[process.platform] ?? "linux",
      claude: await checkClaude(this.#options),
    };
  }

  #startNext(): void {
    if (this.#active || this.#closing) return;
    const turn = this.#queue.shift();
    if (!turn) return;
    const { promptId } = turn;
    const db = this.#database;
    setPromptStatus(db, promptId, "reading");
    let run: ClaudeRun;
    try {
      const message = {
        prompt: getPrompt(db, promptId)?.text ?? "",
        images: imagesOf(db, promptId).map((_, index) =>
          readImage(db, this.#options.root, promptId, index),
        ),
      };
      run = new ClaudeRun(this.#options, { ...turn, ...message, runId: promptId }, (report) =>
        this.#report(promptId, report),
      );
    } catch (error) {
      // For example, there is no space for the copy of the plugin, or somebody deleted an image.
      const failure = { code: "claude_error" as const, message: errorMessage(error) };
      recordUsed(this.#database, promptId, null);
      finishPrompt(this.#database, promptId, { kind: "failed", failure });
      this.#startNext();
      return;
    }
    const closed = run.finished
      .catch((error: unknown) => ({
        kind: "failed" as const,
        failure: { code: "claude_error" as const, message: errorMessage(error) },
      }))
      .then((outcome) => {
        const { root } = this.#options;
        this.#guarded(() => recordUsed(this.#database, promptId, run.used()));
        this.#guarded(() => recordCutOffTools(this.#database, { root, sessionId: turn.sessionId }));
        this.#guarded(() => finishPrompt(this.#database, promptId, outcome));
        this.#active = null;
        this.#guarded(() => this.#startNext());
        this.#publish();
      });
    this.#active = { promptId, run, closed };
  }

  /** Ends a prompt that Claude did not start. */
  #dismiss(promptId: string): void {
    this.#guarded(() => recordUsed(this.#database, promptId, null));
    this.#guarded(() => finishPrompt(this.#database, promptId, { kind: "interrupted" }));
  }

  #report(promptId: string, message: Message): void {
    if (message.type === "stream_event") {
      const delta = textDelta(message);
      if (delta) this.#send(Event, { event: "run.text", promptId, delta });
      return;
    }
    if (message.type !== "assistant") return;
    for (const { type, name, input } of message.message.content) {
      if (type !== "tool_use" || !name) continue;
      const label = describeTool(this.#options.root, name, input ?? {});
      if (label) this.#send(Event, { event: "run.activity", promptId, label });
    }
  }

  /** `data_version` changes when another process writes: a hook or the MCP server. */
  #poll(): void {
    if (!this.#db) return;
    const version = dataVersion(this.#db);
    if (version === this.#dataVersion) return;
    this.#dataVersion = version;
    this.#publish();
  }

  /** Tells the app which prompts changed since the last time, and writes the ones that ended. */
  #publish(): void {
    this.#guarded(() => {
      if (!this.#db) return;
      const { prompts, touched } = touchedSince(this.#db, this.#touched);
      this.#touched = touched;
      for (const { id: promptId, status } of prompts) {
        if (this.#statuses.get(promptId) !== status) {
          this.#statuses.set(promptId, status);
          this.#send(Event, { event: "run.state", promptId, status });
        }
        this.#send(Event, { event: "graph.changed", promptId });
      }
      if (prompts.length > 0) exportHistory(this.#db, this.#options.root);
    });
  }

  #respondError(id: number, code: ErrorCode, message: string): void {
    this.#send(Response, { id, ok: false, error: { code, message } });
  }

  #send<S extends z.ZodType>(schema: S, message: z.input<S>): void {
    this.#write(JSON.stringify(schema.parse(message)));
  }

  /** Background work must not end the engine: a busy database is tried again on the next tick. */
  #guarded(work: () => void): void {
    try {
      work();
    } catch (error) {
      console.error(errorMessage(error));
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function errorCode(error: unknown): ErrorCode {
  if (error instanceof EngineError) return error.code;
  return error instanceof RuleError ? "rule" : "internal";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
