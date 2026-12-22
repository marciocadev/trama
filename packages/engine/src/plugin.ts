import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/**
 * A copy of the plugin for one run, in which the hooks and the MCP server start with the Node of
 * the engine. The published plugin calls `node`, which this computer may not have, or may have in a
 * version that is too old. It is also faster in WSL, where the original is on a Windows disk.
 */
export function copyPlugin(plugin: string): string {
  const copy = mkdtempSync(join(tmpdir(), "trama-run-"));
  for (const path of readdirSync(plugin, { recursive: true, encoding: "utf8" })) {
    let content: Buffer | string;
    try {
      content = readFileSync(join(plugin, path));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EISDIR") continue;
      throw error;
    }
    if (["hooks.json", ".mcp.json"].includes(basename(path))) content = useOwnNode(content);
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

function useOwnNode(content: Buffer): string {
  return JSON.stringify(
    JSON.parse(content.toString("utf8"), (key, value: unknown) =>
      key === "command" && value === "node" ? process.execPath : value,
    ),
  );
}
