import { authorsOf, type Version } from "@trama/core/authors";
import {
  type Asked,
  type ChangeContent,
  type CheckRun,
  type Chosen,
  Effort,
  type Event,
  type FileReason,
  type FileText,
  type Graph,
  type Model,
  modelName,
  type PermissionView,
  type PlanView,
  type ProjectView,
  type PromptGraph,
  type PromptImage,
  type Request,
  type Revised,
  type Setup,
  type StepView,
  type UndoFile,
  type UndoPlan,
  type Usage,
  type UsageTotal,
} from "@trama/core/protocol";
import { compareWithSentBack } from "@trama/core/revision";
import { isActive } from "../app/controller.ts";
import { groupByFile, isUndone } from "../features/detail/files.ts";
import { applyPatch, CODE, withOwnLine } from "./code.ts";
import { FILES, PAST_PROMPTS } from "./data.ts";
import {
  LOGIN_PLAN,
  largePlan,
  OUTSIDE_FILES,
  type PlannedStep,
  RESET_ANSWER,
  RESET_PROMPT,
  resetPlan,
  revisePlan,
  toChange,
  toSteps,
} from "./plans.ts";

const PAGE = 8;

type Decision = Extract<Request, { op: "plan.decide" }>["decision"];
type Submission = Omit<Extract<Request, { op: "prompt.submit" }>, "id" | "op">;
export const DEMO_COMMAND = "pnpm test";
const FAILED_OUTPUT = `✔ sends a link that expires (41 ms)
✔ refuses a link that was used (12 ms)
✖ limits the requests of an address (28 ms)
  AssertionError: expected 200 to be 429
    at test/reset.test.ts:58:31

3 tests, 2 passed, 1 failed`;
const LOGIN_PROMPT = "Create a login endpoint with JWT and protect the admin routes.";
const PASSED_OUTPUT = "✔ 3 tests passed (102 ms)";
/** What Claude Code runs without a choice, in this demonstration. */
const DEFAULTS = { model: "opus", effort: "medium" };
const NOTHING: Chosen = { model: null, effort: null, auto: false, direct: false };
const NEWEST: Record<string, string> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  fable: "claude-fable-5-2",
  haiku: "claude-haiku-5-5",
};
/** Without `xhigh` in Opus 4.6, and without any level or auto mode in Haiku 4.5, as in Claude Code. */
export const DEMO_MODELS: Model[] = [
  ...Object.entries(NEWEST).map(([value, id]) => ({ value, id, earlier: false })),
  ...[
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-fable-5-1",
    "claude-haiku-4-5",
    "claude-sonnet-5",
    "claude-opus-5",
    "claude-fable-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
  ].map((id) => ({ value: id, id, earlier: true })),
].map(({ value, id, earlier }) => ({
  value,
  name: modelName(id),
  efforts:
    id === "claude-haiku-4-5"
      ? []
      : Effort.options.filter((level) => id !== "claude-opus-4-6" || level !== "xhigh"),
  auto: id !== "claude-haiku-4-5",
  earlier,
}));
const setupOf = ({ model, effort }: Setup): Setup => {
  const id = NEWEST[model ?? DEFAULTS.model] ?? model;
  const levels = DEMO_MODELS.find(({ value }) => value === model)?.efforts;
  return { model: id, effort: levels?.length === 0 ? null : (effort ?? DEFAULTS.effort) };
};

/** What a prompt of so many seconds used. One in three had help from a small model. */
function usageOf({ number, ran, steps }: PromptGraph, seconds: number): Usage {
  const spent = (model: string, times: number) => ({
    name: modelName(model),
    input: Math.round(12 * times),
    cacheRead: Math.round(4_870 * times),
    cacheWrite: Math.round(410 * times),
    output: Math.round(96 * times),
    cost: 0.0061 * times,
  });
  const models = [spent(ran.at(-1)?.model ?? "", seconds)];
  if (number % 3 === 0) models.push(spent("claude-haiku-5-5", seconds / 12));
  return { worked: seconds * 1_000, models, parts: partsOf(models, steps) };
}

