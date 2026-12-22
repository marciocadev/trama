/** Entry point of every hook: `node hook.mjs <event>`, with the input of Claude Code on stdin. */
import { text } from "node:stream/consumers";
import {
  type Db,
  enableProject,
  exportHistory,
  findProject,
  openProjectDb,
  recordHookFailure,
} from "@trama/core";
import { decide, ENABLE_COMMAND, HANDLERS, Input, isShell, TRAMA_TOOL } from "./handlers.ts";

async function main(): Promise<void> {
  const event = process.argv[2] ?? "";
  const handler = HANDLERS[event];
  if (!handler) throw new Error(`Unknown hook event "${event}"`);

  let db: Db | null = null;
  let toolName = "";
  try {
    const input = Input.parse(JSON.parse(await text(process.stdin)));
    toolName = input.tool_name;
    // Claude may change `cwd` during the session; the project folder does not change.
    const start = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
    let root = findProject(start);
    if (root === null && event === "user-prompt-submit" && ENABLE_COMMAND.test(input.prompt)) {
      enableProject(start, { history: true });
      root = start;
    }
    if (root === null) return;

    db = openProjectDb(root);
    const output = await handler({ db, root, input, runId: process.env.TRAMA_RUN_ID || null });
    if (output) process.stdout.write(JSON.stringify(output));
    // Without the app, nobody else writes the prompts that ended in the terminal.
    if (event === "stop" || event === "session-end") exportHistory(db, root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (event === "pre-tool-use" && !isShell(toolName) && !toolName.startsWith(TRAMA_TOOL)) {
      // An edit that Trama cannot check must not go through.
      const denial = decide(
        "deny",
        `Trama could not check this edit, so it was blocked: ${message}`,
      );
      process.stdout.write(JSON.stringify(denial));
    }
    process.stderr.write(`trama ${event}: ${message}\n`);
    if (db) logFailure(db, event, message);
  } finally {
    db?.close();
  }
}

function logFailure(db: Db, event: string, message: string): void {
  try {
    recordHookFailure(db, `${event}: ${message}`);
  } catch {
    // The database itself failed. stderr already has the reason.
  }
}

await main();
