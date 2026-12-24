/**
 * Downloads the Node that the app ships as `trama-node`, so that it works on a computer without
 * Node. Does nothing when it is already there.
 *
 *   node scripts/prepare-sidecar.mjs [target triple]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt. Change the version and every hash together. */
const VERSION = "v24.24.0";
const DOWNLOADS = {
  "aarch64-apple-darwin": [
    `node-${VERSION}-darwin-arm64.tar.gz`,
    "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
  ],
  "x86_64-apple-darwin": [
    `node-${VERSION}-darwin-x64.tar.gz`,
    "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  ],
  "aarch64-unknown-linux-gnu": [
    `node-${VERSION}-linux-arm64.tar.gz`,
    "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
  ],
  "x86_64-unknown-linux-gnu": [
    `node-${VERSION}-linux-x64.tar.gz`,
    "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
  ],
  "aarch64-pc-windows-msvc": [
    "win-arm64/node.exe",
    "d195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096",
  ],
  "x86_64-pc-windows-msvc": [
    "win-x64/node.exe",
    "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
  ],
};
/** Whoever gets a copy of Node must also get its license. */
const LICENSE = {
  url: `https://raw.githubusercontent.com/nodejs/node/${VERSION}/LICENSE`,
  hash: "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b",
};

const folder = join(import.meta.dirname, "../apps/desktop/src-tauri/binaries");

// The Tauri CLI sets the variable, also when it builds for another system.
const target =
  process.argv[2] ??
  process.env.TAURI_ENV_TARGET_TRIPLE ??
  execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const [file, hash] = DOWNLOADS[target] ?? [];
if (!file) throw new Error(`There is no Node for ${target}.`);

const binary = join(folder, `trama-node-${target}${target.includes("windows") ? ".exe" : ""}`);
const stamp = `${binary}.sha256`;
const ready = existsSync(binary) && existsSync(stamp) && readFileSync(stamp, "utf8") === hash;
if (!ready) {
  mkdirSync(folder, { recursive: true });
  // On the same disk, so that a download that stops never looks finished.
  const draft = mkdtempSync(join(folder, "download-"));
  try {
    const [node, license] = await Promise.all([
      download(`https://nodejs.org/dist/${VERSION}/${file}`, hash),
      download(LICENSE.url, LICENSE.hash),
    ]);
    const downloaded = join(draft, "node");
    if (file.endsWith(".tar.gz")) {
      writeFileSync(join(draft, "node.tar.gz"), node);
      const inside = `${file.slice(0, -".tar.gz".length)}/bin/node`;
      execFileSync("tar", ["-xzf", "node.tar.gz", "--strip-components=2", inside], { cwd: draft });
    } else {
      writeFileSync(downloaded, node);
    }
    chmodSync(downloaded, 0o755);
    renameSync(downloaded, binary);
    writeFileSync(join(folder, "NODE_LICENSE"), license);
    writeFileSync(stamp, hash);
    console.log(`Node ${VERSION} for ${target} is ready.`);
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

async function download(url, expected) {
  const content = await read(url);
  const found = createHash("sha256").update(content).digest("hex");
  if (found !== expected) throw new Error(`${url} is not the expected file: its hash is ${found}.`);
  return content;
}

/** A busy server gets three more chances. GitHub sometimes refuses even its own machines. */
async function read(url) {
  for (const wait of [5, 20, 60]) {
    try {
      return await ask(url);
    } catch (error) {
      // To ask again would not change any other answer.
      if (error.status && error.status !== 429 && error.status < 500) throw error;
      console.warn(`Trying ${url} again in ${wait} s: ${error.message}`);
      await sleep(wait * 1000);
    }
  }
  return ask(url);
}

async function ask(url) {
  const response = await fetch(url);
  const { ok, status } = response;
  if (!ok) throw Object.assign(new Error(`${url} answered ${status}.`), { status });
  return Buffer.from(await response.arrayBuffer());
}
