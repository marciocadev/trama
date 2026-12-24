import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

function configOf(file: string) {
  const path = new URL(`../src-tauri/${file}`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8"));
}

const appOf = (file: string) => configOf(file).app;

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

// Tauri would keep the files that the user drops, and the page would never hear of them. On Linux
// it is the page that does not hear, and src-tauri/src/drops.rs tells it.
test("Linux changes only who receives the files that are dropped", () => {
  const { dragDropEnabled, ...shared } = windowOf("tauri.conf.json");
  expect(dragDropEnabled).toBe(false);
  expect(windowOf("tauri.linux.conf.json")).toEqual(shared);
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
  // The images of a prompt, which the page has in its memory.
  expect(directives.get("img-src")).toBe("'self' blob:");
  directives.delete("img-src");
  expect([...directives.values()].join(" ")).not.toMatch(
    /https?:\/\/(?!ipc\.localhost)|\*|data:|blob:/,
  );
});

test("an update only comes from the releases, signed, and never older than it says", () => {
  const { pubkey, ...others } = configOf("tauri.conf.json").plugins.updater;
  expect(others).toEqual({
    endpoints: ["https://github.com/marciocadev/trama/releases/latest/download/latest.json"],
    requireSignedVersion: true,
  });
  const [, key = ""] = Buffer.from(pubkey, "base64").toString().split("\n");
  expect(Buffer.from(key, "base64").subarray(0, 2).toString(), "the kind of key").toBe("Ed");
});

// It needs the key of the releases, which nobody else has.
test("only a release signs its packages", () => {
  expect(configOf("tauri.conf.json").bundle.createUpdaterArtifacts).toBeUndefined();
  const { $schema: _, ...release } = configOf("tauri.release.conf.json");
  expect(release).toEqual({ bundle: { createUpdaterArtifacts: true } });
});
