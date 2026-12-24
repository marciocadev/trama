/** What jsdom has not: pictures. Here one has the first bytes of its format, and then its size. */
import { afterEach, beforeEach, vi } from "vitest";

const BEGINNINGS: Record<string, string> = {
  "image/png": "\x89PNG\r\n\x1a\n",
  "image/jpeg": "\xff\xd8\xff\xe0\n",
  "image/gif": "GIF89a\n",
  "image/webp": "RIFF\n\0\0\0WEBP\n",
  "image/bmp": "BM\n",
};

type Options = { type?: string; bytes?: number; as?: string };

/** `size` is "300x200", `bytes` how much the file weighs, and `as` what it says that it is. */
export function picture(
  name: string,
  size = "10x10",
  { type = "image/png", bytes = 0, as = type }: Options = {},
): File {
  const start = `${BEGINNINGS[type]}${size}\n`;
  const text = start + "x".repeat(Math.max(0, bytes - start.length));
  const all = Uint8Array.from(text, (letter) => letter.charCodeAt(0));
  return new File([all], name, { type: as });
}

/** The size of a picture, in what `picture` made or in the base64 of it. */
export const sizeOf = (text: string) => /^(\d+x\d+)$/m.exec(text)?.[1];

type Bitmap = { width: number; height: number; close: () => void };

/** How much a canvas weighs, by the type that it is saved in. */
export const saved = { "image/png": 100, "image/jpeg": 100 };

export function standIn(): void {
  beforeEach(() => {
    Object.assign(saved, { "image/png": 100, "image/jpeg": 100 });
    vi.stubGlobal("createImageBitmap", async (file: Blob): Promise<Bitmap> => {
      const [width, height] = sizeOf(await file.text())?.split("x") ?? [];
      if (!width || !height) throw new DOMException("Not a picture", "InvalidStateError");
      return { width: Number(width), height: Number(height), close: () => {} };
    });
    let last = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: () => {},
      fillRect: () => {},
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function save(
      this: HTMLCanvasElement,
      done,
      type = "image/png",
    ) {
      const bytes = saved[type as keyof typeof saved];
      done(picture("", `${this.width}x${this.height}`, { type, bytes }));
    });
    URL.createObjectURL = () => {
      last += 1;
      return `blob:${last}`;
    };
    URL.revokeObjectURL = () => {};
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

/** What the user has in the clipboard, or drags. */
export const transfer = (files: readonly File[], text = "", types = ["Files"]) => ({
  files,
  types: text ? ["text/plain", ...(files.length > 0 ? types : [])] : files.length > 0 ? types : [],
  getData: () => text,
});
