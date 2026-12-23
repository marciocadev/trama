/** Builds what the plugin ships. With `--check`, only compares it with the sources. */
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { build } from "esbuild";
import { z } from "zod";
import { licensesFile, npmPackages } from "../../scripts/licenses.ts";

const root = join(import.meta.dirname, "../..");
const plugin = join(root, "plugin");

/** Bundles the plugin, without writing it. `inputs` are the files that went into the bundles. */
export async function bundlePlugin() {
  const manifest = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(plugin, ".claude-plugin/plugin.json"), "utf8")));
  const { outputFiles, metafile } = await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ["src/mcp.ts", "src/hook.ts"],
    outdir: join(plugin, "dist"),
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.13",
    minifySyntax: true,
    minifyWhitespace: true,
    // They are in THIRD_PARTY_LICENSES.txt.
    legalComments: "none",
    define: { TRAMA_VERSION: JSON.stringify(manifest.version) },
    // Some dependencies are CommonJS and call `require` for Node built-ins.
    banner: {
      js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);',
    },
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(metafile.inputs);
  // Only the user approves and undoes. The plugin runs on Claude's side, so it must not contain the decisions.
  if (inputs.some((path) => /core\/src\/(?:decisions|undo)\.ts$/.test(path))) {
    throw new Error("The plugin must not import @trama/core/decisions.");
  }
  return { bundles: outputFiles, inputs: inputs.map((path) => resolve(import.meta.dirname, path)) };
}

if (process.argv[1] === import.meta.filename) {
  const { bundles, inputs } = await bundlePlugin();
  const files = [
    ...bundles,
    // Claude Code installs only this folder, so it needs its own copy.
    { path: join(plugin, "LICENSE"), text: readFileSync(join(root, "LICENSE"), "utf8") },
    {
      path: join(plugin, "THIRD_PARTY_LICENSES.txt"),
      text: licensesFile("The plugin of Trama", npmPackages(inputs)),
    },
  ];
  if (process.argv.includes("--check")) {
    const stale = files.filter(({ path, text }) => {
      try {
        return readFileSync(path, "utf8") !== text;
      } catch {
        return true;
      }
    });
    if (stale.length > 0) {
      const names = stale.map(({ path }) => relative(root, path)).join(", ");
      console.error(`The plugin does not match its sources: ${names}. Run "pnpm build".`);
      process.exit(1);
    }
  } else {
    for (const { path, text } of files) writeFileSync(path, text);
  }
}
