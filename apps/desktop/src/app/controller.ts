import { fixMessage } from "@trama/core/fix";
import type {
  Chosen,
  Effort,
  PromptGraph,
  PromptImage,
  PromptSummary,
  UndoPlan,
  UsageTotal,
} from "@trama/core/protocol";
import { createContext, use, useMemo } from "react";
import { foldersOf } from "../features/code/tree.ts";
import { firstChangedLine } from "../features/detail/diff.ts";
import { approvalOf, notesOf, stepsToReview, toggleStep } from "../features/plan/review.ts";
import { hasAuto, levelOn } from "../features/prompt/models.ts";
import { type Backend, BackendError } from "../lib/backend.ts";
import { NO_CHECKS, type ProjectChecks } from "../lib/checks.ts";
import { type LineComment, messageOf } from "../lib/comments.ts";
import type { Editor } from "../lib/editors.ts";
import { type ImageStorage, inMemory } from "../lib/image-storage.ts";
import { readClipboard, toPromptImage } from "../lib/images.ts";
import type { PanelName } from "../lib/panels.ts";
import {
  loadSettings,
  MAX_PROJECTS,
  type Positions,
  type Settings,
  type SettingsStorage,
  saveSettings,
  withLayout,
  withOpen,
} from "../lib/settings.ts";
import { Store, useStore } from "../lib/store.ts";
import type { Theme } from "../lib/theme.ts";
import { Comments, type CommentsState, commentsOf } from "./comments.ts";
import { type Attached, type Box, Images, imagesIn } from "./images.ts";
import { describeNews, type News } from "./news.ts";
import { EMPTY, Project, type ProjectState, problemOf, reportError } from "./project.ts";
import { type Unfinished, Updates } from "./updates.ts";
import { type CodeView, type GraphView, NEW_CODE, NEW_VIEW, OUTSIDE_NODE } from "./view.ts";

export type Tab = "prompt" | "graph" | "code";
export type Viewport = { x: number; y: number; zoom: number };
/** `prompts` are the numbers of the ones that are not finished. */
export type Closing = { root: string; name: string; prompts: readonly number[] };

/** A file of the project, and the line to show, or the change that says which one. */
export type FileToOpen = { file: string } & ({ line: number } | { changeId: string });

/** The question before an undo. */
export type Undoing = {
  /** What the user asked to undo, such as "S2". */
  what: string;
  /** Later work that goes back together with it. */
  also: readonly string[];
  changeIds: string[];
  plan: UndoPlan;
  problem: string | null;
  busy: boolean;
};

export type AppState = {
  tab: Tab;
  /** Whether the graph shows the selected prompt or how all of them are linked. */
  scope: "prompt" | "all";
  /** By prompt. A prompt that the user did not touch is not here. */
  views: Readonly<Record<string, GraphView>>;
  /** The Code tab, by the folder of the project. */
  code: Readonly<Record<string, CodeView>>;
  settings: Settings;
  project: Project | null;
  /** A folder that waits for the user to say whether they trust it. */
  untrusted: string | null;
  /** A project with prompts that closing it would stop. The user is asked first. */
  closing: Closing | null;
  /** Whether a project that is turned on now keeps its history in git. */
  keepHistory: boolean;
  maximized: boolean;
  /** Whether the panel that changes the theme is open. */
  themeOpen: boolean;
  /** Whether the licenses of the software inside the app are on screen. */
  licensesOpen: boolean;
  /** Whether the list of the shortcuts is on screen. */
  shortcutsOpen: boolean;
  /** Whether what the project used is on screen. */
  usageOpen: boolean;
  /** Whether the command that checks the project is on screen. */
  checksOpen: boolean;
  /** The question for an editor: which file waits for the answer, and why the last one failed. */
  choosingEditor: { next: FileToOpen | null; problem: string | null } | null;
  undoing: Undoing | null;
  /** The image that is on screen in its full size. */
  showing: Blob | null;
  /** Grows when the prompt box must take the focus. */
  focus: number;
  /** The last action that failed, until the user acts again. */
  error: string | null;
};

