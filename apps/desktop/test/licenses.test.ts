import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundlePlugin } from "@trama/plugin-src/build";
import { expect, onTestFinished, test } from "vitest";
import { licensesFile, npmPackages, type Package } from "../../../scripts/licenses.ts";

/** A folder `node_modules` with one package, and the path of a file inside it. */
function install(manifest: object, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "trama-licenses-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "node_modules/example");
  mkdirSync(join(folder, "dist"), { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
  // Many packages have a second manifest like this one.
  writeFileSync(join(folder, "dist/package.json"), '{"type":"module"}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return join(folder, "dist/index.js");
}

const EXAMPLE = { name: "example", version: "1.2.3", license: "MIT" };

test("a bundled file leads to the license of its package", () => {
  const file = install(EXAMPLE, {
    "LICENSE.md": "Copyright Ana",
    NOTICE: "Thanks",
    "ThirdPartyNotices.txt": "Copyright Bia",
    "a.md": "No",
  });
  expect(npmPackages([file, `\0${file}?commonjs-module`, "/project/src/main.ts"])).toEqual([
    {
      ...EXAMPLE,
      url: "https://www.npmjs.com/package/example/v/1.2.3",
      texts: ["Copyright Ana", "Thanks", "Copyright Bia"],
    },
  ]);
});

test("a package without a license text stops the build, and says what to do", () => {
  const repository = { url: "git+https://github.com/someone/example-lib.git" };
  const file = install({ ...EXAMPLE, repository }, {});
  expect(() => npmPackages([file])).toThrow(
    /^example has no license text\. .*scripts\/licenses\/example-lib\.txt\.$/,
  );
});

test("a license that the package leaves out comes from the copy of its repository", () => {
  const repository = "https://github.com/facebook/react";
  const [found] = npmPackages([install({ ...EXAMPLE, repository }, {})]);
  expect(found?.texts).toEqual([expect.stringContaining("Copyright (c) Meta Platforms")]);
});

test("the same license appears once, after everyone who uses it", () => {
  const each = (name: string, ...texts: string[]): Package => {
    return { name, version: "1.0.0", license: "MIT", url: `https://example.com/${name}`, texts };
  };
  const text = licensesFile("Trama", [
    each("zebra", "Same\ntext\n"),
    each("Ant", "\uFEFFSame text\r\n", "Another"),
  ]);
  expect(text.match(/Same\s+text/g)).toHaveLength(1);
  expect(text).toContain(
    "Ant 1.0.0 (MIT)\n  https://example.com/Ant\nzebra 1.0.0 (MIT)\n  https://example.com/zebra\n",
  );
  expect(text).toContain("Another\n");
  expect(text).not.toMatch(/[\r\uFEFF]/);
});

test("the plugin has the license of every library in its bundles", async () => {
  const { inputs } = await bundlePlugin();
  const packages = npmPackages(inputs);
  expect(packages.length).toBeGreaterThan(5);
  const file = join(import.meta.dirname, "../../../plugin/THIRD_PARTY_LICENSES.txt");
  const text = readFileSync(file, "utf8");
  for (const { name, version } of packages) expect(text).toContain(`\n${name} ${version} (`);
});
