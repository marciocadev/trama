/**
 * Installs an old Trama, lets it update itself to the packages that `tauri build` just made, and
 * sees that the new one opens with the same project.
 *
 *   node scripts/check-update.ts [bundle folder]
 *
 * The old app is this code with an earlier version, a page of its own (`apps/desktop/test/update`)
 * and an address on this computer for the updates. Its key is the one in tauri.conf.json, so this
 * also says whether the apps of the users will accept the release.
 *
 * On Windows and macOS it installs Trama for real, so it only runs there on a computer of the CI.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProjectDb, recentEngines } from "@trama/core";
import { packagesOf, readConfig } from "./update-manifest.ts";

const PORT = 14_320;
const OLD = "0.0.1";
const LIMIT_MS = 180_000;
const { version } = readConfig();
const root = join(import.meta.dirname, "..");
const desktop = join(root, "apps/desktop");
const CLI = join(desktop, "node_modules/@tauri-apps/cli/tauri.js");
/** Where `tauri build` puts the packages. */
const made = join(desktop, "src-tauri/target/release/bundle");
const bundles = resolve(process.argv[2] ?? made);
// Not in the temporary folder, which may be too small for this.
const work = join(desktop, "src-tauri/target/update-check");
/** What is started here must not touch the Trama of whoever runs this. */
const env: NodeJS.ProcessEnv = {
  ...process.env,
  XDG_DATA_HOME: join(work, "data"),
  XDG_CONFIG_HOME: join(work, "config"),
  XDG_CACHE_HOME: join(work, "cache"),
};

/** A kind of package, and how to install one. */
type Kind = {
  /** Its names for `tauri build` and in `latest.json`. */
  bundle: string;
  target: string;
  /** Where `tauri build` puts the old one. */
  old: string;
  start: (old: string) => void;
  /** The version that is installed now. */
  installed: () => string;
  remove: () => void;
};

const windowsApp = (folder: string | undefined) => join(folder ?? "", "Trama/trama-desktop.exe");
const programVersion = (file: string) =>
  run("powershell", ["-NoProfile", "-Command", `(Get-Item '${file}').VersionInfo.ProductVersion`]);
const macApp = "/Applications/Trama.app";
const appImage = join(work, "Trama.AppImage");

const KINDS: Partial<Record<NodeJS.Platform, () => Kind[]>> = {
  win32: () => {
    const [ofUser, ofAll] = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES].map(windowsApp);
    if (!ofUser || !ofAll) throw new Error("Windows did not say where programs go.");
    return [
      // The .exe leaves its folder in the registry, and the .msi would go there instead.
      {
        bundle: "msi",
        target: "windows-x86_64-msi",
        old: `msi/Trama_${OLD}_x64_en-US.msi`,
        start: (old) => {
          run("msiexec", ["/i", old, "/qn"]);
          open(ofAll);
        },
        installed: () => programVersion(ofAll),
        remove: () => run("msiexec", ["/x", packageOf("windows-x86_64-msi"), "/qn"]),
      },
      {
        bundle: "nsis",
        target: "windows-x86_64-nsis",
        old: `nsis/Trama_${OLD}_x64-setup.exe`,
        start: (old) => {
          run(old, ["/S"]);
          open(ofUser);
        },
        installed: () => programVersion(ofUser),
        remove: () => run(join(ofUser, "../uninstall.exe"), ["/S"]),
      },
    ];
  },
  darwin: () => [
    {
      bundle: "app",
      target: process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64",
      old: "macos/Trama.app",
      start: (old) => {
        cpSync(old, macApp, { recursive: true, verbatimSymlinks: true });
        run("open", [macApp]);
      },
      installed: () => {
        // macOS says that an app is damaged when this is wrong.
        run("codesign", ["--verify", "--deep", "--strict", macApp]);
        const list = join(macApp, "Contents/Info.plist");
        return run("plutil", ["-extract", "CFBundleShortVersionString", "raw", list]);
      },
      remove: () => rmSync(macApp, { recursive: true }),
    },
  ],
  linux: () => [
    {
      bundle: "appimage",
      target: "linux-x86_64",
      old: `appimage/Trama_${OLD}_amd64.AppImage`,
      start: (old) => {
        copyFileSync(old, appImage);
        chmodSync(appImage, 0o755);
        open(appImage);
      },
      installed: () => {
        const isNew = readFileSync(appImage).equals(readFileSync(packageOf("linux-x86_64")));
        return isNew ? version : "another version";
      },
      remove: () => rmSync(appImage),
    },
  ],
};

