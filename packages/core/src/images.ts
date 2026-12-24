/**
 * The images that the user sends with a prompt. They stay in `.trama/local`, which git ignores, and
 * nothing about them goes to the history: a screenshot may show something private.
 *
 * Which ones a prompt has is a row of `events`, so that an earlier app or plugin can still open the
 * database.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Db } from "./db.ts";
import { RuleError } from "./model.ts";
import { localFolder } from "./project.ts";
import { ImageType, type PromptImage } from "./protocol.ts";
import { recordEvent } from "./sessions.ts";

const KIND = "prompt.images";

export function saveImages(
  db: Db,
  root: string,
  promptId: string,
  images: readonly PromptImage[],
): void {
  if (images.length === 0) return;
  const folder = folderOf(root, promptId);
  try {
    mkdirSync(folder, { recursive: true });
    for (const [index, { type, data }] of images.entries()) {
      writeFileSync(join(folder, fileName(index, type)), data, "base64");
    }
    const detail = JSON.stringify(images.map(({ type }) => type));
    recordEvent(db, { kind: KIND, detail, promptId });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

/** The type of each one, in the order in which the user added them. */
export function imagesOf(db: Db, promptId: string): ImageType[] {
  const row = db
    .prepare("SELECT detail FROM events WHERE prompt_id = ? AND kind = ?")
    .get(promptId, KIND);
  return row ? z.array(ImageType).parse(JSON.parse(String(row.detail))) : [];
}

/** `index` counts from zero. */
export function readImage(db: Db, root: string, promptId: string, index: number): PromptImage {
  const type = imagesOf(db, promptId)[index];
  if (!type) throw new RuleError("The prompt has no such image.");
  try {
    const file = join(folderOf(root, promptId), fileName(index, type));
    return { type, data: readFileSync(file, "base64") };
  } catch {
    throw new RuleError("The image is no longer on this computer.");
  }
}

const folderOf = (root: string, promptId: string) => join(localFolder(root), "images", promptId);

const fileName = (index: number, type: ImageType) => `${index + 1}.${type.slice("image/".length)}`;
