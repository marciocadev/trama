/**
 * Files that the user drags over the page. WebKit on Linux only says that there are addresses, and
 * never which files (https://bugs.webkit.org/show_bug.cgi?id=323277). There Rust hears of the drop,
 * and this gives the page the event that it should have had.
 */
export function hasFiles(data: DataTransfer | null): boolean {
  if (!data) return false;
  return data.types.includes("Files") || (hidesFiles() && data.types.includes("text/uri-list"));
}

const hidesFiles = () => /Linux/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent);

/** Returns what to call with the names of the files that were dropped. `read` gives their bytes. */
export function followDrops(
  read: (index: number) => Promise<ArrayBuffer>,
): (names: readonly string[]) => Promise<void> {
  let over: EventTarget | null = null;
  const remember = ({ target }: DragEvent) => {
    over = target;
  };
  window.addEventListener("dragover", remember, true);
  return async (names) => {
    const target = over;
    const dataTransfer = new DataTransfer();
    for (const [index, name] of names.entries()) {
      // A folder has no bytes, and the page then says that it is not an image.
      const bytes = await read(index).catch(() => new ArrayBuffer(0));
      dataTransfer.items.add(new File([bytes], name));
    }
    target?.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  };
}
