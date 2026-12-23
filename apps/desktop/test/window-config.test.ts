import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

function windowOf(file: string): Record<string, unknown> {
  const path = new URL(`../src-tauri/${file}`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")).app.windows[0];
}

// Tauri replaces the whole list of windows, so an option missing on macOS is lost there.
test("macOS changes only the title bar of the window", () => {
  const { decorations, ...shared } = windowOf("tauri.conf.json");
  expect(decorations).toBe(false);
  expect(windowOf("tauri.macos.conf.json")).toEqual({
    ...shared,
    titleBarStyle: "Overlay",
    hiddenTitle: true,
  });
});
