/**
 * Builds the app and uses it in its real window, from a prompt to an undo, with the fake Claude of
 * the tests of the engine.
 *
 *   pnpm window [--times <number>] [--no-build]
 *
 * The program is the one that is shipped, with another name for its data and with two files around
 * its own: `apps/desktop/test/window/watch.js` in the page, which keeps the errors, and an
 * `engine.mjs` that starts the engine with the fake Claude. So it touches neither the projects of an
 * installed Trama nor the Claude Code of the user.
 *
 * When it fails, the picture of the window and the logs are in
 * `apps/desktop/src-tauri/target/window-check/failure`.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { openProjectDb, recentEngines } from "@trama/core";
import { ENGINE } from "@trama/engine/build";
import { AppWindow, until } from "./webdriver.ts";

const { values: options } = parseArgs({
  options: {
    times: { type: "string", default: "1" },
    build: { type: "boolean", default: true },
  },
  allowNegative: true,
});
const times = Number(options.times);
if (!Number.isInteger(times) || times < 1) throw new Error("--times needs a number from 1.");
const isWindows = process.platform === "win32";
if (!isWindows && process.platform !== "linux") {
  throw new Error("macOS has no driver for the window of an app.");
}

const root = join(import.meta.dirname, "..");
const desktop = join(root, "apps/desktop");
const target = join(desktop, "src-tauri/target");
const work = join(target, "window-check");
const failure = join(work, "failure");
const app = join(target, "debug", `trama-desktop${isWindows ? ".exe" : ""}`);
/** The folders of the data of an app have its identifier, on every system. */
const IDENTIFIER = "io.github.marciocadev.trama-desktop.window-check";
/** WebView2 is driven through it. */
const DEBUG_PORT = 14_321;
/** The scenario of the fake Claude is in brackets. */
const PROMPT = "[complete] Add a greeting";
const FAKE = join(root, "packages/engine/test/fake-claude.ts");

function build(): void {
  const node = (...args: string[]) =>
    execFileSync(process.execPath, args, { cwd: desktop, stdio: "inherit" });
  node(join(root, "scripts/prepare-sidecar.mjs"));
  node("resources.ts");

  const page = join(work, "page");
  rmSync(work, { recursive: true, force: true });
  cpSync(join(desktop, "dist"), page, { recursive: true });
  cpSync(join(desktop, "test/window/watch.js"), join(page, "watch.js"));
  const index = join(page, "index.html");
  const html = readFileSync(index, "utf8");
  const watched = html.replace("<head>", '<head><script src="/watch.js"></script>');
  if (watched === html) throw new Error("The page has no <head>.");
  writeFileSync(index, watched);

  writeFileSync(
    join(work, "engine.mjs"),
    `process.argv.push("--claude", ${JSON.stringify(FAKE)});\n` +
      `await import(${JSON.stringify(pathToFileURL(ENGINE).href)});\n`,
  );

  // The rest is what Tauri uses by itself.
  const additionalBrowserArgs =
    `--remote-debugging-port=${DEBUG_PORT} ` +
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
  const { windows } = JSON.parse(
    readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8"),
  ).app;
  const config = join(work, "config.json");
  // Paths from `src-tauri`: the page may also be an address, and Tauri takes `D:\\` for one.
  writeFileSync(
    config,
    JSON.stringify({
      identifier: IDENTIFIER,
      build: { beforeBuildCommand: "", frontendDist: "target/window-check/page" },
      ...(isWindows ? { app: { windows: [{ ...windows[0], additionalBrowserArgs }] } } : {}),
      bundle: {
        resources: {
          "../../../packages/engine/dist/engine.mjs": null,
          "target/window-check/engine.mjs": "engine.mjs",
        },
      },
    }),
  );
  const cli = join(desktop, "node_modules/@tauri-apps/cli/tauri.js");
  node(cli, "build", "--debug", "--no-bundle", "--config", config);
}

async function check(time: number): Promise<void> {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "trama-window-")));
  const project = join(folder, "project");
  mkdirSync(project);
  execFileSync("git", ["-C", project, "init", "--quiet"]);
  writeFileSync(join(project, "readme.txt"), "A greeting app\n");
  rmSync(failure, { recursive: true, force: true });
  mkdirSync(failure, { recursive: true });
  // The last things of an app may be written after its window is gone, so each one has its own.
  const data = join(work, "data", String(time));
  // Windows does not take the folder of the data from a variable.
  if (isWindows) remove(join(process.env.LOCALAPPDATA ?? "", IDENTIFIER));

  const log = join(failure, "app.log");
  let window: AppWindow | null = null;
  try {
    window = await AppWindow.open({
      app,
      env: {
        ...process.env,
        XDG_DATA_HOME: join(data, "data"),
        XDG_CONFIG_HOME: join(data, "config"),
        XDG_CACHE_HOME: join(data, "cache"),
      },
      log,
      debugPort: DEBUG_PORT,
      cache: join(target, "edge-driver"),
    });
    await use(window, project);
  } catch (error) {
    if (window) await keep(window);
    console.error(readFileSync(log, "utf8").split("\n").slice(-40).join("\n"));
    console.error(`What is known of the failure is in ${failure}`);
    throw error;
  } finally {
    await window?.close();
    // The engine leaves when the app is gone, and until then Windows keeps the folder.
    remove(folder);
  }
  rmSync(failure, { recursive: true });
}

