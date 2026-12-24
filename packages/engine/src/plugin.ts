import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

/** As long as a permission request may take. */
const WAIT_S = 1_800;

/**
 * A copy of the plugin for one run, in which the hooks and the MCP server start with the Node of
 * the engine. The published plugin calls `node`, which this computer may not have, or may have in a
 * version that is too old. It is also faster in WSL, where the original is on a Windows disk.
 *
 * With `auto`, the hook that checks an edit has the time to ask the user, and blocks what it could
 * not check. In the manual mode Claude Code asks by itself in both cases.
 */
export function copyPlugin(plugin: string, auto: boolean): string {
  const copy = mkdtempSync(join(tmpdir(), "trama-run-"));
  for (const path of readdirSync(plugin, { recursive: true, encoding: "utf8" })) {
    let content: Buffer | string;
    try {
      content = readFileSync(join(plugin, path));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EISDIR") continue;
      throw error;
    }
    if (["hooks.json", ".mcp.json"].includes(basename(path))) {
      content = JSON.stringify(useOwnNode(content, auto && basename(path) === "hooks.json"));
    }
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    // Not `cpSync`, which would keep the permissions: an installed file may be read-only.
    writeFileSync(join(copy, path), content);
  }
  return copy;
}

/** The server may still be closing its files, and what is left in the temporary folder is harmless. */
export async function deletePlugin(copy: string): Promise<void> {
  await rm(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    (error: unknown) => console.error(`Could not delete ${copy}: ${error}`),
  );
}

function useOwnNode(content: Buffer, waits: boolean): unknown {
  return JSON.parse(content.toString("utf8"), (key, value) => {
    if (key === "command" && value === "node") return process.execPath;
    if (key !== "PreToolUse" || !waits) return value;
    return z
      .array(z.looseObject({ hooks: z.array(z.looseObject({})) }))
      .parse(value)
      .map((entry) => ({
        ...entry,
        hooks: entry.hooks.map((hook) => ({ ...hook, timeout: WAIT_S, onFailure: "block" })),
      }));
  });
}
