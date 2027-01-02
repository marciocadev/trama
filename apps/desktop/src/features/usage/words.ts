import type { ModelShare, ModelUsage, UsagePart } from "@trama/core/protocol";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });
const exact = new Intl.NumberFormat("en");
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });
const day = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });

/** "26.9K". */
export const shortCount = (count: number): string => compact.format(count);
export const fullCount = (count: number): string => exact.format(count);

/** "4 min 12 s". Nothing takes no time. */
export function duration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1_000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return parts([minutes, "min"], [seconds % 60, "s"]);
  return parts([Math.floor(minutes / 60), "h"], [minutes % 60, "min"]);
}

const parts = (...all: [number, string][]): string =>
  all.flatMap(([count, unit]) => (count > 0 ? `${count} ${unit}` : [])).join(" ");

export const price = (cost: number): string =>
  cost < 0.01 ? "less than $0.01" : dollars.format(cost);

/** "$0.42", "$0.42, without my-model", or null when no model has a price. */
export function totalPrice(models: readonly ModelUsage[]): string | null {
  const costs = models.flatMap(({ cost }) => cost ?? []);
  if (costs.length === 0) return null;
  const without = models.filter(({ cost }) => cost === null).map(({ name }) => name);
  const total = price(costs.reduce((sum, cost) => sum + cost, 0));
  return without.length === 0
    ? total
    : `${total}, without ${new Intl.ListFormat("en").format(without)}`;
}

export const ESTIMATE =
  "An estimate of Claude Code, from its own list of prices. With a subscription, you do not pay this amount.";

/** "~$0.42", or null when a part of it has no price: a node has no room to say which. */
export function nodePrice(models: readonly ModelUsage[]): string | null {
  if (models.length === 0 || models.some(({ cost }) => cost === null)) return null;
  const cost = models.reduce((sum, model) => sum + (model.cost ?? 0), 0);
  return cost < 0.01 ? "<$0.01" : `~${price(cost)}`;
}

/** The parts of a prompt together, by model. */
export function addUp(parts: readonly UsagePart[]): ModelShare[] {
  const models = new Map<string, ModelShare>();
  for (const share of parts.flatMap((part) => part.models)) {
    const sum = models.get(share.name);
    models.set(share.name, sum ? add(sum, share) : share);
  }
  return [...models.values()].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
}

const add = (a: ModelShare, b: ModelShare): ModelShare => ({
  name: a.name,
  ...addCounts(a, b),
  cost: a.cost === null || b.cost === null ? null : a.cost + b.cost,
  costs: a.costs && b.costs && addCounts(a.costs, b.costs),
});

type Counts = NonNullable<ModelShare["costs"]>;
const addCounts = (a: Counts, b: Counts): Counts => ({
  input: a.input + b.input,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  output: a.output + b.output,
});

export type Period = { title: string; since: number; from: string };

/** The week starts on Monday. Both are of the clock of the user, which the engine may not have. */
export function periods(now = new Date()): Period[] {
  const [year, month, date] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const sinceMonday = (now.getDay() + 6) % 7;
  return [
    { title: "This week", start: new Date(year, month, date - sinceMonday) },
    { title: "This month", start: new Date(year, month, 1) },
  ].map(({ title, start }) => ({ title, since: start.getTime(), from: day.format(start) }));
}
