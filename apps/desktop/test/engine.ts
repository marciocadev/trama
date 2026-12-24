/** The controller of the page with the real engine, hooks and MCP server. Only Claude is fake. */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { enableProject } from "@trama/core";
import { ENGINE } from "@trama/engine/build";
import { expect, onTestFinished } from "vitest";
import { createFolder, git } from "../../../packages/core/test/project.ts";
import { Controller } from "../src/app/controller.ts";
import type { Project } from "../src/app/project.ts";
import { type Backend, BackendError } from "../src/lib/backend.ts";

export const REPOSITORY = join(import.meta.dirname, "../../..");
const FAKE = join(REPOSITORY, "packages/engine/test/fake-claude.ts");

/** Does in Node what src-tauri/src/engine.rs does. */
function createBackend(root: string) {
  let engine: ChildProcess | null = null;
  const notified: string[] = [];
  const backend: Backend = {
    platform: "linux",
    pickFolder: async () => root,
    startEngine: async (_, output) => {
      const args = [ENGINE, "--plugin", join(REPOSITORY, "plugin"), "--claude", FAKE];
      const child = spawn(process.execPath, args, {
        cwd: root,
        // An engine that is killed leaves the copy of the plugin behind. It goes with the project.
        env: { ...process.env, TMPDIR: join(root, ".git"), TEMP: join(root, ".git") },
        stdio: ["pipe", "pipe", "ignore"],
      });
      engine = child;
      createInterface({ input: child.stdout }).on("line", (line) => output({ type: "line", line }));
      child.on("close", () => {
        engine = null;
        output({ type: "exited", stderr: "", problem: null });
      });
    },
    stopEngine: async () => {
      engine?.stdin?.end();
      return engine !== null;
    },
    send: async (_, request) => {
      // It may have been told to stop already, while the page still reads what changed.
      const stdin = engine?.stdin;
      if (!stdin?.writable) throw new BackendError("not_running", "The engine is not running.");
      stdin.write(`${JSON.stringify(request)}\n`);
    },
    findPrograms: async (groups) => groups.map(() => null),
    checkFile: async () => {},
    openFile: async () => {},
    readVersion: async () => "0.0.0",
    findUpdate: async () => null,
    downloadUpdate: async () => {},
    installUpdate: async () => {},
    openReleasePage: async () => {},
    readLicenses: async () => "",
    notify: (title) => void notified.push(title),
    minimize: () => {},
    toggleMaximize: () => {},
    followMaximized: () => {},
    close: () => {},
    setBackground: () => {},
    show: () => {},
  };
  const stop = async (signal?: NodeJS.Signals) => {
    const child = engine;
    if (!child) return;
    const closed = new Promise((resolve) => child.on("close", resolve));
    if (signal) child.kill(signal);
    else child.stdin?.end();
    await closed;
  };
  return { backend, stop, notified };
}

export async function open(options: { enabled?: boolean } = {}) {
  const root = createFolder();
  git(root, "init", "--quiet");
  // What `/trama:on` does.
  if (options.enabled) enableProject(root, { history: true });
  const { backend, stop, notified } = createBackend(root);
  onTestFinished(() => stop());
  const saved = new Map([["trama.settings", JSON.stringify({ projects: [root] })]]);
  const controller = new Controller(backend, {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => void saved.set(key, value),
  });
  const { project } = controller.store.get();
  if (!project) throw new Error("The last project was not opened");
  await until(project, ({ connection }) => connection === "ready");
  const send = async (text: string) => {
    controller.setDraft(text);
    await controller.submit();
    expect(controller.store.get()).toMatchObject({ error: null, tab: "graph" });
  };
  return { root, controller, project, send, stop, notified };
}

export type State = ReturnType<Project["store"]["get"]>;

/** Waits for the store of the project, as a component does. */
export function until(project: Project, accept: (state: State) => boolean): Promise<State> {
  return expect
    .poll(() => accept(project.store.get()), { timeout: 45_000, interval: 20 })
    .toBe(true)
    .then(() => project.store.get());
}

export const selected = ({ graphs, selectedId }: State) => graphs[selectedId ?? ""];
export const hasStatus = (status: string) => (state: State) => selected(state)?.status === status;

/** Runs Claude as the terminal does, without the engine. */
export async function runInTerminal(root: string, text: string): Promise<void> {
  const args = [
    FAKE,
    "-p",
    "--plugin-dir",
    join(REPOSITORY, "plugin"),
    "--session-id",
    randomUUID(),
  ];
  const child = spawn(process.execPath, args, { cwd: root, stdio: ["pipe", "ignore", "inherit"] });
  onTestFinished(() => void child.kill());
  child.stdin.end(text);
  await new Promise((resolve) => child.on("close", resolve));
}

/** Runs a prompt until its plan waits for the user. */
export async function openPlan(text: string) {
  const app = await open();
  await app.send(text);
  const prompt = selected(await until(app.project, hasStatus("awaiting_approval")));
  if (!prompt) throw new Error("There is no prompt");
  const step = (title: string) => prompt.steps.find((other) => other.title === title)?.id ?? "";
  const now = () => selected(app.project.store.get());
  return { ...app, prompt, step, now };
}
