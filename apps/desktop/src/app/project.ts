import { type Params, ProtocolClient, ProtocolError } from "@trama/core/client";
import type {
  ChangeContent,
  Effort,
  Event,
  ExternalStep,
  FileList,
  FileText,
  Graph,
  Model,
  ProjectView,
  PromptGraph,
  PromptImage,
  PromptSummary,
  UndoPlan,
  UsageTotal,
} from "@trama/core/protocol";
import { type Backend, BackendError, type EngineOutput } from "../lib/backend.ts";
import { NO_CHECKS, type ProjectChecks } from "../lib/checks.ts";
import { toBlob } from "../lib/images.ts";
import { newestFirst } from "../lib/order.ts";
import { Store } from "../lib/store.ts";
import type { News } from "./news.ts";

export type Problem = { code: string; message: string };

/** What Claude is doing right now. The engine does not store it. */
export type Live = { text: string; activity: string | null };

export type ProjectState = {
  /** `loading` until the engine answers, `offline` when there is no engine to ask. */
  connection: "loading" | "ready" | "offline";
  /** Why the project is offline. */
  problem: Problem | null;
  view: ProjectView | null;
  /** What Claude Code offers. Empty until it says, and when it does not. */
  models: readonly Model[];
  /** The version of the plugin that the user installed for their terminal. */
  terminalPlugin: string | null;
  /** Newest first. */
  prompts: readonly PromptSummary[];
  nextCursor: string | null;
  /** Prompts read in full so far. */
  graphs: Readonly<Record<string, PromptGraph>>;
  /** Whether `graphs` has every prompt of the project. */
  complete: boolean;
  /** Steps that a prompt depends on and that belong to another one. */
  externals: Readonly<Record<string, ExternalStep>>;
  live: Readonly<Record<string, Live>>;
  selectedId: string | null;
  /** Null until the Code tab asks for them. */
  files: FileList | null;
  /** Grows when the files may not be what was read before. */
  filesVersion: number;
};

export const EMPTY: ProjectState = {
  connection: "loading",
  problem: null,
  view: null,
  models: [],
  terminalPlugin: null,
  prompts: [],
  nextCursor: null,
  graphs: {},
  complete: false,
  externals: {},
  live: {},
  selectedId: null,
  files: null,
  filesVersion: 0,
};

type Listener = (project: Project, prompt: PromptGraph, news: News) => void;

type Reading = { again: boolean; done: Promise<void> };

const ENDS = new Set<PromptGraph["status"]>([
  "done",
  "answered",
  "rejected",
  "interrupted",
  "failed",
]);

/** One open project and the conversation with its engine. */
export class Project {
  readonly root: string;
  readonly store = new Store<ProjectState>(EMPTY);
  readonly #backend: Backend;
  readonly #onNews: Listener;
  /** Prompts being read, and whether they changed again meanwhile. */
  readonly #reading = new Map<string, Reading>();
  /** Images that were sent. They never change. */
  readonly #images = new Map<string, Promise<Blob>>();
  #checks: ProjectChecks = NO_CHECKS;
  #client: ProtocolClient | null = null;
  #connecting: Promise<void> | null = null;
  /** Settles when the engine has started, or has failed to. */
  #starting: Promise<void> | null = null;
  /** Called when the engine is gone. */
  #onEnd: () => void = () => {};
  /** The last line from the engine that was not a message. */
  #stray = "";

  constructor(backend: Backend, root: string, onNews: Listener = () => {}) {
    this.#backend = backend;
    this.#onNews = onNews;
    this.root = root;
  }

  get name(): string {
    return this.store.get().view?.name ?? folderName(this.root);
  }

