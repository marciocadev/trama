import { Graph, layout } from "@dagrejs/dagre";
import type { Positions } from "../../lib/settings.ts";

export const NODE = { width: 248, height: 116 };
const GAP = { x: 56, y: 28 };
/** Prompts without links fill rows of this width. */
const ROW_WIDTH = 4 * (NODE.width + GAP.x);

export type Shape = { ids: readonly string[]; links: readonly (readonly [string, string])[] };
export type Place = (shape: Shape, kept: Positions) => Positions;

type Point = { x: number; y: number };

/** From left to right, following the links. The first of `ids` tend to be at the top. */
function arrange({ ids, links }: Shape): Record<string, Point> {
  const graph = new Graph();
  graph.setGraph({ rankdir: "LR", ranksep: GAP.x, nodesep: GAP.y });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) graph.setNode(id, { ...NODE });
  for (const [from, to] of links) graph.setEdge(from, to);
  layout(graph);
  const places = ids.map((id) => {
    const { x = 0, y = 0 } = graph.node(id);
    return { id, x: Math.round(x - NODE.width / 2), y: Math.round(y - NODE.height / 2) };
  });
  // Dagre does not look at the order. Upside down, the graph has as few crossings as before.
  let order = 0;
  const above = new Map<number, number>();
  for (const { x, y } of places) {
    order += Math.sign(y - (above.get(x) ?? y));
    above.set(x, y);
  }
  return Object.fromEntries(places.map(({ id, x, y }) => [id, { x, y: order < 0 ? -y : y }]));
}

/**
 * Finds a place for the nodes that have none. The ones in `kept` never move: the new ones go where
 * they belong in relation to them, and then down until they cover nothing. Returns `kept` itself
 * when there is nothing to place.
 */
export const placeSteps: Place = (shape, kept) => {
  const added = shape.ids.filter((id) => !kept[id]);
  if (added.length === 0) return kept;
  const ideal = arrange(shape);
  const known = shape.ids.filter((id) => kept[id]);
  const taken = known.flatMap((id) => kept[id] ?? []);
  const positions = { ...kept };
  // Left to right, so that each one finds the nodes it depends on already in place.
  added.sort(
    (a, b) => (ideal[a]?.x ?? 0) - (ideal[b]?.x ?? 0) || (ideal[a]?.y ?? 0) - (ideal[b]?.y ?? 0),
  );
  for (const id of added) {
    const { x = 0, y = 0 } = ideal[id] ?? {};
    const source = shape.links.find(([from, to]) => to === id && positions[from])?.[0] ?? known[0];
    const anchor = source ? positions[source] : undefined;
    const from = source ? ideal[source] : undefined;
    const place =
      anchor && from ? { x: x + anchor.x - from.x, y: y + anchor.y - from.y } : { x, y };
    while (taken.some((other) => overlaps(place, other))) place.y += NODE.height + GAP.y;
    taken.push(place);
    positions[id] = place;
  }
  return positions;
};

/** Prompts linked to each other stay together, and the groups fill rows, in the order of `ids`. */
export const placePrompts: Place = (shape, kept) => {
  if (shape.ids.every((id) => kept[id])) return kept;
  const positions = { ...kept };
  const taken = shape.ids.flatMap((id) => kept[id] ?? []);
  let left = 0;
  let top = taken.length > 0 ? Math.max(...taken.map(({ y }) => y)) + NODE.height + GAP.y : 0;
  let rowHeight = 0;
  for (const group of groups(shape)) {
    const added = group.filter((id) => !kept[id]);
    if (added.length === 0) continue;
    const inGroup = new Set(added);
    const links = shape.links.filter(([from, to]) => inGroup.has(from) && inGroup.has(to));
    const places = Object.entries(arrange({ ids: added, links }));
    const width = Math.max(...places.map(([, { x }]) => x)) + NODE.width;
    if (left > 0 && left + width > ROW_WIDTH) {
      left = 0;
      top += rowHeight + GAP.y;
      rowHeight = 0;
    }
    for (const [id, { x, y }] of places) positions[id] = { x: left + x, y: top + y };
    left += width + GAP.x;
    rowHeight = Math.max(rowHeight, ...places.map(([, { y }]) => y + NODE.height));
  }
  return positions;
};

function groups({ ids, links }: Shape): string[][] {
  const group = new Map(ids.map((id) => [id, [id]]));
  for (const [from, to] of links) {
    const [a, b] = [group.get(from), group.get(to)];
    if (!a || !b || a === b) continue;
    a.push(...b);
    for (const id of b) group.set(id, a);
  }
  const order = new Map(ids.map((id, index) => [id, index]));
  return [...new Set(group.values())].map((members) =>
    members.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)),
  );
}

function overlaps(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < NODE.width + 8 && Math.abs(a.y - b.y) < NODE.height + 8;
}

/** Room for what floats over the graph. */
const INSET = { top: 56, right: 24, bottom: 24, left: 24 };

/**
 * A view of the whole graph. When that would make the text smaller than `minZoom` allows, it shows
 * the beginning, or the part around `focus` if the beginning does not have it.
 */
export function viewOf(
  positions: readonly Point[],
  area: { width: number; height: number },
  focus: Point | undefined,
  minZoom: number,
): Point & { zoom: number } {
  const xs = positions.map(({ x }) => x);
  const ys = positions.map(({ y }) => y);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const width = Math.max(...xs) - left + NODE.width;
  const height = Math.max(...ys) - top + NODE.height;
  const free = {
    width: area.width - INSET.left - INSET.right,
    height: area.height - INSET.top - INSET.bottom,
  };
  const fit = Math.min(free.width / width, free.height / height);
  const zoom = Math.min(1, Math.max(minZoom, fit));
  const along = (start: number, size: number, room: number, node: number, center: number) => {
    if (size * zoom <= room) return (room - size * zoom) / 2 - start * zoom;
    const isVisible = (node + center - start) * zoom < room;
    return isVisible ? -start * zoom : room / 2 - (node + center) * zoom;
  };
  return {
    x: INSET.left + along(left, width, free.width, focus?.x ?? left, NODE.width / 2),
    y: INSET.top + along(top, height, free.height, focus?.y ?? top, NODE.height / 2),
    zoom,
  };
}

const DIRECTIONS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** The closest node in the direction of an arrow key. A node straight ahead wins over a nearer one. */
export function nodeInDirection(
  ids: readonly string[],
  positions: Positions,
  from: string,
  key: string,
): string | null {
  const direction = DIRECTIONS[key];
  const start = positions[from];
  if (!direction || !start) return null;
  let best: { id: string; distance: number } | null = null;
  for (const id of ids) {
    const position = positions[id];
    if (!position || id === from) continue;
    const [dx, dy] = [position.x - start.x, position.y - start.y];
    const ahead = dx * direction.x + dy * direction.y;
    const aside = Math.abs(dx * direction.y) + Math.abs(dy * direction.x);
    // Nodes of the same column are not "to the right", even if someone moved them a little.
    if (ahead <= (direction.x ? NODE.width / 2 : 0) || (direction.y && aside > NODE.width))
      continue;
    const distance = ahead + 2 * aside;
    if (!best || distance < best.distance) best = { id, distance };
  }
  return best?.id ?? null;
}