/** A theme is saved when the user stops for this long, and not at each step of a drag. */
const SAVE_THEME_MS = 200;

/** Every action of the user. Components call it and follow `store`. */
export class Controller {
  readonly backend: Backend;
  readonly store: Store<AppState>;
  /** What is on screen now. Apart from `store`, so a drag draws the colours and not the components. */
  readonly theme: Store<{ current: Theme | null }>;
  readonly updates: Updates;
  readonly comments: Comments;
  readonly images: Images;
  readonly #storage: SettingsStorage;
  readonly #projects = new Map<string, Project>();
  /** Engines that are on their way out. Two at once would want the same database. */
  readonly #closing = new Map<string, Promise<unknown>>();
  /** Where each graph was when it was last on screen. */
  readonly #layouts = new Map<string, Positions>();
  readonly #viewports = new Map<string, Viewport>();
  #answerTrust: ((trusted: boolean) => void) | null = null;
  #submitting = false;
  #approving = false;
  #savingTheme: ReturnType<typeof setTimeout> | undefined;

  constructor(backend: Backend, storage: SettingsStorage, images: ImageStorage = inMemory()) {
    this.backend = backend;
    this.#storage = storage;
    this.store = new Store<AppState>({
      tab: "prompt",
      scope: "prompt",
      views: {},
      code: {},
      settings: loadSettings(storage),
      project: null,
      untrusted: null,
      closing: null,
      keepHistory: true,
      maximized: false,
      themeOpen: false,
      licensesOpen: false,
      shortcutsOpen: false,
      usageOpen: false,
      checksOpen: false,
      choosingEditor: null,
      undoing: null,
      showing: null,
      focus: 0,
      error: null,
    });
    this.theme = new Store({ current: this.store.get().settings.theme });
    this.comments = new Comments({
      project: () => this.store.get().project,
      read: () => this.store.get().settings.comments,
      save: (comments) => this.#save({ comments }),
    });
    this.images = new Images(images);
    backend.followMaximized((maximized) => {
      if (maximized !== this.store.get().maximized) this.store.update({ maximized });
    });
    const [last] = this.store.get().settings.open;
    this.images.restore("");
    if (last) void this.openProject(last.root);
    this.updates = new Updates(backend, {
      isWanted: () => this.store.get().settings.findUpdates,
      unfinished: () => this.#unfinished(),
      onFailure: () => void this.store.get().project?.restart(),
    });
  }

  readonly setTab = (tab: Tab): void => this.store.update({ tab });

  readonly toggleHistory = (): void => {
    this.#save({ historyOpen: !this.store.get().settings.historyOpen });
  };

  /** Null brings back the first one. */
  readonly setPanelWidth = (name: PanelName, width: number | null): void => {
    const { panels } = this.store.get().settings;
    this.#save({ panels: { ...panels, [name]: width ?? undefined } });
  };

  readonly setModel = (model: string | null): void => this.#save({ model });
  readonly setEffort = (effort: Effort | null): void => this.#save({ effort });
  readonly setAuto = (auto: boolean): void => this.#save({ auto });
  readonly setDirect = (direct: boolean): void => this.#save({ direct });
  readonly setFindUpdates = (findUpdates: boolean): void => this.#save({ findUpdates });

  /** Until the next version of the app. */
  readonly hidePluginNote = (): void =>
    this.#save({ pluginNoteHidden: this.updates.store.get().installed });

  readonly showTheme = (themeOpen: boolean): void => this.store.update({ themeOpen });

  readonly showLicenses = (licensesOpen: boolean): void => this.store.update({ licensesOpen });

  readonly showShortcuts = (shortcutsOpen: boolean): void => this.store.update({ shortcutsOpen });

  readonly showUsage = (usageOpen: boolean): void => this.store.update({ usageOpen });

  readonly showChecks = (checksOpen: boolean): void => this.store.update({ checksOpen });

