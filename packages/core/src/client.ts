/** The app's side of docs/protocol.md, whatever carries the lines. No Node imports. */
import {
  type ErrorCode,
  Event,
  type Op,
  RESPONSE_DATA,
  type Request,
  Response,
  type ResponseData,
} from "./protocol.ts";

export type Params<O extends Op> = Omit<Extract<Request, { op: O }>, "id" | "op">;

export class ProtocolError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

type Waiting = { resolve: (response: Response) => void; reject: (error: Error) => void };

export class ProtocolClient {
  readonly #send: (request: Request) => void | Promise<void>;
  readonly #onEvent: (event: Event) => void;
  readonly #waiting = new Map<number, Waiting>();
  /** Not 1: after the page reloads, the engine may still answer requests of the page before. */
  #nextId = Math.floor(Math.random() * 2 ** 40);
  #ended: Error | null = null;

  constructor(send: (request: Request) => void | Promise<void>, onEvent: (event: Event) => void) {
    this.#send = send;
    this.#onEvent = onEvent;
  }

  async request<O extends Op>(op: O, params: Params<O>): Promise<ResponseData<O>> {
    if (this.#ended) throw this.#ended;
    const id = this.#nextId++;
    const answered = new Promise<Response>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
    });
    // `Params` keeps exactly the fields of `op`; TypeScript cannot join them back.
    const request = { id, op, ...params } as unknown as Request;
    try {
      await this.#send(request);
    } catch (error) {
      this.#waiting.delete(id);
      throw error;
    }
    const response = await answered;
    if (!response.ok) throw new ProtocolError(response.error.code, response.error.message);
    // The schema of `op` produces exactly its data; TypeScript cannot follow the lookup.
    return RESPONSE_DATA[op].parse(response.data) as ResponseData<O>;
  }

  /** Takes one line written by the engine. */
  receive(line: string): void {
    const message: unknown = JSON.parse(line);
    const event = Event.safeParse(message);
    if (event.success) {
      this.#onEvent(event.data);
      return;
    }
    const response = Response.parse(message);
    this.#waiting.get(response.id)?.resolve(response);
    this.#waiting.delete(response.id);
  }

  /** The engine is gone: nobody will answer the open requests. */
  end(error: Error): void {
    this.#ended = error;
    for (const { reject } of this.#waiting.values()) reject(error);
    this.#waiting.clear();
  }
}