/** A third before the first step, and the rest shared by the steps. Helpers work in the steps. */
function partsOf(models: Usage["models"], steps: PromptGraph["steps"]): Usage["parts"] {
  // A constraint never starts, so it has no cost of its own.
  const worked = steps.filter(
    ({ kind, status }) => kind !== "constraint" && ["done", "failed"].includes(status),
  );
  const share = (model: Usage["models"][number], times: number) => {
    const of = (count: number) => count * times;
    const cost = of(model.cost ?? 0);
    return {
      name: model.name,
      input: Math.round(of(model.input)),
      cacheRead: Math.round(of(model.cacheRead)),
      cacheWrite: Math.round(of(model.cacheWrite)),
      output: Math.round(of(model.output)),
      cost,
      costs: {
        input: cost * 0.01,
        cacheRead: cost * 0.21,
        cacheWrite: cost * 0.38,
        output: cost * 0.4,
      },
    };
  };
  const [main, helper] = models;
  if (!main) return [];
  if (worked.length === 0) {
    return [
      { kind: "plan", stepId: null, models: models.map((all) => share(all, 1)), subagents: null },
    ];
  }
  const weight = (worked.length * (worked.length + 1)) / 2;
  return [
    { kind: "plan", stepId: null, models: [share(main, 0.3)], subagents: null },
    ...worked.map(({ id }, index) => {
      const times = (index + 1) / weight;
      const help = helper && share(helper, times);
      return {
        kind: "step" as const,
        stepId: id,
        models: [share(main, 0.6 * times), ...(help ? [help] : [])],
        subagents: help?.cost ?? null,
      };
    }),
    { kind: "rest", stepId: null, models: [share(main, 0.1)], subagents: null },
  ];
}

/** What the last prompt of the project shows. */
export type Scene = "plan" | "running" | "direct" | "permission" | "tool" | "done" | "large";
type Options = {
  emit: (event: Event) => void;
  empty: boolean;
  scene: Scene;
  /** 1 plays at the speed of a person who watches. */
  pace: number;
};

/** A made-up project that answers as the engine does, with runs that play by themselves. */
export class DemoProject {
  claude: ProjectView["claude"]["status"] = "ready";
  readonly #root: string;
  readonly #emit: (event: Event) => void;
  readonly #pace: number;
  #enabled: boolean;
  #command = "";
  #checking: { promptId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  #history = true;
  /** Oldest first. */
  #prompts: PromptGraph[] = [];
  readonly #contents = new Map<string, ChangeContent>();
  /** By prompt. Clearing the timers of a run stops it wherever it is. */
  readonly #images = new Map<string, readonly PromptImage[]>();
  readonly #runs = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  /** Runs that wait for the user, by plan or permission request. */
  readonly #waiting = new Map<string, (answer: Decision | boolean) => void>();
  readonly #plans = new Map<string, readonly PlannedStep[]>();

  constructor(root: string, options: Options) {
    this.#root = root;
    this.#emit = options.emit;
    this.#pace = options.pace;
    this.#enabled = !options.empty;
    if (options.empty) return;
    for (const past of PAST_PROMPTS) this.#addPast(past);
    this.#play(options.scene);
  }

  view(): ProjectView {
    return {
      root: this.#root,
      name: this.#root.split("/").at(-1) ?? this.#root,
      enabled: this.#enabled,
      history: this.#history,
      platform: "linux",
      claude: { status: this.claude, version: this.claude === "missing" ? null : "2.1.356" },
    };
  }

  enable(history: boolean): ProjectView {
    this.#enabled = true;
    this.#history = history;
    return this.view();
  }

  list(cursor?: string) {
    const older = this.#prompts.filter(({ id }) => cursor === undefined || id < cursor).reverse();
    const page = older.slice(0, PAGE);
    return { prompts: page, nextCursor: older.length > PAGE ? (page.at(-1)?.id ?? null) : null };
  }

  graph(promptId: string | null): Graph {
    const prompts = this.#prompts.filter(({ id }) => promptId === null || id === promptId);
    const own = new Set(prompts.flatMap(({ steps }) => steps.map(({ id }) => id)));
    const wanted = new Set(prompts.flatMap(({ steps }) => steps.flatMap((step) => step.dependsOn)));
    const externalSteps = this.#prompts.flatMap(({ id: promptId, number: promptNumber, steps }) =>
      steps
        .filter(({ id }) => wanted.has(id) && !own.has(id))
        .map(({ id, ordinal, title, status }) => ({
          id,
          promptId,
          promptNumber,
          ordinal,
          title,
          status,
          undone: isUndone(this.#changesOf(id)),
        })),
    );
    return structuredClone({ prompts, externalSteps });
  }

  search(query: string) {
    const wanted = query.toLowerCase();
    return { files: this.files().filter((file) => file.toLowerCase().includes(wanted)) };
  }

