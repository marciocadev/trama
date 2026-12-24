import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { contrast, fromHex, over, type Rgb } from "../src/lib/colour.ts";
import { loadSettings } from "../src/lib/settings.ts";
import {
  addPoint,
  changePoint,
  chooseSwatch,
  colourOf,
  type Point,
  pointFromHex,
  removePoint,
  START,
  SWATCHES,
  swatchOf,
  type Theme,
  tokensOf,
} from "../src/lib/theme.ts";

const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const TODAY = Object.fromEntries(
  [...css.matchAll(/--([\w-]+): (#[\da-f]{6});/g)].map(([, name, value]) => [name, value]),
);
const STATUS = ["asked", "inferred", "constraint", "running", "done", "alert"];
const WHITE: Rgb = [1, 1, 1];

const themed = (points: Point[], intensity: number, grain = 0): Theme => ({
  points,
  intensity,
  grain,
});

/** The largest difference between two colours in a channel, from 0 to 255. */
function distance(a = "", b = ""): number {
  const [x, y] = [fromHex(a), fromHex(b)];
  if (!x || !y) throw new Error(`${a} and ${b} are not colours`);
  return Math.round(Math.max(...x.map((c, index) => Math.abs(c - (y[index] ?? 0)))) * 255);
}

/** Every pair of colours that is too close, with the name of both. */
function unreadable(tokens: Record<string, string | undefined>): string[] {
  const of = (name: string): Rgb => {
    const rgb = fromHex(tokens[name] ?? "");
    if (!rgb) throw new Error(`--${name} is not a colour: ${tokens[name]}`);
    return rgb;
  };
  const stops = (name: string): [string, Rgb][] =>
    [...(tokens[name] ?? "").matchAll(/#[\da-f]{6}/g)].map(([hex], index) => [
      `${name} ${index}`,
      fromHex(hex) ?? WHITE,
    ]);
  // Without a theme, the frame has the colours of the page.
  const onFrame = (name: string) => of(tokens[`frame-${name}`] ? `frame-${name}` : name);
  const flat = (...names: string[]): [string, Rgb][] => names.map((name) => [name, of(name)]);
  const pointed = (surfaces: [string, Rgb][]): [string, Rgb][] =>
    surfaces.map(([name, rgb]) => [`${name} under the pointer`, over(WHITE, 0.07, rgb)]);
  const tinted = (tint: string, share: number, surfaces: [string, Rgb][]): [string, Rgb][] =>
    surfaces.map(([name, rgb]) => [`${name} with ${tint}`, over(of(tint), share, rgb)]);

  const page = [...stops("page-fill"), ...flat("page-a", "page-b")];
  const frame = [...stops("frame-fill"), ...flat("frame-a", "frame-b", "tab-hover", "pinned")];
  const cards = flat("raised", "raised-2");
  const content = [...page, ...cards];
  const rows = [...tinted("done", 0.12, page), ...tinted("alert", 0.12, page)];
  // The words that a change replaced are painted twice.
  const words = ["done", "alert"].flatMap((name) => tinted(name, 0.2, tinted(name, 0.12, page)));
  const quotes = ["asked", "inferred", "constraint"].flatMap((kind) => tinted(kind, 0.13, page));

  type Pair = [string, Rgb, [string, Rgb][], number];
  const status = (surfaces: [string, Rgb][], least: number) =>
    STATUS.map((name): Pair => [name, of(name), surfaces, least]);
  const pairs: Pair[] = [
    ["ink", of("ink"), [...content, ...pointed(content), ...rows, ...quotes], 4.5],
    ["ink", of("ink"), [...tinted("ink", 0.2, page), ...frame, ...pointed(flat("pinned"))], 4.5],
    ["ink-2", of("ink-2"), [...content, ...pointed(content), ...rows], 4.5],
    ["ink-2 of the frame", onFrame("ink-2"), frame, 4.5],
    ["ink-3", of("ink-3"), [...content, ...pointed([...page, ...flat("raised")])], 4.5],
    // The code of a diff: plain text, and what the language gives a colour to.
    ["ink", of("ink"), [...words, ...tinted("done", 0.2, tinted("done", 0.12, cards))], 4.5],
    ...["ink-2", "ink-3", ...STATUS].map((name): Pair => {
      const colour = `change-${name}`;
      return [colour, of(colour), [...rows, ...words], 4.5];
    }),
    // Icons, which are white under the pointer.
    ["ink-3 of the frame", onFrame("ink-3"), frame, 3],
    ["ink", of("ink"), pointed(frame), 3],
    // They also colour words, next to an icon.
    ...status(content, 4.5),
    ...status(pointed(content), 3),
    ["on-action", of("on-action"), flat("action", "ink", ...STATUS), 4.5],
    ["action", of("action"), content, 3],
    ["focus", of("focus"), content, 3],
    ["focus of the frame", onFrame("focus"), frame, 3],
    ["link", of("link"), page, 3],
  ];
  return pairs.flatMap(([name, colour, surfaces, least]) =>
    surfaces
      .filter(([, surface]) => contrast(colour, surface) < least)
      .map(([on, surface]) => `${name} on ${on}: ${contrast(colour, surface).toFixed(2)}`),
  );
}

describe("what the user can read", () => {
  const check = (theme: Theme) => unreadable({ ...TODAY, ...tokensOf(theme) });
  const intensities = [0, 0.5, 1];

  test("the look without a theme", () => {
    expect(unreadable(TODAY)).toEqual([]);
  });

  test("every swatch, with one, two and three colours", () => {
    for (const swatch of SWATCHES) {
      for (const intensity of intensities) {
        const one = chooseSwatch({ ...START, intensity }, swatch);
        for (const theme of [one, addPoint(one), addPoint(addPoint(one))]) {
          expect(check(theme), `${swatch.name} at ${intensity}`).toEqual([]);
        }
      }
    }
  });

  test("the whole pad, from black to white", () => {
    for (const intensity of intensities) {
      for (const lightness of [0, 0.25, 0.5, 0.75, 1]) {
        for (const saturation of [0, 0.5, 1]) {
          for (let hue = 0; hue < 360; hue += 15) {
            const point = { hue, saturation, lightness };
            const other = { hue: (hue + 180) % 360, saturation: 1, lightness: 1 - lightness };
            for (const points of [[point], [point, other]]) {
              expect(check(themed(points, intensity)), JSON.stringify(points)).toEqual([]);
            }
          }
        }
      }
    }
  });
});

describe("tokens", () => {
  test("a grey theme has no colour, at any intensity", () => {
    for (const intensity of [0, 0.6, 1]) {
      const tokens = tokensOf(themed([{ hue: 212, saturation: 0, lightness: 0.6 }], intensity));
      for (const [name, value] of Object.entries(tokens)) {
        // Code has its colours in every theme.
        if (STATUS.some((colour) => name === `change-${colour}`)) continue;
        for (const [hex] of value.matchAll(/#[\da-f]{6}/g)) {
          expect(new Set([hex.slice(1, 3), hex.slice(3, 5), hex.slice(5)]).size, name).toBe(1);
        }
      }
    }
  });

  test("the intensity goes from muted to vivid, through the look without a theme", () => {
    // Measured on the reference, with the same pink and the slider at each end.
    const measured = {
      0: { "frame-a": "#49373a", "frame-b": "#473639", "page-a": "#2d2426", "page-b": "#2d2426" },
      1: { "frame-a": "#a76571", "frame-b": "#a2626e", "page-a": "#5c3b41", "page-b": "#5c3b41" },
    };
    for (const [intensity, tokens] of Object.entries(measured)) {
      const values = tokensOf({ ...START, intensity: Number(intensity) });
      for (const [name, value] of Object.entries(tokens)) {
        expect(distance(values[name], value), `${name} at ${intensity}`).toBeLessThanOrEqual(5);
      }
    }
  });

  test("the colours that carry meaning, the cards, the mark and the white text never change", () => {
    const names = Object.keys(tokensOf(START));
    for (const name of [...STATUS, "ink", "raised", "raised-2"]) expect(names).not.toContain(name);
    expect(names.filter((name) => name.startsWith("thread"))).toEqual([]);
    // Each one replaces a token that exists, and so has a value to go back to.
    for (const name of names) expect(css).toContain(`--${name}:`);
  });

  test("the code of a diff starts from the colours that carry meaning", () => {
    // On a dark page they are light enough, or almost.
    const dark = tokensOf(themed([{ hue: 0, saturation: 0, lightness: 0 }], 0));
    for (const name of STATUS) {
      const [now, meaning] = [dark[`change-${name}`], TODAY[name]];
      expect(distance(now, meaning), name).toBeLessThanOrEqual(24);
    }
  });

  test("the colours go from top to bottom, and grain lets the texture through", () => {
    const two = addPoint(START);
    const stops = (theme: Theme) => tokensOf(theme)["page-fill"]?.match(/#[\da-f]{6}/g)?.length;
    expect([stops(START), stops(two), stops(addPoint(two))]).toEqual([2, 2, 3]);
    expect(tokensOf(START)["page-fill"]).not.toContain("var(--grain)");
    expect(tokensOf(START)["tab-fill"]).toBe("none");
    const grainy = tokensOf({ ...START, grain: 0.25 });
    expect(grainy["page-fill"]).toMatch(
      /^linear-gradient\(in oklab, rgb\([\d ]+ \/ 0\.75\).*var\(--grain\)/,
    );
    expect(grainy["tab-fill"]).toContain("var(--grain)");
  });

  test("the editor starts close to the look without a theme", () => {
    const start = tokensOf(START);
    const names = Object.keys(start);
    for (const name of ["frame-a", "frame-b", "page-a", "page-b", "pinned", "tab-hover"]) {
      expect(distance(start[name], TODAY[name]), name).toBeLessThanOrEqual(2);
    }
    const changed = names.filter((name) => name.startsWith("change-"));
    for (const name of ["line", "link", "ink-2", "ink-3", "on-action", ...changed]) {
      expect(distance(start[name], TODAY[name]), name).toBeLessThanOrEqual(9);
    }
    // The accents of today lean more to purple than the frame does.
    for (const name of ["action", "focus"]) {
      expect(distance(start[name], TODAY[name]), name).toBeLessThanOrEqual(24);
    }
  });
});

describe("points", () => {
  test("the others turn with the first one, and not with each other", () => {
    const three = addPoint(addPoint(themed([{ hue: 350, saturation: 0.5, lightness: 0.5 }], 1)));
    const hues = (theme: Theme) => theme.points.map(({ hue }) => hue);
    expect(hues(three)).toEqual([350, 30, 310]);
    expect(hues(changePoint(three, 0, { hue: 20 }))).toEqual([20, 60, 340]);
    expect(hues(changePoint(three, 1, { hue: 100 }))).toEqual([350, 100, 310]);
    expect(changePoint(three, 0, { saturation: 1 }).points[1]?.saturation).toBe(0.5);
  });

  test("there are always one to three", () => {
    const three = addPoint(addPoint(START));
    expect(addPoint(three)).toBe(three);
    expect(removePoint(removePoint(three))).toEqual(START);
    expect(removePoint(START)).toBe(START);
  });

  test("a swatch gives its colour to the first point, and grey to all", () => {
    const [grey, , , , , , blue] = SWATCHES;
    if (!grey || !blue) throw new Error("no swatches");
    const theme = chooseSwatch(addPoint(START), blue);
    expect(swatchOf(theme)).toBe(6);
    expect(theme.points[1]?.hue).toBe(blue.hue + 40);
    expect(chooseSwatch(theme, grey).points.map((point) => point.saturation)).toEqual([0, 0]);
    expect(swatchOf(changePoint(theme, 0, { saturation: 0.1 }))).toBe(-1);
    // The look without a theme is one of them.
    expect(SWATCHES[swatchOf(START)]?.name).toBe("Pink");
  });

  test("a colour can be typed, and gives the same colour back", () => {
    const [before] = START.points;
    if (!before) throw new Error("no point");
    for (const hex of ["#2f8cff", "#000000", "#ffffff", "#808080", "#ff0000", "#123456"]) {
      const point = pointFromHex(hex, before);
      expect(point && colourOf(point)).toBe(hex);
    }
    expect(pointFromHex(" FA0 ", before)).toEqual(pointFromHex("#ffaa00", before));
    expect(pointFromHex("#777", before)?.hue).toBe(before.hue);
    for (const text of ["", "#12", "#12345g", "red"]) expect(pointFromHex(text, before)).toBeNull();
  });
});

describe("settings", () => {
  const load = (theme: unknown) =>
    loadSettings({
      getItem: () => JSON.stringify({ projects: ["/a"], drafts: { "/a": "text" }, theme }),
      setItem: () => {},
    });

  test("a theme comes back as it was", () => {
    const theme = addPoint({ ...START, grain: 0.3 });
    expect(load(theme).theme).toEqual(theme);
    expect(load(undefined).theme).toBeNull();
  });

  test("a damaged theme is forgotten, and nothing else is", () => {
    const damaged = [
      "blue",
      {},
      { ...START, points: [] },
      { ...START, intensity: 7 },
      { ...START, grain: null },
      { ...START, points: Array(4).fill(START.points[0]) },
      { ...START, points: [{ hue: "red", saturation: 1, lightness: 1 }] },
    ];
    for (const theme of damaged) {
      expect(load(theme)).toMatchObject({
        theme: null,
        projects: ["/a"],
        drafts: { "/a": "text" },
      });
    }
  });
});
