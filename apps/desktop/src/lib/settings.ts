/** What the app remembers between sessions. Everything about prompts lives in the project. */
import { Effort } from "@trama/core/protocol";
import { z } from "zod";
import { ProjectChecks } from "./checks.ts";
import { LineComment } from "./comments.ts";
import { Editor } from "./editors.ts";
import { PanelWidths } from "./panels.ts";
import { Theme } from "./theme.ts";

/** The title bar has room for this many letters, and `tone` is the colour of one. */
export const MAX_OPEN = 4;
const OpenProject = z.object({
  root: z.string(),
  tone: z
    .number()
    .int()
    .min(0)
    .max(MAX_OPEN - 1),
});
export type OpenProject = z.infer<typeof OpenProject>;

const Stored = z.object({
  /** Most recent first. A folder is here only after the user said they trust it. */
  projects: z.array(z.string()).default([]),
  /** The ones in the title bar, most recent first. Null in the settings of version 0.3.0. */
  open: z.array(OpenProject).max(MAX_OPEN).nullable().catch(null).default(null),
  /** Text not sent yet, by project. The empty key is for when no project is open. */
  drafts: z.record(z.string(), z.string()).default({}),
  /** Comments on lines of the code that were not sent yet, by project. */
  comments: z.record(z.string(), z.array(LineComment)).catch({}).default({}),
  /** The command that checks each project, by its folder. It never comes from a file of the project. */
  checks: z.record(z.string(), ProjectChecks).catch({}).default({}),
  model: z.string().nullable().default(null),
  effort: Effort.nullable().catch(null).default(null),
  /** Whether Claude Code decides on commands. Only a clear yes turns it on. */
  auto: z.boolean().catch(false).default(false),
  /** Whether plans start without waiting for the user. Only a clear yes turns it on. */
  direct: z.boolean().catch(false).default(false),
  historyOpen: z.boolean().default(false),
  /** Whether the app looks for a newer version by itself. */
  findUpdates: z.boolean().catch(true).default(true),
  /** The version of the app when the user hid the note about the plugin of the terminal. */
  pluginNoteHidden: z.string().nullable().catch(null).default(null),
  /** The widths that the user chose, for all the projects. */
  panels: PanelWidths.catch({}).default({}),
  /** Where the user left the nodes, by graph. A graph they never touched is not here. */
  layouts: z
    .record(z.string(), z.record(z.string(), z.object({ x: z.number(), y: z.number() })))
    .default({}),
  /** Null for the look of `tokens.css`. A damaged one must not take the rest of the settings along. */
  theme: Theme.nullable().catch(null).default(null),
  /** Null until the user opens a file and chooses. A damaged one is asked for again. */
  editor: Editor.nullable().catch(null).default(null),
});
const Settings = Stored.transform((stored) => ({
  ...stored,
  open: stored.open ?? firstLetters(stored.projects),
}));
export type Settings = z.infer<typeof Settings>;
export type Positions = Readonly<Record<string, { x: number; y: number }>>;

const KEY = "trama.settings";
export const MAX_PROJECTS = 12;
const MAX_LAYOUTS = 200;

export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

export function loadSettings(storage: SettingsStorage): Settings {
  try {
    return Settings.parse(JSON.parse(storage.getItem(KEY) ?? "{}"));
  } catch {
    return Settings.parse({});
  }
}

/** The letters and colours that the title bar had when it showed the recent projects. */
function firstLetters(projects: readonly string[]): OpenProject[] {
  const recent = projects.slice(0, MAX_OPEN);
  const sorted = recent.toSorted();
  return recent.map((root) => ({ root, tone: sorted.indexOf(root) }));
}

/** Puts a project first. It keeps its colour, or takes one that no other letter has. */
export function withOpen(open: readonly OpenProject[], root: string): OpenProject[] {
  const others = open.filter((other) => other.root !== root).slice(0, MAX_OPEN - 1);
  const used = new Set(others.map(({ tone }) => tone));
  const free = Array.from({ length: MAX_OPEN }, (_, tone) => tone).find((tone) => !used.has(tone));
  const tone = open.find((other) => other.root === root)?.tone ?? free ?? 0;
  return [{ root, tone }, ...others];
}

/** `null` forgets the layout. The ones saved first make room for new ones. */
export function withLayout(
  layouts: Settings["layouts"],
  graph: string,
  positions: Positions | null,
): Settings["layouts"] {
  const others = Object.entries(layouts).filter(([key]) => key !== graph);
  if (positions === null) return Object.fromEntries(others);
  return Object.fromEntries([...others.slice(1 - MAX_LAYOUTS), [graph, positions]]);
}

export function saveSettings(storage: SettingsStorage, settings: Settings): void {
  storage.setItem(KEY, JSON.stringify(settings));
}
