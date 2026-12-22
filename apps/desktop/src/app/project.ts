import { ProtocolClient, ProtocolError } from "@trama/core/client";
import type { Event, ProjectView, PromptGraph, PromptSummary } from "@trama/core/protocol";
import { type Backend, BackendError, type EngineOutput } from "../lib/backend.ts";
import { Store } from "../lib/store.ts";

export type Problem = { code: string; message: string };

/** What Claude is doing right now. The engine does not store it. */
export type Live = { text: string; activity: string | null };

export type ProjectState = {
  /** `loading` until the engine answers, `offline` when there is no engine to ask. */
  connection: "loading" | "ready" | "offline";
  /** Why the project is offline. */
  problem: Problem | null;
  view: ProjectView | null;
  /** Newest first. */
  prompts: readonly PromptSummary[];
  nextCursor: string | null;
  /** Prompts read in full so far. */
  graphs: Readonly<Record<string, PromptGraph>>;
  live: Readonly<Record<string, Live>>;
  selectedId: string | null;
};

export const EMPTY: ProjectState = {
  connection: "loading",
  problem: null,
  view: null,
  prompts: [],
  nextCursor: null,
  graphs: {},
  live: {},
  selectedId: null,
};

type Reading = { again: boolean; done: Promise<void> };

/** One open project and the conversation with its engine. */
export class Project {
  readonly root: string;
  readonly store = new Store<ProjectState>(EMPTY);
  readonly #backend: Backend;
  /** Prompts being read, and whether they changed again meanwhile. */
  readonly #reading = new Map<string, Reading>();
  #client: ProtocolClient | null = null;
  #connecting: Promise<void> | null = null;

  constructor(backend: Backend, root: string) {
    this.#backend = backend;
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

  async #connect(): Promise<void> {
    this.store.update({ connection: "loading", problem: null });
    const client = new ProtocolClient(
      (request) => this.#backend.send(this.root, request),
      (event) => this.#receive(event),
    );
    this.#client = client;
    try {
      await this.#backend.startEngine(this.root, (output) => this.#output(client, output));
      await this.refresh();
    } catch (error) {
      this.#goOffline(client, problemOf(error));
    }
  }

  /** Reads everything again, including whether Claude Code is ready. */
  async refresh(): Promise<void> {
    const client = this.#connected;
    const view = await client.request("project.open", {});
    this.store.update({ connection: "ready", problem: null, view });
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

  async submit(text: string, options: { model: string | null; history: boolean }): Promise<void> {
    const client = this.#connected;
    if (!this.store.get().view?.enabled) {
      const view = await client.request("project.enable", { history: options.history });
      this.store.update({ view });
    }
    const { promptId } = await client.request("prompt.submit", {
      text,
      ...(options.model ? { model: options.model } : {}),
    });
    this.store.update({ selectedId: promptId });
    await this.#read(promptId);
  }

  async cancel(promptId: string): Promise<void> {
    await this.#connected.request("prompt.cancel", { promptId });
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
      client.receive(output.line);
      return;
    }
    const reason = output.stderr.trim().split("\n").at(-1) ?? "";
    this.#goOffline(client, { code: "stopped", message: reason });
  }

  #goOffline(client: ProtocolClient, problem: Problem): void {
    client.end(new BackendError(problem.code, problem.message || "The engine stopped."));
    // A newer connection may have taken its place.
    if (this.#client !== client) return;
    this.#client = null;
    this.#reading.clear();
    this.store.update({ connection: "offline", problem, live: {} });
  }

  #receive(event: Event): void {
    const { promptId } = event;
    const { live } = this.store.get();
    const text = live[promptId]?.text ?? "";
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
        // `graph.changed` follows with everything.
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
        const { prompts } = await this.#connected.request("graph.get", { promptId });
        const [prompt] = prompts;
        if (prompt) this.#keep(prompt);
      } while (reading.again);
    } finally {
      // At once, so that a change that arrives now starts a new reading.
      if (this.#reading.get(promptId) === reading) this.#reading.delete(promptId);
    }
  }

  #keep(prompt: PromptGraph): void {
    const { graphs, prompts, live } = this.store.get();
    const { [prompt.id]: streamed, ...others } = live;
    this.store.update({
      graphs: { ...graphs, [prompt.id]: prompt },
      prompts: merge(prompts, [prompt]),
      // The final answer replaces what was streamed.
      ...(streamed && prompt.finishedAt !== null ? { live: others } : {}),
    });
  }
}

/** Adds or replaces prompts, newest first. */
function merge(
  prompts: readonly PromptSummary[],
  changed: readonly PromptSummary[],
): PromptSummary[] {
  const byId = new Map([...prompts, ...changed].map((prompt) => [prompt.id, prompt]));
  return [...byId.values()].sort((a, b) => b.number - a.number);
}

export function folderName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).at(-1) ?? root;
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
