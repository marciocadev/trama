import { ArrowUpRight, ChevronDown, CornerDownLeft, Folder, PencilLine } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useApp, useController, useProject } from "../../app/controller.ts";
import { folderName } from "../../app/project.ts";
import { useShortcutLabel } from "../../app/shortcuts.ts";
import { PILL, Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { Menu } from "../../ui/Menu.tsx";
import { FileList } from "./FileList.tsx";
import { type Mention, mentionAt, useFiles } from "./mention.ts";
import { MODELS } from "./models.ts";

export function PromptBox() {
  const controller = useController();
  const { focus, project, settings } = useApp();
  const { prompts, connection } = useProject();
  const draft = settings.drafts[project?.root ?? ""] ?? "";
  const input = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<Mention | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const files = useFiles(mention?.query ?? null);
  const listId = useId();
  const open = mention !== null && files !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `focus` grows to ask for the focus
  useEffect(() => input.current?.focus(), [focus]);
  useAutoHeight(input, draft);

  const follow = () => {
    const element = input.current;
    if (!element) return;
    const next = mentionAt(element.value, element.selectionStart);
    if (next?.query !== mention?.query) setHighlighted(0);
    setMention(next);
  };

  /** Replaces a part of the text and leaves the caret after it. */
  const replace = (text: string, start: number, end: number) => {
    const element = input.current;
    if (!element) return;
    element.focus();
    element.setRangeText(text, start, end, "end");
    controller.setDraft(element.value);
    follow();
  };

  const addFile = () => {
    const element = input.current;
    if (!element) return;
    const { selectionStart: caret, value } = element;
    replace(/(^|\s)$/.test(value.slice(0, caret)) ? "@" : " @", caret, caret);
  };

  const pickFile = (file: string) => {
    if (mention) replace(`@${file} `, mention.start, mention.start + mention.query.length + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter also ends the composition of a character in some languages. Safari reports 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (open && files.length > 0) {
      const last = files.length - 1;
      const moves: Record<string, number> = {
        ArrowDown: highlighted === last ? 0 : highlighted + 1,
        ArrowUp: highlighted === 0 ? last : highlighted - 1,
      };
      const next = moves[event.key];
      const file = files[highlighted];
      if (next !== undefined) {
        event.preventDefault();
        setHighlighted(next);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        if (file) pickFile(file);
        return;
      }
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      setMention(null);
    } else if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      void controller.submit();
    } else if (event.key === "ArrowUp" && draft === "" && prompts[0]) {
      event.preventDefault();
      controller.setDraft(prompts[0].text);
    }
  };

  const empty = draft.trim() === "";
  return (
    <div className="relative w-[652px] max-w-full rounded-hero border border-line bg-raised px-3.5 pb-[18px]">
      <PencilLine
        size={18}
        aria-hidden="true"
        className="pointer-events-none absolute top-[22px] left-[22px] text-ink-3"
      />
      {/* The space above and below stays outside the area that scrolls. */}
      <div className="relative py-[19px]">
        <textarea
          ref={input}
          rows={1}
          value={draft}
          aria-label="What do you want to build?"
          placeholder="What do you want to build?"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && files.length > 0 ? `${listId}-${highlighted}` : undefined}
          onChange={(event) => {
            controller.setDraft(event.target.value);
            follow();
          }}
          onSelect={follow}
          onBlur={() => setMention(null)}
          onKeyDown={onKeyDown}
          className="block max-h-[calc(40vh-90px)] w-full resize-none overflow-y-auto bg-transparent pr-2 pl-[38px] text-hero leading-6 select-text focus:outline-none"
        />
        {open && <FileList id={listId} files={files} highlighted={highlighted} onPick={pickFile} />}
      </div>
      <div className="flex gap-2">
        <Pill onClick={addFile} disabled={!project || connection !== "ready"}>
          <ArrowUpRight size={14} aria-hidden="true" />
          Add a file
        </Pill>
        <ProjectMenu />
        <span className="flex-1" />
        <ModelMenu />
        <Pill
          filled={!empty}
          disabled={empty}
          onClick={() => void controller.submit()}
          className="w-[100px]"
        >
          Go
          <CornerDownLeft size={14} aria-hidden="true" />
        </Pill>
      </div>
    </div>
  );
}

const MENU_PILL = classes(PILL, "shrink border-line text-ink-2 hover:bg-fill-hover hover:text-ink");

function ProjectMenu() {
  const controller = useController();
  const { project, settings } = useApp();
  const shortcut = useShortcutLabel();
  return (
    <Menu
      label={project ? `Project: ${project.name}` : "Open a project"}
      title={project?.root ?? "Open a project"}
      className={MENU_PILL}
      items={[
        ...settings.projects.map((root) => ({
          key: root,
          label: <span title={root}>{folderName(root)}</span>,
          checked: root === project?.root,
          onSelect: () => void controller.openProject(root),
        })),
        {
          key: "open",
          label: "Open a folder…",
          hint: shortcut("O"),
          separated: settings.projects.length > 0,
          onSelect: () => void controller.pickProject(),
        },
      ]}
    >
      <Folder size={14} aria-hidden="true" className="shrink-0" />
      <span className="max-w-[180px] truncate">{project?.name ?? "Open a project"}</span>
    </Menu>
  );
}

function ModelMenu() {
  const controller = useController();
  const { settings } = useApp();
  const current = MODELS.find(({ value }) => value === settings.model) ?? MODELS[0];
  return (
    <Menu
      label={`Model: ${current?.label}`}
      title="Model"
      align="end"
      className={MENU_PILL}
      items={MODELS.map(({ value, label }) => ({
        key: label,
        label,
        checked: value === settings.model,
        onSelect: () => controller.setModel(value),
      }))}
    >
      {current?.label}
      <ChevronDown size={14} aria-hidden="true" />
    </Menu>
  );
}

/** Grows with the text up to the `max-height` of the element, and then scrolls. */
function useAutoHeight(input: { current: HTMLTextAreaElement | null }, text: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the height depends on the text
  useLayoutEffect(() => {
    const fit = () => {
      const element = input.current;
      if (!element) return;
      element.style.height = "0";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [input, text]);
}