  /** The command that checks the open project from now on. */
  readonly setChecks = (checks: ProjectChecks): Promise<void> =>
    this.#attempt(async () => {
      const { project, settings } = this.store.get();
      if (!project) return;
      this.#save({ checks: { ...settings.checks, [project.root]: checks } });
      await project.setChecks(checks);
    });

  readonly runChecks = (promptId: string): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.runChecks(promptId));

  readonly stopChecks = (): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.stopChecks());

  /** Puts what failed in the reply box, after what is already there. The user sends it. */
  readonly askToFix = ({ id, checks }: PromptGraph): void => {
    if (!checks) return;
    const message = fixMessage(checks);
    const { reply } = this.viewOf(id);
    if (reply.includes(message)) return;
    this.changeView(id, { reply: [reply.trim(), message].filter(Boolean).join("\n\n") });
  };

  /** What the open project used from `since` on. */
  readonly readUsage = async (since: number): Promise<UsageTotal> => {
    const { project } = this.store.get();
    if (!project) throw new BackendError("not_running", "No project is open.");
    return project.usageSince(since);
  };

  /** Null is the look without a theme. */
  readonly setTheme = (theme: Theme | null): void => {
    this.theme.update({ current: theme });
    clearTimeout(this.#savingTheme);
    this.#savingTheme = setTimeout(() => this.#save({ theme }), SAVE_THEME_MS);
  };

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
    this.store.update({ tab: "graph", scope: "prompt" });
  };

  readonly showAll = (): Promise<void> =>
    this.#attempt(async () => {
      this.store.update({ tab: "graph", scope: "all" });
      await this.store.get().project?.readAll();
    });

  /** Selects the prompt before (-1) or after (+1) the current one. */
  readonly step = (offset: -1 | 1): void => {
    const { project, tab } = this.store.get();
    const target = neighbour(project?.store.get() ?? null, offset);
    if (!target) return;
    // The Code tab marks what the selected prompt changed, so it has something to show too.
    if (tab === "code") project?.select(target);
    else this.showPrompt(target);
  };

  readonly codeView = (): CodeView =>
    this.store.get().code[this.store.get().project?.root ?? ""] ?? NEW_CODE;

  readonly changeCode = (change: Partial<CodeView>): void => {
    const { project, code } = this.store.get();
    if (!project) return;
    this.store.update({ code: { ...code, [project.root]: { ...this.codeView(), ...change } } });
  };

  /** Opens the search for a file, from any tab. What was in its box is still there, selected. */
  readonly findFile = (): void => {
    this.setTab("code");
    this.changeCode({ query: this.codeView().query ?? "", focus: "search" });
  };

  /** Shows the file that the user found, and gives the keyboard to its code. */
  readonly readFound = (file: string): void => {
    this.readFile(file);
    this.changeCode({ focus: "code" });
  };

  /** Shows a file in the Code tab, with its folders open. */
  readonly readFile = (file: string, line: number | null = null): void => {
    const { opened, closed } = this.codeView();
    const folders = foldersOf(file);
    this.changeCode({
      file,
      line,
      focus: null,
      query: null,
      opened: [...new Set([...opened, ...folders])],
      closed: closed.filter((folder) => !folders.includes(folder)),
    });
    this.store.update({ tab: "code" });
  };

  /** Shows a file in the Code tab where a change begins. */
  readonly readChanged = (file: string, changeId: string): Promise<void> =>
    this.#attempt(async () => this.readFile(file, await this.#lineOf({ file, changeId })));

  /** Shows in the graph what a node changed in a file. */
  readonly showDiff = (promptId: string, node: string, file: string): void => {
    this.showPrompt(promptId);
    this.changeView(promptId, { open: node, file });
  };

  /** The box of the Prompt tab. */
  readonly promptBox = (): Box => ({ project: this.store.get().project?.root ?? "" });

  readonly addImages = (box: Box, files: readonly Blob[]): Promise<void> =>
    this.#attempt(() => this.images.add(box, files));

  /** For a paste that did not say what it brings. */
  readonly pasteImage = (box: Box): Promise<void> =>
    this.#attempt(async () => this.images.add(box, [await readClipboard()]));

  readonly showImage = (showing: Blob | null): void => this.store.update({ showing });

  /** Puts an earlier prompt back in the box, with its images. */
  readonly bringBack = ({ id, text, images }: PromptSummary): Promise<void> =>
    this.#attempt(async () => {
      const { project } = this.store.get();
      this.setDraft(text);
      if (!project) return;
      const box = { project: project.root };
      await this.images.replace(box, []);
      const indexes = Array.from({ length: images }, (_, index) => index);
      const read = Promise.all(indexes.map((index) => project.readImage(id, index)));
      await this.images.replace(box, await read);
    });

  readonly editAgain = (prompt: PromptGraph): Promise<void> => {
    this.newPrompt();
    return this.bringBack(prompt);
  };

  readonly pickProject = (): Promise<void> =>
    this.#attempt(async () => {
      const root = await this.backend.pickFolder();
      if (root !== null) await this.openProject(root);
    });

  readonly openProject = async (root: string): Promise<void> => {
    if (!this.store.get().settings.projects.includes(root) && !(await this.#askTrust(root))) return;
    const project = this.#projects.get(root) ?? new Project(this.backend, root, this.#announce);
    this.#projects.set(root, project);
    // A new engine gets them when it connects.
    project.setChecks(this.store.get().settings.checks[root] ?? NO_CHECKS).catch(reportError);

    const { settings } = this.store.get();
    const { "": loose, ...drafts } = settings.drafts;
    const open = withOpen(settings.open, root);
    this.#save({
      open,
      // An open one stays, however old, or its letter would ask about trust again.
      projects: [root, ...settings.projects.filter((other) => other !== root)].filter(
        (other, index) => index < MAX_PROJECTS || open.some((letter) => letter.root === other),
      ),
      // Text written before there was a project goes to the first one that is opened, with its
      // images. It does not mix with what is there.
      ...(loose && !drafts[root] ? { drafts: { ...drafts, [root]: loose } } : {}),
    });
    this.store.update({ project, scope: "prompt", error: null });
    this.images.restore(root);
    if (!drafts[root]) void this.images.move({ project: "" }, { project: root });
    // An engine keeps running while another project is on screen.
    if (project.store.get().connection === "ready") return;
    await this.#closing.get(root);
    // The user may have closed it again meanwhile.
    if (this.#projects.get(root) === project) await project.connect();
  };

  /** Takes a project out of the title bar and ends its engine. Its files and history stay. */
  readonly closeProject = (root = this.store.get().project?.root): void => {
    if (root === undefined) return;
    const project = this.#projects.get(root);
    const prompts = project ? unfinishedOf(project.store.get()) : [];
    if (project && prompts.length > 0) {
      this.store.update({ closing: { root, name: project.name, prompts } });
    } else this.#close(root);
  };

  readonly answerClosing = (close: boolean): void => {
    const { closing } = this.store.get();
    this.store.update({ closing: null });
    if (close && closing) this.#close(closing.root);
  };

  #close(root: string): void {
    const { settings, project: current } = this.store.get();
    const open = settings.open.filter((other) => other.root !== root);
    this.#save({ open });
    const project = this.#projects.get(root);
    if (project) {
      this.#projects.delete(root);
      const closing = Promise.all([this.#closing.get(root), project.close()]).finally(() => {
        if (this.#closing.get(root) === closing) this.#closing.delete(root);
      });
      this.#closing.set(root, closing);
    }
    if (current?.root !== root) return;
    this.store.update({ project: null, scope: "prompt", error: null });
    if (open[0]) void this.openProject(open[0].root);
  }

  #unfinished(): Unfinished[] {
    return [...this.#projects.values()]
      .map((project) => ({ name: project.name, prompts: unfinishedOf(project.store.get()) }))
      .filter(({ prompts }) => prompts.length > 0);
  }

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
      if (this.store.get().scope === "all") await project?.readAll();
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
        const { project, keepHistory } = this.store.get();
        if (!project || !(await this.#canRun(project))) return;
        const box = { project: project.root };
        await project.submit(text, {
          ...this.#setup(project),
          images: await this.#toSend(box),
          history: keepHistory,
        });
        this.#saveDraft(project.root, "");
        await this.images.replace(box, []);
        this.store.update({ tab: "graph", scope: "prompt" });
      } finally {
        this.#submitting = false;
      }
    });

  async #toSend(box: Box): Promise<PromptImage[]> {
    const images = await this.images.settled(box);
    return Promise.all(images.map(({ image }) => toPromptImage(image)));
  }

  /** The chosen model, at a level that it has. */
  #setup(project: Project): Omit<Chosen, "effort"> & { effort: Effort | null } {
    const { model, effort, auto, direct } = this.store.get().settings;
    const { models } = project.store.get();
    return {
      model,
      effort: levelOn(models, model, effort),
      auto: (auto || direct) && hasAuto(models, model),
      direct: direct && hasAuto(models, model),
    };
  }

  readonly cancel = (): Promise<void> =>
    this.#attempt(async () => {
      const project = this.store.get().project;
      const running = project && cancellable(project.store.get());
      if (running) await project.cancel(running);
    });

  readonly viewOf = (promptId: string): GraphView => this.store.get().views[promptId] ?? NEW_VIEW;

  readonly changeView = (promptId: string, change: Partial<GraphView>): void => {
    const { views } = this.store.get();
    this.store.update({
      views: { ...views, [promptId]: { ...this.viewOf(promptId), ...change } },
    });
  };

  readonly openNode = (promptId: string, node: string | null): void => {
    if (this.viewOf(promptId).open === node) return;
    this.changeView(promptId, { open: node, file: null });
  };

  /** Includes a step in the approval or leaves it out, with the steps that go with it. */
  readonly toggleStep = (promptId: string, stepId: string): void => {
    const prompt = this.#graph(promptId);
    if (!prompt) return;
    const { skipped } = this.viewOf(promptId);
    this.changeView(promptId, { skipped: toggleStep(stepsToReview(prompt), skipped, stepId) });
  };

  readonly toggleCriterion = (promptId: string, criterionId: string): void => {
    const { dropped } = this.viewOf(promptId);
    this.changeView(promptId, {
      dropped: dropped.includes(criterionId)
        ? dropped.filter((id) => id !== criterionId)
        : [...dropped, criterionId],
    });
  };

  readonly setNote = (promptId: string, stepId: string, text: string): void =>
    this.changeView(promptId, {
      notes: { ...this.viewOf(promptId).notes, [stepId]: text },
      leavingNotes: false,
    });

  /**
   * Approves what is checked in the prompt on screen. Does nothing when no plan waits there. With
   * notes that Claude did not read, it asks what to do with them first.
   */
  readonly approve = (): Promise<void> => this.#approve(false);
  readonly approveWithoutNotes = (): Promise<void> => this.#approve(true);

  readonly #approve = (withoutNotes: boolean): Promise<void> =>
    this.#attempt(async () => {
      const { tab, scope, project } = this.store.get();
      const prompt = this.#graph(project?.store.get().selectedId ?? "");
      if (tab !== "graph" || scope !== "prompt" || !project || !prompt) return;
      const view = this.viewOf(prompt.id);
      const { stepIds, droppedCriteria, possible } = approvalOf(prompt, view);
      const plan = prompt.plans.at(-1);
      // Someone who is asking for changes does not want to approve, whatever has the focus.
      if (!plan || !possible || view.feedback !== null || this.#approving) return;
      if (!withoutNotes && notesOf(prompt, view).length > 0) {
        this.changeView(prompt.id, { leavingNotes: true });
        return;
      }
      this.#approving = true;
      try {
        await project.decide(plan.id, { kind: "approve", stepIds, droppedCriteria });
      } finally {
        this.#approving = false;
      }
    });

  readonly requestChanges = (prompt: PromptGraph): Promise<void> =>
    this.#attempt(async () => {
      const view = this.viewOf(prompt.id);
      const feedback = view.feedback?.trim() ?? "";
      const notes = notesOf(prompt, view).map(({ step, text }) => ({ stepId: step.id, text }));
      const plan = prompt.plans.at(-1);
      if ((!feedback && notes.length === 0) || !plan) return;
      await this.store.get().project?.decide(plan.id, { kind: "request_changes", feedback, notes });
      this.changeView(prompt.id, NEW_VIEW);
    });

  readonly reject = (prompt: PromptGraph): Promise<void> =>
    this.#attempt(async () => {
      const plan = prompt.plans.at(-1);
      if (plan) await this.store.get().project?.decide(plan.id, { kind: "reject" });
    });

  /** `always` has the rules that Claude Code saves, so that it does not ask again. */
  readonly answerPermission = (
    requestId: string,
    allow: boolean,
    always: string[] = [],
  ): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.answerPermission(requestId, allow, always));

  readonly review = (changeIds: string[], reviewed: boolean): Promise<void> =>
    this.#attempt(async () => this.store.get().project?.review(changeIds, reviewed));

  /** Shows what an undo would do. Nothing is written before `undo`. */
  readonly askToUndo = (what: string, changeIds: string[]): Promise<void> =>
    this.#attempt(async () => {
      this.store.update({ undoing: await this.#previewUndo({ what, also: [], changeIds }) });
    });

  /** Adds the work that changed the same files later, because it is in the way. */
  readonly undoLaterToo = (): Promise<void> =>
    this.#whileUndoing(({ what, also, changeIds, plan }) =>
      this.#previewUndo({
        what,
        also: [...also, ...plan.later.map(nameOfLater)],
        changeIds: [...changeIds, ...plan.later.flatMap((later) => later.changeIds)],
      }),
    );

  /** The user says that a prompt of a terminal is over. */
  readonly closeRunning = (): Promise<void> =>
    this.#whileUndoing(async (undoing) => {
      const { running } = undoing.plan;
      if (running) await this.store.get().project?.cancel(running.id);
      return this.#previewUndo(undoing);
    });

  readonly undo = (): Promise<void> =>
    this.#whileUndoing(async (undoing) => {
      try {
        await this.store.get().project?.undo(undoing.plan.changeIds);
        return null;
      } catch (error) {
        // Something changed since the user read the list, so they get to read it again.
        return this.#previewUndo(undoing, problemOf(error).message);
      }
    });

  readonly dismissUndo = (): void => this.store.update({ undoing: null });

  /** Opens a file in the editor of the user, and asks for one when there is none that works. */
  readonly openInEditor = (next: FileToOpen): Promise<void> =>
    this.#attempt(async () => {
      const { project, settings } = this.store.get();
      const { editor } = settings;
      if (!project) return;
      if (!editor) {
        this.askForEditor(next);
        return;
      }
      const line = await this.#lineOf(next);
      try {
        await this.backend.openFile(project.root, next.file, line, editor);
      } catch (error) {
        if (problemOf(error).code !== "editor_missing") throw error;
        const problem = `Trama did not find ${editor.name}. Choose the editor again.`;
        this.store.update({ choosingEditor: { next, problem } });
      }
    });

  readonly askForEditor = (next: FileToOpen | null = null): void =>
    this.store.update({ choosingEditor: { next, problem: null } });

  /** Null when the user closes the question, and then everything stays as it is. */
  readonly chooseEditor = async (editor: Editor | null): Promise<void> => {
    const next = this.store.get().choosingEditor?.next;
    this.store.update({ choosingEditor: null });
    if (!editor) return;
    this.#save({ editor });
    if (next) await this.openInEditor(next);
  };

  /** Says which step explains changes that were outside the plan, and shows them there. */
  readonly assign = (promptId: string, changeIds: string[], stepId: string): Promise<void> =>
    this.#attempt(async () => {
      await this.store.get().project?.assign(changeIds, stepId);
      this.openNode(promptId, stepId);
    });

  /** Goes on with the conversation: the text of the reply box, and the comments on the code. */
  readonly reply = (prompt: PromptGraph): Promise<void> =>
    this.#attempt(async () => {
      const { project, keepHistory } = this.store.get();
      if (!project || this.#submitting) return;
      this.#submitting = true;
      try {
        const placed = await this.comments.toSend(project, prompt);
        if (!placed) return;
        const text = messageOf(this.viewOf(prompt.id).reply, placed, prompt.number);
        if (!text) return;
        if (!(await this.#canRun(project))) {
          throw new Error("Claude Code is not ready. The Prompt tab says what is missing.");
        }
        const box = { reply: prompt.id };
        await project.submit(text, {
          ...this.#setup(project),
          images: await this.#toSend(box),
          history: keepHistory,
          resume: prompt.sessionId,
        });
        this.changeView(prompt.id, { reply: "" });
        await this.images.replace(box, []);
        this.comments.remove(placed.map(({ comment }) => comment.id));
        this.store.update({ tab: "graph", scope: "prompt" });
      } finally {
        this.#submitting = false;
      }
    });

  /** Moves the comments to the Prompt tab, when there is no conversation to go on with. */
  readonly commentInNewPrompt = (prompt: PromptGraph | null): Promise<void> =>
    this.#attempt(async () => {
      const { project } = this.store.get();
      if (!project || this.#submitting) return;
      this.#submitting = true;
      try {
        const placed = await this.comments.toSend(project, prompt);
        if (!placed) return;
        const draft = this.store.get().settings.drafts[project.root] ?? "";
        this.#saveDraft(project.root, messageOf(draft, placed, prompt?.number ?? null));
        this.comments.remove(placed.map(({ comment }) => comment.id));
        this.newPrompt();
      } finally {
        this.#submitting = false;
      }
    });

  /** Whether the lines of the comments are still in the files. */
  readonly checkComments = async (comments: readonly LineComment[]): Promise<void> => {
    const { project } = this.store.get();
    // Without an engine there is nothing to ask. The project already says that it is offline.
    if (project?.store.get().connection !== "ready") return;
    await this.comments.place(project, comments).catch(reportError);
  };

  /** Goes to the lines of a comment, in the place where the user wrote it. */
  readonly showComment = (comment: LineComment): void => {
    const { id, promptId, changeId, file } = comment;
    const change = this.#graph(promptId ?? "")?.changes.find((other) => other.id === changeId);
    if (promptId && change) this.showDiff(promptId, change.stepId ?? OUTSIDE_NODE, file);
    else this.readFile(file, (this.comments.store.get().places[id] ?? comment).first);
    this.comments.showList(false);
    this.comments.want(id);
  };

  readonly layoutOf = (graph: string): Positions =>
    this.#layouts.get(graph) ?? this.store.get().settings.layouts[graph] ?? {};

  /** `saved` also keeps it after the app closes. */
  readonly keepLayout = (graph: string, positions: Positions, saved: boolean): void => {
    this.#layouts.set(graph, positions);
    if (!saved) return;
    this.#save({ layouts: withLayout(this.store.get().settings.layouts, graph, positions) });
  };

  readonly forgetLayout = (graph: string): void => {
    this.#layouts.delete(graph);
    this.#save({ layouts: withLayout(this.store.get().settings.layouts, graph, null) });
  };

  readonly viewportOf = (graph: string): Viewport | undefined => this.#viewports.get(graph);

  readonly keepViewport = (graph: string, viewport: Viewport): void => {
    this.#viewports.set(graph, viewport);
  };

  readonly #announce = (project: Project, prompt: PromptGraph, news: News): void => {
    const message = describeNews(prompt, news);
    if (!message) return;
    // The projects opened before go on working, so the number alone may not say which one it is.
    const where = this.#projects.size > 1 ? ` · ${project.name}` : "";
    this.backend.notify(message.title + where, message.body);
  };

  async #previewUndo(
    { what, also, changeIds }: Pick<Undoing, "what" | "also" | "changeIds">,
    problem: string | null = null,
  ): Promise<Undoing | null> {
    const plan = await this.store.get().project?.previewUndo(changeIds);
    return plan ? { what, also, changeIds, plan, problem, busy: false } : null;
  }

  /** Shows what the action returns: another question, or none. */
  async #whileUndoing(action: (undoing: Undoing) => Promise<Undoing | null>): Promise<void> {
    const { undoing } = this.store.get();
    if (!undoing || undoing.busy) return;
    const asked = { ...undoing, busy: true };
    this.store.update({ undoing: asked });
    const next = await action(undoing).catch((error: unknown) => ({
      ...undoing,
      problem: problemOf(error).message,
      busy: false,
    }));
    if (this.store.get().undoing === asked) this.store.update({ undoing: next });
    // The user closed the question meanwhile, but still has to know what went wrong.
    else if (next?.problem) this.store.update({ error: next.problem });
  }

  async #lineOf(target: FileToOpen): Promise<number> {
    if ("line" in target) return target.line;
    const content = await this.store.get().project?.readChange(target.changeId);
    return content?.patch ? firstChangedLine(content.patch) : 1;
  }

  #graph(promptId: string): PromptGraph | undefined {
    return this.store.get().project?.store.get().graphs[promptId];
  }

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

