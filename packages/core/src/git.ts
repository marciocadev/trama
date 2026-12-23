import { execFileSync } from "node:child_process";

/** Runs git in the project without taking locks that could disturb the user's own git commands. */
function git(root: string, args: readonly string[]): Buffer {
  return execFileSync("git", ["-C", root, ...args], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
    windowsHide: true,
  });
}

/**
 * Git did not answer in time, on a busy computer. That is not a "no": the caller has to fail and be
 * tried again, or a file that was there all along would count as new.
 */
function throwTimeout(error: unknown): void {
  if (error instanceof Error && "code" in error && error.code === "ETIMEDOUT") throw error;
}

const paths = (output: Buffer) => output.toString("utf8").split("\0").filter(Boolean);

export function isGitProject(root: string): boolean {
  try {
    return git(root, ["rev-parse", "--is-inside-work-tree"]).toString().trim() === "true";
  } catch {
    return false;
  }
}

/** The current commit, or null before the first one. */
export function headCommit(root: string): string | null {
  try {
    return git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).toString().trim();
  } catch (error) {
    throwTimeout(error);
    return null;
  }
}

/** Files that differ from the current commit, new ones included, relative to the project. */
export function dirtyFiles(root: string): string[] {
  // Git reports paths from the top of the repository, and the project may be a folder inside it.
  const prefix = git(root, ["rev-parse", "--show-prefix"]).toString().replace(/\n$/, "");
  const status = git(root, [
    ...["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", "."],
  ]);
  return paths(status)
    .map((entry) => entry.slice(3))
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length));
}

export function filesChangedBetween(root: string, from: string, to: string): string[] {
  return paths(git(root, ["diff", "--name-only", "--no-renames", "--relative", "-z", from, to]));
}

/**
 * Type and permissions in a commit of the files that are not as they were there. Null when git
 * cannot tell, for example because the commit is gone.
 */
export function modesAtCommit(root: string, commit: string): Map<string, number> | null {
  const modes = new Map<string, number>();
  let entries: string[];
  try {
    entries = paths(git(root, ["diff-index", "-z", "--no-renames", "--relative", commit]));
  } catch (error) {
    throwTimeout(error);
    return null;
  }
  // Each file is two entries: ":100755 100644 <hash> <hash> M", and its name.
  for (let index = 0; index + 1 < entries.length; index += 2) {
    const mode = Number.parseInt(entries[index]?.slice(1, 7) ?? "", 8);
    if (mode) modes.set(entries[index + 1] ?? "", mode);
  }
  return modes;
}

/** On Windows, git usually writes a link as a file with the path that it leads to. */
export function hasLinks(root: string): boolean {
  try {
    const value = git(root, ["config", "--type=bool", "--get", "core.symlinks"]);
    return value.toString().trim() !== "false";
  } catch {
    // It is not set.
    return true;
  }
}

/** Content of a file in a commit as git would check it out, or null when it cannot be read. */
export function fileAtCommit(root: string, commit: string, path: string): Buffer | null {
  try {
    return git(root, ["cat-file", "--filters", `${commit}:./${path}`]);
  } catch (error) {
    throwTimeout(error);
    return null;
  }
}

/** Files that git tracks or would track, without the ones that are not on disk anymore. */
export function projectFiles(root: string): string[] {
  const list = (...args: string[]) => paths(git(root, ["ls-files", "-z", ...args]));
  const deleted = new Set(list("--deleted"));
  return list("--cached", "--others", "--exclude-standard", "--deduplicate").filter(
    // A repository inside this one, which git does not look into, is a folder.
    (path) => !deleted.has(path) && !path.endsWith("/"),
  );
}
