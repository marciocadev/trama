import { accessSync, chmodSync, statSync } from "node:fs";
import { release } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFolder, writeFile } from "../../core/test/project.ts";
import { findClaude } from "../src/find.ts";

const isWindows = process.platform === "win32";
const isLinux = process.platform === "linux";
const NAME = isWindows ? "claude.exe" : "claude";

vi.mock("node:fs", { spy: true });
vi.mock("node:os", { spy: true });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

/** A home folder and a PATH of its own. */
function createComputer(...path: string[]) {
  const home = createFolder();
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("PATH", path.map((folder) => join(home, folder)).join(delimiter));
  const install = (file: string) => {
    writeFile(home, file, "");
    chmodSync(join(home, file), 0o755);
    return join(home, file);
  };
  return { home, install };
}

test("the PATH comes before the folder of the installer", () => {
  const { home, install } = createComputer("empty", "first", "second");
  expect(findClaude()).toBeNull();
  const fallback = install(`.local/bin/${NAME}`);
  expect(findClaude()).toBe(fallback);
  install(`second/${NAME}`);
  const first = install(`first/${NAME}`);
  expect(findClaude()).toBe(first);
  // Same name, but nothing that can run.
  writeFile(home, `empty/${NAME}/file`, "");
  expect(findClaude()).toBe(first);
});

test.runIf(isWindows)("npm on Windows installs a script, and the program is further inside", () => {
  const { install } = createComputer("npm");
  install("npm/claude.cmd");
  expect(findClaude()).toBeNull();
  const program = install("npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe");
  expect(findClaude()).toBe(program);
});

test.runIf(isLinux)("in WSL, the Claude Code of Windows does not count", () => {
  const { home } = createComputer();
  vi.stubEnv("PATH", "/mnt/c/Users/ana/AppData/Roaming/npm");
  // There is a Claude Code everywhere.
  const file = statSync(import.meta.filename);
  vi.mocked(accessSync).mockReturnValue();
  vi.mocked(statSync).mockReturnValue(file);
  vi.mocked(release).mockReturnValue("6.18.0-generic");
  expect(findClaude()).toBe("/mnt/c/Users/ana/AppData/Roaming/npm/claude");
  vi.mocked(release).mockReturnValue("6.18.0-microsoft-standard-WSL2");
  expect(findClaude()).toBe(join(home, ".local/bin/claude"));
});
