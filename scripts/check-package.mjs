/**
 * Unpacks the installer that `tauri build` made for this system, without installing it, and opens
 * a project with the Node, the engine and the plugin that are inside.
 *
 *   node scripts/check-package.mjs [bundle folder]
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = join(import.meta.dirname, "..");
const bundles = resolve(
  process.argv[2] ?? join(root, "apps/desktop/src-tauri/target/release/bundle"),
);
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const folder = mkdtempSync(join(tmpdir(), "trama-package-"));
const unpacked = join(folder, "unpacked");
const project = join(folder, "project");
mkdirSync(unpacked);
mkdirSync(project);

/** Each one returns where Node and the resources of the app are. */
const UNPACK = {
  win32() {
    execFileSync("msiexec", ["/a", installer("msi"), "/qn", `TARGETDIR=${unpacked}`]);
    const app = join(unpacked, "PFiles/Trama");
    return { node: join(app, "trama-node.exe"), resources: app };
  },
  darwin() {
    const mount = ["-nobrowse", "-readonly", "-mountpoint", unpacked];
    execFileSync("hdiutil", ["attach", ...mount, installer("dmg")]);
    const app = join(unpacked, "Trama.app");
    // Without a valid signature, macOS calls an app that was downloaded damaged.
    execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
    return {
      node: join(app, "Contents/MacOS/trama-node"),
      resources: join(app, "Contents/Resources"),
    };
  },
  linux() {
    execFileSync("dpkg-deb", ["--extract", installer("deb"), unpacked]);
    return {
      node: join(unpacked, "usr/bin/trama-node"),
      resources: join(unpacked, "usr/lib/Trama"),
    };
  },
};

let mounted = false;
try {
  const { node, resources } = UNPACK[process.platform]();
  mounted = process.platform === "darwin";
  const plugin = join(resources, "plugin");
  const manifest = JSON.parse(readFileSync(join(plugin, ".claude-plugin/plugin.json"), "utf8"));
  expect("the plugin has the version of the app", manifest.version, version);

  // Whoever gets the app must get the licenses of what is inside.
  const read = (...path) => readFileSync(join(...path), "utf8");
  const own = read(root, "LICENSE");
  expect("the app has its license", read(resources, "LICENSE.txt") === own, true);
  expect("the plugin has its license", read(plugin, "LICENSE") === own, true);
  const licenses = read(resources, "THIRD_PARTY_LICENSES.txt");
  // One of each kind: Node, Rust, a crate, and a library of the page, its styles and the plugin.
  const inside = ["Node.js", "Rust standard library", "tauri", "react", "tailwindcss"];
  for (const name of [...inside, "@fontsource-variable/inter", "@modelcontextprotocol/sdk"]) {
    expect(`the app has the license of ${name}`, licenses.includes(`\n${name} `), true);
  }
  const libraries = read(plugin, "THIRD_PARTY_LICENSES.txt");
  expect("the plugin has the licenses of its libraries", libraries.includes("\nzod "), true);

  const engine = [join(resources, "engine.mjs"), "--plugin", plugin];
  const [opened, enabled] = await ask(node, engine, [
    { op: "project.open" },
    { op: "project.enable", history: true },
  ]);
  expect("the engine opens a project", opened.data?.name, "project");
  expect("the engine creates its database", enabled.data?.enabled, true);

  const session = "package-check";
  const answer = execFileSync(node, [join(plugin, "dist/hook.mjs"), "session-start"], {
    input: JSON.stringify({ session_id: session, cwd: project, source: "startup" }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: project },
    encoding: "utf8",
  });
  expect("a hook finds the project", answer.includes(session), true);
} finally {
  if (mounted) execFileSync("hdiutil", ["detach", "-force", unpacked]);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}

function installer(kind) {
  const [file, ...others] = readdirSync(join(bundles, kind)).filter(
    (name) => name.endsWith(`.${kind}`) && name.includes(version),
  );
  if (!file || others.length > 0) throw new Error(`Expected one .${kind} of ${version}.`);
  console.log(file);
  return join(bundles, kind, file);
}

function expect(what, found, wanted) {
  if (found !== wanted) {
    throw new Error(`${what}: found ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`);
  }
  console.log(`ok: ${what}`);
}

/** The answers of the engine to `requests`, in the same order. */
async function ask(node, args, requests) {
  const engine = spawn(node, args, { cwd: project, stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise((done) => engine.once("close", done));
  const answers = [];
  requests.forEach((request, id) => {
    engine.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
  });
  for await (const line of createInterface({ input: engine.stdout })) {
    const { id, ...answer } = JSON.parse(line);
    if (id !== undefined) answers[id] = answer;
    // Every id is there, so the engine may go.
    if (Object.keys(answers).length === requests.length) engine.stdin.end();
  }
  await ended;
  if (answers.length < requests.length) throw new Error("The engine ended without an answer.");
  return answers;
}
