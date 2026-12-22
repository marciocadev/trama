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
  } catch {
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

/** Content of a file in a commit as git would check it out, or null when it is not there. */
export function fileAtCommit(root: string, commit: string, path: string): Buffer | null {
  try {
    return git(root, ["cat-file", "--filters", `${commit}:./${path}`]);
  } catch {
    return null;
  }
}

/** Files that git tracks or would track. */
export function projectFiles(root: string): string[] {
  const args = ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z"];
  return paths(git(root, args));
}
