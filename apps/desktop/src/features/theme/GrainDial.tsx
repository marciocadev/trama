import { type KeyboardEvent, type PointerEvent, useRef } from "react";

/** The size of the drawing, on the same scale as the slider beside it. */
const SIZE = 50;
const MIDDLE = SIZE / 2;
const DOTS = 20;
/** Of the circle of dots, where the mark goes round. */
const RADIUS = 20;

/** Zero is at the top, and it grows clockwise. The mark lights up the dots that it leaves behind. */
export function GrainDial({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  /** The centre of the dial while it is being dragged. */
  const centre = useRef<{ x: number; y: number } | null>(null);
  const lit = Math.round(value * DOTS);

  const turnAt = ({ clientX, clientY }: PointerEvent, { x, y }: { x: number; y: number }) =>
    (Math.atan2(clientX - x, y - clientY) / (2 * Math.PI) + 1) % 1;
  const change = (next: number) => onChange(Math.round(Math.min(1, Math.max(0, next)) * 100) / 100);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const box = event.currentTarget.getBoundingClientRect();
    centre.current = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    change(turnAt(event, centre.current));
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!centre.current) return;
    const turn = turnAt(event, centre.current);
    // Going past the top stops there, and does not jump to the other end.
    if (Math.abs(turn - value) > 0.5) change(value > 0.5 ? 1 : 0);
    else change(turn);
  };
  const release = () => {
    centre.current = null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const targets: Record<string, number> = {
      ArrowUp: value + 1 / DOTS,
      ArrowRight: value + 1 / DOTS,
      ArrowDown: value - 1 / DOTS,
      ArrowLeft: value - 1 / DOTS,
      PageUp: value + 0.2,
      PageDown: value - 0.2,
      Home: 0,
      End: 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    change(target);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Grain"
      title="Grain"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={`${Math.round(value * 100)}%`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onKeyDown={onKeyDown}
      className="size-[45px] shrink-0 touch-none rounded-pill"
    >
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
        {Array.from({ length: DOTS }, (_, index) => (
          <circle
            // biome-ignore lint/suspicious/noArrayIndexKey: the dots never move
            key={index}
            cx={MIDDLE}
            cy={MIDDLE - RADIUS}
            r={1.5}
            transform={`rotate(${(index * 360) / DOTS} ${MIDDLE} ${MIDDLE})`}
            className={index < lit ? "fill-ink" : "fill-ink-3/50"}
          />
        ))}
        <circle cx={MIDDLE} cy={MIDDLE} r={12} className="fill-none stroke-ink-3/50" />
        <rect
          x={MIDDLE - 2.5}
          y={MIDDLE - RADIUS - 5}
          width={5}
          height={10}
          rx={2.5}
          transform={`rotate(${value * 360} ${MIDDLE} ${MIDDLE})`}
          className="fill-ink"
        />
      </svg>
    </div>
  );
}
