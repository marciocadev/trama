import { type Dirent, lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type Db,
  isGitProject,
  isTramaPath,
  placeInProject,
  projectFiles,
  RuleError,
  readReasons,
  readState,
} from "@trama/core";
import type { FileList, FileText } from "@trama/core/protocol";

const RESULTS = 50;
const WALK_LIMIT = 20_000;
/** What one message to the app may carry, some megabytes of names. */
const LIST_LIMIT = 50_000;

/** The files of the project, without what git ignores. */
export function listFiles(root: string): FileList {
  const { files, truncated } = allFiles(root);
  return {
    files: files.slice(0, LIST_LIMIT),
    truncated: truncated || files.length > LIST_LIMIT,
  };
}

/** One file of the project, for the user to read, and who wrote it. No database, no authors. */
export function readText(root: string, db: Db | null, file: string): FileText {
  const place = placeInProject(root, file);
  if (place === null) throw new RuleError(`${file} is not a file of this project.`);
  if (lstatSync(join(root, place), { throwIfNoEntry: false })?.isDirectory()) {
    throw new RuleError(`${file} is a folder.`);
  }
  const state = readState(root, place);
  const text = state.kind === "text" ? state.text : null;
  return {
    text,
    skippedReason: state.kind === "skipped" ? state.reason : null,
    ...(db
      ? readReasons(db, place, state.kind === "absent" ? "" : text)
      : { reasons: [], blocks: [] }),
  };
}

/** Files of the project whose path matches the query, best matches first. */
export function searchFiles(root: string, query: string): string[] {
  const wanted = query.trim().toLowerCase();
  return allFiles(root)
    .files.map((path) => ({ path, rank: rank(path.toLowerCase(), wanted) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1))
    .slice(0, RESULTS)
    .map(({ path }) => path);
}

function rank(path: string, wanted: string): number {
  const name = basename(path);
  if (name.startsWith(wanted)) return 4;
  if (name.includes(wanted)) return 3;
  if (path.includes(wanted)) return 2;
  // The letters in order, as in `srchfl` for `search-files.ts`.
  let position = 0;
  for (const letter of path) if (letter === wanted[position]) position += 1;
  return position === wanted.length ? 1 : 0;
}

function allFiles(root: string): FileList {
  const hasGit = isGitProject(root);
  const files = hasGit ? projectFiles(root) : walk(root);
  return {
    files: files.filter((path) => !isTramaPath(path)),
    truncated: !hasGit && files.length >= WALK_LIMIT,
  };
}

/** For projects without git. */
function walk(root: string): string[] {
  const files: string[] = [];
  const folders = [""];
  while (folders.length > 0 && files.length < WALK_LIMIT) {
    const folder = folders.shift() ?? "";
    for (const entry of entriesOf(join(root, folder))) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isFile() || entry.isSymbolicLink()) files.push(path);
      else if (entry.isDirectory() && ![".git", "node_modules"].includes(entry.name)) {
        folders.push(path);
      }
    }
  }
  return files;
}

/** Nothing when the folder cannot be read. The others still can. */
function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}
