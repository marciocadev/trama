import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Db, openDb } from "./db.ts";

const FOLDER = ".trama";

/** Returns the closest folder, from `start` up, that has `.trama/`. */
export function findProject(start: string): string | null {
  for (let folder = resolve(start); ; folder = dirname(folder)) {
    if (statSync(join(folder, FOLDER), { throwIfNoEntry: false })?.isDirectory()) return folder;
    if (dirname(folder) === folder) return null;
  }
}

/** Creates `.trama/` in `root`. Files that already exist are kept. */
export function enableProject(root: string, options: { history: boolean }): void {
  const folder = join(root, FOLDER);
  mkdirSync(join(folder, "local"), { recursive: true });
  writeIfMissing(join(folder, ".gitignore"), "local/\n");
  const config = { history: options.history, ignore: [] };
  writeIfMissing(join(folder, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

export function openProjectDb(root: string): Db {
  const local = join(root, FOLDER, "local");
  // `local/` is ignored by git, so a fresh clone does not have it.
  mkdirSync(local, { recursive: true });
  return openDb(join(local, "trama.db"));
}

/** Path relative to the project with forward slashes, or null when it is outside. */
export function projectPath(root: string, file: string): string | null {
  const path = relative(root, resolve(root, file));
  // On Windows, a file on another drive has no relative path and stays absolute.
  const outside = path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
  if (path === "" || outside) return null;
  return path.split(sep).join("/");
}

/** True for `.trama` itself and everything inside it. */
export function isTramaPath(path: string): boolean {
  return path === FOLDER || path.startsWith(`${FOLDER}/`);
}

function writeIfMissing(path: string, content: string): void {
  if (!existsSync(path)) writeFileSync(path, content);
}
