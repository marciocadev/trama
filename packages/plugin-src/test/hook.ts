/** Runs the published bundle as Claude Code does: one process per event. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { SESSION } from "../../core/test/project.ts";

const HOOK = join(import.meta.dirname, "../../../plugin/dist/hook.mjs");

export async function hook(
  root: string,
  event: string,
  input: Record<string, unknown> = {},
  env: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [HOOK, event], {
    env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: root, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  child.stdin.end(JSON.stringify({ session_id: SESSION, cwd: root, ...input }));
  const stdout = await text(child.stdout);
  return { code: await closed, output: stdout ? JSON.parse(stdout) : null };
}

/** The decision of `PreToolUse`: "allow", "deny" or null when the hook has no opinion. */
export async function before(root: string, input: Record<string, unknown>) {
  const { output } = await hook(root, "pre-tool-use", input);
  return output?.hookSpecificOutput.permissionDecision ?? null;
}

export const write = (root: string, file: string) => ({
  tool_name: "Write",
  tool_use_id: `write ${file}`,
  tool_input: { file_path: join(root, file), content: "hi" },
});
