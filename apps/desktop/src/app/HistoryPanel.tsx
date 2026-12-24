import { Pill } from "../ui/Button.tsx";
import { Status } from "../ui/Status.tsx";
import { timeAgo } from "../ui/time.ts";
import { useApp, useController, useProject } from "./controller.ts";
import { SidePanel } from "./SidePanel.tsx";

export function HistoryPanel() {
  const controller = useController();
  const { project, tab } = useApp();
  const { prompts, nextCursor, selectedId, connection } = useProject();
  return (
    <SidePanel
      name="history"
      label="History"
      className="flex flex-col overflow-y-auto border-r border-line-soft px-1.5 pb-3"
    >
      <h2 className="px-2.5 pt-1 pb-2 text-label font-semibold text-ink-3">History</h2>
      {prompts.length === 0 && (
        <p className="px-2.5 text-small text-ink-3">
          {connection === "loading"
            ? "Loading…"
            : project
              ? "The prompts of this project will appear here."
              : "Open a project to see its prompts."}
        </p>
      )}
      <ul>
        {prompts.map(({ id, number, text, status, createdAt }) => (
          <li key={id}>
            <button
              type="button"
              aria-current={tab === "graph" && id === selectedId}
              onClick={() => controller.showPrompt(id)}
              className="flex w-full flex-col gap-1 rounded-control px-2.5 py-2 text-left -outline-offset-2 hover:bg-fill-hover aria-[current=true]:bg-fill-hover"
            >
              <span className="flex gap-2">
                <span className="shrink-0 text-ink-3">P{number}</span>
                <span className="truncate">{text}</span>
              </span>
              <span className="flex items-center justify-between gap-2 text-small text-ink-3">
                <Status status={status} canShrink />
                <span className="shrink-0">{timeAgo(createdAt)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {nextCursor !== null && (
        <Pill className="mx-2.5 mt-2 shrink-0" onClick={() => void controller.loadMore()}>
          Show older prompts
        </Pill>
      )}
    </SidePanel>
  );
}
