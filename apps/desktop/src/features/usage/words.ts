import type { ModelUsage } from "@trama/core/protocol";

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
