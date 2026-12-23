import { useApp, useProject } from "../../app/controller.ts";
import { Mark } from "../../ui/Mark.tsx";
import { ProjectNotice } from "./ProjectNotice.tsx";
import { PromptBox } from "./PromptBox.tsx";

export function PromptTab() {
  return (
    <div className="absolute inset-0 overflow-y-auto">
      {/* The place of the box is fixed: a notice or a longer text only grows downwards. */}
      <div className="absolute inset-x-0 top-[max(20px,calc(40%-150px))] flex flex-col items-center px-6 pb-6">
        <Mark className="size-16 shrink-0" />
        <h1 className="mt-3 mb-6 text-center text-display font-semibold tracking-tight">
          What do you want to build?
        </h1>
        <PromptBox />
        <ProjectNotice otherwise={<Keys />} />
      </div>
    </div>
  );
}

/** What the keyboard does in the box. */
function Keys() {
  const { project } = useApp();
  const { prompts } = useProject();
  const keys = [
    ["Enter", "send"],
    ["Shift Enter", "new line"],
    ...(project ? [["@", "mention a file"]] : []),
    ...(prompts.length > 0 ? [["↑", "last prompt"]] : []),
  ];
  return (
    <ul
      aria-label="Keys of the box"
      className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-small text-ink-3"
    >
      {keys.map(([key, action]) => (
        <li key={key} className="flex items-center gap-1.5">
          <kbd className="rounded-[5px] border border-line px-1.5 font-sans text-label leading-[17px] text-ink-2">
            {key}
          </kbd>
          {action}
        </li>
      ))}
    </ul>
  );
}
