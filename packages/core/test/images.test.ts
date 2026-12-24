import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  createAppPrompt,
  exportHistory,
  finishPrompt,
  imagesOf,
  listPrompts,
  readGraph,
  readImage,
} from "../src/index.ts";
import { MAX_IMAGE_BYTES, type PromptImage, Request } from "../src/protocol.ts";
import { createProject, git, SESSION } from "./project.ts";

const PNG: PromptImage = { type: "image/png", data: Buffer.from("one").toString("base64") };
const JPEG: PromptImage = { type: "image/jpeg", data: Buffer.from("two!").toString("base64") };

function createPrompt() {
  const project = createProject({ git: true });
  const { db, root } = project;
  const promptId = createAppPrompt(db, SESSION, "Like this", undefined, {
    root,
    images: [PNG, JPEG],
  });
  return { ...project, promptId };
}

test("the images of a prompt come back as they were, in order", () => {
  const { db, root, promptId, prompt } = createPrompt();
  expect(imagesOf(db, promptId)).toEqual(["image/png", "image/jpeg"]);
  expect(readImage(db, root, promptId, 0)).toEqual(PNG);
  expect(readImage(db, root, promptId, 1)).toEqual(JPEG);
  const inTerminal = prompt();
  const counts = readGraph(db, root, null).prompts.map(({ id, images }) => [id, images]);
  expect(counts).toEqual([
    [promptId, 2],
    [inTerminal, 0],
  ]);
});

test("nothing of them reaches git or the history", () => {
  const { db, root, promptId } = createPrompt();
  finishPrompt(db, promptId, { kind: "completed", answer: null });
  exportHistory(db, root);
  expect(git(root, "status", "--porcelain", "--untracked-files=all").trim().split("\n")).toEqual([
    "?? .trama/.gitignore",
    "?? .trama/config.json",
    `?? .trama/history/${promptId}.json`,
  ]);
  const history = readFileSync(join(root, `.trama/history/${promptId}.json`), "utf8");
  expect(history).not.toMatch(/image|png|jpeg/);
});

test("an image that is not there says so, whatever the reason", () => {
  const { db, root, promptId } = createPrompt();
  expect(() => readImage(db, root, promptId, 2)).toThrow("no such image");
  expect(() => readImage(db, root, "../../..", 0)).toThrow("no such image");
  rmSync(join(root, ".trama/local/images"), { recursive: true });
  expect(() => readImage(db, root, promptId, 0)).toThrow("no longer on this computer");
});

test("a prompt whose images cannot be written does not stay behind", () => {
  const { db, root } = createProject();
  mkdirSync(join(root, ".trama/local"), { recursive: true });
  writeFileSync(join(root, ".trama/local/images"), "a file where the folder should be");
  const create = () =>
    createAppPrompt(db, SESSION, "Like this", undefined, { root, images: [PNG] });
  expect(create).toThrow();
  expect(listPrompts(db, { limit: 10 })).toEqual([]);
  expect(readdirSync(join(root, ".trama/local"))).toContain("images");
});

test("the protocol takes images up to a size, and only the formats that Claude reads", () => {
  const accepts = (image: object, count = 1) =>
    Request.safeParse({
      id: 1,
      op: "prompt.submit",
      text: "Like this",
      images: Array.from({ length: count }, () => image),
    }).success;
  const ofSize = (bytes: number) => ({
    type: "image/png",
    data: Buffer.alloc(bytes).toString("base64"),
  });
  expect(accepts(ofSize(MAX_IMAGE_BYTES))).toBe(true);
  expect(accepts(ofSize(MAX_IMAGE_BYTES + 3))).toBe(false);
  expect(accepts(PNG, 10)).toBe(true);
  expect(accepts(PNG, 11)).toBe(false);
  expect(accepts({ ...PNG, type: "image/svg+xml" })).toBe(false);
  expect(accepts({ ...PNG, data: "not base64!" })).toBe(false);
  expect(accepts({ ...PNG, data: "" })).toBe(false);
});
