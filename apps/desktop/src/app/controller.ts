import type { PromptGraph } from "@trama/core/protocol";
import { createContext, use } from "react";
import type { Backend } from "../lib/backend.ts";
import {
  loadSettings,
  MAX_PROJECTS,
  type Settings,
  type SettingsStorage,
  saveSettings,
} from "../lib/settings.ts";
import { Store, useStore } from "../lib/store.ts";
import { EMPTY, Project, type ProjectState, problemOf } from "./project.ts";

export type Tab = "prompt" | "graph";

export type AppState = {
  tab: Tab;
  settings: Settings;
  project: Project | null;
  /** A folder that waits for the user to say whether they trust it. */
  untrusted: string | null;
  /** Whether a project that is turned on now keeps its history in git. */
  keepHistory: boolean;
  /** Grows when the prompt box must take the focus. */
  focus: number;
  /** The last action that failed, until the user acts again. */
  error: string | null;
};

/** Every action of the user. Components call it and follow `store`. */
export class Controller {
  readonly backend: Backend;
  readonly store: Store<AppState>;
  readonly #storage: SettingsStorage;
  readonly #projects = new Map<string, Project>();
  #answerTrust: ((trusted: boolean) => void) | null = null;
  #submitting = false;

  constructor(backend: Backend, storage: SettingsStorage) {
    this.backend = backend;
    this.#storage = storage;
    this.store = new Store<AppState>({
      tab: "prompt",
      settings: loadSettings(storage),
      project: null,
      untrusted: null,
      keepHistory: true,
      focus: 0,
      error: null,
    });
    const [last] = this.store.get().settings.projects;
    if (last) void this.openProject(last);
  }

  readonly setTab = (tab: Tab): void => this.store.update({ tab });

  readonly toggleHistory = (): void => {
    this.#save({ historyOpen: !this.store.get().settings.historyOpen });
  };

  readonly setModel = (model: string | null): void => this.#save({ model });

  readonly setKeepHistory = (keepHistory: boolean): void => this.store.update({ keepHistory });

  readonly dismissError = (): void => this.store.update({ error: null });

  readonly draft = (): string => {
    const { settings, project } = this.store.get();
    return settings.drafts[project?.root ?? ""] ?? "";
  };

  readonly setDraft = (text: string): void => {
    this.#saveDraft(this.store.get().project?.root ?? "", text);
  };

  readonly newPrompt = (): void => {
    this.store.update({ tab: "prompt", focus: this.store.get().focus + 1 });
  };

  readonly showPrompt = (promptId: string): void => {
    this.store.get().project?.select(promptId);
    this.store.update({ tab: "graph" });
  };

  /** Selects the prompt before (-1) or after (+1) the current one. */
  readonly step = (offset: -1 | 1): void => {
    const target = neighbour(this.store.get().project?.store.get() ?? null, offset);
    if (target) this.showPrompt(target);
  };

  /** Puts the text of an earlier prompt back in the box. */
  readonly editAgain = ({ text }: PromptGraph): void => {
    this.setDraft(text);
    this.newPrompt();
  };

