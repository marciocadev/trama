import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

function appOf(file: string) {
  const path = new URL(`../src-tauri/${file}`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")).app;
}

const windowOf = (file: string): Record<string, unknown> => appOf(file).windows[0];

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

// The code editor writes its own styles. Nothing else may come from inside the page.
test("only styles may be inline, and nothing comes from another place", () => {
  const { csp, ...others } = appOf("tauri.conf.json").security;
  expect(others).toEqual({});
  const directives = new Map(
    csp.split("; ").map((directive: string) => {
      const [name, ...sources] = directive.split(" ");
      return [name, sources.join(" ")];
    }),
  );
  expect(directives.get("default-src")).toBe("'none'");
  expect(directives.get("script-src")).toBe("'self'");
  const inline = [...directives].filter(([, sources]) => String(sources).includes("unsafe"));
  expect(inline.map(([name]) => name)).toEqual(["style-src-elem", "style-src-attr"]);
  expect(csp).not.toMatch(/https?:\/\/(?!ipc\.localhost)|\*|data:|blob:/);
});
