import { X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useApp, useController } from "../../app/controller.ts";
import { useStore } from "../../lib/store.ts";
import { changePoint, colourOf, glowOf, type Point, pointFromHex, START } from "../../lib/theme.ts";
import { IconButton, Pill } from "../../ui/Button.tsx";
import { GrainDial } from "./GrainDial.tsx";
import { IntensitySlider } from "./IntensitySlider.tsx";
import { Pad } from "./Pad.tsx";
import { Swatches } from "./Swatches.tsx";

export function ThemePanel() {
  const open = useApp(({ themeOpen }) => themeOpen);
  return open ? <Editor /> : null;
}

/** Not modal: the user goes around the app to see the colours everywhere. */
function Editor() {
  const controller = useController();
  const { current } = useStore(controller.theme);
  const theme = current ?? START;
  const [chosen, setChosen] = useState(0);
  const selected = Math.min(chosen, theme.points.length - 1);
  const [first] = theme.points;
  const point = theme.points[selected];

  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.querySelector<HTMLElement>("[role=slider]")?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    controller.showTheme(false);
  };

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Theme"
      onKeyDown={onKeyDown}
      className="fixed top-[46px] left-[9px] z-40 flex max-h-[calc(100%-55px)] w-[262px] flex-col gap-3 overflow-y-auto rounded-panel border border-line bg-raised p-4 pt-2 shadow-float"
    >
      <div className="-mr-2 flex items-center justify-between">
        <h2 className="font-semibold">Theme</h2>
        <IconButton label="Close the theme" onClick={() => controller.showTheme(false)}>
          <X size={16} />
        </IconButton>
      </div>
      <Pad
        theme={theme}
        selected={selected}
        onSelect={setChosen}
        onChange={(changed) => controller.setTheme(changed)}
      />
      {point && (
        <HexField
          key={selected}
          label={`Colour ${selected + 1}`}
          point={point}
          onChange={(change) => controller.setTheme(changePoint(theme, selected, change))}
        />
      )}
      <Swatches theme={theme} onChange={controller.setTheme} />
      <div className="flex items-center justify-between">
        <IntensitySlider
          value={theme.intensity}
          colour={first ? glowOf(first) : undefined}
          onChange={(intensity) => controller.setTheme({ ...theme, intensity })}
        />
        <GrainDial
          value={theme.grain}
          onChange={(grain) => controller.setTheme({ ...theme, grain })}
        />
      </div>
      <Pill disabled={current === null} onClick={() => controller.setTheme(null)}>
        Reset
      </Pill>
    </div>
  );
}

function HexField({
  label,
  point,
  onChange,
}: {
  label: string;
  point: Point;
  onChange: (point: Point) => void;
}) {
  /** What the user is typing. Null shows the colour of the point. */
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="flex items-center justify-between text-small text-ink-2">
      {label}
      <input
        value={text ?? colourOf(point)}
        spellCheck={false}
        maxLength={7}
        aria-invalid={text !== null && pointFromHex(text, point) === null}
        onChange={(event) => {
          setText(event.target.value);
          const typed = pointFromHex(event.target.value, point);
          if (typed) onChange(typed);
        }}
        onBlur={() => setText(null)}
        className="h-7 w-[84px] rounded-control border border-line bg-transparent px-2 font-mono text-small text-ink select-text focus:border-ink-3 focus:outline-none aria-invalid:border-alert"
      />
    </label>
  );
}
