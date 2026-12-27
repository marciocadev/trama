import { type Model, modelName } from "@trama/core/protocol";
import { AtSign, ChevronDown, CornerDownLeft, Folder, PencilLine } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useApp, useController, useImages, useProject } from "../../app/controller.ts";
import { folderName } from "../../app/project.ts";
import { useShortcutLabel } from "../../app/shortcuts.ts";
import { PILL, Pill } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { Menu } from "../../ui/Menu.tsx";
import { AddImage, ImageBox, WaitingImages } from "../images/ImageBox.tsx";
import { FileList } from "./FileList.tsx";
import { type Mention, mentionAt, useFiles } from "./mention.ts";
import {
  choiceLabel,
  EFFORTS,
  effortName,
  hasAuto,
  lastDefaults,
  levelOn,
  modelsToChoose,
} from "./models.ts";

export function PromptBox() {
  const controller = useController();
  const { focus, project, settings } = useApp();
  const { prompts, connection } = useProject();
  const draft = settings.drafts[project?.root ?? ""] ?? "";
  const box = controller.promptBox();
  const hasImages = useImages(box).length > 0;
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
    } else if (event.key === "ArrowUp" && draft === "" && !hasImages && prompts[0]) {
      event.preventDefault();
      void controller.bringBack(prompts[0]);
    }
  };

  const empty = draft.trim() === "";
  return (
    <ImageBox
      box={box}
      className="relative w-[652px] max-w-full rounded-hero border border-line bg-raised p-3.5 pt-0"
    >
      <PencilLine
        size={18}
        aria-hidden="true"
        className="pointer-events-none absolute top-6 left-[22px] text-ink-3"
      />
      {/* The space above and below stays outside the area that scrolls. */}
      <div className="relative py-[21px]">
        <textarea
          ref={input}
          rows={1}
          value={draft}
          aria-label="What do you want to build?"
          placeholder={
            hasImages ? "Say what the image is for" : "Describe a change, or ask about the code"
          }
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
      <WaitingImages box={box} className="mb-3.5 pl-[38px]" />
      <div className="flex gap-2">
        {/* Only the name of the project gives way when there is no room. */}
        <Pill onClick={addFile} disabled={!project || connection !== "ready"} className="shrink-0">
          <AtSign size={14} aria-hidden="true" />
          Add a file
        </Pill>
        <AddImage box={box} />
        <ProjectMenu />
        <span className="flex-1" />
        <SetupMenu />
        <Pill
          filled={!empty}
          disabled={empty}
          onClick={() => void controller.submit()}
          className="w-[100px] shrink-0"
        >
          Go
          <CornerDownLeft size={14} aria-hidden="true" />
        </Pill>
      </div>
    </ImageBox>
  );
}

const MENU_PILL = classes(PILL, "border-line text-ink-2 hover:bg-fill-hover hover:text-ink");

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
          hint: shortcut("openProject"),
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

/** The model, the effort level, and who decides on plans and commands, for the next prompt or reply. */
function SetupMenu() {
  const controller = useController();
  const { model, effort, auto, direct } = useApp().settings;
  const { prompts, models: offered } = useProject();
  const models = modelsToChoose(offered, model);
  const chosen = models.find(({ value }) => value === model);
  const level = levelOn(models, model, effort);
  const last = lastDefaults(prompts, model);
  const label = choiceLabel(models, { model, effort, auto, direct });
  const canAuto = hasAuto(models, model);
  const isDirect = direct && canAuto;
  const choose = ({ value, name }: Model) => ({
    key: value,
    label: name,
    checked: value === model,
    onSelect: () => controller.setModel(value),
  });
  return (
    <Menu
      label={`Model, effort, plan and commands: ${label}`}
      title="Model, effort, plan and commands"
      align="end"
      className={classes(MENU_PILL, "shrink-0")}
      items={[
        {
          key: "default",
          label: "Default model",
          group: "Model",
          checked: model === null,
          ...(last.model ? { hint: `last: ${modelName(last.model)}` } : {}),
          onSelect: () => controller.setModel(null),
        },
        ...models
          .filter(({ earlier }) => !earlier)
          .map((offer) => ({ ...choose(offer), group: "Model" })),
        {
          key: "review",
          label: "Review first",
          detail: "Claude waits until you approve the plan.",
          group: "Plan",
          below: true,
          checked: !isDirect,
          onSelect: () => controller.setDirect(false),
        },
        {
          key: "direct",
          label: "Start right away",
          detail:
            chosen && !canAuto
              ? `Not in ${chosen.name}.`
              : "You see the plan while Claude works, with Auto on. Edits outside a step are marked, and do not ask.",
          group: "Plan",
          checked: isDirect,
          disabled: !canAuto,
          onSelect: () => controller.setDirect(true),
        },
        ...models
          .filter(({ earlier }) => earlier)
          .map((offer) => ({ ...choose(offer), group: "Earlier versions" })),
        ...EFFORTS.map(({ value, label, hint }) => {
          const missing = value !== null && chosen && !chosen.efforts.includes(value);
          const before = value === null && last.effort && `last: ${effortName(last.effort)}`;
          const note = missing ? `not in ${chosen.name}` : before || hint;
          return {
            key: label,
            label,
            group: "Effort",
            checked: value === level,
            disabled: Boolean(missing),
            ...(note ? { hint: note } : {}),
            onSelect: () => controller.setEffort(value),
          };
        }),
        {
          key: "ask",
          label: "Ask me",
          detail: isDirect ? "Only with Review first." : "You answer each one in Trama.",
          group: "Commands",
          below: true,
          checked: !(isDirect || (auto && canAuto)),
          disabled: isDirect,
          onSelect: () => controller.setAuto(false),
        },
        {
          key: "auto",
          label: "Auto",
          detail:
            chosen && !canAuto
              ? `Not in ${chosen.name}.`
              : isDirect
                ? "Claude Code decides, from the start."
                : "Claude Code decides, once you approve a step. The plan and edits outside it still ask you.",
          group: "Commands",
          checked: isDirect || (auto && canAuto),
          disabled: !canAuto,
          onSelect: () => controller.setAuto(true),
        },
      ]}
    >
      {label}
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
