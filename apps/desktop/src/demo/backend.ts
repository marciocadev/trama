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
 *   no_node       a project in WSL, which has no Node to run the engine
 *   running       the plan is approved, and the steps go one after the other
 *   direct        a prompt whose plan starts without waiting for the user
 *   permission    the same, and Claude asks for permission
 *   tool          a tool of an MCP server asks before there is a plan
 *   done          finished, with changes to review and some outside the plan
 *   large         a plan of 60 steps, approved
 *   update        there is a newer version of the app
 *   old_plugin    the plugin in the terminal is older than the app
 */
import type { Event, Op, Request, ResponseData } from "@trama/core/protocol";
import type { Backend, EngineOutput, NewVersion, Platform } from "../lib/backend.ts";
import { NO_CHECKS } from "../lib/checks.ts";
import type { Settings, SettingsStorage } from "../lib/settings.ts";
import { DEMO_COMMAND, DEMO_MODELS, DemoProject, type Scene } from "./project.ts";

const PROJECTS = ["/home/ana/code/my-api", "/home/ana/code/storefront", "/home/ana/code/tools"];
const WSL_PROJECT = String.raw`\\wsl.localhost\Ubuntu\home\ana\code\my-api`;

const DEMO_CHECKS = { ...NO_CHECKS, command: DEMO_COMMAND };

const SCENES: readonly string[] = [
  "running",
  "direct",
  "permission",
  "tool",
  "done",
  "large",
] satisfies Scene[];
const isScene = (situation: string | null): situation is Scene => SCENES.includes(situation ?? "");

/** `pace` 1 plays the runs at the speed of a person who watches, and 0.1 ten times faster. */
export function createDemo(
  situation: string | null,
  pace = 1,
): { backend: Backend; storage: SettingsStorage } {
  const projects = situation === "no_node" ? [WSL_PROJECT] : PROJECTS;
  // Only the finished one was checked. In the others, the user has not written a command yet.
  const checks = situation === "done" ? { [PROJECTS[0] ?? ""]: DEMO_CHECKS } : {};
  const settings: Partial<Settings> = situation === "empty" ? {} : { projects, checks };
  return { backend: createDemoBackend(situation, pace), storage: memory(settings) };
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

const NEW_VERSION: NewVersion = {
  version: "0.6.0",
  notes: [
    "- Colour the code in the diffs",
    "- Show what each prompt used",
    "- Update the app from inside it",
  ].join("\n"),
  canInstall: true,
};

type Handlers = {
  [O in Op]: (request: Extract<Request, { op: O }>) => ResponseData<O>;
};

function createDemoBackend(situation: string | null, pace: number): Backend {
  const engines = new Map<
    string,
    { project: DemoProject; output: ((output: EngineOutput) => void) | null }
  >();
  let maximized = false;
  let tellMaximized: (maximized: boolean) => void = () => {};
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
        const problem = {
          code: "node_missing",
          message: "Trama needs Node 22.13 or later, and did not find Node.",
        };
        setTimeout(() => output({ type: "exited", stderr: "", problem }), 50);
        return;
      }
      const emit = (event: Event) =>
        engines.get(root)?.output?.({ type: "line", line: JSON.stringify(event) });
      const isNew = situation === "new" || root.endsWith("new-idea");
      const scene = isScene(situation) ? situation : "plan";
      const project =
        engines.get(root)?.project ?? new DemoProject(root, { emit, empty: isNew, scene, pace });
      engines.set(root, { project, output });
      if (situation === "stopped") {
        setTimeout(
          () =>
            output({
              type: "exited",
              stderr: "Error: database disk image is malformed",
              problem: null,
            }),
          300,
        );
        situation = null;
      }
    },

    stopEngine: async (root) => {
      const engine = engines.get(root);
      if (!engine?.output) return false;
      const { project, output } = engine;
      project.stop();
      engine.output = null;
      output({ type: "exited", stderr: "", problem: null });
      return true;
    },

    send: async (root, request) => {
      const engine = engines.get(root);
      if (!engine || situation === "loading") return;
      const answer = (body: object) =>
        engine.output?.({ type: "line", line: JSON.stringify({ id: request.id, ...body }) });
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
        "prompt.submit": (request) => project.submit(request),
        "prompt.cancel": ({ promptId }) => project.cancel(promptId),
        "prompt.list": ({ cursor }) => project.list(cursor),
        "prompt.image": ({ promptId, index }) => project.image(promptId, index),
        "graph.get": ({ promptId }) => project.graph(promptId),
        "plan.decide": ({ planId, decision }) => project.decide(planId, decision),
        "permission.decide": ({ requestId, allow }) => project.answerPermission(requestId, allow),
        "change.content": ({ changeId }) => project.content(changeId),
        "change.review": ({ changeIds, reviewed }) => project.review(changeIds, reviewed),
        "change.assign": ({ changeId, stepId }) => project.assign(changeId, stepId),
        "undo.preview": ({ changeIds }) => project.previewUndo(changeIds),
        "undo.apply": ({ changeIds }) => project.undo(changeIds),
        "checks.set": ({ command }) => project.setChecks(command),
        "checks.run": ({ promptId }) => project.runChecks(promptId),
        "checks.stop": () => project.stopChecks(),
        "usage.total": ({ since }) => project.usage(since),
        "models.list": () => ({ models: DEMO_MODELS }),
        "plugin.installed": () => ({ version: situation === "old_plugin" ? "0.1.0" : null }),
        "files.search": ({ query }) => project.search(query),
        "files.list": () => ({ files: project.files(), truncated: false }),
        "file.read": ({ file }) => project.read(file),
      };
      // The key and the request always belong to the same operation.
      const handle = handlers[request.op] as (request: Request) => unknown;
      answer({ ok: true, data: handle(request) });
    },

    // Three editors, and the first place of each. Nothing opens.
    findPrograms: async (groups) =>
      groups.map((places) =>
        /(?:^|[\\/])(?:code|cursor|webstorm(?:64)?|mate)(?:\.exe)?$/i.test(places[0] ?? "")
          ? (places[0] ?? null)
          : null,
      ),
    checkFile: async () => {},
    openFile: async () => {},

    readLicenses: async () => "The app has the licenses. This demonstration does not.",
    readVersion: async () => "0.5.0",
    findUpdate: async () => (situation === "update" ? NEW_VERSION : null),
    downloadUpdate: async (onProgress) => {
      for (let percent = 0; percent <= 100; percent += 4) {
        onProgress(percent);
        await new Promise((resolve) => setTimeout(resolve, 120 * pace));
      }
    },
    installUpdate: async () => window.location.reload(),
    openReleasePage: async () => {},
    notify: (title, body) => console.info(`Notification: ${title}. ${body}`),
    minimize: () => {},
    toggleMaximize: () => {
      maximized = !maximized;
      tellMaximized(maximized);
    },
    followMaximized: (listener) => {
      tellMaximized = listener;
      listener(maximized);
    },
    close: () => {},
    setBackground: () => {},
    show: () => {},
  };
}
