import { Minus, Plus } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useId, useRef } from "react";
import {
  addPoint,
  changePoint,
  colourOf,
  MAX_POINTS,
  type Point,
  removePoint,
  type Theme,
} from "../../lib/theme.ts";
import { IconButton } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";

/** Of the circle that holds the points, in pixels. The pad is a little larger. */
const RADIUS = 92;

/** The angle around the centre is the hue, and the distance from it is the saturation. */
export function Pad({
  theme,
  selected,
  onSelect,
  onChange,
}: {
  theme: Theme;
  selected: number;
  onSelect: (index: number) => void;
  onChange: (theme: Theme) => void;
}) {
  const help = useId();
  return (
    <div className="dots relative h-[228px] shrink-0 rounded-tab border border-line bg-(image:--page-fill)">
      <p id={help} hidden>
        Left and right change the hue, up and down the lightness, and up and down with Shift the
        saturation.
      </p>
      {theme.points.map((point, index) => (
        <Handle
          // biome-ignore lint/suspicious/noArrayIndexKey: a point is its position in the list
          key={index}
          name={`Colour ${index + 1}`}
          help={help}
          point={point}
          isFirst={index === 0}
          isSelected={index === selected}
          onSelect={() => onSelect(index)}
          onChange={(change) => onChange(changePoint(theme, index, change))}
        />
      ))}
      <div className="absolute inset-x-0 bottom-1 flex justify-between px-1">
        <IconButton
          label="Remove a colour"
          disabled={theme.points.length === 1}
          onClick={() => onChange(removePoint(theme))}
        >
          <Minus size={16} />
        </IconButton>
        <IconButton
          label="Add a colour"
          disabled={theme.points.length === MAX_POINTS}
          onClick={() => {
            onSelect(theme.points.length);
            onChange(addPoint(theme));
          }}
        >
          <Plus size={16} />
        </IconButton>
      </div>
    </div>
  );
}

function Handle({
  name,
  help,
  point,
  isFirst,
  isSelected,
  onSelect,
  onChange,
}: {
  name: string;
  help: string;
  point: Point;
  isFirst: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onChange: (change: Partial<Point>) => void;
}) {
  /**
   * Where the pointer would be if the point were at the centre of the pad. Null when it is not being
   * dragged. Measured once: each time costs as much as drawing, because the colours just changed.
   */
  const grip = useRef<{ x: number; y: number } | null>(null);
  const angle = (point.hue * Math.PI) / 180;
  const at = {
    x: Math.cos(angle) * point.saturation * RADIUS,
    y: Math.sin(angle) * point.saturation * RADIUS,
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = {
      x: event.clientX - at.x,
      y: event.clientY - at.y,
    };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!grip.current) return;
    const x = event.clientX - grip.current.x;
    const y = event.clientY - grip.current.y;
    const saturation = Math.min(1, Math.hypot(x, y) / RADIUS);
    // The centre has no angle: the colour keeps the hue it had.
    const hue = saturation < 0.01 ? point.hue : ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    onChange({ hue, saturation });
  };
  const release = () => {
    grip.current = null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { hue, saturation, lightness } = point;
    const nudged = (value: number, by: number) =>
      Math.min(1, Math.max(0, Math.round((value + by) * 100) / 100));
    const vertical = (by: number): Partial<Point> =>
      event.shiftKey
        ? { saturation: nudged(saturation, by) }
        : { lightness: nudged(lightness, by) };
    const changes: Record<string, () => Partial<Point>> = {
      ArrowLeft: () => ({ hue: (Math.round(hue) + 355) % 360 }),
      ArrowRight: () => ({ hue: (Math.round(hue) + 5) % 360 }),
      ArrowUp: () => vertical(0.02),
      ArrowDown: () => vertical(-0.02),
    };
    const change = changes[event.key];
    if (!change) return;
    event.preventDefault();
    onChange(change());
  };

  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={name}
      aria-describedby={help}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(point.hue)}
      aria-valuetext={`Hue ${Math.round(point.hue)}°, saturation ${percent(point.saturation)}, lightness ${percent(point.lightness)}`}
      onFocus={onSelect}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onKeyDown={onKeyDown}
      style={{
        backgroundColor: colourOf(point),
        transform: `translate(calc(${at.x}px - 50%), calc(${at.y}px - 50%))`,
      }}
      className={classes(
        "absolute top-1/2 left-1/2 cursor-grab touch-none rounded-pill border-2 shadow-float active:cursor-grabbing",
        isFirst ? "z-10 size-8" : "size-[22px]",
        isSelected ? "border-ink" : "border-ink-3",
      )}
    />
  );
}
