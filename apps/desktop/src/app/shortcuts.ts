import { useEffect } from "react";
import { type Controller, useController } from "./controller.ts";

/** A key together with Ctrl, or with ⌘ on a Mac. */
type Shortcut = {
  /** What the keyboard writes. */
  key: string;
  does: string;
  run: (controller: Controller) => void;
  /** A Mac answers to it before the page knows. */
  notOnMac?: true;
};

/**
 * Every shortcut. The page listens to these, and the menus, the hints and the dialog of the
 * shortcuts show them.
 */
export const SHORTCUTS = {
  prompt: { key: "1", does: "Prompt tab", run: (controller) => controller.setTab("prompt") },
  graph: { key: "2", does: "Graph tab", run: (controller) => controller.setTab("graph") },
  code: { key: "3", does: "Code tab", run: (controller) => controller.setTab("code") },
  newPrompt: { key: "N", does: "New prompt", run: (controller) => controller.newPrompt() },
  findFile: { key: "P", does: "Find a file", run: (controller) => controller.findFile() },
  openProject: {
    key: "O",
    does: "Open a project",
    run: (controller) => void controller.pickProject(),
  },
  closeProject: {
    key: "W",
    does: "Close the project",
    run: (controller) => controller.closeProject(),
    // It closes the window.
    notOnMac: true,
  },
  history: { key: "B", does: "History panel", run: (controller) => controller.toggleHistory() },
  cancel: { key: ".", does: "Cancel the run", run: (controller) => void controller.cancel() },
  shortcuts: {
    key: "/",
    does: "Keyboard shortcuts",
    run: (controller) => controller.showShortcuts(true),
  },
  approve: {
    key: "Enter",
    does: "Approve the plan",
    run: (controller) => void controller.approve(),
  },
} satisfies Record<string, Shortcut>;

export type ShortcutName = keyof typeof SHORTCUTS;

/** A key that one part of the window answers to by itself, while it has the focus. */
export type Key = { keys: string; does: string };

export const BOX_KEYS = {
  send: { keys: "Enter", does: "Send" },
  newLine: { keys: "Shift+Enter", does: "New line" },
  mention: { keys: "@", does: "Mention a file" },
  image: { keys: "Ctrl+V", does: "Paste an image" },
  last: { keys: "↑", does: "Last prompt" },
} satisfies Record<string, Key>;

export const GRAPH_KEYS: readonly Key[] = [
  { keys: "↑ ↓ ← →", does: "Go to the step beside" },
  { keys: "Enter", does: "Open the step" },
  { keys: "Space", does: "Check or uncheck the step" },
  { keys: "Esc", does: "Close the diff or the step" },
];

export const CODE_KEYS: readonly Key[] = [
  { keys: "Ctrl+F", does: "Find in the file" },
  { keys: "Shift+↑ ↓", does: "Choose more lines" },
  { keys: "Enter", does: "Comment on the lines" },
];

const isMacOf = ({ backend }: Controller): boolean => backend.platform === "macos";

export function useShortcuts(): void {
  const controller = useController();
  useEffect(() => {
    const isMac = isMacOf(controller);
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!modifier || event.altKey) return;
      const key = event.key.toLowerCase();
      // Some keyboards need Shift to write a number or a sign, such as `/` on the German one.
      if (event.shiftKey && /[a-z]/.test(key)) return;
      const shortcut = Object.values(SHORTCUTS).find((one) => one.key.toLowerCase() === key);
      if (!shortcut) return;
      event.preventDefault();
      // It covers what the shortcut would change.
      const isCovered = document.querySelector("dialog[open]") !== null;
      if (event.repeat || isCovered) return;
      shortcut.run(controller);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller]);
}

/** Writes keys as the system does: "Ctrl+N", or "⌘N" on a Mac. */
export function useKeyNames(): (keys: string) => string {
  const isMac = isMacOf(useController());
  return (keys) => (isMac ? keys.replace("Ctrl+", "⌘").replace("Shift+", "⇧") : keys);
}

/** The keys of a shortcut. Empty for one that this system does not have. */
export function useShortcutLabel(): (name: ShortcutName) => string {
  const nameKeys = useKeyNames();
  const isMac = isMacOf(useController());
  return (name) => {
    const { key, notOnMac }: Shortcut = SHORTCUTS[name];
    return isMac && notOnMac ? "" : nameKeys(`Ctrl+${key}`);
  };
}
