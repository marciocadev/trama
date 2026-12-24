import { type ChildProcess, execFile, spawn } from "node:child_process";
import { extname } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import {
  type Effort,
  type Failure,
  getSession,
  openProjectDb,
  type Run,
  type Spent,
} from "@trama/core";
import type { ProjectView, PromptImage } from "@trama/core/protocol";
import { z } from "zod";
import { findClaude } from "./find.ts";
import { copyPlugin, deletePlugin } from "./plugin.ts";
import { type Message, parseMessage, spentIn } from "./stream.ts";

const run = promisify(execFile);

const KILL_AFTER_MS = 5_000;
/** `SessionStart` ends before `system/init`. This only covers a slow disk. */
const HOOKS_WAIT_MS = 3_000;
const STDERR_KEPT = 4_000;
const ANSWER_LIMIT = 16 * 1024 * 1024;
/** From this version on, a conversation that continues counts what it had spent before. */
const ADDS_UP_SINCE = "2.1.277";

export type ClaudeOptions = {
  /** Null looks for the installed one. */
  claude: string | null;
  plugin: string;
  root: string;
};

export type ClaudeTurn = {
  prompt: string;
  images: readonly PromptImage[];
  sessionId: string;
  runId: string;
  resume: boolean;
  /** Null leaves it to Claude Code, as the level does. */
  model: string | null;
  effort: Effort | null;
};

export type RunResult =
  | { kind: "completed"; answer: string | null }
  | { kind: "interrupted" }
  | { kind: "failed"; failure: Failure };

/** A script is started with the current Node: it is how the tests replace Claude. */
function command(claude: string, args: readonly string[]): [string, string[]] {
  return [".mjs", ".js", ".ts"].includes(extname(claude))
    ? [process.execPath, [claude, ...args]]
    : [claude, [...args]];
}

/** What `claude` writes when it only has to say something. Throws when it fails. */
export async function askClaude(
  { claude, root }: ClaudeOptions,
  args: readonly string[],
  input = "",
): Promise<string> {
  const [file, all] = command(claude ?? findClaude() ?? "claude", args);
  const asked = run(file, all, {
    cwd: root,
    timeout: 15_000,
    maxBuffer: ANSWER_LIMIT,
    windowsHide: true,
  });
  // Claude may end without reading it.
  asked.child.stdin?.on("error", () => {});
  asked.child.stdin?.end(input);
  return (await asked).stdout;
}

export async function checkClaude(options: ClaudeOptions): Promise<ProjectView["claude"]> {
  if ((options.claude ?? findClaude()) === null) return { status: "missing", version: null };
  let version: string;
  try {
    version = (await askClaude(options, ["--version"])).trim().split(" ")[0] ?? "";
  } catch {
    return { status: "missing", version: null };
  }
  try {
    // The answer also has personal data of the account. Only the state is read.
    const { loggedIn } = z
      .object({ loggedIn: z.boolean() })
      .parse(JSON.parse(await askClaude(options, ["auth", "status"])));
    return { status: loggedIn ? "ready" : "logged_out", version };
  } catch {
    // The command exits with an error when nobody is signed in.
    return { status: "logged_out", version };
  }
}

/** One turn of Claude. */
export class ClaudeRun {
  readonly finished: Promise<RunResult>;
  readonly #child: ChildProcess;
  readonly #plugin: string;
  readonly #options: ClaudeOptions;
  readonly #sessionId: string;
  readonly #startedAt = Date.now();
  readonly #onMessage: (message: Message) => void;
  #cancelled = false;
  #failure: Failure | null = null;
  #limited = false;
  #loggedOut = false;
  #result: Extract<Message, { type: "result" }> | null = null;
  #worked = false;
  #spent: Spent[] | null = null;
  #addsUp = true;
  #stderr = "";
  #killTimer: NodeJS.Timeout | undefined;

