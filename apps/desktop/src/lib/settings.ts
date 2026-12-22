/** What the app remembers between sessions. Everything about prompts lives in the project. */
import { z } from "zod";

const Settings = z.object({
  /** Most recent first. A folder is here only after the user said they trust it. */
  projects: z.array(z.string()).default([]),
  /** Text not sent yet, by project. The empty key is for when no project is open. */
  drafts: z.record(z.string(), z.string()).default({}),
  model: z.string().nullable().default(null),
  historyOpen: z.boolean().default(false),
});
export type Settings = z.infer<typeof Settings>;

const KEY = "trama.settings";
export const MAX_PROJECTS = 12;

export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

export function loadSettings(storage: SettingsStorage): Settings {
  try {
    return Settings.parse(JSON.parse(storage.getItem(KEY) ?? "{}"));
  } catch {
    return Settings.parse({});
  }
}

export function saveSettings(storage: SettingsStorage, settings: Settings): void {
  storage.setItem(KEY, JSON.stringify(settings));
}
