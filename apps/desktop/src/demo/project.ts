import type { Event, Graph, ProjectView, PromptGraph, StepView } from "@trama/core/protocol";
import { FILES, PAST_PROMPTS } from "./data.ts";

const PAGE = 8;

/** A made-up project that answers as the engine does, with a run that plays by itself. */
export class DemoProject {
  claude: ProjectView["claude"]["status"] = "ready";
  readonly #root: string;
  readonly #emit: (event: Event) => void;
  #enabled: boolean;
  #history = true;
  /** Oldest first. */
  #prompts: PromptGraph[];
  #run: { promptId: string; timers: ReturnType<typeof setTimeout>[] } | null = null;

  constructor(root: string, options: { emit: (event: Event) => void; empty: boolean }) {
    this.#root = root;
    this.#emit = options.emit;
    this.#enabled = !options.empty;
    this.#prompts = options.empty ? [] : PAST_PROMPTS.map(pastPrompt);
  }

  view(): ProjectView {
    return {
      root: this.#root,
      name: this.#root.split("/").at(-1) ?? this.#root,
      enabled: this.#enabled,
      history: this.#history,
      claude: { status: this.claude, version: this.claude === "missing" ? null : "2.1.356" },
    };
  }

  enable(history: boolean): ProjectView {
    this.#enabled = true;
    this.#history = history;
    return this.view();
  }

  list(cursor?: string) {
    const before = cursor ? Number(cursor) : Number.POSITIVE_INFINITY;
    const older = this.#prompts.filter(({ number }) => number < before).reverse();
    const page = older.slice(0, PAGE);
    return { prompts: page, nextCursor: older.length > PAGE ? String(page.at(-1)?.number) : null };
  }

  graph(promptId: string | null): Graph {
    const prompts = this.#prompts.filter(({ id }) => promptId === null || id === promptId);
    return { prompts: structuredClone(prompts), externalSteps: [] };
  }

  search(query: string) {
    const wanted = query.toLowerCase();
    return { files: FILES.filter((file) => file.toLowerCase().includes(wanted)) };
  }

  submit(text: string) {
    const number = (this.#prompts.at(-1)?.number ?? 0) + 1;
    const prompt = newPrompt(number, text);
    this.#prompts.push(prompt);
    this.#startNext();
    return { promptId: prompt.id };
  }

  cancel(promptId: string) {
    this.#change(promptId, { status: "interrupted", finishedAt: Date.now() });
    if (this.#run?.promptId === promptId) {
      for (const timer of this.#run.timers) clearTimeout(timer);
      this.#run = null;
      this.#startNext();
    }
    return {};
  }

  /** A question gets an answer. Anything else stops at the plan, which waits for the user. */
  #startNext(): void {
    if (this.#run) return;
    const prompt = this.#prompts.find(({ status }) => status === "queued");
    if (!prompt) return;
    const { id: promptId, text } = prompt;
    const timers: ReturnType<typeof setTimeout>[] = [];
    this.#run = { promptId, timers };
    const at = (ms: number, action: () => void) => timers.push(setTimeout(action, ms));

    at(0, () => this.#change(promptId, { status: "reading" }));
    ["package.json", "src/auth.ts", "src/routes/admin.ts"].forEach((file, index) => {
      at(300 + index * 500, () =>
        this.#emit({ event: "run.activity", promptId, label: `Reading ${file}` }),
      );
    });
    if (!text.trim().endsWith("?")) {
      at(1_800, () => {
        const steps = demoSteps(promptId, "proposed");
        this.#change(promptId, { status: "awaiting_approval", steps });
      });
      return;
    }
    const answer =
      "The build is slow because the type checker runs twice: once in the bundler and once in the test script.\n\nRemoving it from the bundler saves about 40 seconds.";
    const words = answer.split(/(?<= )/);
    words.forEach((delta, index) => {
      at(1_800 + index * 40, () => this.#emit({ event: "run.text", promptId, delta }));
    });
    at(1_900 + words.length * 40, () => {
      this.#change(promptId, { status: "answered", answer, finishedAt: Date.now() });
      this.#run = null;
      this.#startNext();
    });
  }

  #change(promptId: string, change: Partial<PromptGraph>): void {
    this.#prompts = this.#prompts.map((prompt) =>
      prompt.id === promptId ? { ...prompt, ...change } : prompt,
    );
    this.#emit({ event: "graph.changed", promptId });
  }
}

function newPrompt(number: number, text: string): PromptGraph {
  return {
    id: `prompt-${number}`,
    number,
    text,
    status: "queued",
    source: "app",
    createdAt: Date.now(),
    sessionId: crypto.randomUUID(),
    answer: null,
    failure: null,
    finishedAt: null,
    plans: [],
    steps: [],
    changes: [],
    permissions: [],
  };
}

function pastPrompt(
  { minutesAgo, ...past }: (typeof PAST_PROMPTS)[number],
  index: number,
): PromptGraph {
  const prompt = newPrompt(index + 1, past.text);
  const createdAt = Date.now() - minutesAgo * 60_000;
  const waiting = past.status === "awaiting_approval";
  return {
    ...prompt,
    ...past,
    createdAt,
    finishedAt: waiting ? null : createdAt + 90_000,
    steps: waiting ? demoSteps(prompt.id, "proposed") : [],
  };
}

function demoSteps(promptId: string, status: StepView["status"]): StepView[] {
  const step = (ordinal: number, title: string, kind: StepView["kind"]): StepView => ({
    id: `${promptId}-step-${ordinal}`,
    planId: `${promptId}-plan`,
    ordinal,
    title,
    description: "",
    kind,
    reason: kind === "inferred" ? "The users table has no credentials." : null,
    quote: null,
    scope: ["src/**"],
    status,
    dependsOn: [],
    criteria: [],
    startedAt: null,
    finishedAt: null,
  });
  return [
    step(1, "Store password hashes", "inferred"),
    step(2, "Login endpoint that returns a JWT", "asked"),
    step(3, "Protect the admin routes", "asked"),
  ];
}
