/** The controller of the page with the real engine, hooks and MCP server. Only Claude is fake. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Request } from "@trama/core/protocol";
import { ENGINE } from "@trama/engine/build";
import { expect, onTestFinished, test } from "vitest";
import { createFolder, git } from "../../../packages/core/test/project.ts";
import { Controller } from "../src/app/controller.ts";
import type { Project } from "../src/app/project.ts";
import { type Backend, BackendError } from "../src/lib/backend.ts";

const REPOSITORY = join(import.meta.dirname, "../../..");
const FAKE = join(REPOSITORY, "packages/engine/test/fake-claude.ts");

/** Does in Node what src-tauri/src/engine.rs does. */
function createBackend(root: string) {
  let engine: ChildProcess | null = null;
  const backend: Backend = {
    platform: "linux",
    pickFolder: async () => root,
    startEngine: async (_, output) => {
      const args = [ENGINE, "--plugin", join(REPOSITORY, "plugin"), "--claude", FAKE];
      const child = spawn(process.execPath, args, {
        cwd: root,
        stdio: ["pipe", "pipe", "ignore"],
      });
      engine = child;
      createInterface({ input: child.stdout }).on("line", (line) => output({ type: "line", line }));
      child.on("close", () => {
        engine = null;
        output({ type: "exited", stderr: "" });
      });
    },
    send: async (_, request) => {
      if (!engine) throw new BackendError("not_running", "The engine is not running.");
      engine.stdin?.write(`${JSON.stringify(request)}\n`);
    },
    minimize: () => {},
    toggleMaximize: () => {},
    close: () => {},
  };
  const stop = async (signal?: NodeJS.Signals) => {
    const child = engine;
    if (!child) return;
    const closed = new Promise((resolve) => child.on("close", resolve));
    if (signal) child.kill(signal);
    else child.stdin?.end();
    await closed;
  };
  return { backend, stop };
}

async function open() {
  const root = createFolder();
  git(root, "init", "--quiet");
  const { backend, stop } = createBackend(root);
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
  return { root, controller, project, send, stop };
}

type State = ReturnType<Project["store"]["get"]>;

/** Waits for the store of the project, as a component does. */
function until(project: Project, accept: (state: State) => boolean): Promise<State> {
  return expect
    .poll(() => accept(project.store.get()), { timeout: 45_000, interval: 20 })
    .toBe(true)
    .then(() => project.store.get());
}

const selected = ({ graphs, selectedId }: State) => graphs[selectedId ?? ""];
const hasStatus = (status: string) => (state: State) => selected(state)?.status === status;

test("a prompt goes from the box to the answer", async () => {
  const { root, project, send } = await open();
  expect(existsSync(join(root, ".trama"))).toBe(false);
  await send("[answer] What is this?");
  const state = await until(project, hasStatus("answered"));
  expect(selected(state)?.answer).toBeTruthy();
  expect(state.live).toEqual({});
  expect(state.prompts).toMatchObject([{ number: 1, status: "answered" }]);
});

test("a prompt that waits for approval is counted and can be cancelled", async () => {
  const { controller, project, send } = await open();
  await send("[complete] Add a greeting");
  await send("[answer] And then?");
  const queued = project.store.get().selectedId;
  expect(selected(project.store.get())?.status).toBe("queued");
  const [, first] = project.store.get().prompts;
  controller.showPrompt(first?.id ?? "");
  await until(project, hasStatus("awaiting_approval"));
  await controller.cancel();
  await until(project, hasStatus("interrupted"));
  controller.showPrompt(queued ?? "");
  await until(project, hasStatus("answered"));
});

test("a usage limit is told apart from other failures", async () => {
  const { project, send } = await open();
  await send("[limit]");
  const state = await until(project, hasStatus("failed"));
  expect(selected(state)?.failure?.code).toBe("usage_limit");
});

test("after the engine dies, the user can reconnect and nothing is lost", async () => {
  const { controller, project, send, stop } = await open();
  await send("[hang]");
  await until(project, ({ live }) => Object.values(live).some(({ text }) => text !== ""));
  await stop("SIGKILL");
  await until(project, ({ connection }) => connection === "offline");
  await controller.submit();
  await controller.reconnect();
  const state = await until(project, hasStatus("interrupted"));
  expect(state).toMatchObject({ connection: "ready", problem: null });
});

test("Rust accepts exactly the operations of the protocol", () => {
  const source = readFileSync(join(REPOSITORY, "apps/desktop/src-tauri/src/engine.rs"), "utf8");
  const list = /const OPERATIONS[^=]*= \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  const accepted = [...list.matchAll(/"([^"]+)"/g)].map(([, op]) => op);
  expect(accepted).toEqual(Request.options.map(({ shape }) => shape.op.value));
});
