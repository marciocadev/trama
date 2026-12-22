import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { type Db, openDb } from "./db.ts";

const FOLDER = ".trama";

const Config = z.object({
  history: z.boolean().default(true),
  /** Globs of files whose changes are not recorded. */
  ignore: z.array(z.string()).default([]),
});
export type Config = z.infer<typeof Config>;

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

/** The user edits this file by hand, so a broken one falls back to the defaults. */
export function readConfig(root: string): Config {
  try {
    return Config.parse(JSON.parse(readFileSync(join(root, FOLDER, "config.json"), "utf8")));
  } catch {
    return Config.parse({});
  }
}

export function openProjectDb(root: string): Db {
  const local = join(root, FOLDER, "local");
  // `local/` is ignored by git, so a fresh clone does not have it.
  mkdirSync(local, { recursive: true });
  return openDb(join(local, "trama.db"));
}

/**
 * Path relative to the project with forward slashes, or null when it is outside.
 * Links are followed: a link inside the project may lead out of it, or into `.trama`.
 */
export function projectPath(root: string, file: string): string | null {
  const path = relative(realPath(root), realPath(resolve(root, file)));
  // On Windows, a file on another drive has no relative path and stays absolute.
  const outside = path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
  if (path === "" || outside) return null;
  return path.split(sep).join("/");
}

/** True for `.trama` itself and everything inside it, in any case: some systems ignore case. */
export function isTramaPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower === FOLDER || lower.startsWith(`${FOLDER}/`);
}

/** Resolves the links of the part of the path that exists. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

function writeIfMissing(path: string, content: string): void {
  if (!existsSync(path)) writeFileSync(path, content);
}
