/** The size of the drawing. On screen it is a little smaller, with the thumb of `bare-range`. */
const WIDTH = 193;
const HEIGHT = 40;
const THUMB = 18;
const LENGTH = 33.75;
/** Where the first wave is at its lowest. */
const LOW = 8.75;
/** How far the line goes from the middle. */
const CALM = 2;
const TALLEST = 12.5;

/** Before the thumb the wave is lit, and gets taller as the value grows. After it, it stays calm. */
export function IntensitySlider({
  value,
  colour,
  onChange,
}: {
  value: number;
  /** Of the lit part. */
  colour: string | undefined;
  onChange: (value: number) => void;
}) {
  const thumb = THUMB / 2 + value * (WIDTH - THUMB);
  return (
    <div className="relative h-9 w-[174px]">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 fill-none"
      >
        <rect y={HEIGHT / 2 - 5} width={WIDTH} height={10} rx={5} className="fill-fill-hover" />
        <path d={wave(thumb, WIDTH - 2, CALM)} strokeWidth={2} className="stroke-ink-3/50" />
        <path
          d={wave(2, thumb, CALM + (TALLEST - CALM) * value)}
          strokeWidth={3.75}
          style={{ stroke: colour }}
        />
      </svg>
      <input
        type="range"
        aria-label="Intensity"
        title="Intensity"
        min={0}
        max={100}
        value={Math.round(value * 100)}
        aria-valuetext={`${Math.round(value * 100)}%`}
        onChange={(event) => onChange(event.target.valueAsNumber / 100)}
        className="bare-range absolute inset-0 size-full rounded-control"
      />
    </div>
  );
}

function wave(from: number, to: number, height: number): string {
  const points: string[] = [];
  for (let x = from; x < to + 1; x += 1) {
    const here = Math.min(x, to);
    const y = HEIGHT / 2 + Math.cos(((here - LOW) / LENGTH) * 2 * Math.PI) * height;
    points.push(`${here.toFixed(1)} ${y.toFixed(1)}`);
  }
  return `M${points.join("L")}`;
}
