export type Folder = {
  /** Empty for the project itself. */
  path: string;
  name: string;
  folders: Folder[];
  files: { path: string; name: string }[];
};

/** What one line of the explorer shows. `position` and `siblings` are for screen readers. */
export type Row = {
  path: string;
  name: string;
  /** From 1. */
  level: number;
  /** Null for a file. */
  open: boolean | null;
  position: number;
  siblings: number;
};

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const byName = (a: { name: string }, b: { name: string }) =>
  collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1);

export const parentOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The folders that a path is in, the outermost first. */
export function foldersOf(path: string): string[] {
  const parent = parentOf(path);
  return parent ? [...foldersOf(parent), parent] : [];
}

export function buildTree(files: readonly string[]): Folder {
  const root: Folder = { path: "", name: "", folders: [], files: [] };
  const known = new Map([["", root]]);
  const folderAt = (path: string): Folder => {
    const before = known.get(path);
    if (before) return before;
    const folder: Folder = { path, name: nameOf(path), folders: [], files: [] };
    known.set(path, folder);
    folderAt(parentOf(path)).folders.push(folder);
    return folder;
  };
  for (const path of files) folderAt(parentOf(path)).files.push({ path, name: nameOf(path) });
  for (const folder of known.values()) {
    folder.folders.sort(byName);
    folder.files.sort(byName);
  }
  return root;
}

/** The lines from top to bottom: in each folder, first the folders and then the files. */
export function rowsOf(root: Folder, isOpen: (folder: string) => boolean): Row[] {
  const rows: Row[] = [];
  const add = (parent: Folder, level: number): void => {
    const siblings = parent.folders.length + parent.files.length;
    let position = 0;
    for (const folder of parent.folders) {
      const { path, name } = folder;
      const open = isOpen(path);
      position += 1;
      rows.push({ path, name, level, open, position, siblings });
      if (open) add(folder, level + 1);
    }
    for (const { path, name } of parent.files) {
      position += 1;
      rows.push({ path, name, level, open: null, position, siblings });
    }
  };
  add(root, 1);
  return rows;
}

/** Where a key of the keyboard leads in a tree, or what it does to the folder of the line. */
export type Move = { to: number } | { toggle: string } | { choose: string };

/** The keys of a tree, as in https://www.w3.org/WAI/ARIA/apg/patterns/treeview/. */
export function moveIn(rows: readonly Row[], at: number, key: string, page: number): Move | null {
  const last = rows.length - 1;
  const row = rows[at];
  if (!row) return last >= 0 ? { to: 0 } : null;
  const to = (index: number): Move => ({ to: Math.max(0, Math.min(index, last)) });
  switch (key) {
    case "ArrowDown":
      return to(at + 1);
    case "ArrowUp":
      return to(at - 1);
    case "PageDown":
      return to(at + page);
    case "PageUp":
      return to(at - page);
    case "Home":
      return to(0);
    case "End":
      return to(last);
    case "ArrowRight":
      if (row.open === null) return null;
      return row.open ? to(at + 1) : { toggle: row.path };
    case "ArrowLeft": {
      if (row.open) return { toggle: row.path };
      const parent = rows.findIndex(({ path }) => path === parentOf(row.path));
      return parent === -1 ? null : to(parent);
    }
    case "Enter":
    case " ":
      return row.open === null ? { choose: row.path } : { toggle: row.path };
    default:
      return key.length === 1 ? startingWith(rows, at, key) : null;
  }
}

/** The next line whose name starts with the letter, from the top again after the last one. */
function startingWith(rows: readonly Row[], at: number, letter: string): Move | null {
  const wanted = letter.toLowerCase();
  for (let offset = 1; offset <= rows.length; offset += 1) {
    const index = (at + offset) % rows.length;
    if (rows[index]?.name.toLowerCase().startsWith(wanted)) return { to: index };
  }
  return null;
}
