import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  attemptOf,
  beat,
  changedSince,
  checkOf,
  closeLostChecks,
  createAppPrompt,
  currentPrompt,
  type Db,
  dataVersion,
  Effort,
  enableProject,
  exportHistory,
  findProject,
  finishPrompt,
  fixMessage,
  getPrompt,
  hasChanges,
  imagesOf,
  importHistory,
  lastChange,
  listPrompts,
  openProjectDb,
  type PromptStatus,
  RuleError,
  readChangeContent,
  readConfig,
  readGraph,
  readImage,
  recentEngines,
  recordAttempt,
  recordCheck,
  recordCutOffTools,
  recordUsed,
  setPromptStatus,
  setupsOf,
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
  startDirectPlan,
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
import { type CommandResult, CommandRun } from "./command.ts";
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
/** What the user wrote in the app. It is only in memory: nothing in the project may set it. */
type Checks = { command: string; limit: number; attempts: number };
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
  #checks: Checks | null = null;
  #checking: { promptId: string; run: CommandRun; closed: Promise<void> } | null = null;
  /** The last prompt of a terminal that was not checked yet, and the last change when it ended. */
  #unchecked: { promptId: string; change: number } | null = null;
  readonly #openedAt = Date.now();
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
    this.#startDirectPlan();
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
    this.#checking?.run.stop();
    await this.#checking?.closed;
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
    "prompt.submit": ({ text, images = [], model = null, effort = null, resume, ...choice }) => {
      const sessionId = resume ?? randomUUID();
      const { root } = this.#options;
      const { direct = false } = choice;
      const chosen = { model, effort, auto: direct || (choice.auto ?? false), direct };
      const attached = { root, images };
      const promptId = createAppPrompt(this.#database, sessionId, text, chosen, attached);
      this.#queue.push({
        promptId,
        sessionId,
        resume: resume !== undefined,
        model,
        effort,
        direct,
      });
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
      const checked = this.#checking && getPrompt(this.#database, this.#checking.promptId);
      if (checked) {
        throw new RuleError(
          `The checks of P${checked.number} are running on these files. Stop them, or undo after they end.`,
        );
      }
      undoChanges(this.#database, this.#options.root, changeIds);
      return {};
    },
    "usage.total": ({ since }) => usageSince(this.#database, since),
    "checks.set": ({ command, limit, attempts }) => {
      this.#checks = command.trim() ? { command: command.trim(), limit, attempts } : null;
      return {};
    },
    "checks.run": ({ promptId }) => {
      const prompt = getPrompt(this.#database, promptId);
      if (!prompt || prompt.finished_at === null || prompt.imported) {
        throw new RuleError("Only a prompt that ended on this computer can be checked.");
      }
      if (!this.#checks) throw new RuleError("Write the command that checks this project first.");
      if (this.#checking) throw new RuleError("The checks are already running.");
      if (this.#active) throw new RuleError("Claude is working. Run the checks after it ends.");
      this.#check(promptId, { byItself: false });
      return {};
    },
    "checks.stop": () => {
      this.#checking?.run.stop();
      return {};
    },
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
    closeLostChecks(db);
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
    // Another prompt would change the files under the checks.
    if (this.#active || this.#checking || this.#closing) return;
    const unchecked = this.#unchecked;
    this.#unchecked = null;
    if (unchecked && this.#checks) {
      this.#check(unchecked.promptId, { byItself: true, since: unchecked.change });
      return;
    }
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
        this.#guarded(() => {
          if (this.#shouldCheck(promptId)) this.#check(promptId, { byItself: true });
        });
        this.#guarded(() => this.#startNext());
        this.#publish();
      });
    this.#active = { promptId, run, closed };
  }

  /** Whether it changed files and ended well. Anything else is not finished work. */
  #shouldCheck(promptId: string): boolean {
    if (!this.#checks || this.#closing) return false;
    const db = this.#database;
    return getPrompt(db, promptId)?.status === "done" && hasChanges(db, promptId);
  }

  /** Runs the command of the user on the files as they are. Until it ends, no prompt starts. */
  #check(promptId: string, how: { byItself: boolean; since?: number }): void {
    if (!this.#checks) return;
    const { command, limit } = this.#checks;
    const since = how.since ?? lastChange(this.#database);
    const run = new CommandRun(command, { cwd: this.#options.root, limitMs: limit });
    const started = { command, startedAt: Date.now(), endedAt: null, filesChanged: false };
    const closed = run.finished
      .catch(
        (error: unknown): CommandResult => ({
          status: "failed",
          exitCode: null,
          output: errorMessage(error),
          isCut: false,
        }),
      )
      .then((result) => {
        this.#guarded(() => {
          const filesChanged = changedSince(this.#database, since);
          const ended = { ...started, ...result, endedAt: Date.now(), filesChanged };
          recordCheck(this.#database, promptId, ended);
        });
        this.#checking = null;
        if (how.byItself) this.#guarded(() => this.#sendFailure(promptId));
        this.#guarded(() => this.#startNext());
        this.#publish();
      });
    this.#checking = { promptId, run, closed };
    this.#guarded(() =>
      recordCheck(this.#database, promptId, {
        ...started,
        status: "running",
        exitCode: null,
        output: "",
        isCut: false,
      }),
    );
  }

  /**
   * Sends what failed to Claude, when the user turned that on. It is only a message: the plan of the
   * fix waits for the user, unless the prompt that failed did not wait either. The attempts count from the last prompt that they wrote.
   */
  #sendFailure(promptId: string): void {
    const db = this.#database;
    const prompt = getPrompt(db, promptId);
    const checked = checkOf(db, promptId);
    const attempt = (attemptOf(db, promptId) ?? 0) + 1;
    if (this.#closing || !prompt || attempt > (this.#checks?.attempts ?? 0)) return;
    // The conversation of a terminal may still be open there.
    if (prompt.source !== "app" || currentPrompt(db, prompt.session_id)?.id !== promptId) return;
    // With other work in between, nobody knows what made them fail.
    if (checked?.status !== "failed" || checked.filesChanged || this.#queue.length > 0) return;
    const { root } = this.#options;
    const { chosen } = setupsOf(db, promptId);
    const { model, auto, direct } = chosen ?? { model: null, auto: false, direct: false };
    const effort = Effort.nullable()
      .catch(null)
      .parse(chosen?.effort ?? null);
    const sessionId = prompt.session_id;
    const id = createAppPrompt(
      db,
      sessionId,
      fixMessage(checked),
      { model, effort, auto, direct },
      { root, images: [] },
    );
    recordAttempt(db, id, attempt);
    this.#queue.push({ promptId: id, sessionId, resume: true, model, effort, direct });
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

  /** Before the app reads or hears anything, or it would show a plan that waits when it does not. */
  #startDirectPlan(): void {
    this.#guarded(() => {
      if (this.#db && this.#active) startDirectPlan(this.#db, this.#active.promptId);
    });
  }

  /** Tells the app which prompts changed since the last time, and writes the ones that ended. */
  #publish(): void {
    this.#startDirectPlan();
    this.#guarded(() => {
      if (!this.#db) return;
      const { prompts, touched } = touchedSince(this.#db, this.#touched);
      this.#touched = touched;
      let hasEnded = false;
      for (const { id: promptId, status, source, finished_at } of prompts) {
        if (this.#statuses.get(promptId) !== status) {
          // The engine follows the ones of the app itself. Old ones may be new to it.
          const endedNow = source === "terminal" && (finished_at ?? 0) >= this.#openedAt;
          if (endedNow && this.#shouldCheck(promptId)) {
            this.#unchecked = { promptId, change: lastChange(this.#db) };
            hasEnded = true;
          }
          this.#statuses.set(promptId, status);
          this.#send(Event, { event: "run.state", promptId, status });
        }
        this.#send(Event, { event: "graph.changed", promptId });
      }
      if (prompts.length > 0) exportHistory(this.#db, this.#options.root);
      if (!hasEnded) return;
      this.#startNext();
      this.#publish();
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