if (process.platform !== "linux" && !process.env.CI) {
  throw new Error("This installs Trama on the computer. Run it in the CI.");
}
const kinds = KINDS[process.platform]?.();
if (!kinds) throw new Error(`There is no package for ${process.platform}.`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
buildOld(kinds);
for (const kind of kinds) await check(kind);

function buildOld(kinds: Kind[]): void {
  const config = join(work, "old.json");
  const { csp } = JSON.parse(readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8")).app
    .security;
  const address = `http://127.0.0.1:${PORT}`;
  const old = {
    version: OLD,
    build: { beforeBuildCommand: "", frontendDist: "../test/update" },
    app: { withGlobalTauri: true, security: { csp: `${csp} ${address}` } },
    plugins: {
      updater: {
        endpoints: [`${address}/latest.json`],
        dangerousInsecureTransportProtocol: true,
      },
    },
  };
  writeFileSync(config, JSON.stringify(old));
  const args = [CLI, "build", "--bundles", kinds.map(({ bundle }) => bundle).join(",")];
  // The CLI empties the folder of some packages first, and the real ones are in there.
  const kept = join(work, "kept");
  if (existsSync(made)) renameSync(made, kept);
  try {
    execFileSync(process.execPath, [...args, "--config", config], {
      cwd: desktop,
      stdio: "inherit",
    });
    renameSync(made, join(work, "old"));
  } finally {
    rmSync(made, { recursive: true, force: true });
    if (existsSync(kept)) renameSync(kept, made);
  }
}

async function check(kind: Kind): Promise<void> {
  const file = packageOf(kind.target);
  console.log(`\n${basename(kind.old)} to ${basename(file)}`);

  const project = realpathSync.native(mkdtempSync(join(tmpdir(), "trama-update-")));
  const releases = releasesOf(file, project);
  const server = await serve(releases);
  try {
    kind.start(join(work, "old", kind.old));
    const first = await until("the old app opens the project", () => engineOf(project));
    server.offerRight();
    await until("the old app asks for the right package", () => releases.length === 0 || null);
    const second = await until("another engine has the project", () => {
      const engine = engineOf(project);
      return engine === first ? null : engine;
    });
    expect("the version that is installed", kind.installed(), version);
    if (process.platform === "linux") {
      // Claude gets the variables of the engine. The folder of the old AppImage is gone, and in
      // /tmp anybody can create it again.
      const variables = readFileSync(`/proc/${second}/environ`, "utf8").split("\0");
      const old = variables.filter((variable) => variable.includes("/.mount_"));
      expect("folders of the old app in the variables", old.join(), "");
    }
    // A crash would take the engine along.
    await sleep(5_000);
    expect("the new app is still open", engineOf(project), second);
    expect("nobody asked for an update again", server.extra(), 0);
  } catch (error) {
    // What follows may fail too, and would hide it.
    console.error(error);
    throw error;
  } finally {
    server.close();
    const engine = engineOf(project);
    if (engine !== null) process.kill(parentOf(engine));
    await sleep(2_000);
    kind.remove();
    rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
}

type Release = { name: string; isRight: boolean; bytes: Buffer; signature: string; as: string };

/** Three that the app has to refuse, and the right one. */
function releasesOf(file: string, project: string): (Release & { project: string })[] {
  const bytes = readFileSync(file);
  const signature = readFileSync(`${file}.sig`, "utf8").trim();
  const changed = Buffer.from(bytes);
  changed[changed.length >> 1] = (changed[changed.length >> 1] ?? 0) ^ 1;
  const right = { name: "right", isRight: true, bytes, signature, as: version, project };
  return [
    { ...right, name: "changed", isRight: false, bytes: changed },
    { ...right, name: "from someone else", isRight: false, signature: signedByOthers(file) },
    // An earlier release has a good signature too.
    { ...right, name: "older than it says", isRight: false, as: "99.0.0" },
    right,
  ];
}

function signedByOthers(file: string): string {
  const key = join(work, "other.key");
  // Without the real key, which would win over the one in the file.
  const { TAURI_SIGNING_PRIVATE_KEY: _, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: __, ...rest } = env;
  const tauri = (...args: string[]) =>
    execFileSync(process.execPath, [CLI, "signer", ...args], { env: rest, stdio: "pipe" });
  tauri("generate", "--ci", "--force", "--password", "other", "--write-keys", key);
  const copy = join(work, basename(file));
  copyFileSync(file, copy);
  tauri("sign", "--private-key-path", key, "--password", "other", "--app-version", version, copy);
  rmSync(copy);
  return readFileSync(`${copy}.sig`, "utf8").trim();
}

/** Each look for an update gets the next release. The list is empty once the right one was asked for. */
async function serve(releases: (Release & { project: string })[]) {
  let asked = 0;
  let current: Release | undefined;
  // An update may take less than the time between two looks, and nobody would see the old app.
  let offerRight = () => {};
  const mayOfferRight = new Promise<void>((resolve) => {
    offerRight = resolve;
  });
  const server = createServer(async (request, response) => {
    if (request.url === "/latest.json") {
      const release = releases[0];
      if (!release) {
        asked += 1;
        response.writeHead(204).end();
        return;
      }
      // The right one stays until its download starts.
      if (release.isRight) await mayOfferRight;
      else releases.shift();
      current = release;
      const { name, isRight, signature, as } = release;
      const url = `http://127.0.0.1:${PORT}/package`;
      const targets = Object.keys(packagesOf(version));
      const body = {
        version: as,
        notes: JSON.stringify({ root: release.project, name, isRight }),
        platforms: Object.fromEntries(targets.map((target) => [target, { url, signature }])),
      };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    } else if (request.url === "/package" && current) {
      console.log(`downloads the one that is ${current.name}`);
      if (current.isRight) releases.length = 0;
      response.writeHead(200, { "content-length": current.bytes.length }).end(current.bytes);
    } else {
      request.setEncoding("utf8").on("data", (text) => console.log(`the old app says: ${text}`));
      request.on("end", () => response.writeHead(204).end());
    }
  });
  await new Promise<void>((done) => server.listen(PORT, "127.0.0.1", done));
  return { extra: () => asked, offerRight, close: () => server.close() };
}

function packageOf(target: string): string {
  const name = packagesOf(version)[target];
  const file = readdirSync(bundles, { recursive: true, encoding: "utf8" }).find(
    (path) => basename(path) === name,
  );
  if (!file) throw new Error(`${name} is not in ${bundles}.`);
  return join(bundles, file);
}

/** The process of the engine that has the project open. */
function engineOf(project: string): number | null {
  if (!existsSync(join(project, ".trama/config.json"))) return null;
  const db = openProjectDb(project);
  try {
    return recentEngines(db)[0] ?? null;
  } finally {
    db.close();
  }
}

function parentOf(pid: number): number {
  const output =
    process.platform === "win32"
      ? run("powershell", [
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId`,
        ])
      : run("ps", ["-o", "ppid=", "-p", String(pid)]);
  return Number(output);
}

async function until<T>(what: string, look: () => T | null): Promise<T> {
  const limit = Date.now() + LIMIT_MS;
  while (Date.now() < limit) {
    const found = look();
    if (found !== null) {
      console.log(`ok: ${what}`);
      return found;
    }
    await sleep(500);
  }
  throw new Error(`Waited too long until ${what}.`);
}

function expect(what: string, found: unknown, wanted: unknown): void {
  if (found !== wanted) throw new Error(`${what}: found ${found}, not ${wanted}`);
  console.log(`ok: ${what}`);
}

function run(program: string, args: string[]): string {
  return execFileSync(program, args, { encoding: "utf8" }).trim();
}

/** It outlives this process if it has to, and nothing of it is read. */
function open(program: string): void {
  spawn(program, [], { env, cwd: homedir(), detached: true, stdio: "ignore" }).unref();
}
