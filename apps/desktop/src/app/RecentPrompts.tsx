import { ChevronsRight } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { classes } from "../ui/classes.ts";
import { Menu } from "../ui/Menu.tsx";
import { Status } from "../ui/Status.tsx";
import { isActive, useApp, useController, useProject } from "./controller.ts";

const MAX = 20;

/** One line of prompts. The ones that do not fit go to the menu at the end. */
export function RecentPrompts() {
  const controller = useController();
  const { tab } = useApp();
  const { prompts, selectedId } = useProject();
  const recent = prompts.slice(0, MAX);
  const line = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(MAX);

  // The line wraps, and only its first row shows. What moved to another row did not fit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title changes what fits
  useLayoutEffect(() => {
    const element = line.current;
    if (!element) return;
    const measure = () => {
      const items = [...element.children].filter((child) => child instanceof HTMLElement);
      const first = items[0]?.offsetTop ?? 0;
      const wrapped = items.findIndex((item) => item.offsetTop > first);
      setVisible(wrapped === -1 ? items.length : wrapped);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [prompts]);

  const hidden = recent.slice(visible);
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 px-2.5">
      <div ref={line} className="flex h-8 min-w-0 flex-1 flex-wrap gap-x-2 overflow-hidden">
        {recent.map(({ id, number, text, status }, index) => (
          <button
            key={id}
            type="button"
            title={text}
            // Out of sight, so out of reach of the keyboard too.
            inert={index >= visible}
            aria-current={tab === "graph" && id === selectedId}
            onClick={() => controller.showPrompt(id)}
            className={classes(
              "flex h-8 max-w-[220px] items-center gap-1.5 rounded-control px-2 text-small text-ink-2 -outline-offset-2 hover:bg-fill-hover hover:text-ink aria-[current=true]:text-ink",
              index >= visible && "invisible",
            )}
          >
            {isActive(status) && <Status status={status} iconOnly />}
            <span className="text-ink-3">P{number}</span>
            <span className="truncate">{text}</span>
          </button>
        ))}
      </div>
      {hidden.length > 0 && (
        <Menu
          label="More prompts"
          title="More prompts"
          align="end"
          className="grid size-8 shrink-0 place-items-center rounded-control text-ink-2 hover:bg-fill-hover hover:text-ink"
          items={hidden.map(({ id, number, text, status }) => ({
            key: id,
            icon: <Status status={status} iconOnly />,
            label: text,
            hint: `P${number}`,
            onSelect: () => controller.showPrompt(id),
          }))}
        >
          <ChevronsRight size={16} />
        </Menu>
      )}
    </div>
  );
}
