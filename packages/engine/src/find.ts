import { accessSync, constants, statSync } from "node:fs";
import { homedir, release } from "node:os";
import { delimiter, join } from "node:path";

/** Where Claude Code is installed, or null. The answer is not kept: the user may install it now. */
export function findClaude(): string | null {
  // The installer of Claude Code uses this folder, and does not always add it to the PATH.
  const folders = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")];
  return (
    folders
      .filter((folder) => folder !== "" && !(isWsl() && isWindowsDisk(folder)))
      .flatMap(candidates)
      .find(isExecutable) ?? null
  );
}

function candidates(folder: string): string[] {
  if (process.platform !== "win32") return [join(folder, "claude")];
  // npm puts a script in the PATH, which only a shell can start. This is what the script starts.
  const fromNpm = join(folder, "node_modules/@anthropic-ai/claude-code/bin/claude.exe");
  return [join(folder, "claude.exe"), fromNpm];
}

const isWsl = () => process.platform === "linux" && /microsoft/i.test(release());

/** WSL adds the folders of Windows to the PATH. The Claude Code there does not see this project. */
const isWindowsDisk = (folder: string) => /^\/mnt\/[a-z](\/|$)/.test(folder);

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
