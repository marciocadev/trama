import { ChevronLeft, ChevronRight, PanelLeft, RotateCw } from "lucide-react";
import { useState } from "react";
import { IconButton } from "../ui/Button.tsx";
import { classes } from "../ui/classes.ts";
import { neighbour, useApp, useController, useProject } from "./controller.ts";
import { useShortcutLabel } from "./shortcuts.ts";

export function NavigationBar() {
  const controller = useController();
  const { settings, project } = useApp();
  const state = useProject();
  const shortcut = useShortcutLabel();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    await controller.refresh();
    setRefreshing(false);
  };

  return (
    <div className="flex h-[52px] shrink-0 items-center gap-0.5 px-1.5">
      <IconButton
        label="History panel"
        shortcut={shortcut("history")}
        aria-pressed={settings.historyOpen}
        onClick={controller.toggleHistory}
      >
        <PanelLeft size={16} />
      </IconButton>
      <IconButton
        label="Previous prompt"
        disabled={neighbour(state, -1) === null}
        onClick={() => controller.step(-1)}
      >
        <ChevronLeft size={16} />
      </IconButton>
      <IconButton
        label="Next prompt"
        disabled={neighbour(state, 1) === null}
        onClick={() => controller.step(1)}
      >
        <ChevronRight size={16} />
      </IconButton>
      <IconButton label="Refresh" disabled={!project || refreshing} onClick={() => void refresh()}>
        <RotateCw size={16} className={classes(refreshing && "animate-breathe")} />
      </IconButton>
    </div>
  );
}
