/**
 * Serves the project in the current folder over stdin and stdout, and logs to stderr.
 *
 *   node engine.mjs --plugin <folder> [--claude <executable>]
 */
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { Engine } from "./engine.ts";

const { values } = parseArgs({
  options: { plugin: { type: "string" }, claude: { type: "string", default: "claude" } },
});
if (!values.plugin) throw new Error("Missing --plugin <folder>");

const engine = new Engine(
  { cwd: process.cwd(), plugin: values.plugin, claude: values.claude },
  (line) => process.stdout.write(`${line}\n`),
);

let closing = false;
async function close(exitCode = 0): Promise<void> {
  if (closing) return;
  closing = true;
  await engine.close();
  process.exit(exitCode);
}
// Claude would go on without the engine, so a bug here must still stop it.
process.on("uncaughtException", (error) => {
  console.error(error);
  void close(1);
});
// The app closed or crashed.
process.stdout.on("error", () => void close());
process.on("SIGTERM", () => void close());
process.on("SIGINT", () => void close());

for await (const line of createInterface({ input: process.stdin })) void engine.handle(line);
await close();
