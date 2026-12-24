import { z } from "zod";
import { askClaude, type ClaudeOptions } from "./claude.ts";

/** From https://code.claude.com/docs/en/plugins/cli-reference#json-output. */
const Installed = z.array(z.object({ id: z.string(), version: z.string(), enabled: z.boolean() }));

/**
 * The version of the plugin that the user installed for their terminal, or null. The app has its
 * own, but does not update this one.
 */
export async function installedPlugin(options: ClaudeOptions): Promise<string | null> {
  try {
    const output = await askClaude(options, ["plugin", "list", "--json"]);
    const plugins = Installed.parse(JSON.parse(output));
    // `claude plugin update` knows it by this name.
    const own = plugins.find(({ id, enabled }) => id === "trama@trama" && enabled);
    return own?.version ?? null;
  } catch {
    // An earlier Claude Code may not have the command.
    return null;
  }
}
