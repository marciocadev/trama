import { CircleAlert, X } from "lucide-react";
import { IconButton } from "../ui/Button.tsx";
import { useApp, useController } from "./controller.ts";

/** Says why the last action failed. */
export function ErrorMessage() {
  const controller = useController();
  const { error } = useApp();
  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-6"
    >
      {error !== null && (
        <div className="pointer-events-auto flex max-w-[560px] items-center gap-2 rounded-tab border border-line bg-raised py-1 pr-1 pl-3 shadow-float">
          <CircleAlert size={16} aria-hidden="true" className="shrink-0 text-alert" />
          <p className="min-w-0 py-1.5 break-words select-text">{error}</p>
          <IconButton label="Dismiss" onClick={controller.dismissError}>
            <X size={14} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
