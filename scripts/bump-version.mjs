/**
 * Keeps one version in every manifest. Claude Code only updates the plugin when its version changes.
 *
 *   node scripts/bump-version.mjs 0.2.0           writes it and rebuilds what contains it
 *   node scripts/bump-version.mjs --check [tag]   fails when they differ, or are not the tag's
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const JSON_VERSION = /(?<=^ {2}"version": ")[^"]+/m;
const MANIFESTS = {
  "package.json": JSON_VERSION,
  "packages/core/package.json": JSON_VERSION,
  "packages/engine/package.json": JSON_VERSION,
  "packages/plugin-src/package.json": JSON_VERSION,
  "plugin/.claude-plugin/plugin.json": JSON_VERSION,
  // Tauri reads this one for the app and its installers.
  "apps/desktop/package.json": JSON_VERSION,
  "apps/desktop/src-tauri/Cargo.toml": /(?<=^version = ")[^"]+/m,
  "apps/desktop/src-tauri/Cargo.lock": /(?<=^name = "trama-desktop"\nversion = ")[^"]+/m,
};

const root = join(import.meta.dirname, "..");
const manifests = Object.entries(MANIFESTS).map(([file, pattern]) => {
  const text = readFileSync(join(root, file), "utf8");
  const version = text.match(pattern)?.[0];
  if (!version) throw new Error(`${file} has no version.`);
  return { file, pattern, text, version };
});

const [wanted, tag] = process.argv.slice(2);
if (wanted === "--check") {
  const expected = tag?.replace(/^v/, "") ?? manifests[0].version;
  const wrong = manifests.filter(({ version }) => version !== expected);
  for (const { file, version } of wrong) console.error(`${file} has ${version}, not ${expected}.`);
  if (wrong.length > 0) process.exit(1);
} else if (/^\d+\.\d+\.\d+$/.test(wanted ?? "")) {
  for (const { file, pattern, text } of manifests) {
    writeFileSync(join(root, file), text.replace(pattern, wanted));
  }
  // The server of the plugin has the version inside its bundle.
  execSync("pnpm build", { cwd: root, stdio: "inherit" });
  console.log(`Everything is at ${wanted}. After the commit, tag it v${wanted}.`);
} else {
  // Windows Installer accepts no other form, such as 1.0.0-beta.
  console.error("Usage: node scripts/bump-version.mjs <major.minor.patch> | --check [tag]");
  process.exit(1);
}
