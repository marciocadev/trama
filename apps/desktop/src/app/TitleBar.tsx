import {
  ChevronDown,
  Ellipsis,
  FolderOpen,
  type LucideIcon,
  PencilLine,
  Plus,
  Workflow,
  X,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { IconButton } from "../ui/Button.tsx";
import { classes } from "../ui/classes.ts";
import { Menu } from "../ui/Menu.tsx";
import { Status } from "../ui/Status.tsx";
import {
  cancellable,
  type Tab,
  useApp,
  useController,
  useProject,
  waitingSteps,
} from "./controller.ts";
import { folderName } from "./project.ts";
import { useShortcutLabel } from "./shortcuts.ts";

const PINNED = 4;
const PIN_TONES = ["bg-asked", "bg-inferred", "bg-constraint", "bg-running"];

export function TitleBar() {
  const controller = useController();
  const { prompts } = useProject();
  const shortcut = useShortcutLabel();
  return (
    <header data-tauri-drag-region className="on-frame flex h-[42px] shrink-0 items-end gap-[5px]">
      <WindowControls />
      <PinnedProjects />
      <Tabs />
      <IconButton
        label="New prompt"
        shortcut={shortcut("N")}
        onClick={controller.newPrompt}
        className="mb-[5px] bg-tab-hover"
      >
        <Plus size={16} />
      </IconButton>
      <Menu
        label="Prompt history"
        title="Prompt history"
        disabled={prompts.length === 0}
        className="mb-[5px] grid h-8 w-6 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-fill-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        items={[
          ...prompts.slice(0, 10).map(({ id, number, text, status }) => ({
            key: id,
            icon: <Status status={status} iconOnly />,
            label: text,
            hint: `P${number}`,
            onSelect: () => controller.showPrompt(id),
          })),
          {
            key: "all",
            label: "Show the history panel",
            hint: shortcut("B"),
            separated: true,
            onSelect: controller.toggleHistory,
          },
        ]}
      >
        <ChevronDown size={14} />
      </Menu>
      <div data-tauri-drag-region className="h-full min-w-6 flex-1" />
    </header>
  );
}

/** Small and close together. The area that takes the click is taller than the icon. */
const CONTROL =
  "grid h-7 w-4 place-items-center rounded-[5px] text-ink-3 hover:bg-fill-hover hover:text-ink";
const GLYPH = { size: 9, strokeWidth: 1, absoluteStrokeWidth: true };

function WindowControls() {
  const controller = useController();
  const { backend } = controller;
  const project = useProject();
  const maximized = useApp((state) => state.maximized);
  const shortcut = useShortcutLabel();
  const isMac = backend.platform === "macos";
  return (
    <div
      data-tauri-drag-region
      className={classes(
        "flex h-full shrink-0 items-center pr-1",
        // macOS draws its own buttons in this space. In the other systems, the quarter of a pixel
        // rounds `Squares` to the same width and height at the usual scales, from 100% to 200%.
        isMac ? "pl-[70px]" : "-ml-[2.75px]",
      )}
    >
      <Menu
        label="Trama menu"
        title="Menu"
        className={CONTROL}
        items={[
          { key: "new", label: "New prompt", hint: shortcut("N"), onSelect: controller.newPrompt },
          {
            key: "open",
            label: "Open a project…",
            hint: shortcut("O"),
            onSelect: () => void controller.pickProject(),
          },
          {
            key: "history",
            label: "History panel",
            hint: shortcut("B"),
            onSelect: controller.toggleHistory,
          },
          { key: "theme", label: "Theme…", onSelect: () => controller.showTheme(true) },
          { key: "editor", label: "Editor…", onSelect: () => controller.askForEditor() },
          {
            key: "cancel",
            label: "Cancel the run",
            hint: shortcut("."),
            disabled: cancellable(project) === null,
            separated: true,
            onSelect: () => void controller.cancel(),
          },
          {
            key: "licenses",
            label: "Licenses…",
            separated: true,
            onSelect: () => controller.showLicenses(true),
          },
        ]}
      >
        <Ellipsis {...GLYPH} />
      </Menu>
      {!isMac && (
        <>
          <WindowButton label="Minimize" onClick={backend.minimize}>
            <span className="w-[7px] border-t" />
          </WindowButton>
          <WindowButton label={maximized ? "Restore" : "Maximize"} onClick={backend.toggleMaximize}>
            <Squares two={maximized} />
          </WindowButton>
          <WindowButton label="Close" onClick={backend.close}>
            <X {...GLYPH} />
          </WindowButton>
        </>
      )}
    </div>
  );
}

function WindowButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={label} className={CONTROL} onClick={onClick}>
      {children}
    </button>
  );
}

/**
 * A square, or one in front of another. They are borders and not an icon: borders follow the pixels
 * of the display, and the lines of an icon blur at 125% or 150%.
 */
function Squares({ two }: { two: boolean }) {
  if (!two) return <span className="size-[7px] border" />;
  return (
    <span className="relative size-[7px]">
      <span className="absolute bottom-0 left-0 size-[5px] border" />
      {/* What shows of the one behind: its top and its right side. */}
      <span className="absolute top-0 right-0 h-[2px] w-[5px] border border-b-0" />
      <span className="absolute top-0 right-0 h-[5px] w-[2px] border border-l-0" />
    </span>
  );
}

function PinnedProjects() {
  const controller = useController();
  const { settings, project } = useApp();
  const pinned = settings.projects.slice(0, PINNED);
  return (
    <nav
      aria-label="Recent projects"
      className="mb-1 flex h-[35px] shrink-0 items-center gap-1 rounded-tab bg-pinned px-1.5"
    >
      {pinned.length === 0 && (
        <button
          type="button"
          onClick={() => void controller.pickProject()}
          className="flex h-7 items-center gap-1.5 rounded-control px-1.5 text-small text-ink-2 hover:bg-fill-hover hover:text-ink"
        >
          <FolderOpen size={14} />
          Open
        </button>
      )}
      {/* A fixed order: the letters must not jump when another project is opened. */}
      {pinned.toSorted().map((root, index) => (
        <button
          key={root}
          type="button"
          title={root}
          aria-label={folderName(root)}
          aria-current={root === project?.root}
          onClick={() => void controller.openProject(root)}
          className="group grid size-7 place-items-center rounded-control"
        >
          <span
            className={classes(
              "grid size-5 place-items-center rounded-[6px] text-label font-semibold text-on-action uppercase",
              PIN_TONES[index],
              root !== project?.root && "opacity-65 group-hover:opacity-100",
            )}
          >
            {[...folderName(root)][0]}
          </span>
        </button>
      ))}
    </nav>
  );
}

const TABS: { id: Tab; label: string; Icon: LucideIcon }[] = [
  { id: "prompt", label: "Prompt", Icon: PencilLine },
  { id: "graph", label: "Graph", Icon: Workflow },
];

function Tabs() {
  const controller = useController();
  const { tab } = useApp();
  const waiting = waitingSteps(useProject());
  const shortcut = useShortcutLabel();

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const other = tab === "prompt" ? "graph" : "prompt";
    controller.setTab(other);
    document.getElementById(`tab-${other}`)?.focus();
  };

  return (
    <div role="tablist" aria-label="Views" onKeyDown={onKeyDown} className="flex min-w-0 shrink">
      {TABS.map(({ id, label, Icon }, index) => (
        <button
          key={id}
          type="button"
          id={`tab-${id}`}
          role="tab"
          aria-selected={tab === id}
          aria-controls="tab-panel"
          tabIndex={tab === id ? 0 : -1}
          title={`${label} (${shortcut(String(index + 1))})`}
          onClick={() => controller.setTab(id)}
          className={classes(
            "flex h-[39px] w-[200px] min-w-24 shrink items-center gap-2 rounded-t-tab px-3 text-left -outline-offset-2",
            tab === id
              ? "tab-feet bg-page-a bg-(image:--tab-fill) text-ink"
              : "text-ink-2 hover:bg-tab-hover",
          )}
        >
          <Icon size={16} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{label}</span>
          {id === "graph" && waiting > 0 && (
            <span className="ml-auto rounded-pill bg-pinned px-[7px] py-px text-label">
              {waiting}
              <span className="sr-only"> steps wait for your approval</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
