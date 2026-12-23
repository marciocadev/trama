/** What the app remembers between sessions. Everything about prompts lives in the project. */
import { z } from "zod";
import { Editor } from "./editors.ts";
import { Theme } from "./theme.ts";

const Settings = z.object({
  /** Most recent first. A folder is here only after the user said they trust it. */
  projects: z.array(z.string()).default([]),
  /** Text not sent yet, by project. The empty key is for when no project is open. */
  drafts: z.record(z.string(), z.string()).default({}),
  model: z.string().nullable().default(null),
  historyOpen: z.boolean().default(false),
  /** Where the user left the nodes, by graph. A graph they never touched is not here. */
  layouts: z
    .record(z.string(), z.record(z.string(), z.object({ x: z.number(), y: z.number() })))
    .default({}),
  /** Null for the look of `tokens.css`. A damaged one must not take the rest of the settings along. */
  theme: Theme.nullable().catch(null).default(null),
  /** Null until the user opens a file and chooses. A damaged one is asked for again. */
  editor: Editor.nullable().catch(null).default(null),
});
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
