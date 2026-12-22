/** Talks to the bundled engine as the app does. Also used by scripts/simulate-app.ts. */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { type Params, ProtocolClient } from "@trama/core/client";
import { type Event, type Op, type PromptGraph, Response } from "@trama/core/protocol";
import { ENGINE } from "@trama/engine/build";

export class EngineClient {
  readonly events: Event[] = [];
  readonly process: ChildProcess;
  readonly #protocol: ProtocolClient;
  /** Requests that a test wrote by hand. */
  readonly #raw = new Map<number, (response: Response) => void>();

  constructor(options: { root: string; args: string[]; env?: NodeJS.ProcessEnv }) {
    this.process = spawn(process.execPath, [ENGINE, ...options.args], {
      cwd: options.root,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", process.env.TRAMA_DEBUG ? "inherit" : "ignore"],
    });
    if (!this.process.stdout) throw new Error("No stdout");
    this.#protocol = new ProtocolClient(
      (request) => this.send(JSON.stringify(request)),
      (event) => this.events.push(event),
    );
    this.process.stdin?.on("error", () => {});
    this.process.on("close", () => this.#protocol.end(new Error("The engine ended")));
    createInterface({ input: this.process.stdout }).on("line", (line) => {
      const response = Response.safeParse(JSON.parse(line));
      const waiting = response.success && this.#raw.get(response.data.id);
      if (waiting) waiting(response.data);
      else this.#protocol.receive(line);
    });
  }

  send(line: string): void {
    this.process.stdin?.write(`${line}\n`);
  }

  /** Sends a message that may not be in the protocol. */
  async respond(id: number, message: object): Promise<Response> {
    const response = new Promise<Response>((resolve) => this.#raw.set(id, resolve));
    this.send(JSON.stringify(message));
    return response;
  }

  request<O extends Op>(op: O, params: Params<O>) {
    return this.#protocol.request(op, params);
  }

  async prompt(promptId: string): Promise<PromptGraph> {
    const { prompts } = await this.request("graph.get", { promptId });
    const [prompt] = prompts;
    if (!prompt) throw new Error("The prompt is not in the graph");
    return prompt;
  }

  /** Reads the prompt until `accept` returns true. */
  async until(
    promptId: string,
    accept: (prompt: PromptGraph) => boolean,
    limitMs = 45_000,
  ): Promise<PromptGraph> {
    const deadline = Date.now() + limitMs;
    for (;;) {
      const prompt = await this.prompt(promptId);
      if (accept(prompt)) return prompt;
      if (Date.now() > deadline) {
        throw new Error(`Gave up waiting. Last state: ${JSON.stringify(prompt)}`);
      }
      await sleep(50);
    }
  }

  /** Waits for an event, which may have arrived already. */
  async event(accept: (event: Event) => boolean, limitMs = 45_000): Promise<void> {
    const deadline = Date.now() + limitMs;
    while (!this.events.some(accept)) {
      if (Date.now() > deadline) throw new Error("The event did not arrive");
      await sleep(10);
    }
  }

  async close(): Promise<void> {
    if (this.process.exitCode !== null || this.process.signalCode !== null) return;
    const closed = new Promise((resolve) => this.process.on("close", resolve));
    this.#protocol.end(new Error("The engine was closed"));
    this.process.stdin?.end();
    await closed;
  }
}
