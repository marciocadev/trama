/** The colours that the user chose, and the tokens of `tokens.css` that they replace. */
import { z } from "zod";
import {
  contrast,
  fromHex,
  fromHsl,
  fromLch,
  type Lch,
  luminance,
  over,
  type Rgb,
  toHex,
  toHsl,
  toLch,
} from "./colour.ts";

const Share = z.number().min(0).max(1);
const Point = z.object({
  /** In degrees. It is the angle on the pad, and the saturation is the distance from the centre. */
  hue: z.number().min(0).max(360),
  saturation: Share,
  lightness: Share,
});
export const Theme = z.object({
  points: z.array(Point).min(1).max(3),
  /** How strongly the colours cover the neutral base. */
  intensity: Share,
  /** How much texture is drawn over the colours. */
  grain: Share,
});
export type Point = z.infer<typeof Point>;
export type Theme = z.infer<typeof Theme>;

export const MAX_POINTS = 3;

/** The colour of the look without a theme. */
const PINK = { name: "Pink", hue: 349, saturation: 0.5, lightness: 0.65 };

export const SWATCHES: readonly (Point & { name: string })[] = [
  { name: "Grey", hue: 0, saturation: 0, lightness: 0.6 },
  PINK,
  { name: "Red", hue: 356, saturation: 0.68, lightness: 0.58 },
  { name: "Orange", hue: 24, saturation: 0.78, lightness: 0.58 },
  { name: "Yellow", hue: 46, saturation: 0.76, lightness: 0.58 },
  { name: "Green", hue: 146, saturation: 0.42, lightness: 0.5 },
  { name: "Blue", hue: 212, saturation: 0.7, lightness: 0.6 },
  { name: "Purple", hue: 262, saturation: 0.62, lightness: 0.66 },
  { name: "Plum", hue: 314, saturation: 0.36, lightness: 0.44 },
];

/**
 * What the editor shows while there is no theme: the same look, so the first change does not make the
 * window jump.
 */
export const START: Theme = {
  points: [{ hue: PINK.hue, saturation: PINK.saturation, lightness: PINK.lightness }],
  intensity: 0.6,
  grain: 0,
};

/** A new point goes to a side of the first one, close enough to go well with it. */
const SIDES = [0, 40, -40];

const turn = (hue: number, by: number) => (((hue + by) % 360) + 360) % 360;

/** The other points turn with the first one, so the colours keep their relation. */
export function changePoint(theme: Theme, index: number, change: Partial<Point>): Theme {
  const before = theme.points[index];
  if (!before) return theme;
  const by = index === 0 && change.hue !== undefined ? change.hue - before.hue : 0;
  const points = theme.points.map((point, at) =>
    at === index ? { ...point, ...change } : { ...point, hue: turn(point.hue, by) },
  );
  return { ...theme, points };
}

export function addPoint(theme: Theme): Theme {
  const [first] = theme.points;
  if (!first || theme.points.length >= MAX_POINTS) return theme;
  const hue = turn(first.hue, SIDES[theme.points.length] ?? 0);
  return { ...theme, points: [...theme.points, { ...first, hue }] };
}

export function removePoint(theme: Theme): Theme {
  return theme.points.length === 1 ? theme : { ...theme, points: theme.points.slice(0, -1) };
}

/** Every point takes the saturation and the lightness of the swatch: grey leaves no colour behind. */
export function chooseSwatch(theme: Theme, { hue, saturation, lightness }: Point): Theme {
  const turned = changePoint(theme, 0, { hue });
  return { ...turned, points: turned.points.map((p) => ({ ...p, saturation, lightness })) };
}

/** -1 when the first point is none of them. */
export function swatchOf(theme: Theme): number {
  const [first] = theme.points;
  return SWATCHES.findIndex(
    ({ hue, saturation, lightness }) =>
      first?.hue === hue && first.saturation === saturation && first.lightness === lightness,
  );
}

export const colourOf = ({ hue, saturation, lightness }: Point): string =>
  toHex(fromHsl(hue, saturation, lightness));

/** The colour of a point, as light as it takes to see it on a card. */
export function glowOf({ hue, saturation, lightness }: Point): string {
  const [, chroma, angle] = toLch(fromHsl(hue, saturation, lightness));
  return toHex(fromLch([0.8, chroma * 0.7, angle]));
}

/** Null when the text is not a colour. A grey keeps the hue that the point had. */
export function pointFromHex(text: string, before: Point): Point | null {
  const rgb = fromHex(text);
  if (!rgb) return null;
  const [hue, saturation, lightness] = toHsl(rgb);
  return { hue: saturation === 0 ? before.hue : hue, saturation, lightness };
}

