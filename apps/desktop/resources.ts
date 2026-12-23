/** Builds what goes into the app besides the program: the engine, the page and the licenses. */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildEngine } from "@trama/engine/build";
import { bundlePlugin } from "@trama/plugin-src/build";
import { build } from "vite";
import { crates, keptLicense, licensesFile, npmPackages } from "../../scripts/licenses.ts";

const desktop = import.meta.dirname;
const tauri = join(desktop, "src-tauri");

const [engine, plugin, page] = await Promise.all([buildEngine(), bundlePlugin(), buildPage()]);

// The Tauri CLI sets the variable, also when it builds for another system.
const target =
  process.env.TAURI_ENV_TARGET_TRIPLE ??
  execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const licenses = licensesFile("Trama", [
  {
    name: "Node.js",
    license: "MIT, and others for what it includes",
    url: "https://github.com/nodejs/node",
    texts: [readFileSync(join(tauri, "binaries/NODE_LICENSE"), "utf8")],
  },
  {
    name: "Rust standard library",
    license: "MIT OR Apache-2.0",
    url: "https://github.com/rust-lang/rust",
    texts: [keptLicense("rust.txt")],
  },
  // The icons of the code editor are a font inside its package, which does not mention it.
  {
    name: "Codicons, by Microsoft",
    license: "CC-BY-4.0",
    url: "https://github.com/microsoft/vscode-codicons",
    texts: [keptLicense("codicons.txt")],
  },
  // The Tauri CLI adds it to the Linux packages. It is not one of the crates.
  ...(target.includes("linux")
    ? [
        {
          name: "Tauri GStreamer plugin",
          license: "MIT OR Apache-2.0",
          url: "https://github.com/tauri-apps/tauri-gstreamer-plugin",
          texts: [keptLicense("tauri-gstreamer-plugin.txt")],
        },
      ]
    : []),
  ...npmPackages([...engine, ...plugin.inputs, ...page]),
  ...crates(join(tauri, "Cargo.toml"), target),
]);
writeFileSync(join(tauri, "binaries/THIRD_PARTY_LICENSES.txt"), licenses);

/** Returns the files that went into the page. */
async function buildPage(): Promise<string[]> {
  const built = await build({ root: desktop, logLevel: "warn" });
  if (!("output" in built)) throw new Error("Vite did not build one page.");
  const modules = built.output.flatMap((file) => (file.type === "chunk" ? file.moduleIds : []));
  // The styles and the font are not modules of the bundle.
  const styles = readFileSync(join(desktop, "src/styles/index.css"), "utf8");
  const imported = [...styles.matchAll(/^@import "([^."][^"]*)"/gm)];
  return [...modules, ...imported.map(([, name = ""]) => join(desktop, "node_modules", name))];
}
