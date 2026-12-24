/** Makes what the user pastes, drops or chooses into an image that Claude reads. */
import { ImageType, MAX_IMAGE_BYTES, type PromptImage } from "@trama/core/protocol";

/** Claude makes a larger one smaller by itself, so nothing is lost here. */
const MAX_EDGE = 2576;
const JPEG_QUALITIES = [0.92, 0.75, 0.5];

/** How the files of each format begin. The name may say another one, and Claude refuses that. */
const BEGINNINGS: readonly (readonly [ImageType, RegExp])[] = [
  ["image/png", /^\x89PNG\r\n/],
  ["image/jpeg", /^\xff\xd8\xff/],
  ["image/gif", /^GIF8[79]a/],
  ["image/webp", /^RIFF.{4}WEBP/s],
];

/** The same image, or a smaller copy when it is too large, or not in a format that Claude reads. */
export async function prepareImage(file: Blob): Promise<Blob> {
  const name = file instanceof File && file.name ? file.name : "This";
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(
      `${name} is not an image that Trama can read. Use a PNG, JPEG, GIF or WebP image.`,
    );
  });
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const type = await typeOf(file);
    if (type && scale === 1 && file.size <= MAX_IMAGE_BYTES) {
      // In memory, because the user may move the file before sending it.
      return new Blob([await file.arrayBuffer()], { type });
    }
    // A PNG keeps the text of a screenshot sharp, and is too large for a photo.
    if (type !== "image/jpeg") {
      const png = await draw(bitmap, scale, "image/png");
      if (png.size <= MAX_IMAGE_BYTES) return png;
    }
    for (const quality of JPEG_QUALITIES) {
      const jpeg = await draw(bitmap, scale, "image/jpeg", quality);
      if (jpeg.size <= MAX_IMAGE_BYTES) return jpeg;
    }
  } finally {
    bitmap.close();
  }
  throw new Error(`${name} is too large, also after Trama made it smaller.`);
}

async function typeOf(file: Blob): Promise<ImageType | null> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const start = String.fromCharCode(...bytes);
  return BEGINNINGS.find(([, begins]) => begins.test(start))?.[0] ?? null;
}

async function draw(
  bitmap: ImageBitmap,
  scale: number,
  type: ImageType,
  quality?: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The image could not be made smaller.");
  context.imageSmoothingQuality = "high";
  if (type === "image/jpeg") {
    // It has no transparency, and what is transparent would turn black.
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    const done = (blob: Blob | null) =>
      blob ? resolve(blob) : reject(new Error("The image could not be made smaller."));
    canvas.toBlob(done, type, quality);
  });
}

/** A function takes only so many arguments. */
const CHUNK = 0x8000;

export async function toPromptImage(image: Blob): Promise<PromptImage> {
  const bytes = new Uint8Array(await image.arrayBuffer());
  let letters = "";
  for (let start = 0; start < bytes.length; start += CHUNK) {
    letters += String.fromCharCode(...bytes.subarray(start, start + CHUNK));
  }
  return { type: ImageType.parse(image.type), data: btoa(letters) };
}

export function toBlob({ type, data }: PromptImage): Blob {
  return new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type });
}

/**
 * The files that a paste brings, or null when it brings text. An empty list is a clipboard that says
 * nothing about itself: that is how WebKit on Linux pastes an image.
 */
export function pastedFiles(data: DataTransfer): File[] | null {
  const files = [...data.files];
  const text = data.getData("text/plain");
  // The Finder of macOS copies the name together with the file.
  if (text && !files.some(({ name }) => name === text)) return null;
  return files.length > 0 || data.types.length === 0 ? files : null;
}

/** Asks for the image that the paste did not bring. */
export async function readClipboard(): Promise<Blob> {
  const items = await navigator.clipboard.read().catch(() => []);
  for (const item of items) {
    const type = item.types.find((other) => other.startsWith("image/"));
    if (type) return item.getType(type);
  }
  throw new Error("Trama found nothing to paste. To add an image from a file, drop it on the box.");
}
