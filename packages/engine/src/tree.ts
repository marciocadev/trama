import { type ChildProcess, execFile } from "node:child_process";

/**
 * How to start a process so that `killTree` can end everything that it starts. Elsewhere than on
 * Windows it needs a process group of its own.
 */
export const AS_TREE = { detached: process.platform !== "win32", windowsHide: true } as const;

/** Ends a process that was started with `AS_TREE`, and what it left running, by force. */
export function killTree(child: ChildProcess): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null) return;
    execFile("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => {});
    return;
  }
  signalTree(child, "SIGKILL");
}

/** Not on Windows, which has no signals for another process. */
export function signalTree({ pid }: ChildProcess, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The whole group has already ended.
  }
}
