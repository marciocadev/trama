import { ChevronLeft, ChevronRight } from "lucide-react";
import { type KeyboardEvent, useRef } from "react";
import { chooseSwatch, colourOf, SWATCHES, swatchOf, type Theme } from "../../lib/theme.ts";
import { classes } from "../../ui/classes.ts";

const ARROW =
  "grid h-7 w-5 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-fill-hover hover:text-ink";

export function Swatches({ theme, onChange }: { theme: Theme; onChange: (theme: Theme) => void }) {
  const group = useRef<HTMLDivElement>(null);
  const chosen = swatchOf(theme);

  const choose = (index: number) => {
    const swatch = SWATCHES[index];
    if (swatch) onChange(chooseSwatch(theme, swatch));
  };
  /** Goes round at the ends. */
  const beside = (by: 1 | -1) => {
    const from = chosen === -1 && by === -1 ? 0 : chosen;
    return (from + by + SWATCHES.length) % SWATCHES.length;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const targets: Record<string, number> = {
      ArrowLeft: beside(-1),
      ArrowUp: beside(-1),
      ArrowRight: beside(1),
      ArrowDown: beside(1),
      Home: 0,
      End: SWATCHES.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    choose(target);
    group.current?.querySelectorAll<HTMLElement>("[role=radio]")[target]?.focus();
  };

  return (
    <div className="-mx-1 flex items-center">
      <button
        type="button"
        aria-label="Previous colour"
        title="Previous colour"
        className={ARROW}
        onClick={() => choose(beside(-1))}
      >
        <ChevronLeft size={14} />
      </button>
      <div
        ref={group}
        role="radiogroup"
        aria-label="Ready colours"
        onKeyDown={onKeyDown}
        className="flex flex-1 justify-between px-0.5"
      >
        {SWATCHES.map((swatch, index) => (
          // biome-ignore lint/a11y/useSemanticElements: an input cannot be a round colour
          <button
            key={swatch.name}
            type="button"
            role="radio"
            aria-checked={index === chosen}
            aria-label={swatch.name}
            title={swatch.name}
            tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
            onClick={() => choose(index)}
            style={{ backgroundColor: colourOf(swatch) }}
            className={classes(
              "size-4 rounded-pill",
              index === chosen && "ring-2 ring-ink ring-offset-2 ring-offset-raised",
            )}
          />
        ))}
      </div>
      <button
        type="button"
        aria-label="Next colour"
        title="Next colour"
        className={ARROW}
        onClick={() => choose(beside(1))}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );
}
