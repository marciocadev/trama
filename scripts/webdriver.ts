/**
 * Drives the page inside an app through the WebDriver of its system: `WebKitWebDriver` on Linux and
 * Microsoft Edge WebDriver on Windows. It has only what `check-window.ts` uses.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const LIMIT_MS = 30_000;
/** The key that has the id of an element, from the W3C. */
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
/** What goes away by itself: the page is drawing, or something is still over the element. */
const PASSING = new Set([
  "element click intercepted",
  "element not interactable",
  "no such element",
  "stale element reference",
]);

type Element = { [ELEMENT]: string };

class DriverError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export type Start = {
  app: string;
  env: NodeJS.ProcessEnv;
  /** Gets what the driver and the app print. */
  log: string;
  /** Where the driver of Windows is kept. */
  cache: string;
};

export class AppWindow {
  readonly #driver: ChildProcess;
  readonly #address: string;
  #session = "";

  private constructor(driver: ChildProcess, address: string) {
    this.#driver = driver;
    this.#address = address;
  }

  /** Starts the driver, which starts the app. */
  static async open({ app, env, log, cache }: Start): Promise<AppWindow> {
    const isWindows = process.platform === "win32";
    const program = isWindows ? await edgeDriver(cache) : "WebKitWebDriver";
    const port = await freePort();
    const output = openSync(log, "a");
    const driver = spawn(program, [`--port=${port}`, ...(isWindows ? ["--verbose"] : [])], {
      // Without the variable, Tauri does not let WebKit be driven.
      env: { ...env, TAURI_WEBVIEW_AUTOMATION: "true" },
      stdio: ["ignore", output, output],
    });
    let failure: Error | null = null;
    driver.once("error", (error) => {
      failure = error;
    });
    const window = new AppWindow(driver, `http://127.0.0.1:${port}`);
    try {
      await until("the driver is ready", async () => {
        if (failure) throw failure;
        const status = await window.#call("GET", "/status").catch(() => null);
        return (status as { ready?: boolean } | null)?.ready;
      });
      const capabilities = isWindows
        ? {
            browserName: "webview2",
            "ms:edgeOptions": { binary: app, args: [], webviewOptions: {} },
          }
        : { "webkitgtk:browserOptions": { binary: app, args: [] } };
      const session = await window.#call("POST", "/session", {
        capabilities: { alwaysMatch: capabilities },
      });
      window.#session = `/session/${(session as { sessionId: string }).sessionId}`;
      return window;
    } catch (error) {
      driver.kill();
      throw error;
    }
  }

  /** The value of an expression in the page. */
  read(expression: string): Promise<unknown> {
    return this.#send("POST", "/execute/sync", { script: `return (${expression});`, args: [] });
  }

  /** Waits until an expression is true in the page. */
  async until(what: string, expression: string): Promise<void> {
    await until(what, () => this.read(expression));
  }

  /** A click of the mouse on the element of an expression, once it is there and nothing covers it. */
  click(what: string, expression: string): Promise<void> {
    return this.#use(what, expression, (id) => this.#send("POST", `/element/${id}/click`, {}));
  }

  type(what: string, expression: string, text: string): Promise<void> {
    return this.#use(what, expression, (id) =>
      this.#send("POST", `/element/${id}/value`, { text }),
    );
  }

  async reload(): Promise<void> {
    await this.#send("POST", "/refresh", {});
  }

  async picture(): Promise<Buffer> {
    return Buffer.from((await this.#send("GET", "/screenshot")) as string, "base64");
  }

  /** Ends the app and the driver. */
  async close(): Promise<void> {
    try {
      await this.#send("DELETE", "");
    } catch (error) {
      // The app may have crashed, and whoever called this already knows of an error.
      console.error("The app did not end by itself:", error);
    }
    const ended = new Promise((done) => this.#driver.once("exit", done));
    if (this.#driver.kill()) await ended;
  }

  async #use(
    what: string,
    expression: string,
    action: (id: string) => Promise<unknown>,
  ): Promise<void> {
    await until(what, async () => {
      const element = (await this.read(expression)) as Element | null;
      if (!element) return false;
      try {
        await action(element[ELEMENT]);
        return true;
      } catch (error) {
        if (error instanceof DriverError && PASSING.has(error.code)) return false;
        throw error;
      }
    });
  }

  #send(method: string, path: string, body?: object): Promise<unknown> {
    return this.#call(method, `${this.#session}${path}`, body);
  }

  async #call(method: string, path: string, body?: object): Promise<unknown> {
    const response = await fetch(this.#address + path, {
      method,
      signal: AbortSignal.timeout(2 * LIMIT_MS),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const { value } = (await response.json()) as { value: unknown };
    if (response.ok) return value;
    const { error, message } = value as { error: string; message: string };
    throw new DriverError(error, message);
  }
}

/** Looks again and again until there is something, and never for a fixed time. */
export async function until<T>(
  what: string,
  look: () => T | Promise<T>,
): Promise<NonNullable<Awaited<T>>> {
  const limit = Date.now() + LIMIT_MS;
  do {
    const found = await look();
    if (found) {
      console.log(`ok: ${what}`);
      return found;
    }
    await sleep(50);
  } while (Date.now() < limit);
  throw new Error(`Waited too long: ${what}.`);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  if (address === null || typeof address === "string") throw new Error("There is no free port.");
  return address.port;
}

/** Its version has to be the one of WebView2, which updates itself. */
async function edgeDriver(cache: string): Promise<string> {
  const version = webviewVersion();
  const folder = join(cache, version);
  const program = join(folder, "msedgedriver.exe");
  if (existsSync(program)) return program;
  const name = process.arch === "arm64" ? "edgedriver_arm64.zip" : "edgedriver_win64.zip";
  const address = `https://msedgedriver.microsoft.com/${version}/${name}`;
  console.log(`downloads ${address}`);
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address} answered ${response.status}.`);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, name);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  // The one of Windows, which reads zip files. The one of Git does not.
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe");
  execFileSync(tar, ["-xf", file, "-C", folder]);
  rmSync(file);
  return program;
}

/** https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution says where it is. */
function webviewVersion(): string {
  const client = "Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
  for (const key of [`HKLM\\SOFTWARE\\WOW6432Node\\${client}`, `HKCU\\Software\\${client}`]) {
    try {
      const options = { encoding: "utf8", stdio: "pipe" } as const;
      const version = /\d+(\.\d+){3}/.exec(
        execFileSync("reg", ["query", key, "/v", "pv"], options),
      )?.[0];
      if (version && version !== "0.0.0.0") return version;
    } catch {
      // It is not installed there.
    }
  }
  throw new Error("WebView2 is not installed.");
}