/** "S2 of P7", or what there is to say about a change that no step accounts for. */
export function nameOfLater({ promptNumber, step }: UndoPlan["later"][number]): string {
  const what = step ? `S${step.ordinal}` : "a change outside the plan";
  return promptNumber === null ? what : `${what} of P${promptNumber}`;
}

/** The selected prompt if it can be cancelled, or else the one that is running. */
export function cancellable({ prompts, selectedId }: ProjectState): string | null {
  const active = prompts.filter(({ status, source }) => source === "app" && isActive(status));
  const target =
    active.find(({ id }) => id === selectedId) ?? active.find(({ status }) => status !== "queued");
  return target?.id ?? null;
}

/** The numbers of the prompts that end with the engine. */
function unfinishedOf({ connection, prompts }: ProjectState): number[] {
  // The engine already ended, and its prompts with it.
  if (connection === "offline") return [];
  return prompts
    .filter(({ source, status }) => source === "app" && isActive(status))
    .map(({ number }) => number)
    .toSorted((a, b) => a - b);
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

export function useApp(): AppState;
export function useApp<S>(select: (state: AppState) => S): S;
export function useApp<S>(select?: (state: AppState) => S): AppState | S {
  const { store } = useController();
  return useStore<AppState, AppState | S>(store, select ?? identity);
}

function identity<T>(value: T): T {
  return value;
}

const NO_PROJECT = new Store<ProjectState>({ ...EMPTY, connection: "ready" });

/** The state of the open project, or an empty one. */
export function useProject(): ProjectState;
export function useProject<S>(select: (state: ProjectState) => S): S;
export function useProject<S>(select?: (state: ProjectState) => S): ProjectState | S {
  const store = useApp(({ project }) => project?.store) ?? NO_PROJECT;
  return useStore<ProjectState, ProjectState | S>(store, select ?? identity);
}

/** How the open project is checked. */
export function useChecks(): ProjectChecks {
  return useApp(({ settings, project }) => settings.checks[project?.root ?? ""] ?? NO_CHECKS);
}

/** What the Code tab shows of the project on screen. */
export function useCode(): CodeView {
  return useApp(({ code, project }) => code[project?.root ?? ""] ?? NEW_CODE);
}

export function useView(promptId: string): GraphView {
  return useApp(({ views }) => views[promptId] ?? NEW_VIEW);
}

const NO_COMMENTS: readonly LineComment[] = [];

/** Every comment of the open project, also the empty box that the user just opened. */
export function useAllComments(): readonly LineComment[] {
  return useApp(({ settings, project }) => settings.comments[project?.root ?? ""] ?? NO_COMMENTS);
}

/** The comments that go to Claude with the next message in the conversation of a prompt. */
export function useComments(promptId: string | null): readonly LineComment[] {
  const all = useAllComments();
  return useMemo(() => commentsOf(all, promptId), [all, promptId]);
}

/** The images that wait in a box. */
export function useImages(box: Box): readonly Attached[] {
  return useStore(useController().images.store, (state) => imagesIn(state, box));
}

export function useCommentsState<S>(select: (state: CommentsState) => S): S {
  return useStore(useController().comments.store, select);
}
