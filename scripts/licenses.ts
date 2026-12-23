/** Collects the licenses of the software that Trama ships. Whoever gets a copy must get them too. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";

export type Package = {
  name: string;
  /** Left out when something else decides it, such as the installed Rust. */
  version?: string;
  license: string;
  /** Where its source code is. The MPL asks for this. */
  url: string;
  texts: readonly string[];
};

const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense|third.?party)/i;

const Manifest = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
  repository: z.union([z.string(), z.object({ url: z.string() })]).optional(),
});

/** The npm packages that `files` belong to. Files outside `node_modules` are Trama's own. */
export function npmPackages(files: Iterable<string>): Package[] {
  const folders = new Map<string, Package>();
  for (const file of files) {
    // Bundlers add their own marks to the names: "\0" before, and a query after.
    const path = file.replace(/^\0|\?.*$/g, "");
    if (!path.includes("node_modules")) continue;
    const { folder, manifest } = manifestOf(path);
    if (folders.has(folder)) continue;
    const { name, version, license = "see the text", repository } = manifest;
    folders.set(folder, {
      name,
      version,
      license,
      url: `https://www.npmjs.com/package/${name}/v/${version}`,
      texts: textsOf(name, folder, typeof repository === "object" ? repository.url : repository),
    });
  }
  return [...folders.values()];
}

/** Some packages have more manifests inside, without a name, to say how Node reads a folder. */
function manifestOf(path: string): { folder: string; manifest: z.infer<typeof Manifest> } {
  for (let folder = path; folder !== dirname(folder); folder = dirname(folder)) {
    const file = join(folder, "package.json");
    if (!existsSync(file)) continue;
    const manifest = Manifest.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (manifest.success) return { folder, manifest: manifest.data };
  }
  throw new Error(`${path} belongs to no package.`);
}

const Metadata = z.object({
  packages: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      license: z.string().nullable(),
      repository: z.string().nullable(),
      manifest_path: z.string(),
    }),
  ),
});

/** The crates inside the program for `target`. What only runs during the build is left out. */
export function crates(manifest: string, target: string): Package[] {
  const cargo = (...args: string[]) =>
    execFileSync("cargo", [...args, "--locked", "--manifest-path", manifest], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  // `cargo metadata` has the folders, but it also lists crates of features that are off.
  const tree = ["--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"];
  const inside = new Set(cargo("tree", "--target", target, ...tree).match(/^\S+ v\S+/gm));
  const { packages } = Metadata.parse(
    JSON.parse(cargo("metadata", "--format-version=1", "--filter-platform", target)),
  );
  const folderOf = (crate: { manifest_path: string }) => resolve(dirname(crate.manifest_path));
  return packages
    .filter((crate) => inside.has(`${crate.name} v${crate.version}`))
    .filter((crate) => folderOf(crate) !== resolve(dirname(manifest)))
    .map((crate) => ({
      name: crate.name,
      version: crate.version,
      license: crate.license ?? "see the text",
      url: `https://crates.io/crates/${crate.name}/${crate.version}`,
      texts: textsOf(crate.name, folderOf(crate), crate.repository),
    }));
}

function textsOf(name: string, folder: string, repository: string | null | undefined): string[] {
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (files.length > 0) return files.map((file) => readFileSync(join(folder, file), "utf8"));
  // Some packages leave their license in the repository. Trama keeps a copy of those.
  const copy = `${basename(repository ?? name, ".git")}.txt`;
  if (existsSync(join(import.meta.dirname, "licenses", copy))) return [keptLicense(copy)];
  throw new Error(
    `${name} has no license text. Copy the one of ${repository ?? "its repository"} to scripts/licenses/${copy}.`,
  );
}

export function keptLicense(file: string): string {
  return readFileSync(join(import.meta.dirname, "licenses", file), "utf8");
}

const LINE = "=".repeat(80);

/** One text for all of `packages`. Each license is there once, after the packages that use it. */
export function licensesFile(product: string, packages: readonly Package[]): string {
  const groups = new Map<string, { text: string; users: Set<string> }>();
  const sorted = packages
    .map((each) => ({ each, title: [each.name, each.version].filter(Boolean).join(" ") }))
    .sort((a, b) => compare(a.title.toLowerCase(), b.title.toLowerCase()));
  for (const { each, title } of sorted) {
    for (const original of each.texts) {
      const text = original.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
      // The same license often differs only in where its lines break.
      const key = text.replace(/\s+/g, " ").trim();
      const group = groups.get(key) ?? { text, users: new Set() };
      group.users.add(`${title} (${each.license})\n  ${each.url}`);
      groups.set(key, group);
    }
  }
  const sections = [...groups.values()].map(({ text, users }) => {
    const lines = text.split("\n").map((line) => line.trimEnd());
    return `${LINE}\n${[...users].join("\n")}\n${LINE}\n\n${lines.join("\n").replace(/^\n+|\n+$/g, "")}\n`;
  });
  const intro = `${product} is free software, under the MIT license. It includes the software below. Each part\nshows who uses a license, where to get the source code, and the text of the license.\n`;
  return [intro, ...sections].join("\n");
}

/** The same order on every system, whatever its language. */
function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
