import { useEffect } from "react";
import { type Controller, useController } from "./controller.ts";

const ACTIONS: Record<string, (controller: Controller) => void> = {
  "1": (controller) => controller.setTab("prompt"),
  "2": (controller) => controller.setTab("graph"),
  n: (controller) => controller.newPrompt(),
  o: (controller) => void controller.pickProject(),
  ".": (controller) => void controller.cancel(),
  b: (controller) => controller.toggleHistory(),
  enter: (controller) => void controller.approve(),
};

export function useShortcuts(): void {
  const controller = useController();
  useEffect(() => {
    const isMac = controller.backend.platform === "macos";
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!modifier || event.altKey || event.shiftKey) return;
      const action = ACTIONS[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      // A dialog that is open covers what the shortcut would change.
      const { untrusted, licensesOpen, choosingEditor, undoing } = controller.store.get();
      const isCovered = untrusted !== null || licensesOpen || choosingEditor || undoing;
      if (event.repeat || isCovered) return;
      action(controller);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller]);
}

/** "Ctrl+N", or "⌘N" on a Mac. */
export function useShortcutLabel(): (key: string) => string {
  const isMac = useController().backend.platform === "macos";
  return (key) => (isMac ? `⌘${key}` : `Ctrl+${key}`);
}
