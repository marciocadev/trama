import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  manifestOf,
  notesOf,
  packagesOf,
  signedVersion,
} from "../../../scripts/update-manifest.ts";

// Made by `tauri signer` with two keys that sign nothing else.
const KEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDJFMDg1QTIyOTQ0N0Q5NUMKUldSYzJVZVVJbG9JTG5QSnpwVHgyZkd4ZWlueUJlbTBhZlJNRGxWNkdQMHh2VnVLMWlYQUNZRWUK";
const OTHER_KEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDc1OUVCOEFFRTMzM0E0OEEKUldTS3BEUGpycmllZGMzTXB1cHdLN1VuMnY4ZStxRnpIbDlSRFBVUkx6NWhJczU4eW9OZXZHb00K";
/** Of `BYTES`, with `--app-version 0.6.0`. */
const SIGNATURE =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSYzJVZVVJbG9JTHRHOUhKUGVnTkxDbHNFbm5TemFnc0kyeExyUGlaZVBkek51d283VEx5Z21KdG9sQzRyd1NyYVBwUXNaK2lUL0hxZ2gxc0MxYzI5NlcvL0NJNHd4NmdJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTAxNTIxCWZpbGU6ZmlsZS50eHQJdmVyc2lvbjowLjYuMApzdGV4TFU3ME5lNnpFOHpPNkRza3NQUzdnOERZY3ZRUmJCYXo3d2RKVVphMnM4c001d0RkZDBUenlFeS84dm5GOHF6eTJLUkpIVkp6MXRzRjBlb3NCUT09Cg==";
const BYTES = Buffer.from("hello\n");

/** The signature with one of its four lines changed. */
function changed(line: number, change: (text: string) => string): string {
  const lines = Buffer.from(SIGNATURE, "base64").toString().split("\n");
  return Buffer.from(
    lines.map((text, i) => (i === line ? change(text) : text)).join("\n"),
  ).toString("base64");
}

describe("a signature", () => {
  test("says the version that it was made for", () => {
    expect(signedVersion(BYTES, SIGNATURE, KEY)).toBe("0.6.0");
  });

  test("is refused for other bytes, another key or another version", () => {
    expect(() => signedVersion(Buffer.from("hello!"), SIGNATURE, KEY)).toThrow("not the one");
    expect(() => signedVersion(BYTES, SIGNATURE, OTHER_KEY)).toThrow("another key");
    const newer = changed(2, (text) => text.replace("version:0.6.0", "version:9.0.0"));
    expect(() => signedVersion(BYTES, newer, KEY)).toThrow("not the one");
    expect(() => signedVersion(BYTES, "", KEY)).toThrow("not a signature");
    expect(() => signedVersion(BYTES, SIGNATURE, "")).toThrow("not a signature");
  });
});

/** Every package of a version, as the jobs of the release leave them. */
function build(version: string): string[] {
  const folder = mkdtempSync(join(tmpdir(), "trama-manifest-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const packages = Object.values(packagesOf(version)).map((name) => join(folder, name));
  for (const file of packages) {
    writeFileSync(file, BYTES);
    writeFileSync(`${file}.sig`, `${SIGNATURE}\n`);
  }
  return packages.flatMap((file) => [file, `${file}.sig`]);
}

describe("latest.json", () => {
  const options = { version: "0.6.0", notes: "", pubkey: KEY };

  test("has a package for each system, at the address of the release", () => {
    const { version, platforms } = manifestOf(build("0.6.0"), options);
    expect(version).toBe("0.6.0");
    expect(Object.keys(platforms).toSorted()).toEqual([
      "darwin-aarch64",
      "darwin-x86_64",
      "linux-x86_64",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
    ]);
    expect(platforms["darwin-aarch64"]).toEqual({
      url: "https://github.com/marciocadev/trama/releases/download/v0.6.0/Trama_0.6.0_aarch64.app.tar.gz",
      signature: SIGNATURE,
    });
  });

  test("is not written without every package, each with a signature of this version", () => {
    const files = build("0.6.0");
    for (const missing of files) {
      const others = files.filter((file) => file !== missing);
      expect(() => manifestOf(others, options)).toThrow(`Expected one ${basename(missing)}.`);
    }
    const twice = [...files, join("other", basename(files[0] ?? ""))];
    expect(() => manifestOf(twice, options)).toThrow("Expected one");
    const wrong = { ...options, version: "0.7.0" };
    expect(() => manifestOf(build("0.7.0"), wrong)).toThrow("signed as 0.6.0, not 0.7.0");
  });

  test("tells the changes without who made them", () => {
    const notes = `## What's Changed
* Colour the code in the diffs by @ana in https://github.com/ana/trama/pull/42
* Ask by @name in a note by @bia-1 in https://github.com/ana/trama/pull/43
* Version 0.6.0 by @ana in https://github.com/ana/trama/pull/44

**Full Changelog**: https://github.com/ana/trama/compare/v0.5.0...v0.6.0
`;
    expect(notesOf(notes)).toBe("- Colour the code in the diffs\n- Ask by @name in a note");
    expect(notesOf("Only a word.\n")).toBe("Only a word.");
  });
});
