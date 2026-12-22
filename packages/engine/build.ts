/** Bundles the engine into `dist/engine.mjs`, which the app ships and starts. */
import { join } from "node:path";
import { build } from "esbuild";

export const ENGINE = join(import.meta.dirname, "dist/engine.mjs");

export async function buildEngine(): Promise<void> {
  await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ["src/main.ts"],
    outfile: ENGINE,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.13",
    minifySyntax: true,
    minifyWhitespace: true,
    // Some dependencies are CommonJS and call `require` for Node built-ins.
    banner: {
      js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);',
    },
  });
}

if (process.argv[1] === import.meta.filename) await buildEngine();
