import { useEffect } from "react";
import { hasFiles } from "../../lib/drops.ts";

/** What is dropped beside a box would open in the place of the app: a file, or a link. */
export function useStrayDrops(): void {
  useEffect(() => {
    const refuse = (event: DragEvent) => {
      const { target, dataTransfer } = event;
      // Someone may move text to a box, or inside it.
      const isText = target instanceof Element && target.closest("textarea, input") !== null;
      if (event.defaultPrevented || (isText && !hasFiles(dataTransfer))) return;
      event.preventDefault();
      if (dataTransfer) dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
}
