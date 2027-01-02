/** Reads the `stream-json` output of Claude Code. Unknown messages and fields are ignored. */
import { isAbsolute, relative, sep } from "node:path";
import type { Spent } from "@trama/core";
import { z } from "zod";

/** Only what is counted. `usage`, beside it, leaves out what the subagents used. */
const ModelUsage = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadInputTokens: z.number(),
  cacheCreationInputTokens: z.number(),
  costUSD: z.number(),
  costBasis: z.string().optional(),
});

/** What one answer of the API used. Claude Code repeats it with each block of the answer. */
const Tokens = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_input_tokens: z.number().nullish(),
  cache_creation_input_tokens: z.number().nullish(),
  cache_creation: z.object({ ephemeral_1h_input_tokens: z.number() }).nullish(),
});
export type Tokens = z.infer<typeof Tokens>;

// What only serves to divide the cost is null in a format that Trama does not know.
const Message = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("system"),
    subtype: z.string(),
    plugins: z.array(z.object({ name: z.string() })).default([]),
    mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })).default([]),
    claude_code_version: z.string().optional(),
  }),
  z.object({
    type: z.literal("stream_event"),
    parent_tool_use_id: z.string().nullish(),
    event: z.object({
      type: z.string(),
      delta: z
        .object({ type: z.string(), text: z.string().optional() })
        .optional()
        // The one of `message_delta` has no type.
        .catch(undefined),
      message: z.object({ id: z.string() }).nullish().catch(null),
      usage: z.object({ output_tokens: z.number() }).nullish().catch(null),
    }),
  }),
  z.object({
    type: z.literal("assistant"),
    error: z.string().optional(),
    parent_tool_use_id: z.string().nullish(),
    message: z.object({
      id: z.string().nullish().catch(null),
      model: z.string().nullish().catch(null),
      usage: Tokens.nullish().catch(null),
      content: z.array(
        z.object({
          type: z.string(),
          id: z.string().optional(),
          name: z.string().optional(),
          input: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    }),
  }),
  z.object({
    type: z.literal("user"),
    message: z.object({
      content: z
        .array(
          z.object({
            type: z.string(),
            tool_use_id: z.string().optional(),
            is_error: z.boolean().nullish(),
          }),
        )
        // The text of a prompt.
        .catch([]),
    }),
    /** What a subagent says when it ends, among others. Its `usage` is the one of its last answer. */
    tool_use_result: z
      .object({ status: z.literal("completed"), resolvedModel: z.string(), usage: Tokens })
      .nullish()
      .catch(null),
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
    // Another format must not cost the answer of the prompt.
    modelUsage: z.record(z.string(), ModelUsage).catch({}),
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

/** What a `result` says that was used until then, without the zeros of a run that crashed. */
export function spentIn({ modelUsage }: Extract<Message, { type: "result" }>): Spent[] {
  return Object.entries(modelUsage)
    .map(([model, usage]) => ({
      model,
      input: usage.inputTokens,
      cacheRead: usage.cacheReadInputTokens,
      cacheWrite: usage.cacheCreationInputTokens,
      output: usage.outputTokens,
      cost: usage.costUSD,
      priced: usage.costBasis !== "unknown",
    }))
    .filter(
      ({ input, cacheRead, cacheWrite, output }) => input + cacheRead + cacheWrite + output > 0,
    );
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