  /** Starts the engine and reads the project. Failures end up in `problem`. */
  connect(): Promise<void> {
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = null;
    });
    return this.#connecting;
  }

  /** Ends the engine, and the run with it. Resolves when another engine can start. */
  async close(): Promise<void> {
    if (!this.#starting) return;
    const ended = new Promise<void>((resolve) => {
      this.#onEnd = resolve;
    });
    // An engine that is still starting would not hear of it, and would go on alone.
    await this.#starting;
    try {
      // An offline project may have one too: the engine that says that another has the project.
      if (await this.#backend.stopEngine(this.root)) await ended;
    } catch (error) {
      reportError(error);
    }
  }

  /** Starts another engine in place of one that is gone or on its way out. */
  async restart(): Promise<void> {
    await this.close();
    await this.connect();
  }

  async #connect(): Promise<void> {
    this.store.update({ connection: "loading", problem: null });
    const client = new ProtocolClient(
      (request) => this.#backend.send(this.root, request),
      (event) => this.#receive(event),
    );
    this.#client = client;
    this.#stray = "";
    try {
      const started = this.#backend.startEngine(this.root, (output) =>
        this.#output(client, output),
      );
      this.#starting = started.catch(() => {});
      await started;
      await this.refresh();
    } catch (error) {
      this.#goOffline(client, problemOf(error));
    }
  }

  /** Reads everything again, including whether Claude Code is ready. */
  async refresh(): Promise<void> {
    const client = this.#connected;
    const view = await client.request("project.open", {});
    // The engine forgets them when it ends. A prompt that is sent from now on is checked.
    await this.#sendChecks(client);
    this.store.update({ connection: "ready", problem: null, view });
    this.markFilesStale();
    // They take about a second, and nothing else waits for them.
    if (view.claude.status === "ready") void this.#readModels().catch(reportError);
    if (view.claude.status !== "missing") void this.#readPlugin().catch(reportError);
    if (!view.enabled) return;
    const { prompts, nextCursor } = await client.request("prompt.list", {});
    this.store.update({
      prompts,
      nextCursor,
      selectedId: this.store.get().selectedId ?? prompts[0]?.id ?? null,
    });
    const { selectedId, graphs } = this.store.get();
    const stale = new Set([...Object.keys(graphs), ...(selectedId ? [selectedId] : [])]);
    // The Graph tab counts their steps, even when another prompt is selected.
    for (const { id, status } of prompts) if (status === "awaiting_approval") stale.add(id);
    await Promise.all([...stale].map((id) => this.#read(id)));
  }

  async #readModels(): Promise<void> {
    const { models } = await this.#connected.request("models.list", {});
    if (models.length > 0) this.store.update({ models });
  }

  async #readPlugin(): Promise<void> {
    const { version } = await this.#connected.request("plugin.installed", {});
    this.store.update({ terminalPlugin: version });
  }

  /** Reads every prompt. From then on, `graph.changed` keeps them up to date. */
  async readAll(): Promise<void> {
    if (this.store.get().complete || !this.store.get().view?.enabled) return;
    this.#keep(await this.#connected.request("graph.get", { promptId: null }));
    this.store.update({ complete: true });
  }

  async submit(
    text: string,
    options: {
      images: PromptImage[];
      model: string | null;
      effort: Effort | null;
      auto: boolean;
      direct: boolean;
      history: boolean;
      resume?: string;
    },
  ): Promise<void> {
    const client = this.#connected;
    if (!this.store.get().view?.enabled) {
      const view = await client.request("project.enable", { history: options.history });
      this.store.update({ view });
    }
    const { promptId } = await client.request("prompt.submit", {
      text,
      ...(options.images.length > 0 ? { images: options.images } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.auto ? { auto: true } : {}),
      ...(options.direct ? { direct: true } : {}),
      ...(options.resume ? { resume: options.resume } : {}),
    });
    this.store.update({ selectedId: promptId });
    await this.#read(promptId);
  }

  /** One of the images that went with a prompt. `index` counts from zero. */
  readImage(promptId: string, index: number): Promise<Blob> {
    const key = `${promptId} ${index}`;
    const known = this.#images.get(key);
    if (known) return known;
    const read = async () =>
      toBlob(await this.#connected.request("prompt.image", { promptId, index }));
    const reading = read();
    this.#images.set(key, reading);
    reading.catch(() => this.#images.delete(key));
    return reading;
  }

  async cancel(promptId: string): Promise<void> {
    await this.#connected.request("prompt.cancel", { promptId });
  }

  async decide(planId: string, decision: Params<"plan.decide">["decision"]): Promise<void> {
    await this.#connected.request("plan.decide", { planId, decision });
  }

  async answerPermission(requestId: string, allow: boolean, always: string[]): Promise<void> {
    await this.#connected.request("permission.decide", {
      requestId,
      allow,
      ...(always.length > 0 ? { always } : {}),
    });
  }

  readChange(changeId: string): Promise<ChangeContent> {
    return this.#connected.request("change.content", { changeId });
  }

  async review(changeIds: string[], reviewed: boolean): Promise<void> {
    await this.#connected.request("change.review", { changeIds, reviewed });
  }

  async assign(changeIds: readonly string[], stepId: string): Promise<void> {
    for (const changeId of changeIds) {
      await this.#connected.request("change.assign", { changeId, stepId });
    }
  }

  previewUndo(changeIds: string[]): Promise<UndoPlan> {
    return this.#connected.request("undo.preview", { changeIds });
  }

  async undo(changeIds: string[]): Promise<void> {
    await this.#connected.request("undo.apply", { changeIds });
  }

  usageSince(since: number): Promise<UsageTotal> {
    return this.#connected.request("usage.total", { since });
  }

  /** The engine gets them now, or as soon as there is one. */
  async setChecks(checks: ProjectChecks): Promise<void> {
    this.#checks = checks;
    if (this.#client && this.store.get().connection === "ready") {
      await this.#sendChecks(this.#client);
    }
  }

  async #sendChecks(client: ProtocolClient): Promise<void> {
    const { command, minutes, sends, attempts } = this.#checks;
    const limit = minutes * 60_000;
    await client.request("checks.set", { command, limit, attempts: sends ? attempts : 0 });
  }

  async runChecks(promptId: string): Promise<void> {
    await this.#connected.request("checks.run", { promptId });
  }

  async stopChecks(): Promise<void> {
    await this.#connected.request("checks.stop", {});
  }

  async loadMore(): Promise<void> {
    const { nextCursor } = this.store.get();
    if (nextCursor === null) return;
    const page = await this.#connected.request("prompt.list", { cursor: nextCursor });
    this.store.update({
      prompts: merge(this.store.get().prompts, page.prompts),
      nextCursor: page.nextCursor,
    });
  }

  async searchFiles(query: string): Promise<string[]> {
    return (await this.#connected.request("files.search", { query })).files;
  }

  /** Reads the names of all the files. The list on screen stays the same when nothing changed. */
  async readFiles(): Promise<void> {
    const files = await this.#connected.request("files.list", {});
    const before = this.store.get().files;
    if (JSON.stringify(before) !== JSON.stringify(files)) this.store.update({ files });
  }

  /** Whoever shows files reads them again. */
  markFilesStale(): void {
    this.store.update({ filesVersion: this.store.get().filesVersion + 1 });
  }

  readFile(file: string): Promise<FileText> {
    return this.#connected.request("file.read", { file });
  }

  select(promptId: string): void {
    this.store.update({ selectedId: promptId });
    if (!this.store.get().graphs[promptId] && this.#client) {
      void this.#read(promptId).catch(reportError);
    }
  }

  get #connected(): ProtocolClient {
    if (!this.#client) throw new BackendError("not_running", "The engine is not running.");
    return this.#client;
  }

  #output(client: ProtocolClient, output: EngineOutput): void {
    if (output.type === "line") {
      try {
        client.receive(output.line);
      } catch (error) {
        // WSL writes its own errors where the engine writes its messages.
        this.#stray = output.line;
        reportError(error);
      }
      return;
    }
    const reason = output.stderr.trim().split("\n").at(-1) || this.#stray;
    this.#goOffline(client, output.problem ?? { code: "stopped", message: reason });
    this.#onEnd();
  }

  #goOffline(client: ProtocolClient, problem: Problem): void {
    client.end(new BackendError(problem.code, problem.message || "The engine stopped."));
    // A newer connection may have taken its place.
    if (this.#client !== client) return;
    this.#client = null;
    this.#reading.clear();
    // What changes from now on is not announced, so everything has to be read again.
    this.store.update({ connection: "offline", problem, live: {}, complete: false });
  }

  #receive(event: Event): void {
    const { promptId } = event;
    const { live, view } = this.store.get();
    const text = live[promptId]?.text ?? "";
    // Only a project that is on has prompts: someone typed `/trama:on` in a terminal.
    if (view && !view.enabled) this.store.update({ view: { ...view, enabled: true } });
    switch (event.event) {
      case "graph.changed":
        void this.#read(promptId).catch(reportError);
        break;
      case "run.text":
        this.#setLive(promptId, { text: text + event.delta, activity: null });
        break;
      case "run.activity":
        // What Claude writes after using a tool is a new paragraph.
        this.#setLive(promptId, {
          text: text && !text.endsWith("\n\n") ? `${text}\n\n` : text,
          activity: event.label,
        });
        break;
      case "run.state":
        // `graph.changed` follows with everything else.
        if (event.status === "awaiting_approval") this.#readAndAnnounce(promptId, "approval");
        else if (ENDS.has(event.status)) this.#readAndAnnounce(promptId, "end");
        break;
      default:
        event satisfies never;
    }
  }

  #setLive(promptId: string, live: Live): void {
    this.store.update({ live: { ...this.store.get().live, [promptId]: live } });
  }

  /**
   * Reads one prompt. Changes that arrive meanwhile cause one more reading, not one each, and
   * everyone who asked waits for the last one.
   */
  #read(promptId: string): Promise<void> {
    const current = this.#reading.get(promptId);
    if (current) {
      current.again = true;
      return current.done;
    }
    const reading: Reading = { again: false, done: Promise.resolve() };
    this.#reading.set(promptId, reading);
    reading.done = this.#readUntilSettled(promptId, reading);
    return reading.done;
  }

  async #readUntilSettled(promptId: string, reading: Reading): Promise<void> {
    try {
      do {
        reading.again = false;
        const before = this.store.get().graphs[promptId]?.permissions ?? [];
        const graph = await this.#connected.request("graph.get", { promptId });
        this.#keep(graph);
        const known = new Set(before.map(({ id }) => id));
        if (graph.prompts[0]?.permissions.some(({ id }) => !known.has(id))) {
          this.#announce(promptId, "permission");
        }
      } while (reading.again);
    } finally {
      // At once, so that a change that arrives now starts a new reading.
      if (this.#reading.get(promptId) === reading) this.#reading.delete(promptId);
    }
  }

  #readAndAnnounce(promptId: string, news: News): void {
    this.#read(promptId)
      .then(() => this.#announce(promptId, news))
      .catch(reportError);
  }

  #announce(promptId: string, news: News): void {
    const prompt = this.store.get().graphs[promptId];
    if (prompt) this.#onNews(this, prompt, news);
  }

  #keep({ prompts: read, externalSteps }: Graph): void {
    const { graphs, externals, prompts, nextCursor, live } = this.store.get();
    // The final answer replaces what was streamed.
    const over = new Set(read.filter(({ finishedAt }) => finishedAt !== null).map(({ id }) => id));
    // Older prompts than the ones listed so far wait for `loadMore`, or the list would have gaps.
    const oldest = nextCursor === null ? "" : (prompts.at(-1)?.id ?? "");
    const listed = merge(
      prompts,
      read.filter(({ id }) => id >= oldest),
    );
    if (read.some((prompt) => whatChanged(prompt) !== whatChanged(graphs[prompt.id]))) {
      this.markFilesStale();
    }
    this.store.update({
      // The first prompt of a project may come from a terminal, and nobody selects it.
      selectedId: this.store.get().selectedId ?? listed[0]?.id ?? null,
      graphs: { ...graphs, ...Object.fromEntries(read.map((prompt) => [prompt.id, prompt])) },
      externals: {
        ...externals,
        ...Object.fromEntries(externalSteps.map((step) => [step.id, step])),
      },
      prompts: listed,
      live: Object.fromEntries(Object.entries(live).filter(([id]) => !over.has(id))),
    });
  }
}

/** Differs when the prompt wrote to a file, or something of it was undone. */
function whatChanged(prompt: PromptGraph | undefined): string {
  return (prompt?.changes ?? []).map(({ id, undone }) => `${id}${undone}`).join();
}

/** Adds or replaces prompts, newest first. */
function merge(
  prompts: readonly PromptSummary[],
  changed: readonly PromptSummary[],
): PromptSummary[] {
  const byId = new Map([...prompts, ...changed].map((prompt) => [prompt.id, prompt]));
  return newestFirst([...byId.values()]);
}

export function folderName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).at(-1) ?? root;
}

/** The WSL distribution that has the folder, when the app is on Windows. */
export function distroOf(root: string): string | null {
  return /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(root)?.[1] ?? null;
}

export function problemOf(error: unknown): Problem {
  if (error instanceof ProtocolError || error instanceof BackendError) {
    return { code: error.code, message: error.message };
  }
  return { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

/** For work in the background. If the engine ended, `problem` already says so. */
export function reportError(error: unknown): void {
  console.error(error);
}
