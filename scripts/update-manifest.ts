/**
 * Writes the `latest.json` that the app reads to find a newer version. Before that, it checks the
 * signature of each package as an installed app does: a release that they refuse helps nobody.
 *
 *   node scripts/update-manifest.ts <folder with the packages> <file with the notes of GitHub>
 *
 * Only Node: the job that publishes installs nothing.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const DOWNLOADS = "https://github.com/marciocadev/trama/releases/download";

/** By the names that the updater looks for: the system, and the kind of package if there are two. */
export const packagesOf = (version: string): Record<string, string> => ({
  "windows-x86_64-nsis": `Trama_${version}_x64-setup.exe`,
  "windows-x86_64-msi": `Trama_${version}_x64_en-US.msi`,
  "darwin-aarch64": `Trama_${version}_aarch64.app.tar.gz`,
  "darwin-x86_64": `Trama_${version}_x64.app.tar.gz`,
  // Also for a .deb and a .rpm, which only say that there is a new version.
  "linux-x86_64": `Trama_${version}_amd64.AppImage`,
});

export type Manifest = {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { url: string; signature: string }>;
};

/** `files` are the paths of everything that was built. Fails when a package or its signature is missing. */
export function manifestOf(
  files: readonly string[],
  { version, notes, pubkey }: { version: string; notes: string; pubkey: string },
): Manifest {
  const find = (name: string): string => {
    const [file, ...others] = files.filter((path) => basename(path) === name);
    if (!file || others.length > 0) throw new Error(`Expected one ${name}.`);
    return file;
  };
  const platforms = Object.entries(packagesOf(version)).map(([platform, name]) => {
    const signature = readFileSync(find(`${name}.sig`), "utf8").trim();
    const signed = signedVersion(readFileSync(find(name)), signature, pubkey);
    if (signed !== version) throw new Error(`${name} was signed as ${signed}, not ${version}.`);
    return [platform, { url: `${DOWNLOADS}/v${version}/${name}`, signature }];
  });
  return {
    version,
    notes: notesOf(notes),
    pub_date: new Date().toISOString(),
    platforms: Object.fromEntries(platforms),
  };
}

/** The titles of the pull requests, from the notes that GitHub writes. */
export function notesOf(notes: string): string {
  const titles = [...notes.matchAll(/^\* (.+) by @\S+ in https:\S+$/gm)].map(([, title]) => title);
  const changes = titles.filter((title) => !/^version [\d.]+$/i.test(title ?? ""));
  return changes.length > 0 ? changes.map((title) => `- ${title}`).join("\n") : notes.trim();
}

/** Ed25519 keys have this before them in the format that Node reads. */
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

/**
 * The version that a package was signed for. Fails when the signature is of another key or of other
 * bytes. The format is https://jedisct1.github.io/minisign, once more in base64.
 */
export function signedVersion(bytes: Buffer, signature: string, pubkey: string): string | null {
  const [, keyLine = ""] = lines(pubkey);
  const key = Buffer.from(keyLine, "base64");
  const [, signatureLine = "", commentLine = "", globalLine = ""] = lines(signature);
  const signed = Buffer.from(signatureLine, "base64");
  if (key.length !== 42 || signed.length !== 74) throw new Error("This is not a signature.");
  // Two letters for the kind, and 8 bytes that name the key.
  if (!signed.subarray(2, 10).equals(key.subarray(2, 10))) {
    throw new Error("The package was signed with another key than the one in tauri.conf.json.");
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI, key.subarray(10)]),
    format: "der",
    type: "spki",
  });
  const own = signed.subarray(10);
  const hash = createHash("blake2b512").update(bytes).digest();
  const comment = commentLine.replace(/^trusted comment: /, "");
  const isRight =
    signed.subarray(0, 2).toString() === "ED" &&
    verify(null, hash, publicKey, own) &&
    verify(
      null,
      Buffer.concat([own, Buffer.from(comment)]),
      publicKey,
      Buffer.from(globalLine, "base64"),
    );
  if (!isRight) throw new Error("The package is not the one that was signed.");
  return /(?:^|\t)version:([^\t]+)/.exec(comment)?.[1] ?? null;
}

const lines = (text: string): string[] =>
  Buffer.from(text, "base64").toString("utf8").trim().split("\n");

export function readConfig(): { version: string; pubkey: string } {
  const read = (file: string) => JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  const { pubkey } = read("apps/desktop/src-tauri/tauri.conf.json").plugins.updater;
  return { version: read("package.json").version, pubkey };
}

if (import.meta.main) {
  const [folder, notes] = process.argv.slice(2);
  if (!folder || !notes) {
    throw new Error("Usage: node scripts/update-manifest.ts <folder> <file with the notes>");
  }
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" });
  const manifest = manifestOf(
    files.map((file) => join(folder, file)),
    { ...readConfig(), notes: readFileSync(notes, "utf8") },
  );
  writeFileSync(join(folder, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`latest.json has ${Object.keys(manifest.platforms).join(", ")}.`);
}
