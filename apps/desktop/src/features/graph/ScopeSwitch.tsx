import { Panel } from "@xyflow/react";
import { useApp, useController, useProject } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";

/** Changes between the steps of one prompt and all the prompts of the project. */
export function ScopeSwitch() {
  const controller = useController();
  const scope = useApp((state) => state.scope);
  const selected = useProject(({ graphs, selectedId }) =>
    selectedId ? graphs[selectedId] : undefined,
  );
  // Claude may be waiting for the user in a prompt that is not on screen.
  const waiting = useProject(({ prompts, graphs, selectedId }) =>
    prompts.find(
      ({ id, status }) =>
        id !== selectedId &&
        (status === "awaiting_approval" || (graphs[id]?.permissions.length ?? 0) > 0),
    ),
  );
  const option = (name: string, active: boolean, onClick: () => void) => (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={classes(
        "h-6 rounded-pill px-2.5",
        active ? "bg-raised-2 text-ink" : "text-ink-3 hover:text-ink",
      )}
    >
      {name}
    </button>
  );
  return (
    <>
      <Panel position="top-left" className="m-3!">
        <div className="flex rounded-pill border border-line bg-raised p-0.5 text-small">
          {selected &&
            option(`P${selected.number}`, scope === "prompt", () =>
              controller.showPrompt(selected.id),
            )}
          {option("All prompts", scope === "all", () => void controller.showAll())}
        </div>
      </Panel>
      {waiting && scope === "prompt" && (
        <Panel position="top-right" className="m-3!">
          <Pill className="bg-raised" onClick={() => controller.showPrompt(waiting.id)}>
            P{waiting.number} is waiting for you
          </Pill>
        </Panel>
      )}
    </>
  );
}
