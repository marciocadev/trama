import { ImagePlus, X } from "lucide-react";
import { type ClipboardEvent, type DragEvent, type ReactNode, useRef, useState } from "react";
import { useController, useImages } from "../../app/controller.ts";
import type { Box } from "../../app/images.ts";
import { hasFiles } from "../../lib/drops.ts";
import { pastedFiles } from "../../lib/images.ts";
import { IconButton } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { useImageUrl } from "./useImageUrl.ts";

const MARK = "data-image-box";

/** The keyboard goes back to the text once the user is done with an image. */
function writeOn(element: Element): void {
  element.closest(`[${MARK}]`)?.querySelector("textarea")?.focus();
}

/** Takes the images that the user pastes in the text inside, or drops anywhere on it. */
export function ImageBox({
  box,
  className,
  children,
}: {
  box: Box;
  className: string;
  children: ReactNode;
}) {
  const controller = useController();
  const [isOver, setIsOver] = useState(false);

  const onPaste = (event: ClipboardEvent) => {
    const files = pastedFiles(event.clipboardData);
    if (files === null) return;
    event.preventDefault();
    if (files.length > 0) void controller.addImages(box, files);
    else void controller.pasteImage(box);
  };
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsOver(true);
  };
  const onDragLeave = ({ currentTarget, relatedTarget }: DragEvent) => {
    if (!(relatedTarget instanceof Node && currentTarget.contains(relatedTarget))) setIsOver(false);
  };
  const onDrop = (event: DragEvent) => {
    setIsOver(false);
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    void controller.addImages(box, [...event.dataTransfer.files]);
    writeOn(event.currentTarget);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: "Add an image" does the same
    <div
      {...{ [MARK]: "" }}
      onPaste={onPaste}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={classes(className, isOver && "outline-2 outline-focus")}
    >
      {children}
    </div>
  );
}

/** Opens the dialog of the system, for one or more files. */
export function AddImage({ box }: { box: Box }) {
  const controller = useController();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton label="Add an image" onClick={() => input.current?.click()}>
        <ImagePlus size={16} />
      </IconButton>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label="Images"
        onChange={(event) => {
          const { currentTarget: chosen } = event;
          void controller.addImages(box, [...(chosen.files ?? [])]);
          // Or the same file could not be chosen again after it is taken out.
          chosen.value = "";
          writeOn(chosen);
        }}
      />
    </>
  );
}

/** The images that go with what is in the box. */
export function WaitingImages({ box, className }: { box: Box; className?: string }) {
  const controller = useController();
  const images = useImages(box);
  if (images.length === 0) return null;
  return (
    <ul aria-label="Images to send" className={classes("flex flex-wrap gap-2", className)}>
      {images.map(({ id, image }, index) => (
        <li key={id} className="group relative">
          <Thumbnail image={image} name={`Image ${index + 1}`} />
          <button
            type="button"
            aria-label={`Take out image ${index + 1}`}
            title="Take out"
            onClick={(event) => {
              writeOn(event.currentTarget);
              controller.images.remove(box, id);
            }}
            className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-pill border border-line bg-raised-2 text-ink-2 opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A small picture, which opens the image in its full size. */
export function Thumbnail({ image, name }: { image: Blob; name: string }) {
  const { showImage } = useController();
  const url = useImageUrl(image);
  return (
    <button
      type="button"
      aria-label={`Show ${name.toLowerCase()}`}
      title={name}
      onClick={() => showImage(image)}
      className="block size-14 overflow-hidden rounded-control border border-line bg-page-b hover:border-ink-3"
    >
      {url && <img src={url} alt="" className="size-full object-cover" />}
    </button>
  );
}
