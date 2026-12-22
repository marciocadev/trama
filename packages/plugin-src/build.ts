/** Bundles the plugin into `plugin/dist`. With `--check`, only compares it with the sources. */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { build } from "esbuild";
import { z } from "zod";

const root = join(import.meta.dirname, "../..");
const outdir = join(root, "plugin/dist");
const checkOnly = process.argv.includes("--check");
const manifest = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(join(root, "plugin/.claude-plugin/plugin.json"), "utf8")));

const { outputFiles } = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["src/mcp.ts", "src/hook.ts"],
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22.13",
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: "none",
  define: { TRAMA_VERSION: JSON.stringify(manifest.version) },
  // Some dependencies are CommonJS and call `require` for Node built-ins.
  banner: {
    js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);',
  },
  write: !checkOnly,
  metafile: false,
}).then((result) => ({ outputFiles: result.outputFiles ?? [] }));

const stale = outputFiles.filter((file) => {
  try {
    return readFileSync(file.path, "utf8") !== file.text;
  } catch {
    return true;
  }
});
if (stale.length > 0) {
  console.error(
    `plugin/dist does not match the sources: ${stale.map((file) => basename(file.path)).join(", ")}. Run "pnpm build".`,
  );
  process.exit(1);
}
