/**
 * Stands in for Tauri and the engine in a normal browser, with made-up data. It speaks the real
 * protocol, so the page does not know the difference. `?demo=` opens one situation:
 *
 *   empty         no project was ever opened
 *   new           a project that does not use Trama yet
 *   loading       the engine never answers
 *   missing       Claude Code is not installed
 *   logged_out    Claude Code is not signed in
 *   already_open  another window has the project
 *   stopped       the engine ended by itself
 *   no_node       there is no Node to run the engine
 */
import type { Event, Op, Request, ResponseData } from "@trama/core/protocol";
import { type Backend, BackendError, type EngineOutput, type Platform } from "../lib/backend.ts";
import type { Settings, SettingsStorage } from "../lib/settings.ts";
import { DemoProject } from "./project.ts";

const PROJECTS = ["/home/ana/code/my-api", "/home/ana/code/storefront", "/home/ana/code/tools"];

export function createDemo(situation: string | null): {
  backend: Backend;
  storage: SettingsStorage;
} {
  const settings: Partial<Settings> = situation === "empty" ? {} : { projects: PROJECTS };
  return { backend: createDemoBackend(situation), storage: memory(settings) };
}

function memory(settings: Partial<Settings>): SettingsStorage {
  let saved = JSON.stringify(settings);
  return {
    getItem: () => saved,
    setItem: (_, value) => {
      saved = value;
    },
  };
}

type Handlers = {
  [O in Op]?: (request: Extract<Request, { op: O }>) => ResponseData<O>;
};

function createDemoBackend(situation: string | null): Backend {
  const engines = new Map<
    string,
    { project: DemoProject; output: (output: EngineOutput) => void }
  >();
  const agent = navigator.userAgent;
  const platform: Platform = agent.includes("Windows")
    ? "windows"
    : agent.includes("Mac OS")
      ? "macos"
      : "linux";

  return {
    platform,
    pickFolder: async () => "/home/ana/code/new-idea",

    startEngine: async (root, output) => {
      if (situation === "no_node") {
        throw new BackendError(
          "node_missing",
          "Trama needs Node 22.13 or later, and did not find Node.",
        );
      }
      const emit = (event: Event) =>
        engines.get(root)?.output({ type: "line", line: JSON.stringify(event) });
      const isNew = situation === "new" || root.endsWith("new-idea");
      const project = engines.get(root)?.project ?? new DemoProject(root, { emit, empty: isNew });
      engines.set(root, { project, output });
      if (situation === "stopped") {
        setTimeout(
          () => output({ type: "exited", stderr: "Error: database disk image is malformed" }),
          300,
        );
        situation = null;
      }
    },

    send: async (root, request) => {
      const engine = engines.get(root);
      if (!engine || situation === "loading") return;
      const answer = (body: object) =>
        engine.output({ type: "line", line: JSON.stringify({ id: request.id, ...body }) });
      if (situation === "already_open") {
        const error = {
          code: "already_open",
          message: "This project is already open in another window.",
        };
        answer({ ok: false, error });
        return;
      }
      const { project } = engine;
      if (situation === "missing" || situation === "logged_out") project.claude = situation;
      const handlers: Handlers = {
        "project.open": () => project.view(),
        "project.enable": ({ history }) => project.enable(history),
        "prompt.submit": ({ text }) => project.submit(text),
        "prompt.cancel": ({ promptId }) => project.cancel(promptId),
        "prompt.list": ({ cursor }) => project.list(cursor),
        "graph.get": ({ promptId }) => project.graph(promptId),
        "files.search": ({ query }) => project.search(query),
      };
      // The key and the request always belong to the same operation.
      const handle = handlers[request.op] as ((request: Request) => unknown) | undefined;
      if (handle) answer({ ok: true, data: handle(request) });
      else
        answer({
          ok: false,
          error: { code: "rule", message: "The demonstration cannot do this." },
        });
    },

    minimize: () => {},
    toggleMaximize: () => {},
    close: () => {},
  };
}