/** The intensities at which the surfaces are known. Between two of them they change evenly. */
const STEPS = [0, 0.6, 1] as const;
type Known = readonly [number, number, number];
/** `lightness` for a point as light as `MIDDLE`, and `chroma` as a part of the chroma of the point. */
type Surface = { lightness: Known; chroma: Known };
const MIDDLE = 0.67;
/**
 * Muted without intensity, the look of `tokens.css` a little after the middle, and vivid at the end.
 * The cards are not here: they stay neutral, and stand out on any colour.
 */
const FRAME = [
  { lightness: [0.358, 0.283, 0.583], chroma: [0.23, 0.21, 0.78] },
  { lightness: [0.353, 0.333, 0.57], chroma: [0.22, 0.09, 0.76] },
] satisfies Surface[];
const PAGE = [
  { lightness: [0.271, 0.232, 0.393], chroma: [0.13, 0.12, 0.42] },
  { lightness: [0.271, 0.259, 0.393], chroma: [0.13, 0.05, 0.42] },
] satisfies Surface[];
const PINNED: Surface = { lightness: [0.43, 0.364, 0.558], chroma: [0.2, 0.18, 0.74] };
const TAB_HOVER: Surface = { lightness: [0.394, 0.326, 0.57], chroma: [0.22, 0.19, 0.76] };
const LINE_CHROMA: Known = [0.05, 0.05, 0.2];
/** How much of the lightness of a point its surfaces take. */
const FOLLOWS: Known = [0.1, 0.1, 0.5];
const DARKEST = 0.14;

/** `--raised` and `--raised-2`, which every theme leaves as they are. */
const CARDS: Rgb[] = [
  [45 / 255, 45 / 255, 45 / 255],
  [56 / 255, 54 / 255, 56 / 255],
];
/** The colours that carry meaning, which every theme leaves as they are. Code has them too. */
const MEANINGS = {
  asked: "#e0a9c8",
  inferred: "#e3b95f",
  constraint: "#a9bccb",
  running: "#8ab6f5",
  done: "#7fcb95",
  alert: "#f5919a",
};
/** What a diff paints over a line that changed, and once more over the words that did. */
const LINE_TINT = 0.12;
const WORD_TINT = 0.2;
/** What `--fill-hover` adds to a surface under the pointer. */
const HOVER = 0.07;
const WHITE: Rgb = [1, 1, 1];
const pointed = (surfaces: Rgb[]) => surfaces.map((rgb) => over(WHITE, HOVER, rgb));

/** What WCAG asks for text and for shapes, and a little more: the values are rounded to a colour. */
const TEXT = 4.6;
const SHAPE = 3.1;

const isUnderText = (rgb: Rgb) => contrast(WHITE, rgb) >= TEXT + 0.1;
const isUnderPointedText = (rgb: Rgb) => isUnderText(over(WHITE, HOVER, rgb));
/** A page any lighter would make the colours that carry meaning hard to read. */
const isPage = (rgb: Rgb) => luminance(rgb) <= 0.053;

