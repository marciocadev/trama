import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
} from "react";
import { cssWidth, fitWidth, PANELS, type PanelName, widthOf } from "../lib/panels.ts";
import { classes } from "../ui/classes.ts";
import { useApp, useController } from "./controller.ts";

const STEP = 16;

/** A panel beside the content, with an edge that changes its width. */
export function SidePanel({
  name,
  label,
  className,
  edgeClassName,
  children,
}: {
  name: PanelName;
  label: string;
  className?: string;
  edgeClassName?: string;
  children: ReactNode;
}) {
  const controller = useController();
  const width = useApp(({ settings }) => widthOf(settings.panels, name));
  const { side, min, max } = PANELS[name];
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const edge = useRef<HTMLDivElement>(null);
  /** While the edge moves: where the pointer started, and the width then and now. */
  const drag = useRef<{ x: number; from: number; width: number } | null>(null);

  /** How wide it gets in this window. */
  const fit = (wanted: number) =>
    fitWidth(name, wanted, panel.current?.parentElement?.clientWidth || undefined);
  /** Without React, so that a drag moves the edge and draws nothing else again. */
  const show = (next: number) => {
    panel.current?.style.setProperty("--width", cssWidth(name, next));
    edge.current?.setAttribute("aria-valuenow", String(next));
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = fit(width);
    drag.current = { x: event.clientX, from, width: from };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag.current) return;
    const { x, from } = drag.current;
    const moved = side === "left" ? event.clientX - x : x - event.clientX;
    drag.current.width = fit(from + moved);
    show(drag.current.width);
  };
  // Also when the button is released outside the window, or the system takes the pointer.
  const release = () => {
    if (!drag.current) return;
    const { from, width: chosen } = drag.current;
    drag.current = null;
    // A click changes nothing. It may be that the window has no room for the width that was saved.
    if (chosen === from) show(width);
    else controller.setPanelWidth(name, chosen);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const now = fit(width);
    const wider = side === "left" ? STEP : -STEP;
    const targets: Record<string, number | null> = {
      ArrowRight: fit(now + wider),
      ArrowLeft: fit(now - wider),
      Home: min,
      End: fit(max),
      Enter: null,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    if (target !== now) controller.setPanelWidth(name, target);
  };

  const separator = (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take the focus, nor have a value
    <div
      ref={edge}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={`Width of ${label}`}
      aria-controls={id}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      title="Drag to change the width. Double click, or press Enter, to restore it."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={release}
      // It would select text, and take the focus from where the user types.
      onMouseDown={(event: MouseEvent) => event.preventDefault()}
      onDoubleClick={() => controller.setPanelWidth(name, null)}
      onKeyDown={onKeyDown}
      className={classes(
        // It has no width of its own. What can be grabbed keeps clear of the scroll bar on its left.
        "relative z-10 w-0 shrink-0 cursor-col-resize touch-none before:absolute before:inset-y-0 before:-left-px before:w-0.5 before:transition-colors after:absolute after:inset-y-0 after:-left-0.5 after:w-2 hover:before:bg-ink-3 focus-visible:outline-none focus-visible:before:bg-focus active:before:bg-focus",
        edgeClassName,
      )}
    />
  );
  return (
    <>
      {side === "right" && separator}
      <aside
        ref={panel}
        id={id}
        aria-label={label}
        style={{ "--width": cssWidth(name, width) } as CSSProperties}
        className={classes("w-(--width) shrink-0", className)}
      >
        {children}
      </aside>
      {side === "left" && separator}
    </>
  );
}
