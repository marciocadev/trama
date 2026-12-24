import { X } from "lucide-react";
import { useApp, useController } from "../../app/controller.ts";
import { useModal } from "../../ui/useModal.ts";
import { useImageUrl } from "./useImageUrl.ts";

/** One image in its full size, or as large as the window allows. */
export function ImageDialog() {
  const showing = useApp((state) => state.showing);
  return showing ? <FullImage image={showing} /> : null;
}

function FullImage({ image }: { image: Blob }) {
  const { showImage } = useController();
  const dialog = useModal();
  const url = useImageUrl(image);
  return (
    <dialog
      ref={dialog}
      aria-label="Image"
      onClose={() => showImage(null)}
      className="m-auto max-h-none max-w-none overflow-visible bg-transparent backdrop:bg-page-a/85"
    >
      {/* A click anywhere on it closes it, as Escape does. */}
      <button
        type="button"
        aria-label="Close the image"
        onClick={() => dialog.current?.close()}
        className="group relative block rounded-tab"
      >
        {url && (
          <img
            src={url}
            alt=""
            className="max-h-[calc(100vh-96px)] max-w-[calc(100vw-96px)] rounded-tab border border-line bg-page-b"
          />
        )}
        <span className="absolute -top-3 -right-3 grid size-7 place-items-center rounded-pill border border-line bg-raised text-ink-2 group-hover:text-ink">
          <X size={14} aria-hidden="true" />
        </span>
      </button>
    </dialog>
  );
}
