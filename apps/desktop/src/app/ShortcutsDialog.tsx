import { X } from "lucide-react";
import { useId } from "react";
import { IconButton } from "../ui/Button.tsx";
import { KeyName } from "../ui/KeyName.tsx";
import { useModal } from "../ui/useModal.ts";
import { useApp, useController } from "./controller.ts";
import {
  BOX_KEYS,
  CODE_KEYS,
  GRAPH_KEYS,
  type Key,
  SHORTCUTS,
  type ShortcutName,
  useKeyNames,
  useShortcutLabel,
} from "./shortcuts.ts";

const EVERYWHERE = (Object.keys(SHORTCUTS) as ShortcutName[]).filter((name) => name !== "approve");

/** Every shortcut, by the part of the window where it works. */
export function ShortcutsDialog() {
  const { shortcutsOpen } = useApp();
  return shortcutsOpen ? <Shortcuts /> : null;
}

function Shortcuts() {
  const { showShortcuts } = useController();
  const dialog = useModal();
  const shortcut = useShortcutLabel();
  const keysOf = (name: ShortcutName): Key => ({
    keys: shortcut(name),
    does: SHORTCUTS[name].does,
  });
  return (
    <dialog
      ref={dialog}
      aria-labelledby="shortcuts-title"
      onClose={() => showShortcuts(false)}
      className="m-auto max-h-[calc(100%-48px)] w-[720px] max-w-[calc(100%-48px)] flex-col overflow-hidden rounded-panel border border-line bg-raised text-ink shadow-float backdrop:bg-page-a/70 open:flex"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-line-soft py-2 pr-2 pl-5">
        <h2 id="shortcuts-title" className="text-title font-semibold">
          Keyboard shortcuts
        </h2>
        <IconButton label="Close the shortcuts" onClick={() => dialog.current?.close()}>
          <X size={16} />
        </IconButton>
      </header>
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard needs it to scroll the list.
        tabIndex={0}
        className="@container min-h-0 overflow-y-auto px-5 py-4 -outline-offset-2"
      >
        <div className="grid gap-x-10 gap-y-5 @min-[560px]:grid-cols-2">
          <Section title="Everywhere" keys={EVERYWHERE.map(keysOf)} />
          <div className="flex flex-col gap-5">
            <Section title="In the box of the prompt" keys={Object.values(BOX_KEYS)} />
            <Section title="In the graph" keys={[keysOf("approve"), ...GRAPH_KEYS]} />
            <Section title="In the code" keys={CODE_KEYS} />
          </div>
        </div>
      </div>
    </dialog>
  );
}

function Section({ title, keys }: { title: string; keys: readonly Key[] }) {
  const id = useId();
  const nameKeys = useKeyNames();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-1 text-small font-semibold text-ink-3">
        {title}
      </h3>
      <dl>
        {keys
          .filter(({ keys }) => keys !== "")
          .map(({ keys, does }) => (
            <div key={does} className="flex items-center justify-between gap-4 py-1">
              <dt>{does}</dt>
              <dd>
                <KeyName>{nameKeys(keys)}</KeyName>
              </dd>
            </div>
          ))}
      </dl>
    </section>
  );
}