/** The values that a theme gives to the tokens, by name and without the `--`. */
export function tokensOf(theme: Theme): Record<string, string> {
  const { intensity, grain } = theme;
  const colours = theme.points.map((p) => toLch(fromHsl(p.hue, p.saturation, p.lightness)));
  const [first] = colours;
  if (!first) return {};

  const now = ([none, middle, full]: Known) =>
    intensity <= STEPS[1]
      ? between(none, middle, intensity / STEPS[1])
      : between(middle, full, (intensity - STEPS[1]) / (STEPS[2] - STEPS[1]));
  const lchOf = (surface: Surface, [lightness, chroma, hue]: Lch): Lch => [
    Math.max(DARKEST, now(surface.lightness) + (lightness - MIDDLE) * now(FOLLOWS)),
    chroma * now(surface.chroma),
    hue,
  ];
  /** The colours go from top to bottom in the order of the points. */
  const stops = ([top, bottom]: Surface[], isDark: (rgb: Rgb) => boolean): Rgb[] => {
    if (!top || !bottom) return [];
    const all = colours.length === 1 ? [first, first] : colours;
    return all.map((colour, index) => {
      const [a, b] = [lchOf(top, colour), lchOf(bottom, colour)];
      const at = index / (all.length - 1);
      return darkened([between(a[0], b[0], at), between(a[1], b[1], at), a[2]], isDark);
    });
  };

  const frame = stops(FRAME, isUnderText);
  const page = stops(PAGE, isPage);
  const [frameA, frameB] = [frame[0], frame.at(-1)];
  const [pageA, pageB] = [page[0], page.at(-1)];
  if (!frameA || !frameB || !pageA || !pageB) return {};
  const pinned = darkened(lchOf(PINNED, first), isUnderPointedText);
  const tabHover = darkened(lchOf(TAB_HOVER, first), isUnderText);
  const bar = [...frame, pinned, tabHover];
  const content = [...page, ...CARDS];

  /** A light colour with a hint of the first point, as light as `least` asks on `surfaces`. */
  const light = (lightness: number, hint: number, surfaces: Rgb[], least: number): string => {
    const chroma = Math.min(first[1] * intensity * hint, 0.13);
    return toHex(lightened([lightness, chroma, first[2]], surfaces, least));
  };
  const changed = page.flatMap((under) =>
    [MEANINGS.done, MEANINGS.alert].map((hex) => {
      const tint = fromHex(hex) ?? WHITE;
      return over(tint, WORD_TINT, over(tint, LINE_TINT, under));
    }),
  );
  /** The same colour, as light as it takes to read it in a line that changed. */
  const inChange = Object.entries(MEANINGS).map(([name, hex]) => [
    `change-${name}`,
    toHex(lightened(toLch(fromHex(hex) ?? WHITE), changed, TEXT)),
  ]);
  const lightestPage = Math.max(...page.map((rgb) => toLch(rgb)[0]));

  return {
    "frame-a": toHex(frameA),
    "frame-b": toHex(frameB),
    "page-a": toHex(pageA),
    "page-b": toHex(pageB),
    pinned: toHex(pinned),
    "tab-hover": toHex(tabHover),
    // Always as far from the page as it is without a theme, or a little less.
    line: toHex(
      fromLch([Math.max(0.397, lightestPage + 0.13), first[1] * now(LINE_CHROMA), first[2]]),
    ),
    "ink-2": light(0.85, 0.05, pointed(content), TEXT),
    "ink-3": light(0.741, 0.05, [...page, ...pointed([...page, CARDS[0] ?? WHITE])], TEXT),
    // The frame gets much lighter than the page, so what is on it has its own colours.
    "frame-ink-2": light(0.85, 0.05, bar, TEXT),
    // Only for icons, and they take the white under the pointer.
    "frame-ink-3": light(0.741, 0.05, bar, SHAPE),
    "frame-focus": light(0.795, 1.1, bar, SHAPE),
    action: light(0.891, 0.38, content, TEXT),
    "on-action": toHex(fromLch([0.242, first[1] * intensity * 0.4, first[2]])),
    focus: light(0.795, 1.1, content, SHAPE),
    link: light(0.623, 0.12, page, SHAPE),
    ...Object.fromEntries(inChange),
    "change-ink-2": light(0.85, 0.05, changed, TEXT),
    "change-ink-3": light(0.741, 0.05, changed, TEXT),
    "frame-fill": fill(frame, grain),
    "page-fill": fill(page, grain),
    "tab-fill": grain === 0 ? "none" : fill([pageA, pageA], grain),
  };
}

const between = (a: number, b: number, at: number) => a + (b - a) * at;

/**
 * A gradient from top to bottom, with the texture on it. An image in a background has no opacity of
 * its own, so the colours are drawn again over the texture, and let through as much as `grain` says.
 */
function fill(colours: Rgb[], grain: number): string {
  const gradient = (alpha: number) => {
    const stops = colours.map((rgb) => {
      const channels = rgb.map((c) => Math.round(c * 255)).join(" ");
      return alpha === 1 ? toHex(rgb) : `rgb(${channels} / ${Number(alpha.toFixed(3))})`;
    });
    return `linear-gradient(in oklab, ${stops.join(", ")})`;
  };
  if (grain === 0) return gradient(1);
  return [gradient(1 - grain), "var(--grain)", gradient(1)].join(", ");
}

function darkened([lightness, chroma, hue]: Lch, isDark: (rgb: Rgb) => boolean): Rgb {
  let rgb = fromLch([lightness, chroma, hue]);
  for (let l = lightness; !isDark(rgb) && l > 0; l -= 0.004) rgb = fromLch([l, chroma, hue]);
  return rgb;
}

function lightened([lightness, chroma, hue]: Lch, surfaces: Rgb[], least: number): Rgb {
  const isClear = (rgb: Rgb) => surfaces.every((surface) => contrast(rgb, surface) >= least);
  for (let l = lightness; l < 1; l += 0.01) {
    const rgb = fromLch([l, chroma, hue]);
    if (isClear(rgb)) return rgb;
  }
  return WHITE;
}

/** Null brings back the values of `tokens.css`. Only what changed is written. */
export function paintTheme(style: CSSStyleDeclaration, theme: Theme | null): void {
  const tokens = tokensOf(theme ?? START);
  for (const [name, value] of Object.entries(tokens)) {
    if (theme === null) style.removeProperty(`--${name}`);
    else if (style.getPropertyValue(`--${name}`) !== value) style.setProperty(`--${name}`, value);
  }
}
