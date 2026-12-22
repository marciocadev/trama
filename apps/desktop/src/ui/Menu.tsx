import { Check } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { classes } from "./classes.ts";

export type MenuItem = {
  key: string;
  label: ReactNode;
  /** Shown at the end of the line, such as a shortcut. */
  hint?: string;
  icon?: ReactNode;
  /** Makes the item a choice. Leave it out for an action. */
  checked?: boolean;
  disabled?: boolean;
  /** Draws a line above the item. */
  separated?: boolean;
  onSelect: () => void;
};

type Props = {
  label: string;
  title?: string;
  items: readonly MenuItem[];
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  className?: string;
  disabled?: boolean;
  children: ReactNode;
};

const GAP = 6;
const MARGIN = 8;

export function Menu({
  label,
  title,
  items,
  align = "start",
  className,
  disabled,
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={title}
        disabled={disabled}
        className={className}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" || open) return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </button>
      {open &&
        trigger.current &&
        createPortal(
          <MenuList
            id={id}
            label={label}
            items={items}
            align={align}
            trigger={trigger.current}
            onClose={close}
          />,
          document.body,
        )}
    </>
  );
}

function MenuList({
  id,
  label,
  items,
  align,
  trigger,
  onClose,
}: {
  id: string;
  label: string;
  items: readonly MenuItem[];
  align: "start" | "end";
  trigger: HTMLButtonElement;
  onClose: (restoreFocus: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Below the button, or above it when there is more room there.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const button = trigger.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const below = window.innerHeight - button.bottom - GAP - MARGIN;
    const above = button.top - GAP - MARGIN;
    const goesUp = height > below && above > below;
    element.style.maxHeight = `${goesUp ? above : below}px`;
    element.style.top = `${goesUp ? Math.max(MARGIN, button.top - GAP - height) : button.bottom + GAP}px`;
    const left = align === "start" ? button.left : button.right - width;
    element.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))}px`;
    const enabled = [...element.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")];
    (enabled.find((item) => item.ariaChecked === "true") ?? enabled[0])?.focus();
  }, [align, trigger]);

  useEffect(() => {
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!(target instanceof Node)) return;
      if (!list.current?.contains(target) && !trigger.contains(target)) close.current(false);
    };
    const onLeave = () => close.current(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onLeave);
    window.addEventListener("blur", onLeave);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onLeave);
      window.removeEventListener("blur", onLeave);
    };
  }, [trigger]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabled = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)"),
    ];
    const index = enabled.findIndex((item) => item.matches(":focus"));
    const targets: Record<string, number> = {
      ArrowDown: (index + 1) % enabled.length,
      ArrowUp: (index - 1 + enabled.length) % enabled.length,
      Home: 0,
      End: enabled.length - 1,
    };
    const target = targets[event.key];
    if (target !== undefined) {
      event.preventDefault();
      enabled[target]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };

  return (
    <div
      ref={list}
      id={id}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed z-50 max-w-[360px] min-w-[180px] overflow-y-auto rounded-tab border border-line bg-raised p-1 shadow-float"
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role={item.checked === undefined ? "menuitem" : "menuitemradio"}
          {...(item.checked === undefined ? {} : { "aria-checked": item.checked })}
          disabled={item.disabled}
          tabIndex={-1}
          onPointerMove={(event) => event.currentTarget.focus()}
          onClick={() => {
            onClose(true);
            item.onSelect();
          }}
          className={classes(
            "flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-ink-2 focus:bg-fill-hover focus:text-ink focus:outline-none disabled:text-ink-3/60",
            item.separated &&
              "relative mt-[9px] before:absolute before:inset-x-1 before:-top-[5px] before:h-px before:bg-line-soft",
          )}
        >
          {item.icon}
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.hint && <span className="pl-3 text-small text-ink-3">{item.hint}</span>}
          {item.checked && <Check size={14} aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
