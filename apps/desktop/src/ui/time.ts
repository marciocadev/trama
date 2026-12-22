const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "narrow" });
const absolute = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

/** "5m ago", or the date for anything older than a week. */
export function timeAgo(then: number, now = Date.now()): string {
  const elapsed = now - then;
  if (elapsed > 7 * 86_400_000) return absolute.format(then);
  const unit = UNITS.find(([, size]) => elapsed >= size);
  return unit ? relative.format(-Math.floor(elapsed / unit[1]), unit[0]) : "just now";
}
