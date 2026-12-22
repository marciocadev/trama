import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { isGitProject, isTramaPath, projectFiles } from "@trama/core";

const RESULTS = 50;
const WALK_LIMIT = 20_000;

/** Files of the project whose path matches the query, best matches first. */
export function searchFiles(root: string, query: string): string[] {
  const files = isGitProject(root) ? projectFiles(root) : walk(root);
  const wanted = query.trim().toLowerCase();
  return files
    .filter((path) => !isTramaPath(path))
    .map((path) => ({ path, rank: rank(path.toLowerCase(), wanted) }))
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

/** For projects without git. */
function walk(root: string): string[] {
  const files: string[] = [];
  const folders = [""];
  while (folders.length > 0 && files.length < WALK_LIMIT) {
    const folder = folders.shift() ?? "";
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isFile()) files.push(path);
      else if (entry.isDirectory() && ![".git", "node_modules"].includes(entry.name)) {
        folders.push(path);
      }
    }
  }
  return files;
}
