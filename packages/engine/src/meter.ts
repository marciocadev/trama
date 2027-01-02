/** Follows which answers of the API a run had, and the step that each one worked on. */
import type { Part, Response } from "@trama/core";
import type { Message, Tokens } from "./stream.ts";

const TRAMA = "mcp__plugin_trama_trama__";

export class Meter {
  readonly #responses = new Map<string, Response>();
  /** Where each tool was called, which is where the subagent behind it belongs. */
  readonly #calls = new Map<string, Part>();
  readonly #steps = new Map<string, { starts: boolean; stepId: string }>();
  #now: Part = { kind: "plan", stepId: null };
  /** The answer that is arriving. Subagents do not show theirs. */
  #arriving = "";

  get responses(): Response[] {
    return [...this.#responses.values()];
  }

  read(message: Message): void {
    if (message.type === "assistant") this.#answer(message);
    else if (message.type === "user") this.#results(message);
    else if (message.type === "stream_event" && !message.parent_tool_use_id) {
      const { type, message: started, usage } = message.event;
      if (type === "message_start") this.#arriving = started?.id ?? "";
      const response = this.#responses.get(this.#arriving);
      // The messages of the answer only say how the output began.
      if (type === "message_delta" && usage && response) {
        response.output = usage.output_tokens;
        response.isFinal = true;
      }
    }
  }

  /** The answer that starts a step is before it, and the one that finishes it is its last one. */
  #answer({ message, parent_tool_use_id: parent }: Extract<Message, { type: "assistant" }>): void {
    const { id, model, usage, content } = message;
    const part = (parent && this.#calls.get(parent)) || this.#now;
    for (const { type, id: call, name, input } of content) {
      if (type !== "tool_use" || !call) continue;
      this.#calls.set(call, part);
      const starts = name === `${TRAMA}step_start`;
      if (parent || !(starts || name === `${TRAMA}step_finish`)) continue;
      if (typeof input?.step_id === "string") {
        this.#steps.set(call, { starts, stepId: input.step_id });
      }
    }
    if (!id || !model || !usage || this.#responses.has(id)) return;
    this.#responses.set(id, {
      ...part,
      model,
      ...countsOf(usage),
      isFinal: false,
      bySubagent: Boolean(parent),
    });
  }

  #results({ message, tool_use_result: ended }: Extract<Message, { type: "user" }>): void {
    for (const { type, tool_use_id: call, is_error } of message.content) {
      if (type !== "tool_result" || !call) continue;
      if (ended) this.#lastAnswer(call, ended);
      const step = this.#steps.get(call);
      // The rules may have refused it.
      if (!step || is_error) continue;
      if (step.starts) this.#now = { kind: "step", stepId: step.stepId };
      else if (this.#now.stepId === step.stepId) this.#now = { kind: "rest", stepId: null };
    }
  }

  /** The last answer of a subagent may not have had a message of its own. */
  #lastAnswer(
    call: string,
    { resolvedModel: model, usage }: { resolvedModel: string; usage: Tokens },
  ): void {
    const part = this.#calls.get(call);
    if (!part) return;
    const counts = countsOf(usage);
    const shown = this.responses.find(
      (response) =>
        response.bySubagent &&
        !response.isFinal &&
        response.stepId === part.stepId &&
        response.input === counts.input &&
        response.cacheRead === counts.cacheRead &&
        response.cacheWrite === counts.cacheWrite,
    );
    if (shown) Object.assign(shown, { output: counts.output, isFinal: true });
    else {
      const response = { ...part, model, ...counts, isFinal: true, bySubagent: true };
      this.#responses.set(`last of ${call}`, response);
    }
  }
}

const countsOf = (usage: Tokens) => ({
  input: usage.input_tokens,
  cacheRead: usage.cache_read_input_tokens ?? 0,
  cacheWrite: usage.cache_creation_input_tokens ?? 0,
  cacheWriteHour: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
  output: usage.output_tokens,
});