  constructor(options: ClaudeOptions, turn: ClaudeTurn, onMessage: (message: Message) => void) {
    this.#options = options;
    this.#sessionId = turn.sessionId;
    this.#onMessage = onMessage;
    this.#plugin = copyPlugin(options.plugin);
    // A name that does not exist fails with ENOENT, which `#conclude` explains.
    const [file, args] = command(options.claude ?? findClaude() ?? "claude", [
      "-p",
      ...["--output-format", "stream-json", "--verbose", "--include-partial-messages"],
      ...(turn.images.length > 0 ? ["--input-format", "stream-json"] : []),
      ...["--plugin-dir", this.#plugin],
      ...[turn.resume ? "--resume" : "--session-id", turn.sessionId],
      ...["--permission-mode", "manual"],
      ...["--disallowedTools", "AskUserQuestion"],
      ...(turn.model ? ["--model", turn.model] : []),
      ...(turn.effort ? ["--effort", turn.effort] : []),
    ]);
    this.#child = spawn(file, args, {
      cwd: options.root,
      env: { ...process.env, TRAMA_RUN_ID: turn.runId },
      stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so that the whole tree can be stopped.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.finished = this.#follow(inputOf(turn)).finally(() => deletePlugin(this.#plugin));
  }

  /** What the run used, once it is over. Null when Claude did nothing, as when nobody is signed in. */
  used(): Run | null {
    if (!this.#worked && !this.#spent) return null;
    return {
      startedAt: this.#startedAt,
      endedAt: Date.now(),
      spent: this.#spent,
      addsUp: this.#addsUp,
    };
  }

  cancel(): void {
    this.#cancelled = true;
    this.#stop();
  }

  async #follow(input: string): Promise<RunResult> {
    const { stdin, stdout, stderr } = this.#child;
    if (!stdin || !stdout || !stderr) throw new Error("Claude started without pipes");
    const exit = new Promise<{ code: number | null; error: Error | null }>((resolve) => {
      this.#child.on("error", (error) => resolve({ code: null, error }));
      this.#child.on("close", (code) => resolve({ code, error: null }));
      // Nothing that Claude started may go on changing files, or keep the output open.
      this.#child.on("exit", () => this.#killTree());
    });
    // Claude may exit before it reads the prompt. `exit` reports the reason.
    stdin.on("error", () => {});
    stdin.end(input);
    stderr.setEncoding("utf8").on("data", (text: string) => {
      this.#stderr = (this.#stderr + text).slice(-STDERR_KEPT);
    });
    for await (const line of createInterface({ input: stdout })) await this.#receive(line);

    const { code, error } = await exit;
    clearTimeout(this.#killTimer);
    return this.#conclude(code, error);
  }

  async #receive(line: string): Promise<void> {
    const message = parseMessage(line);
    if (!message) return;
    switch (message.type) {
      case "system":
        if (message.subtype !== "init") break;
        this.#addsUp = !isBefore(message.claude_code_version, ADDS_UP_SINCE);
        await this.#checkPlugin(message);
        break;
      case "rate_limit_event":
        this.#limited = message.rate_limit_info.status === "rejected";
        break;
      case "assistant":
        if (message.error === "authentication_failed") this.#loggedOut = true;
        // Claude Code writes its own errors as if they were an answer.
        this.#worked ||= message.error === undefined;
        break;
      case "result":
        this.#result = message;
        // Work in the background may add another one, with more. The one of a crash has only zeros.
        if (spentIn(message).length > 0) this.#spent = spentIn(message);
        break;
      case "stream_event":
        break;
      default:
        message satisfies never;
    }
    this.#onMessage(message);
  }

  /** Without the plugin nothing would block an edit, so the run must not go on. */
  async #checkPlugin(init: Extract<Message, { type: "system" }>): Promise<void> {
    const server = init.mcp_servers.find(({ name }) => name === "plugin:trama:trama");
    const problem = !init.plugins.some(({ name }) => name === "trama")
      ? "Claude Code did not load the Trama plugin."
      : !server || !["connected", "pending"].includes(server.status)
        ? `The Trama server did not start in Claude Code (${server?.status ?? "not listed"}).`
        : !(await this.#hooksRan())
          ? "Claude Code did not run the Trama hooks. Check that hooks are not disabled in your settings."
          : null;
    if (!problem) return;
    this.#failure = { code: "plugin_not_loaded", message: `${problem} The run was stopped.` };
    this.#stop();
  }

  async #hooksRan(): Promise<boolean> {
    const db = openProjectDb(this.#options.root);
    try {
      const deadline = Date.now() + HOOKS_WAIT_MS;
      for (;;) {
        const seenAt = getSession(db, this.#sessionId)?.hooks_seen_at ?? 0;
        // A resumed session has an older mark, from a turn that already ended.
        if (seenAt >= this.#startedAt) return true;
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      db.close();
    }
  }

  #conclude(code: number | null, error: Error | null): RunResult {
    if (this.#failure) return { kind: "failed", failure: this.#failure };
    if (this.#cancelled) return { kind: "interrupted" };
    const result = this.#result;
    if (result && !result.is_error) return { kind: "completed", answer: result.result ?? null };

    const reported = result?.result || result?.errors.join("\n") || "";
    const fail = (failureCode: Failure["code"], message: string): RunResult => ({
      kind: "failed",
      failure: { code: failureCode, message },
    });
    if (error && "code" in error && error.code === "ENOENT") {
      return fail("claude_missing", "Claude Code was not found.");
    }
    if (this.#loggedOut) return fail("logged_out", reported || "Claude Code is not signed in.");
    if (this.#limited || result?.api_error_status === 429) {
      return fail("usage_limit", reported || "The usage limit of Claude was reached.");
    }
    return fail(
      "claude_error",
      reported ||
        error?.message ||
        this.#stderr.trim() ||
        `Claude Code ended without an answer (exit code ${code}).`,
    );
  }

  /** Asks Claude to stop, which lets its hooks run, and ends the process tree if it does not. */
  #stop(): void {
    if (this.#killTimer) return;
    if (process.platform !== "win32") this.#child.kill("SIGINT");
    // Windows has no SIGINT for another process.
    const delay = process.platform === "win32" ? 0 : KILL_AFTER_MS;
    this.#killTimer = setTimeout(() => this.#killTree(), delay);
  }

  #killTree(): void {
    const { pid } = this.#child;
    if (pid === undefined) return;
    if (process.platform === "win32") {
      if (this.#child.exitCode !== null) return;
      execFile("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => {});
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The whole group has already ended.
    }
  }
}

/**
 * What goes to the stdin of `claude -p`. Only a message can carry images, and it is one line. They
 * come first, which is what Claude reads best, and the hooks see the text alone.
 */
function inputOf({ prompt, images }: ClaudeTurn): string {
  if (images.length === 0) return prompt;
  const content = [
    ...images.map(({ type, data }) => ({
      type: "image",
      source: { type: "base64", media_type: type, data },
    })),
    { type: "text", text: prompt },
  ];
  const message = { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
  return `${JSON.stringify(message)}\n`;
}

const isBefore = (version: string | undefined, other: string): boolean =>
  version?.localeCompare(other, "en", { numeric: true }) === -1;