  /** The files of the project with what its prompts created. */
  files(): string[] {
    const created = this.#prompts.flatMap(({ changes }) =>
      changes.filter(({ undone, skippedReason }) => !undone && skippedReason !== "imported"),
    );
    return [...new Set([...FILES, ...created.map(({ file }) => file)])].sort();
  }

  read(file: string): FileText {
    const changes = this.#prompts.flatMap((prompt) =>
      prompt.changes
        .filter((change) => change.file === file && !change.undone)
        .map((change) => ({ prompt, change, by: change.stepId ?? prompt.id })),
    );
    let text = CODE[file] ?? "";
    const versions = changes.map(({ change, by }): Version => {
      const patch = this.#contents.get(change.id)?.patch ?? null;
      if (patch === null) return { by, before: null, after: null };
      const before = text;
      text = applyPatch(text, patch).after;
      return { by, before, after: text };
    });
    text = withOwnLine(file, text);

    const skippedReason = changes.at(-1)?.change.skippedReason ?? null;
    const settled = !this.#prompts.some(({ status }) => isActive(status));
    const found = skippedReason ? [] : (authorsOf(versions, text, { settled }) ?? []);
    const authors = [...new Set(changes.toReversed().map(({ by }) => by))];
    return {
      text: skippedReason ? null : text,
      skippedReason,
      reasons: authors.flatMap((author): FileReason[] => {
        const last = changes.findLast(({ by }) => by === author);
        if (!last) return [];
        const step = last.prompt.steps.find(({ id }) => id === author);
        const { start, end } = step?.quote ?? {};
        const own = found.filter(({ by }) => by === author);
        return [
          {
            promptId: last.prompt.id,
            promptNumber: last.prompt.number,
            step: step
              ? { ...step, quote: end === undefined ? null : last.prompt.text.slice(start, end) }
              : null,
            lines: skippedReason ? null : own.reduce((sum, b) => sum + b.last - b.first + 1, 0),
            changedAt: last.change.createdAt,
          },
        ];
      }),
      blocks: found.map(({ first, last, by }) => ({
        first,
        last,
        reason: by === null ? null : authors.indexOf(by),
      })),
    };
  }

  submit({ text, images = [], model, effort, auto = false, direct = false, resume }: Submission) {
    const chosen = { model: model ?? null, effort: effort ?? null, auto: auto || direct, direct };
    const prompt = this.#add(text, {
      images: images.length,
      chosen,
      ...(resume ? { sessionId: resume } : {}),
    });
    this.#images.set(prompt.id, images);
    this.#startNext();
    return { promptId: prompt.id };
  }

  image(promptId: string, index: number): PromptImage {
    const image = this.#images.get(promptId)?.[index];
    if (!image) throw new Error("The prompt has no such image.");
    return image;
  }

  cancel(promptId: string) {
    for (const timer of this.#runs.get(promptId) ?? []) clearTimeout(timer);
    this.#change(promptId, { status: "interrupted", finishedAt: Date.now(), permissions: [] });
    this.#finish(promptId);
    return {};
  }

  /** What the engine does when it ends. Prompts of a terminal go on. */
  stop() {
    this.stopChecks();
    for (const { id, source, status } of this.#prompts) {
      if (source === "app" && isActive(status)) this.cancel(id);
    }
  }

  decide(planId: string, decision: Decision) {
    this.#waiting.get(planId)?.(decision);
    return {};
  }

  answerPermission(requestId: string, allow: boolean) {
    const prompt = this.#prompts.find(({ permissions }) =>
      permissions.some(({ id }) => id === requestId),
    );
    if (prompt) {
      const permissions = prompt.permissions.filter(({ id }) => id !== requestId);
      this.#change(prompt.id, { permissions });
    }
    this.#waiting.get(requestId)?.(allow);
    return {};
  }

  content(changeId: string): ChangeContent {
    const content = this.#contents.get(changeId);
    if (!content) throw new Error("There is no such change.");
    if (content.patch === null) return content;
    const changes = this.#prompts.flatMap((prompt) => prompt.changes);
    const file = changes.find(({ id }) => id === changeId)?.file ?? "";
    let text = CODE[file] ?? "";
    for (const change of changes) {
      if (change.file !== file || (change.undone && change.id !== changeId)) continue;
      const patch = this.#contents.get(change.id)?.patch ?? null;
      const sides = patch === null ? { before: text, after: text } : applyPatch(text, patch);
      if (change.id === changeId) return { ...content, ...sides };
      text = sides.after;
    }
    return content;
  }

  review(changeIds: readonly string[], reviewed: boolean) {
    this.#changeChanges(changeIds, { reviewed });
    return {};
  }

  assign(changeId: string, stepId: string) {
    this.#changeChanges([changeId], { stepId, outOfScope: true });
    return {};
  }

  /** By the rules of the engine, except that nobody edits these files outside the demonstration. */
  previewUndo(changeIds: readonly string[]): UndoPlan {
    const all = this.#prompts.flatMap(({ number, steps, changes }) =>
      changes.map((change) => ({
        change,
        number,
        step: steps.find(({ id }) => id === change.stepId) ?? null,
      })),
    );
    const chosen = all.filter(({ change }) => changeIds.includes(change.id));
    const running = this.#prompts.find(({ status }) => isActive(status));
    type File = UndoFile & { later: typeof all };
    const files = groupByFile(chosen.map(({ change }) => change)).map(({ file, changes }): File => {
      const first = all.findIndex(({ change }) => change.id === changes[0]?.id);
      const later = all
        .slice(first)
        .filter(
          ({ change }) => change.file === file && !change.undone && !changeIds.includes(change.id),
        );
      const kept = changes.find(({ skippedReason }) => skippedReason)?.skippedReason ?? null;
      const conflict = kept === null && later.length > 0 ? ("later" as const) : null;
      const action = kept || conflict ? "keep" : GOES_BACK[changes[0]?.operation ?? "modified"];
      return { file, action, kept, conflict, later };
    });
    const later = new Map(
      files.flatMap((file) =>
        file.conflict
          ? file.later.map(({ step, number }) => [step?.id ?? number, { step, number }])
          : [],
      ),
    );
    return {
      running: running ? { id: running.id, number: running.number, source: running.source } : null,
      files: files.map(({ later: _, ...file }) => file),
      changeIds: chosen
        .filter(({ change }) => change.skippedReason === null)
        .map(({ change }) => change.id),
      later: [...later.values()].map(({ step, number }) => ({
        promptNumber: number,
        step: step && { ordinal: step.ordinal, title: step.title },
        changeIds: all
          .filter((other) => other.number === number && other.step === step && !other.change.undone)
          .map(({ change }) => change.id),
      })),
    };
  }

  undo(changeIds: readonly string[]) {
    this.#changeChanges(changeIds, { undone: true });
    return {};
  }

  usage(since: number): UsageTotal {
    const ended = this.#prompts.filter(
      ({ finishedAt, imported }) => finishedAt !== null && finishedAt >= since && !imported,
    );
    const known = ended.flatMap(({ usage }) => usage ?? []);
    const models = new Map<string, Usage["models"][number]>();
    for (const used of known.flatMap(({ models }) => models)) {
      const sum = models.get(used.name);
      models.set(used.name, {
        name: used.name,
        input: used.input + (sum?.input ?? 0),
        cacheRead: used.cacheRead + (sum?.cacheRead ?? 0),
        cacheWrite: used.cacheWrite + (sum?.cacheWrite ?? 0),
        output: used.output + (sum?.output ?? 0),
        cost: (used.cost ?? 0) + (sum?.cost ?? 0),
      });
    }
    return {
      worked: known.reduce((sum, { worked }) => sum + worked, 0),
      models: [...models.values()],
      prompts: known.length,
      missing: ended.length - known.length,
    };
  }

  setChecks(command: string) {
    this.#command = command;
    return {};
  }

  /** They pass the second time, as if somebody had fixed the test. */
  runChecks(promptId: string) {
    if (!this.#command || this.#checking) return {};
    this.#setCheck(promptId, { status: "running" });
    const timer = setTimeout(() => {
      this.#checking = null;
      this.#setCheck(promptId, { status: "passed", exitCode: 0, output: PASSED_OUTPUT });
      this.#startNext();
    }, 3_000 * this.#pace);
    this.#checking = { promptId, timer };
    return {};
  }

  stopChecks() {
    if (!this.#checking) return {};
    const { promptId, timer } = this.#checking;
    clearTimeout(timer);
    this.#checking = null;
    this.#setCheck(promptId, { status: "stopped" });
    this.#startNext();
    return {};
  }

  #setCheck(promptId: string, more: Partial<CheckRun> & Pick<CheckRun, "status">): void {
    const { checks } = this.#get(promptId);
    const isOver = more.status !== "running";
    this.#change(promptId, {
      checks: {
        command: this.#command || DEMO_COMMAND,
        startedAt: isOver && checks ? checks.startedAt : Date.now(),
        endedAt: isOver ? Date.now() : null,
        exitCode: null,
        output: "",
        isCut: false,
        filesChanged: false,
        ...more,
      },
    });
  }

  #changesOf(stepId: string): PromptGraph["changes"] {
    return this.#prompts.flatMap(({ changes }) =>
      changes.filter((change) => change.stepId === stepId),
    );
  }

  #changeChanges(ids: readonly string[], change: Partial<PromptGraph["changes"][number]>): void {
    for (const { id, changes } of this.#prompts) {
      if (!changes.some((other) => ids.includes(other.id))) continue;
      this.#change(id, {
        changes: changes.map((other) => (ids.includes(other.id) ? { ...other, ...change } : other)),
      });
    }
  }

  #add(text: string, more: Partial<PromptGraph> = {}): PromptGraph {
    const number = (this.#prompts.at(-1)?.number ?? 0) + 1;
    const prompt: PromptGraph = {
      id: promptIdOf(number),
      number,
      text,
      images: 0,
      status: "queued",
      source: "app",
      createdAt: Date.now(),
      chosen: null,
      ran: [],
      auto: null,
      sessionId: crypto.randomUUID(),
      resumable: true,
      imported: false,
      answer: null,
      failure: null,
      finishedAt: null,
      usage: null,
      checks: null,
      attempt: null,
      plans: [],
      steps: [],
      changes: [],
      permissions: [],
      ...more,
    };
    this.#prompts.push(prompt);
    return prompt;
  }

  #addPast({ minutesAgo, steps, after, continues, ...past }: (typeof PAST_PROMPTS)[number]): void {
    const createdAt = Date.now() - minutesAgo * 60_000;
    const { sessionId } = this.#prompts.find(({ number }) => number === continues) ?? {};
    const prompt = this.#add(past.text, {
      ...past,
      createdAt,
      finishedAt: createdAt + 90_000,
      ...(past.source === "terminal" || past.imported ? {} : { chosen: NOTHING }),
      ran: past.imported ? [] : [setupOf(NOTHING)],
      ...(sessionId ? { sessionId } : {}),
    });
    const setUsage = () => {
      if (past.source === "terminal" || past.imported || past.status === "failed") return;
      const usage = usageOf(this.#get(prompt.id), 40 + ((prompt.number * 37) % 190));
      this.#change(prompt.id, { usage });
    };
    if (!steps) {
      setUsage();
      return;
    }
    const plan = steps.map(
      (title, index): PlannedStep => ({
        title,
        description: "",
        kind: "asked",
        scope: ["src/**"],
        dependsOn: index > 0 ? [index] : (after ?? []).map(lastStepOf),
        criteria: [],
        files: [],
      }),
    );
    this.#propose(prompt.id, plan, past.status === "rejected" ? "rejected" : "approved");
    const status = past.status === "done" ? "done" : "approved";
    this.#setSteps(prompt.id, () => (past.status === "rejected" ? {} : { status }));
    setUsage();
    if (past.imported) {
      // The history of the repository keeps the files, and not the code.
      this.#record(prompt.id, this.#get(prompt.id).steps[0]?.id ?? null, [
        { file: "src/schemas.ts", operation: "created", patch: null, skippedReason: "imported" },
      ]);
      this.#change(prompt.id, { resumable: false });
    }
  }

  /** Puts the last prompt in the middle of something. */
  #play(scene: Scene): void {
    if (scene === "done") {
      const chosen = { model: "opus", effort: "high", auto: false, direct: false };
      const prompt = this.#add(RESET_PROMPT, { status: "running", chosen, ran: [setupOf(chosen)] });
      this.#propose(prompt.id, resetPlan(lastStepOf(10)), "approved");
      this.#setSteps(prompt.id, () => ({ status: "approved" }));
      for (const step of this.#get(prompt.id).steps) this.#work(prompt.id, step.ordinal);
      this.#record(prompt.id, null, OUTSIDE_FILES);
      const [first] = this.#get(prompt.id).changes;
      if (first) this.review([first.id], true);
      this.#setSteps(prompt.id, ({ ordinal, criteria }) =>
        ordinal === 3
          ? { status: "failed", criteria: criteria.map((other) => ({ ...other, met: false })) }
          : {},
      );
      const finishedAt = Date.now();
      const usage = usageOf(this.#get(prompt.id), 252);
      this.#change(prompt.id, { status: "done", answer: RESET_ANSWER, finishedAt, usage });
      this.#setCheck(prompt.id, {
        status: "failed",
        startedAt: finishedAt - 38_000,
        exitCode: 1,
        output: FAILED_OUTPUT,
      });
      return;
    }
    if (scene === "direct") {
      this.submit({ text: LOGIN_PROMPT, direct: true });
      return;
    }
    const isLarge = scene === "large";
    const prompt = this.#add(
      isLarge ? "Move every module to the new interface." : LOGIN_PROMPT,
      // Not from the app: that one would hold back every prompt sent from here.
      {
        source: "terminal",
        status: "awaiting_approval",
        createdAt: Date.now() - 120_000,
        ran: [setupOf({ model: null, effort: "high" })],
      },
    );
    if (scene === "tool") {
      void this.#askForTool(prompt.id);
      return;
    }
    this.#propose(prompt.id, isLarge ? largePlan(60) : LOGIN_PLAN, "pending");
    void this.#afterPlan(prompt.id, scene === "permission");
    if (scene === "plan") return;
    this.#approveAll(prompt.id);
  }

  /** The prompts of the app run one at a time. */
  #startNext(): void {
    if (this.#checking) return;
    if (this.#prompts.some(({ id, source }) => source === "app" && this.#runs.has(id))) return;
    const prompt = this.#prompts.find(({ status }) => status === "queued");
    if (prompt) void this.#start(prompt);
  }

  #finish(promptId: string): void {
    this.#runs.delete(promptId);
    this.#startNext();
  }

  /** A question gets an answer. Anything else gets a plan. */
  async #start({ id, text, chosen }: PromptGraph): Promise<void> {
    this.#runs.set(id, new Set());
    await this.#wait(id, 0);
    this.#change(id, { status: "reading" });
    for (const file of ["package.json", "src/auth.ts", "src/routes/admin.ts"]) {
      await this.#wait(id, 400);
      this.#emit({ event: "run.activity", promptId: id, label: `Reading ${file}` });
    }
    await this.#wait(id, 600);
    this.#change(id, { ran: [setupOf(chosen ?? NOTHING)] });
    if (text.trim().endsWith("?")) {
      await this.#answer(
        id,
        "The build is slow because the type checker runs twice: once in the bundler and once in the test script.\n\nRemoving it from the bundler saves about 40 seconds.",
        "answered",
      );
      return;
    }
    this.#propose(id, LOGIN_PLAN, "pending");
    if (!chosen?.direct) this.#change(id, { status: "awaiting_approval" });
    const work = this.#afterPlan(id, true);
    if (chosen?.direct) this.#approveAll(id);
    await work;
  }

  #approveAll(promptId: string): void {
    const stepIds = this.#get(promptId).steps.map(({ id }) => id);
    this.decide(planIdOf(promptId, 1), { kind: "approve", stepIds, droppedCriteria: [] });
  }

  /** Claude looks something up before it proposes the plan. */
  async #askForTool(promptId: string): Promise<void> {
    this.#runs.set(promptId, new Set());
    const toolName = "mcp__github__search_issues";
    const request: PermissionView = {
      id: `${promptId}-permission-0`,
      createdAt: Date.now(),
      toolName,
      input: {
        query: "repo:ana/my-api is:open login",
        labels: ["auth", "api"],
        perPage: 10,
      },
      edit: null,
      rules: [toolName],
      beforeStep: true,
    };
    this.#change(promptId, { status: "reading", permissions: [request] });
    await this.#ask(request.id);
    await this.#wait(promptId, 600);
    this.#propose(promptId, LOGIN_PLAN, "pending");
    this.#change(promptId, { status: "awaiting_approval" });
    await this.#afterPlan(promptId, false);
  }

  /** Waits for the user, and does the steps that were approved. */
  async #afterPlan(promptId: string, asks: boolean): Promise<void> {
    if (!this.#runs.has(promptId)) this.#runs.set(promptId, new Set());
    const plan = this.#get(promptId).plans.at(-1);
    if (!plan) return;
    const decision = await this.#ask(plan.id);
    if (typeof decision === "boolean") return;

    if (decision.kind === "reject") {
      this.#changePlan(promptId, { status: "rejected" });
      this.#change(promptId, { status: "rejected", finishedAt: Date.now() });
      this.#finish(promptId);
      return;
    }
    if (decision.kind === "request_changes") {
      const { steps } = this.#get(promptId);
      const asked: Asked = {
        feedback: decision.feedback,
        notes: decision.notes.flatMap(({ stepId, text }) => {
          const step = steps.find(({ id }) => id === stepId);
          return step ? { ordinal: step.ordinal, title: step.title, text, stepId } : [];
        }),
      };
      this.#changePlan(promptId, { status: "changes_requested", asked });
      this.#change(promptId, { status: "reading" });
      await this.#wait(promptId, 1_200);
      this.#propose(promptId, revisePlan(asked), "pending", (after) =>
        compareWithSentBack({ steps, asked }, after),
      );
      this.#change(promptId, { status: "awaiting_approval" });
      await this.#afterPlan(promptId, asks);
      return;
    }

    const accepted = new Set(decision.stepIds);
    const dropped = new Set(decision.droppedCriteria);
    this.#changePlan(promptId, { status: "approved" });
    this.#setSteps(promptId, ({ id, criteria }) => ({
      status: accepted.has(id) ? "approved" : "skipped",
      criteria: criteria.filter((criterion) => !dropped.has(criterion.id)),
    }));
    const { chosen } = this.#get(promptId);
    this.#change(promptId, { status: "running", auto: chosen?.auto ? true : null });
    for (const { id, ordinal } of this.#get(promptId).steps) {
      if (!accepted.has(id)) continue;
      this.#setSteps(promptId, (step) => (step.id === id ? { status: "running" } : {}));
      const [file] = this.#plans.get(promptId)?.[ordinal - 1]?.files ?? [];
      if (file) {
        this.#emit({ event: "run.activity", promptId, label: `Editing ${file.file}` });
      }
      await this.#wait(promptId, 1_500);
      if (asks && ordinal === 1) await this.#askPermissions(promptId);
      this.#work(promptId, ordinal);
      await this.#wait(promptId, 300);
    }
    const what = chosen?.direct ? "Every step" : "Everything you approved";
    await this.#answer(promptId, `${what} is done, and the tests pass.`, "done");
  }

  async #askPermissions(promptId: string): Promise<void> {
    const base = { createdAt: Date.now() };
    const requests: PermissionView[] = [
      {
        ...base,
        id: `${promptId}-permission-1`,
        toolName: "Bash",
        input: {
          command: LONG_COMMAND,
          description: "Create the test database and run the migrations",
        },
        edit: null,
        rules: [
          "Bash(docker compose *)",
          "Bash(node --test --test-reporter=spec 'test/**/*.test.ts')",
        ],
        beforeStep: false,
      },
      {
        ...base,
        id: `${promptId}-permission-2`,
        toolName: "Edit",
        input: { file_path: `${this.#root}/src/config.ts` },
        edit: {
          file: "src/config.ts",
          patch: `--- a/src/config.ts
+++ b/src/config.ts
@@ -1,3 +1,4 @@
 export const config = {
   port: Number(process.env.PORT ?? 3000),
+  secret: process.env.JWT_SECRET ?? "",
 };
`,
          skippedReason: null,
          outOfScope: true,
        },
        rules: [],
        beforeStep: false,
      },
    ];
    // When the plan did not wait, nothing here asks.
    if (this.#get(promptId).chosen?.direct) return;
    // In auto mode only the edit outside the scope of the step asks.
    const asked = requests.filter(({ edit }) => edit !== null || !this.#get(promptId).auto);
    this.#change(promptId, { permissions: asked });
    await Promise.all(asked.map(({ id }) => this.#ask(id)));
  }

  /** Ends a step, with its files and what Claude says about its criteria. */
  #work(promptId: string, ordinal: number): void {
    const planned = this.#plans.get(promptId)?.[ordinal - 1];
    const step = this.#get(promptId).steps.find((other) => other.ordinal === ordinal);
    if (!planned || !step) return;
    this.#record(promptId, step.id, planned.files);
    this.#setSteps(promptId, ({ id, criteria }) =>
      id === step.id
        ? {
            status: "done",
            criteria: criteria.map((criterion) => ({
              ...criterion,
              met: true,
              evidence:
                planned.criteria.find(({ text }) => text === criterion.text)?.evidence ?? null,
            })),
          }
        : {},
    );
  }

  #record(promptId: string, stepId: string | null, files: PlannedStep["files"]): void {
    const { changes } = this.#get(promptId);
    const added = files.map((file, index) =>
      toChange(`${promptId}-change-${changes.length + index + 1}`, stepId, file),
    );
    for (const { view, content } of added) this.#contents.set(view.id, content);
    this.#change(promptId, { changes: [...changes, ...added.map(({ view }) => view)] });
  }

  async #answer(promptId: string, answer: string, status: "answered" | "done"): Promise<void> {
    for (const delta of answer.split(/(?<= )/)) {
      this.#emit({ event: "run.text", promptId, delta });
      await this.#wait(promptId, 40);
    }
    const { source, createdAt } = this.#get(promptId);
    const seconds = Math.max(1, Math.round((Date.now() - createdAt) / 1_000));
    const usage = source === "app" ? usageOf(this.#get(promptId), seconds) : null;
    this.#change(promptId, { status, answer, finishedAt: Date.now(), usage });
    if (status === "done") this.runChecks(promptId);
    this.#finish(promptId);
  }

  #propose(
    promptId: string,
    plan: readonly PlannedStep[],
    status: PlanView["status"],
    compare?: (steps: readonly StepView[]) => Revised,
  ): void {
    const { plans, text } = this.#get(promptId);
    const revision = (plans.at(-1)?.revision ?? 0) + 1;
    const id = planIdOf(promptId, revision);
    const steps = toSteps(id, text, plan, "proposed");
    const summary = `${plan.length} steps, in order.`;
    this.#plans.set(promptId, plan);
    this.#change(promptId, {
      plans: [{ id, revision, summary, status, asked: null, revised: compare?.(steps) ?? null }],
      steps,
    });
  }

  #changePlan(promptId: string, change: Partial<PromptGraph["plans"][number]>): void {
    const { plans } = this.#get(promptId);
    this.#change(promptId, { plans: plans.map((plan) => ({ ...plan, ...change })) });
  }

  #setSteps(
    promptId: string,
    change: (step: PromptGraph["steps"][number]) => Partial<PromptGraph["steps"][number]>,
  ): void {
    const { steps } = this.#get(promptId);
    this.#change(promptId, { steps: steps.map((step) => ({ ...step, ...change(step) })) });
  }

  #get(promptId: string): PromptGraph {
    const prompt = this.#prompts.find(({ id }) => id === promptId);
    if (!prompt) throw new Error("There is no such prompt.");
    return prompt;
  }

  #change(promptId: string, change: Partial<PromptGraph>): void {
    const before = this.#get(promptId).status;
    this.#prompts = this.#prompts.map((prompt) =>
      prompt.id === promptId ? { ...prompt, ...change } : prompt,
    );
    const { status } = this.#get(promptId);
    if (status !== before) this.#emit({ event: "run.state", promptId, status });
    this.#emit({ event: "graph.changed", promptId });
  }

  #wait(promptId: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.#runs.get(promptId)?.add(setTimeout(resolve, ms * this.#pace));
    });
  }

  #ask(id: string): Promise<Decision | boolean> {
    return new Promise((resolve) => {
      this.#waiting.set(id, (answer) => {
        this.#waiting.delete(id);
        resolve(answer);
      });
    });
  }
}

const GOES_BACK = { created: "delete", modified: "restore", deleted: "create" } as const;

const planIdOf = (promptId: string, revision: number) => `${promptId}-plan-${revision}`;

/** Past prompts have two steps, or one. */
/** The order of the ids is the order of the prompts, as with the real ones. */
const promptIdOf = (number: number) => `prompt-${String(number).padStart(4, "0")}`;

function lastStepOf(number: number): string {
  const count = PAST_PROMPTS[number - 1]?.steps?.length ?? 1;
  return `${planIdOf(promptIdOf(number), 1)}-step-${count}`;
}

const LONG_COMMAND = `docker compose up --detach --wait database && \\
  psql "$TEST_DATABASE_URL" --quiet --command 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' && \\
  for file in migrations/*.sql; do
    echo "Applying $file"
    psql "$TEST_DATABASE_URL" --quiet --set ON_ERROR_STOP=1 --file "$file" || exit 1
  done && \\
  node --experimental-strip-types scripts/seed.ts --users 50 --admins 2 && \\
  node --test --test-reporter=spec 'test/**/*.test.ts' && \\
  docker compose exec -T database psql --username app --command 'SELECT count(*) FROM users;' && \\
  docker compose logs --tail 20 database && \\
  docker compose down --volumes`;
