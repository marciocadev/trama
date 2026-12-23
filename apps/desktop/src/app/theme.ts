import { useLayoutEffect } from "react";
import { paintTheme } from "../lib/theme.ts";
import { useApp, useController } from "./controller.ts";

/** Draws the theme over the whole window: before the first paint, and at each change. */
export function useTheme(): void {
  const controller = useController();
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    let frame = 0;
    const paint = () => {
      frame = 0;
      paintTheme(style, controller.theme.get().current);
    };
    paint();
    // A mouse moves more often than the display draws, and each change draws the whole window.
    const stop = controller.theme.subscribe(() => {
      frame ||= requestAnimationFrame(paint);
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
      paintTheme(style, null);
    };
  }, [controller]);

  const saved = useApp(({ settings }) => settings.theme);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again when the theme is another
  useLayoutEffect(() => {
    const colour = getComputedStyle(document.documentElement).getPropertyValue("--page-a").trim();
    if (colour) controller.backend.setBackground(colour);
  }, [controller, saved]);
  useLayoutEffect(() => {
    controller.backend.show();
  }, [controller]);
}