  readonly pickProject = (): Promise<void> =>
    this.#attempt(async () => {
      const root = await this.backend.pickFolder();
      if (root !== null) await this.openProject(root);
    });

  readonly openProject = async (root: string): Promise<void> => {
    if (!this.store.get().settings.projects.includes(root) && !(await this.#askTrust(root))) return;
    const project = this.#projects.get(root) ?? new Project(this.backend, root);
    this.#projects.set(root, project);

    const { settings } = this.store.get();
    const { "": loose, ...drafts } = settings.drafts;
    this.#save({
      projects: [root, ...settings.projects.filter((other) => other !== root)].slice(
        0,
        MAX_PROJECTS,
      ),
      // Text written before there was a project goes to the first one that is opened.
      ...(loose && !drafts[root] ? { drafts: { ...drafts, [root]: loose } } : {}),
    });
    this.store.update({ project, error: null });
    // An engine keeps running while another project is on screen.
    if (project.store.get().connection !== "ready") await project.connect();
  };

  readonly answerTrust = (trusted: boolean): void => {
    this.#answerTrust?.(trusted);
    this.#answerTrust = null;
    this.store.update({ untrusted: null });
  };

  readonly reconnect = (): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.connect());

  readonly refresh = (): Promise<void> =>
    this.#attempt(async () => {
      const project = this.store.get().project;
      if (project?.store.get().connection === "offline") await project.connect();
      else await project?.refresh();
    });

  readonly loadMore = (): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.loadMore());

  readonly submit = (): Promise<void> =>
    this.#attempt(async () => {
      const text = this.draft().trim();
      if (!text || this.#submitting) return;
      this.#submitting = true;
      try {
        if (!this.store.get().project) {
          await this.pickProject();
          // The box now says that Trama is about to create a folder. The user reads it first.
          if (!this.store.get().project?.store.get().view?.enabled) return;
        }
        const { project, settings, keepHistory } = this.store.get();
        if (!project || !(await this.#canRun(project))) return;
        await project.submit(text, { model: settings.model, history: keepHistory });
        this.#saveDraft(project.root, "");
        this.store.update({ tab: "graph" });
      } finally {
        this.#submitting = false;
      }
    });

  readonly cancel = (): Promise<void> =>
    this.#attempt(async () => {
      const project = this.store.get().project;
      const running = project && cancellable(project.store.get());
      if (running) await project.cancel(running);
    });

  /** When this is false, the box already explains what is missing. */
  async #canRun(project: Project): Promise<boolean> {
    const before = project.store.get();
    if (before.connection !== "ready") return false;
    // The user may have fixed it in a terminal since the last check.
    if (before.view?.claude.status !== "ready") await project.refresh();
    return project.store.get().view?.claude.status === "ready";
  }

  #askTrust(root: string): Promise<boolean> {
    this.#answerTrust?.(false);
    this.store.update({ untrusted: root });
    return new Promise((resolve) => {
      this.#answerTrust = resolve;
    });
  }

  async #attempt(action: () => Promise<void>): Promise<void> {
    this.store.update({ error: null });
    try {
      await action();
    } catch (error) {
      this.store.update({ error: problemOf(error).message });
    }
  }

  #saveDraft(root: string, text: string): void {
    const { [root]: _, ...others } = this.store.get().settings.drafts;
    this.#save({ drafts: text ? { ...others, [root]: text } : others });
  }

  #save(change: Partial<Settings>): void {
    const settings = { ...this.store.get().settings, ...change };
    this.store.update({ settings });
    saveSettings(this.#storage, settings);
  }
}

/** The selected prompt if it can be cancelled, or else the one that is running. */
export function cancellable({ prompts, selectedId }: ProjectState): string | null {
  const active = prompts.filter(({ status, source }) => source === "app" && isActive(status));
  const target =
    active.find(({ id }) => id === selectedId) ?? active.find(({ status }) => status !== "queued");
  return target?.id ?? null;
}

export function isActive(status: PromptGraph["status"]): boolean {
  return ["queued", "reading", "awaiting_approval", "running"].includes(status);
}

export function neighbour(state: ProjectState | null, offset: -1 | 1): string | null {
  if (!state) return null;
  const index = state.prompts.findIndex(({ id }) => id === state.selectedId);
  // The list is newest first, so the prompt before this one comes after it.
  return index === -1 ? null : (state.prompts[index - offset]?.id ?? null);
}

/** Steps that wait for the user, in any prompt of the project. */
export function waitingSteps({ graphs }: ProjectState): number {
  return Object.values(graphs)
    .filter(({ status }) => status === "awaiting_approval")
    .reduce((sum, { steps }) => sum + steps.filter((step) => step.status === "proposed").length, 0);
}

const ControllerContext = createContext<Controller | null>(null);
export const ControllerProvider = ControllerContext;

export function useController(): Controller {
  const controller = use(ControllerContext);
  if (!controller) throw new Error("The component is outside the app");
  return controller;
}

export function useApp(): AppState {
  return useStore(useController().store);
}

const NO_PROJECT = new Store<ProjectState>({ ...EMPTY, connection: "ready" });

/** The state of the open project, or an empty one. */
export function useProject(): ProjectState {
  return useStore(useApp().project?.store ?? NO_PROJECT);
}
