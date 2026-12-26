import { type ChildProcess, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import type { CheckRun } from "@trama/core/protocol";
import { AS_TREE, killTree, signalTree } from "./tree.ts";

const KILL_AFTER_MS = 5_000;
/** For a process that left the group and still has the output open. */
const CLOSE_WITHIN_MS = 2_000;
const OUTPUT_KEPT = 32_000;
/** Colours and progress bars take room too, and go away at the end. */
const RAW_KEPT = 8 * OUTPUT_KEPT;
/** What the shells say when there is no such program: `sh`, and `cmd` in a script. */
const NOT_FOUND = [127, 9009];

export type CommandResult = Pick<CheckRun, "status" | "exitCode" | "output" | "isCut">;

/**
 * One run of a command that the user wrote, in the shell of the system: `sh`, or `cmd` on Windows.
 * It has the environment of the engine, which in WSL comes from the login shell.
 */
export class CommandRun {
  readonly finished: Promise<CommandResult>;
  readonly #child: ChildProcess;
  /** Why Trama ended it, if it did. */
  #ended: "stopped" | "timed_out" | null = null;
  #output = "";
  #isCut = false;
  #killTimer: NodeJS.Timeout | undefined;

  constructor(command: string, options: { cwd: string; limitMs: number }) {
    this.#child = spawn(command, {
      cwd: options.cwd,
      shell: true,
      // Without a terminal and without input, a test runner has nobody to wait for.
      stdio: ["ignore", "pipe", "pipe"],
      ...AS_TREE,
    });
    const limit = setTimeout(() => this.#end("timed_out"), options.limitMs);
    this.finished = this.#follow().finally(() => {
      clearTimeout(limit);
      clearTimeout(this.#killTimer);
    });
  }

  stop(): void {
    this.#end("stopped");
  }

  async #follow(): Promise<CommandResult> {
    const { stdout, stderr } = this.#child;
    for (const stream of [stdout, stderr]) {
      stream?.setEncoding("utf8").on("data", (text: string) => this.#keep(text));
    }
    const { code, error } = await new Promise<{ code: number | null; error: Error | null }>(
      (resolve) => {
        this.#child.on("error", (error) => resolve({ code: null, error }));
        this.#child.on("close", (code) => resolve({ code, error: null }));
        this.#child.on("exit", (code) => {
          // Nothing that it started may go on changing files under the next prompt.
          killTree(this.#child);
          setTimeout(() => {
            stdout?.destroy();
            stderr?.destroy();
            resolve({ code, error: null });
          }, CLOSE_WITHIN_MS).unref();
        });
      },
    );
    if (error) this.#keep(error.message);
    const { text, isCut } = readable(this.#output);
    return {
      status: this.#ended ?? statusOf(code),
      exitCode: this.#ended ? null : code,
      output: text,
      isCut: isCut || this.#isCut,
    };
  }

  #keep(text: string): void {
    const all = this.#output + text;
    this.#isCut ||= all.length > RAW_KEPT;
    this.#output = all.slice(-RAW_KEPT);
  }

  #end(why: "stopped" | "timed_out"): void {
    // What ends by itself at the same moment keeps its own result.
    if (this.#ended || this.#child.exitCode !== null) return;
    this.#ended = why;
    if (process.platform === "win32") {
      killTree(this.#child);
      return;
    }
    // A test runner may have something to clean up.
    signalTree(this.#child, "SIGTERM");
    this.#killTimer = setTimeout(() => killTree(this.#child), KILL_AFTER_MS);
  }
}

function statusOf(code: number | null): CheckRun["status"] {
  if (code === 0) return "passed";
  return code !== null && NOT_FOUND.includes(code) ? "not_found" : "failed";
}

/** The end of the output as a terminal would leave it on the screen, in whole lines. */
export function readable(raw: string): { text: string; isCut: boolean } {
  const text = stripVTControlCharacters(raw)
    .replaceAll("\r\n", "\n")
    .split("\n")
    // A progress bar writes over its own line.
    .map((line) => line.split("\r").findLast((part) => part !== "") ?? "")
    .join("\n")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they have no text
    .replace(/[\0-\x08\x0b-\x1f\x7f]/g, "")
    .trimEnd();
  if (text.length <= OUTPUT_KEPT) return { text, isCut: false };
  const end = text.slice(-OUTPUT_KEPT);
  return { text: end.slice(end.indexOf("\n") + 1), isCut: true };
}
