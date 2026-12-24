import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { copyPlugin, deletePlugin } from "../src/plugin.ts";

const PLUGIN = join(import.meta.dirname, "../../../plugin");

/** The settings of each hook, by event. */
async function hooksOf(auto: boolean) {
  const copy = copyPlugin(PLUGIN, auto);
  const { hooks } = JSON.parse(readFileSync(join(copy, "hooks/hooks.json"), "utf8"));
  await deletePlugin(copy);
  return hooks;
}

test("in auto mode the hook of the edits may wait for the user, and blocks when it fails", async () => {
  const [manual, auto] = [await hooksOf(false), await hooksOf(true)];
  expect(auto.PreToolUse[0].hooks[0]).toEqual({
    ...manual.PreToolUse[0].hooks[0],
    timeout: 1_800,
    onFailure: "block",
  });
  expect(auto.PreToolUse[0].matcher).toBe(manual.PreToolUse[0].matcher);
  expect({ ...auto, PreToolUse: null }).toEqual({ ...manual, PreToolUse: null });
  expect(JSON.stringify(manual)).not.toContain("onFailure");
  expect(JSON.stringify(auto)).not.toContain('"node"');
});
