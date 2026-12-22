import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";

/** Set by the build, from plugin.json. */
declare const TRAMA_VERSION: string;

await createServer({
  version: TRAMA_VERSION,
  projectDir: process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
}).connect(new StdioServerTransport());
