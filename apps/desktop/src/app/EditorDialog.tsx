import { useEffect, useId, useRef, useState } from "react";
import { type Editor, editorOf, findEditors } from "../lib/editors.ts";
import { Pill } from "../ui/Button.tsx";
import { useApp, useController } from "./controller.ts";
import { problemOf } from "./project.ts";

/** Asks for the editor: the first time that a file is opened, and from the menu. */
export function EditorDialog() {
  const { choosingEditor } = useApp();
  return choosingEditor && <Choice problem={choosingEditor.problem} />;
}

const OTHER = "";

function Choice({ problem }: { problem: string | null }) {
  const controller = useController();
  const { backend } = controller;
  const { editor } = useApp((state) => state.settings);
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = useRef<Editor | null>(null);
  const [found, setFound] = useState<readonly Editor[] | null>(null);
  /** The program, or `OTHER` for the one that the user types. */
  const [choice, setChoice] = useState(editor?.command === null ? editor.program : OTHER);
  const [command, setCommand] = useState(editor?.command ?? "");
  const [error, setError] = useState(problem);
  const group = useId();

  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let current = true;
    const show = (editors: readonly Editor[]) => {
      if (!current) return;
      setFound(editors);
      setChoice((before) => {
        const keeps = before === OTHER ? editor?.command : editors.some(isAt(before));
        return keeps ? before : (editors[0]?.program ?? OTHER);
      });
    };
    findEditors(backend).then(show, (reason: unknown) => {
      show([]);
      if (current) setError(problemOf(reason).message);
    });
    return () => {
      current = false;
    };
  }, [backend, editor]);

  // Until now there was only "Cancel" to take the focus.
  useEffect(() => {
    if (found) dialog.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, [found]);

  const submit = async () => {
    try {
      const picked =
        choice === OTHER ? await editorOf(command, backend) : found?.find(isAt(choice));
      if (!picked) return;
      chosen.current = picked;
      dialog.current?.close();
    } catch (reason) {
      setError(problemOf(reason).message);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="editor-title"
      onClose={() => void controller.chooseEditor(chosen.current)}
      className="m-auto w-[440px] max-w-[calc(100%-48px)] rounded-panel border border-line bg-raised p-5 text-ink shadow-float backdrop:bg-page-a/70"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 id="editor-title" className="text-title font-semibold">
          Choose your editor
        </h2>
        <p className="mt-2 text-ink-2">
          Trama opens the files of the project in it. You can change it later in the menu.
        </p>
        {found === null ? (
          <p className="mt-4 text-ink-3">Looking for editors…</p>
        ) : (
          <fieldset className="-mx-1 mt-3 max-h-[40vh] overflow-y-auto px-1">
            <legend className="sr-only">Editor</legend>
            {found.map(({ name, program }) => (
              <Option
                key={program}
                group={group}
                checked={choice === program}
                onChoose={() => setChoice(program)}
                title={program}
              >
                {name}
              </Option>
            ))}
            <Option group={group} checked={choice === OTHER} onChoose={() => setChoice(OTHER)}>
              Another program
            </Option>
          </fieldset>
        )}
        {found !== null && choice === OTHER && (
          <div className="mt-1 pl-[22px]">
            <input
              type="text"
              aria-label="Command of the editor"
              aria-describedby={`${group}-help`}
              placeholder="mate --line {line} {file}"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              className="h-8 w-full rounded-control border border-line bg-page-b px-2 font-mono text-small select-text placeholder:text-ink-3"
            />
            <p id={`${group}-help`} className="mt-1.5 text-small text-ink-3">
              A program with a window of its own. Trama replaces {"{file}"} and {"{line}"}. Put a
              path with spaces in quotes.
            </p>
          </div>
        )}
        <p role="alert" className="mt-3 break-words text-alert select-text empty:hidden">
          {error}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Pill onClick={() => dialog.current?.close()}>Cancel</Pill>
          <Pill type="submit" filled disabled={found === null}>
            Use this editor
          </Pill>
        </div>
      </form>
    </dialog>
  );
}

const isAt = (program: string) => (editor: Editor) => editor.program === program;

function Option({
  group,
  checked,
  onChoose,
  title,
  children,
}: {
  group: string;
  checked: boolean;
  onChoose: () => void;
  title?: string;
  children: string;
}) {
  return (
    <label title={title} className="flex h-8 items-center gap-2">
      <input
        type="radio"
        name={group}
        checked={checked}
        onChange={onChoose}
        className="size-3.5 shrink-0 accent-action"
      />
      {children}
    </label>
  );
}
