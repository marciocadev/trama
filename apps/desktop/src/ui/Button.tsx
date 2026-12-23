import type { ComponentProps } from "react";
import { classes } from "./classes.ts";

/** The shape of every button with text. Only the main action of a screen is filled. */
export const PILL =
  "inline-flex h-8 min-w-0 items-center justify-center gap-2 rounded-pill border px-[13px] whitespace-nowrap";

export function Pill({
  filled = false,
  className,
  ...props
}: ComponentProps<"button"> & { filled?: boolean }) {
  return (
    <button
      type="button"
      className={classes(
        PILL,
        filled
          ? "border-action bg-action font-semibold text-on-action hover:border-ink hover:bg-ink disabled:pointer-events-none disabled:opacity-50"
          : "border-line text-ink-2 hover:bg-fill-hover hover:text-ink disabled:text-ink-3 disabled:hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

export function IconButton({
  label,
  shortcut,
  className,
  ...props
}: ComponentProps<"button"> & { label: string; shortcut?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={classes(
        "grid size-8 shrink-0 place-items-center rounded-control text-ink-2 hover:bg-fill-hover hover:text-ink disabled:text-ink-3/50 disabled:hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}
