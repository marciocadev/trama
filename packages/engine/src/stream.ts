/** Reads the `stream-json` output of Claude Code. Unknown messages and fields are ignored. */
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";

const Message = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("system"),
    subtype: z.string(),
    plugins: z.array(z.object({ name: z.string() })).default([]),
    mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })).default([]),
  }),
  z.object({
    type: z.literal("stream_event"),
    parent_tool_use_id: z.string().nullish(),
    event: z.object({
      type: z.string(),
      delta: z.object({ type: z.string(), text: z.string().optional() }).optional(),
    }),
  }),
  z.object({
    type: z.literal("assistant"),
    error: z.string().optional(),
    message: z.object({
      content: z.array(
        z.object({
          type: z.string(),
          name: z.string().optional(),
          input: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    }),
  }),
  z.object({
    type: z.literal("rate_limit_event"),
    rate_limit_info: z.object({ status: z.string() }),
  }),
  z.object({
    type: z.literal("result"),
    is_error: z.boolean(),
    subtype: z.string(),
    result: z.string().optional(),
    errors: z.array(z.string()).default([]),
    api_error_status: z.number().nullish(),
  }),
]);
export type Message = z.infer<typeof Message>;

/** Null for anything that is not a message the engine uses. */
export function parseMessage(line: string): Message | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const message = Message.safeParse(value);
  return message.success ? message.data : null;
}

/** Text that Claude is writing to the user right now. Subagents are left out. */
export function textDelta(message: Extract<Message, { type: "stream_event" }>): string | null {
  const { delta } = message.event;
  if (message.parent_tool_use_id || delta?.type !== "text_delta") return null;
  return delta.text || null;
}

/** A short line about what a tool is doing, or null when it does not matter to the user. */
export function describeTool(
  root: string,
  name: string,
  input: Readonly<Record<string, unknown>>,
): string | null {
  const text = (key: string) => (typeof input[key] === "string" ? input[key] : "");
  const file = () => {
    const path = relative(root, text("file_path") || text("notebook_path"));
    if (path.startsWith("..") || isAbsolute(path))
      return text("file_path") || text("notebook_path");
    return path.replaceAll(sep, "/");
  };
  switch (name) {
    case "Read":
      return `Reading ${file()}`;
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return `Editing ${file()}`;
    case "Grep":
    case "Glob":
      return `Searching for ${text("pattern")}`;
    case "Bash":
    case "PowerShell":
      return `Running ${text("command")}`;
    case "WebFetch":
      return `Reading ${text("url")}`;
    case "WebSearch":
      return `Searching the web for ${text("query")}`;
    case "ToolSearch":
      return null;
    case "mcp__plugin_trama_trama__plan_propose":
    case "mcp__plugin_trama_trama__plan_wait":
      return "Waiting for your decision";
    default:
      return name.startsWith("mcp__plugin_trama_trama__") ? null : `Using ${name}`;
  }
}
