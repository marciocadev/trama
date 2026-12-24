import { ArrowDownToLine } from "lucide-react";
import { useController } from "../../app/controller.ts";
import type { UpdateState } from "../../app/updates.ts";
import { useStore } from "../../lib/store.ts";

/** Says in the title bar that there is a newer version. There is nothing here without one. */
export function UpdateButton() {
  const { updates } = useController();
  const state = useStore(updates.store);
  if (!state.found) return null;
  return (
    <button
      type="button"
      title={`Trama ${state.found.version}`}
      onClick={updates.show}
      className="mb-[5px] flex h-8 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-small whitespace-nowrap text-ink-2 hover:bg-fill-hover hover:text-ink"
    >
      <ArrowDownToLine size={14} aria-hidden="true" className="text-asked" />
      {labelOf(state)}
    </button>
  );
}

function labelOf({ stage, progress }: UpdateState): string {
  if (stage === "downloading") return `Downloading ${progress}%`;
  return stage === "ready" ? "Restart to update" : "Update";
}
