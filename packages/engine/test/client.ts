/** Talks to the bundled engine as the app does. Also used by scripts/simulate-app.ts. */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  Event,
  type Op,
  type PromptGraph,
  RESPONSE_DATA,
  type Request,
  Response,
  type ResponseData,
} from "@trama/core/protocol";
import { ENGINE } from "@trama/engine/build";

type Params<O extends Op> = Omit<Extract<Request, { op: O }>, "id" | "op">;

export class EngineClient {
  readonly events: Event[] = [];
  readonly process: ChildProcess;
  readonly #waiting = new Map<
    number,
    { resolve: (response: Response) => void; reject: (error: Error) => void }
  >();
  #closed = false;
  #nextId = 1;

  constructor(options: { root: string; args: string[]; env?: NodeJS.ProcessEnv }) {
    this.process = spawn(process.execPath, [ENGINE, ...options.args], {
      cwd: options.root,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", process.env.TRAMA_DEBUG ? "inherit" : "ignore"],
    });
    if (!this.process.stdout) throw new Error("No stdout");
    this.process.stdin?.on("error", () => {});
    this.process.on("close", () => {
      this.#closed = true;
      for (const { reject } of this.#waiting.values()) reject(new Error("The engine ended"));
    });
    createInterface({ input: this.process.stdout }).on("line", (line) => {
      const message: unknown = JSON.parse(line);
      const event = Event.safeParse(message);
      if (event.success) {
        this.events.push(event.data);
        return;
      }
      const response = Response.parse(message);
      this.#waiting.get(response.id)?.resolve(response);
      this.#waiting.delete(response.id);
    });
  }

  send(line: string): void {
    this.process.stdin?.write(`${line}\n`);
  }

  async respond(id: number, message: object): Promise<Response> {
    if (this.#closed) throw new Error("The engine is closed");
    const response = new Promise<Response>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
    });
    this.send(JSON.stringify(message));
    return response;
  }

  async request<O extends Op>(op: O, params: Params<O>): Promise<ResponseData<O>> {
    const id = this.#nextId++;
    const response = await this.respond(id, { id, op, ...params });
    if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`);
    // The schema of `op` produces exactly its data; TypeScript cannot follow the lookup.
    return RESPONSE_DATA[op].parse(response.data) as ResponseData<O>;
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
    this.#closed = true;
    this.process.stdin?.end();
    await closed;
  }
}
