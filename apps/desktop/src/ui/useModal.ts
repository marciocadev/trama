import { type RefObject, useEffect, useRef } from "react";

/** Opens the dialog, and gives the focus back to where it was once the dialog is gone. */
export function useModal(): RefObject<HTMLDialogElement | null> {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.showModal();
    // The browser does this when a dialog closes, but not when it just goes.
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return dialog;
}
