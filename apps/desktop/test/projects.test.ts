/** Which projects are open, without a window. The demonstration takes the place of the engine. */
import { describe, expect, test, vi } from "vitest";
import { Controller } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { loadSettings, MAX_PROJECTS, withOpen } from "../src/lib/settings.ts";

const API = "/home/ana/code/my-api";
const STORE = "/home/ana/code/storefront";
const TOOLS = "/home/ana/code/tools";

const read = (saved: object) =>
  loadSettings({ getItem: () => JSON.stringify(saved), setItem: () => {} });

describe("letters of the title bar", () => {
  test("version 0.3.0 showed the recent projects, and they keep their colours", () => {
    const { open } = read({ projects: ["/d", "/a", "/c", "/b", "/e"] });
    expect(open).toEqual([
      { root: "/d", tone: 3 },
      { root: "/a", tone: 0 },
      { root: "/c", tone: 2 },
      { root: "/b", tone: 1 },
    ]);
  });

  test("a user who closed every project finds none open", () => {
    expect(read({ projects: ["/a"], open: [] }).open).toEqual([]);
  });

  test("damaged ones do not take the rest of the settings along", () => {
    const damaged = { projects: ["/a"], open: [{ root: "/a", tone: 9 }], drafts: { "/a": "text" } };
    expect(read(damaged)).toMatchObject({
      projects: ["/a"],
      open: [{ root: "/a", tone: 0 }],
      drafts: { "/a": "text" },
    });
  });

  test("a colour stays with its project, and a new one takes a colour that is free", () => {
    const three = ["/c", "/b", "/a"].reduce(withOpen, []);
    expect(three.map(({ root }) => root)).toEqual(["/a", "/b", "/c"]);
    expect(withOpen(three, "/c")).toEqual([three[2], three[0], three[1]]);

    const without = three.filter(({ root }) => root !== "/b");
    const freed = three.find(({ root }) => root === "/b")?.tone;
    expect(withOpen(without, "/new")).toEqual([{ root: "/new", tone: freed }, ...without]);
  });

  test("a fifth one takes the place and the colour of the oldest", () => {
    const four = ["/d", "/c", "/b", "/a"].reduce(withOpen, []);
    const five = withOpen(four, "/e");
    expect(five.map(({ root }) => root)).toEqual(["/e", "/a", "/b", "/c"]);
    expect(new Set(five.map(({ tone }) => tone)).size).toBe(4);
  });
});

/** Tells when engines start and end. An engine ends only when `end` says so. */
function createSlowDemo() {
  const { backend, storage } = createDemo(null);
  const { startEngine, stopEngine } = backend;
  const log: string[] = [];
  const ends: (() => void)[] = [];
  backend.startEngine = async (root, output) => {
    log.push(`start ${root}`);
    await startEngine(root, output);
  };
  backend.stopEngine = async (root) => {
    log.push(`stop ${root}`);
    ends.push(() => void stopEngine(root));
    return true;
  };
  const controller = new Controller(backend, storage);
  const of = (root: string) => log.filter((line) => line.endsWith(root));
  const isReady = (root: string) =>
    vi.waitFor(() => {
      const { project } = controller.store.get();
      expect(project?.root).toBe(root);
      expect(project?.store.get().connection).toBe("ready");
    });
  return { backend, storage, controller, log, ends, of, isReady };
}

describe("engines", () => {
  test("closing ends the engine, and the one used before comes back", async () => {
    const { storage, controller, of, isReady } = createSlowDemo();
    await isReady(API);
    await controller.openProject(STORE);
    controller.closeProject();
    await isReady(API);
    await vi.waitFor(() => expect(of(STORE)).toEqual([`start ${STORE}`, `stop ${STORE}`]));
    expect(of(API)).toEqual([`start ${API}`]);

    const { projects, open } = loadSettings(storage);
    expect(projects).toEqual([API, STORE, TOOLS]);
    expect(open.map(({ root }) => root)).toEqual([API, TOOLS]);
  });

  test("a project that was not used in this session has no engine to end", async () => {
    const { controller, of, isReady } = createSlowDemo();
    await isReady(API);
    controller.closeProject(TOOLS);
    expect(controller.store.get().project?.root).toBe(API);
    await controller.openProject(STORE);
    expect(of(TOOLS)).toEqual([]);
  });

  test("a new engine waits for the old one, however often the project is opened", async () => {
    const { controller, ends, of, isReady } = createSlowDemo();
    await isReady(API);
    controller.closeProject(API);
    void controller.openProject(API);
    await vi.waitFor(() => expect(ends).toHaveLength(1));
    // Closed while it waits, and opened once more.
    controller.closeProject(API);
    void controller.openProject(API);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(of(API)).toEqual([`start ${API}`, `stop ${API}`]);
    expect(controller.store.get().project?.store.get().connection).toBe("loading");

    ends[0]?.();
    await isReady(API);
    expect(of(API)).toEqual([`start ${API}`, `stop ${API}`, `start ${API}`]);
  });

  test("an engine that is still starting is ended once it has started", async () => {
    const { backend, storage } = createDemo(null);
    const { startEngine } = backend;
    let start = () => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const asked: string[] = [];
    backend.startEngine = async (root, output) => {
      asked.push(root);
      if (root === API) await started;
      await startEngine(root, output);
    };
    const stop = vi.spyOn(backend, "stopEngine");
    const controller = new Controller(backend, storage);
    await vi.waitFor(() => expect(asked).toEqual([API]));
    controller.closeProject(API);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stop).not.toHaveBeenCalled();
    start();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith(API));
  });

  test("a project that is closed at once starts no engine", async () => {
    const { controller, of, isReady } = createSlowDemo();
    controller.closeProject(API);
    await isReady(STORE);
    expect(of(API)).toEqual([]);
  });

  test("an engine that did not start does not stand in the way", async () => {
    const { backend, storage } = createDemo(null);
    vi.spyOn(backend, "startEngine").mockRejectedValueOnce(new Error("no"));
    const controller = new Controller(backend, storage);
    const { project } = controller.store.get();
    await vi.waitFor(() => expect(project?.store.get().connection).toBe("offline"));
    controller.closeProject(API);
    await controller.openProject(API);
    expect(controller.store.get().project?.store.get().connection).toBe("ready");
  });

  test("an engine that could not have the project is ended too", async () => {
    const { backend, storage } = createDemo("already_open");
    const { stopEngine } = backend;
    const ended: [string, boolean][] = [];
    backend.stopEngine = async (root) => {
      const result = await stopEngine(root);
      ended.push([root, result]);
      return result;
    };
    const controller = new Controller(backend, storage);
    const { project } = controller.store.get();
    await vi.waitFor(() => expect(project?.store.get().problem?.code).toBe("already_open"));
    controller.closeProject(API);
    await vi.waitFor(() => expect(ended).toEqual([[API, true]]));
    await controller.openProject(API);
    expect(controller.store.get().project?.root).toBe(API);
  });

  test("an open project is still trusted after many others", async () => {
    const { controller, isReady } = createSlowDemo();
    await isReady(API);
    for (let index = 0; index < MAX_PROJECTS; index++) {
      const opened = controller.openProject(`/home/ana/code/other-${index}`);
      controller.answerTrust(true);
      await opened;
      controller.closeProject();
      await isReady(API);
    }
    const { projects, open } = controller.store.get().settings;
    for (const { root } of open) expect(projects).toContain(root);
    expect(projects.length).toBeLessThanOrEqual(MAX_PROJECTS + open.length);
  });
});
