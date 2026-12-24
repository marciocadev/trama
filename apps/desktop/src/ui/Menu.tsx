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
  /** Shown below the label, over as many lines as it needs. */
  detail?: string;
  icon?: ReactNode;
  /** Makes the item a choice. Leave it out for an action. */
  checked?: boolean;
  disabled?: boolean;
  /** Draws a line above the item. */
  separated?: boolean;
  /** Items in a row with the same one are a column, with it as the heading. */
  group?: string;
  /** Keeps the group in the column of the one before. */
  below?: boolean;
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
const COLUMN =
  "overflow-y-auto not-first:ml-1 not-first:border-l not-first:border-line-soft not-first:pl-1";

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
  const columns = inColumns(items);
  const close = useRef(onClose);
  close.current = onClose;

  // Below the button, or above it when there is more room there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: more items need another place
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const button = trigger.getBoundingClientRect();
    element.style.maxHeight = "";
    const { width, height } = element.getBoundingClientRect();
    const below = window.innerHeight - button.bottom - GAP - MARGIN;
    const above = button.top - GAP - MARGIN;
    const goesUp = height > below && above > below;
    element.style.maxHeight = `${goesUp ? above : below}px`;
    element.style.top = `${goesUp ? Math.max(MARGIN, button.top - GAP - height) : button.bottom + GAP}px`;
    const left = align === "start" ? button.left : button.right - width;
    element.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))}px`;
  }, [align, trigger, items.length]);

  useLayoutEffect(() => {
    if (list.current) choiceIn(list.current)?.focus();
  }, []);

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
    const target = enabled[targets[event.key] ?? -1] ?? nextColumn(event);
    if (target) {
      event.preventDefault();
      target.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    } else if ((event.ctrlKey || event.metaKey) && event.key.length === 1) {
      // A shortcut. The menu would cover what it opens.
      onClose(true);
    }
  };

  const drawItem = (item: MenuItem) => (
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
        "flex min-h-8 w-full items-center gap-2 rounded-control px-2 text-left text-ink-2 focus:bg-fill-hover focus:text-ink focus:outline-none disabled:text-ink-3/60",
        item.detail && "items-start py-1.5 [&>svg]:mt-0.5",
        item.separated &&
          "relative mt-[9px] before:absolute before:inset-x-1 before:-top-[5px] before:h-px before:bg-line-soft",
      )}
    >
      {item.icon}
      <span className="min-w-0 flex-1 truncate">
        {item.label}
        {item.detail && (
          // As wide as the column, and never the reason for its width.
          <span className="mt-0.5 block w-0 min-w-full text-small whitespace-normal text-ink-3">
            {item.detail}
          </span>
        )}
      </span>
      {item.hint && <span className="shrink-0 pl-3 text-small text-ink-3">{item.hint}</span>}
      {item.checked && <Check size={14} aria-hidden="true" />}
    </button>
  );

  return (
    <div
      ref={list}
      id={id}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={classes(
        "fixed z-50 min-w-[180px] rounded-tab border border-line bg-raised p-1 shadow-float",
        // Each column scrolls alone, so that the others stay in sight.
        columns.length > 1 ? "flex" : "max-w-[360px] overflow-y-auto",
      )}
    >
      {columns.map((groups) =>
        groups[0]?.name === undefined ? (
          groups.flatMap(({ items }) => items.map(drawItem))
        ) : (
          <div
            key={groups[0].name}
            data-column
            className={classes(
              COLUMN,
              groups.some(({ items }) => items.some(({ detail }) => detail))
                ? "min-w-[232px]"
                : "min-w-[140px]",
            )}
          >
            {groups.map(({ name, items }) => (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset is for a form
              <div key={name} role="group" aria-label={name} className="not-first:mt-1">
                <p
                  aria-hidden="true"
                  className="px-2 pt-1.5 pb-1 text-small font-semibold text-ink-3"
                >
                  {name}
                </p>
                {items.map(drawItem)}
              </div>
            ))}
          </div>
        ),
      )}
    </div>
  );
}

/** Where the keys that go sideways lead: to the choice in the column beside. */
function nextColumn({ key, currentTarget }: KeyboardEvent<HTMLDivElement>): HTMLElement | null {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const column = currentTarget.querySelector("[data-column]:focus-within");
  const beside = key === "ArrowLeft" ? column?.previousElementSibling : column?.nextElementSibling;
  return beside instanceof HTMLElement ? choiceIn(beside) : null;
}

/** What is chosen there, or the first item when nothing is. */
function choiceIn(element: HTMLElement): HTMLElement | null {
  const enabled = [...element.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")];
  return enabled.find((item) => item.ariaChecked === "true") ?? enabled[0] ?? null;
}

type Group = { name: string | undefined; items: MenuItem[] };

function inColumns(items: readonly MenuItem[]): Group[][] {
  const columns: Group[][] = [];
  for (const item of items) {
    const column = columns.at(-1);
    const last = column?.at(-1);
    if (last && last.name === item.group) last.items.push(item);
    else if (column && item.below) column.push({ name: item.group, items: [item] });
    else columns.push([{ name: item.group, items: [item] }]);
  }
  return columns;
}
