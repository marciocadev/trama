import { Effort } from "@trama/core";
import { Model, modelName } from "@trama/core/protocol";
import { z } from "zod";
import { askClaude, type ClaudeOptions } from "./claude.ts";

/** What the Agent SDK sends to learn what a session has. It is not a prompt, so it uses no model. */
const QUESTION = {
  type: "control_request",
  request_id: "models",
  request: { subtype: "initialize" },
};

const Answer = z.object({
  type: z.literal("control_response"),
  response: z.object({ response: z.object({ models: z.array(z.unknown()) }) }),
});

/** `ModelInfo` of the Agent SDK. */
const Offered = z.object({
  value: z.string(),
  resolvedModel: z.string().optional(),
  displayName: z.string(),
  supportedEffortLevels: z.array(z.string()).default([]),
  supportsAutoMode: z.boolean().default(false),
  /** Not in the documents: the picker of the terminal keeps these apart. */
  overflow: z.boolean().default(false),
});

/**
 * The models that the installed Claude Code offers to this user, in its own order. Empty when it
 * does not say, as an earlier one may not.
 */
export async function listModels(options: ClaudeOptions): Promise<Model[]> {
  try {
    const output = await askClaude(
      options,
      [
        "-p",
        ...["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
        // Nothing of the user or of the project runs, and no session is left behind.
        ...["--settings", JSON.stringify({ disableAllHooks: true })],
        ...["--strict-mcp-config", "--no-session-persistence"],
      ],
      `${JSON.stringify(QUESTION)}\n`,
    );
    // The answer also has personal data of the account. Only the models are read.
    return output.split("\n").flatMap(readModels);
  } catch {
    return [];
  }
}

function readModels(line: string): Model[] {
  if (!line.startsWith("{")) return [];
  const answer = Answer.safeParse(JSON.parse(line));
  if (!answer.success) return [];
  return answer.data.response.response.models.flatMap((entry) => {
    const offered = Offered.safeParse(entry);
    // Trama has its own line for the default, which can be another model in the settings of the user.
    if (!offered.success || offered.data.value === "default") return [];
    const { value, resolvedModel, displayName, supportedEffortLevels, ...rest } = offered.data;
    const model = Model.safeParse({
      value,
      // The name has to say the version, also where it is only "Opus".
      name: /\d/.test(displayName) ? displayName : modelName(resolvedModel ?? displayName),
      efforts: Effort.options.filter((effort) => supportedEffortLevels.includes(effort)),
      auto: rest.supportsAutoMode,
      earlier: rest.overflow,
    });
    return model.success ? [model.data] : [];
  });
}
