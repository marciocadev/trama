import { isUtf8 } from "node:buffer";
import { type BigIntStats, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import { formatPatch, structuredPatch } from "diff";
import picomatch from "picomatch";
import { z } from "zod";
import { SkippedReason } from "./model.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const DIFF_LIMIT_MS = 2_000;

/** The text of these files is never stored, only the fact that they changed. */
const isSensitiveName = picomatch(
  [
    ...["**/.env*", "**/*.env"],
    ...[
      "**/*.{pem,key,ppk,p8,p12,pfx,jks,keystore,kdbx,asc,gpg}",
      "**/id_{rsa,dsa,ecdsa,ed25519}*",
    ],
    ...["**/.{ssh,gnupg,aws,azure,kube}/**", "**/.docker/config.json"],
    ...["**/.{netrc,npmrc,yarnrc.yml,pypirc,pgpass,htpasswd,git-credentials}", "**/_netrc"],
    // Only data files: `credentials.ts` is code, and its diff matters.
    ...["**/{credentials,secrets}", "**/{credentials,secrets}.{json,yml,yaml,toml,ini,txt,xml}"],
    ...["**/*{credentials,service-account,service_account}*.json", "**/*.tfvars"],
  ],
  { dot: true, nocase: true },
);

export function isSensitive(path: string): boolean {
  return isSensitiveName(path.replaceAll("\\", "/").replace(/^\/+/, ""));
}

export const FileState = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("absent") }),
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    /** Type and permissions, as in `stat`. Null when Trama does not know them. */
    mode: z.number().nullable().default(null),
  }),
  /** The text is not kept. `stamp` tells two versions of the file apart. */
  z.object({ kind: z.literal("skipped"), reason: SkippedReason, stamp: z.string() }),
]);
export type FileState = z.infer<typeof FileState>;

const LINK = /^link to (.+)\n$/s;
const LINK_TYPE = 0o120000;

export const isLink = (mode: number) => (mode & 0o170000) === LINK_TYPE;

/** Where a link leads is kept as its text. The mode tells it from a file that says the same. */
export const linkState = (target: string): FileState => ({
  kind: "text",
  text: `link to ${target}\n`,
  mode: LINK_TYPE | 0o777,
});

export const linkTarget = (text: string): string | null => LINK.exec(text)?.[1] ?? null;

/** Reads a file of the project. `namesOnly` avoids reading its text. */
export function readState(root: string, path: string, options = { namesOnly: false }): FileState {
  const file = resolve(root, path);
  const stat = findStat(file);
  if (!stat) return { kind: "absent" };
  if (stat.isSymbolicLink()) return linkState(readlinkSync(file));

  const stamp = `${stat.size}:${stat.mtimeNs}`;
  if (!stat.isFile()) return { kind: "skipped", reason: "binary", stamp: "" };
  if (isSensitive(path)) return { kind: "skipped", reason: "sensitive", stamp };
  if (stat.size > MAX_BYTES) return { kind: "skipped", reason: "too_large", stamp };
  if (options.namesOnly) return { kind: "skipped", reason: "too_many", stamp };
  return toState(path, readFileSync(file), stamp, Number(stat.mode));
}

function findStat(file: string): BigIntStats | undefined {
  try {
    return lstatSync(file, { bigint: true, throwIfNoEntry: false });
  } catch (error) {
    // A file took the place of the folder.
    if (error instanceof Error && "code" in error && error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** `null` means that the file does not exist. */
export function toState(
  path: string,
  content: Buffer | null,
  stamp: string,
  mode: number | null,
): FileState {
  if (content === null) return { kind: "absent" };
  if (isSensitive(path)) return { kind: "skipped", reason: "sensitive", stamp };
  if (content.length > MAX_BYTES) return { kind: "skipped", reason: "too_large", stamp };
  if (content.includes(0) || !isUtf8(content)) return { kind: "skipped", reason: "binary", stamp };
  return { kind: "text", text: content.toString("utf8"), mode };
}

/**
 * `committed` with the line endings of the file on disk. With `core.autocrlf`, the default of Git
 * for Windows, git checks a file out with CRLF but accepts one that has LF, as Claude writes them.
 * Every line would look different. A command that only changed the line endings is left as it is.
 */
export function withLineEndingsOf(disk: FileState, committed: FileState): FileState {
  if (disk.kind !== "text" || committed.kind !== "text") return committed;
  if (committed.mode !== null && isLink(committed.mode)) return committed;
  const hasCrlf = disk.text.includes("\r\n");
  if (hasCrlf === committed.text.includes("\r\n")) return committed;
  const unix = committed.text.replaceAll("\r\n", "\n");
  const text = hasCrlf ? unix.replaceAll("\n", "\r\n") : unix;
  return text === disk.text ? committed : { ...committed, text };
}

export function isSameState(a: FileState, b: FileState): boolean {
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  if (a.kind === "skipped" && b.kind === "skipped") return a.stamp === b.stamp;
  return a.kind === "absent" && b.kind === "absent";
}

export type Diff = { patch: string | null; added: number | null; removed: number | null };

export function diffStates(path: string, before: FileState, after: FileState): Diff {
  const nothing = { patch: null, added: null, removed: null };
  if (before.kind === "skipped" || after.kind === "skipped") return nothing;
  const patch = structuredPatch(
    before.kind === "absent" ? "/dev/null" : path,
    after.kind === "absent" ? "/dev/null" : path,
    before.kind === "absent" ? "" : before.text,
    after.kind === "absent" ? "" : after.text,
    undefined,
    undefined,
    // Two large files with nothing in common could take minutes. Their contents are still stored.
    { context: 3, timeout: DIFF_LIMIT_MS },
  );
  if (!patch) return nothing;
  const lines = patch.hunks.flatMap((hunk) => hunk.lines);
  return {
    patch: formatPatch(patch),
    added: lines.filter((line) => line.startsWith("+")).length,
    removed: lines.filter((line) => line.startsWith("-")).length,
  };
}
