/** The panels at the sides, whose width the user can change. */
import { z } from "zod";

type Limits = {
  side: "left" | "right";
  /** What the panel has until the user changes it. */
  width: number;
  min: number;
  max: number;
  /**
   * What always stays for the rest of the row. In the smallest window the panels get less than they
   * ask for, but never less than `min`: a row in `main` has the room that the history leaves to it.
   */
  room: number;
};

export const PANELS = {
  history: { side: "left", width: 260, min: 200, max: 480, room: 640 },
  files: { side: "left", width: 260, min: 210, max: 600, room: 380 },
  /** Beside the code only from 680 px. With less, it goes under it and has no width. */
  why: { side: "right", width: 300, min: 220, max: 600, room: 380 },
  detail: { side: "right", width: 340, min: 260, max: 720, room: 380 },
} as const satisfies Record<string, Limits>;
export type PanelName = keyof typeof PANELS;

const Width = z.number().optional().catch(undefined);
/** What the user chose. A damaged width falls back alone. */
export const PanelWidths = z.object({
  history: Width,
  files: Width,
  why: Width,
  detail: Width,
} satisfies Record<PanelName, typeof Width>);
export type PanelWidths = z.infer<typeof PanelWidths>;

/** The width that a panel may have in a row with this `space`. */
export function fitWidth(name: PanelName, wanted: number, space = Number.POSITIVE_INFINITY) {
  const { min, max, room } = PANELS[name];
  return Math.round(Math.max(min, Math.min(wanted, max, space - room)));
}

export const widthOf = (widths: PanelWidths, name: PanelName): number =>
  fitWidth(name, widths[name] ?? PANELS[name].width);

/** The same limit as in `fitWidth`, for the browser to apply when the window changes. */
export const cssWidth = (name: PanelName, width: number): string =>
  `max(${PANELS[name].min}px, min(${width}px, 100% - ${PANELS[name].room}px))`;
