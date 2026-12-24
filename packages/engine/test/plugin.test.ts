import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { copyPlugin, deletePlugin } from "../src/plugin.ts";

const PLUGIN = join(import.meta.dirname, "../../../plugin");

/** The settings of each hook, by event. */
const hooksOf = (plugin: string) =>
  JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8")).hooks;

test("in the app the hook of the edits may wait for the user, and blocks when it fails", async () => {
  const copy = copyPlugin(PLUGIN);
  const [published, copied] = [hooksOf(PLUGIN), hooksOf(copy)];
  await deletePlugin(copy);
  const command = process.execPath;
  expect(copied.PreToolUse).toEqual([
    {
      ...published.PreToolUse[0],
      hooks: [{ ...published.PreToolUse[0].hooks[0], command, timeout: 1_800, onFailure: "block" }],
    },
  ]);
  expect(copied.Stop[0].hooks[0]).toEqual({ ...published.Stop[0].hooks[0], command });
  expect(JSON.stringify(published)).not.toContain("onFailure");
  expect(JSON.stringify(copied)).not.toContain('"node"');
});