/** The element of this kind that a user sees with this name. An item of a menu has its keys below. */
const named = (selector: string, name: string) => `
  [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) =>
    element.checkVisibility() &&
    (element.getAttribute("aria-label") ?? element.innerText.split("\\n")[0]).trim() === ${JSON.stringify(name)}
  )`;
/** A line of the explorer. */
const file = (path: string) => `document.querySelector('[role=treeitem][title="${path}"]')`;
/** The step of the graph with this title. */
const step = (title: string) => `
  [...document.querySelectorAll(".react-flow__node-step")].find((node) =>
    node.querySelector("p").innerText === ${JSON.stringify(title)}
  )`;
const stepSays = (title: string, state: string) =>
  `${step(title)}?.innerText.split("\\n").includes(${JSON.stringify(state)})`;

async function use(window: AppWindow, project: string): Promise<void> {
  const press = (name: string) =>
    window.click(`"${name}" was pressed`, named("button, [role=menuitem]", name));
  /** Its errors go away when the page is loaded again, so this comes before that too. */
  const expectNoErrors = async () => {
    const troubles = (await window.read("window.troubles ?? null")) as string[] | null;
    if (!troubles) throw new Error("The page does not keep its errors.");
    if (troubles.length > 0) throw new Error(`The page had errors:\n${troubles.join("\n")}`);
    console.log("ok: no errors, and nothing refused by the content policy");
  };
  const name = basename(project);

  await window.until("the page opens", named("button", "Go"));
  await expectNoErrors();
  // No driver can click in the dialog that asks for a folder.
  const settings = { findUpdates: false, projects: [project], open: [{ root: project, tone: 0 }] };
  await window.read(
    `localStorage.setItem("trama.settings", ${JSON.stringify(JSON.stringify(settings))})`,
  );
  await window.reload();
  await window.until("the project opens", `${named("button", "Add a file")}?.disabled === false`);

  await window.type("a prompt was typed", 'document.querySelector("textarea")', PROMPT);
  await press("Go");
  for (const title of ["model", "route", "docs"]) {
    await window.until(`the plan has "${title}"`, step(title));
  }
  await press("Approve");
  for (const title of ["model", "route", "docs"]) {
    await window.until(`"${title}" ends`, stepSays(title, "Done"));
  }
  await window.until("a step says its cost", `${step("route")}?.innerText.includes("~$0.")`);
  expect("the file of a step", readFileSync(join(project, "src/route.txt"), "utf8"), "route\n");
  await expectNoErrors();

  await window.click("the Code tab was chosen", named("[role=tab]", "Code"));
  await window.click("its folder was opened", file("src"));
  await window.click("the file was chosen", file("src/route.txt"));
  await window.until(
    "its code is on screen",
    'document.querySelector(".view-lines")?.innerText.trim() === "route"',
  );
  await window.until("its line has the mark of a step", 'document.querySelector(".author-bar")');
  await window.until(
    "the explorer says which step",
    `${file("src/route.txt")}.innerText.includes("S2")`,
  );
  await expectNoErrors();

  await window.click("the Graph tab was chosen", named("[role=tab]", "Graph"));
  await window.click("the step was chosen", step("route"));
  await press("Undo S2");
  await press("Undo 1 file");
  await window.until("the step is undone", stepSays("route", "Undone"));
  expect("the file of the step is there", existsSync(join(project, "src/route.txt")), false);
  expect("the file of another step is there", existsSync(join(project, "src/model.txt")), true);

  const engine = engineOf(project);
  await press("Trama menu");
  await press(`Close ${name}`);
  await window.until("no project is open", named("button", "Open"));
  await until("its engine ends", () => !isRunning(engine));
  await expectNoErrors();
}

/** The process of the engine that has the project open. */
function engineOf(project: string): number {
  const db = openProjectDb(project);
  try {
    const [engine] = recentEngines(db);
    if (engine === undefined) throw new Error("The project has no engine.");
    return engine;
  } finally {
    db.close();
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function expect(what: string, found: unknown, wanted: unknown): void {
  if (found !== wanted) throw new Error(`${what}: found ${found}, not ${wanted}`);
  console.log(`ok: ${what}: ${JSON.stringify(wanted)}`);
}

function remove(folder: string): void {
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
}

/** What is left for whoever has to find out why it failed. */
async function keep(window: AppWindow): Promise<void> {
  const parts = {
    "window.png": () => window.picture(),
    "page.html": () => window.read("document.documentElement.outerHTML"),
    "errors.txt": () => window.read('(window.troubles ?? ["not kept"]).join("\\n")'),
  };
  for (const [name, read] of Object.entries(parts)) {
    try {
      writeFileSync(join(failure, name), (await read()) as string | Buffer);
    } catch (error) {
      // The app may be gone, and the first error is the one that matters.
      console.error(`${name} could not be kept:`, error);
    }
  }
}

if (options.build) build();
remove(join(work, "data"));
for (let time = 1; time <= times; time += 1) {
  if (times > 1) console.log(`\n${time} of ${times}`);
  await check(time);
}
