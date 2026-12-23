import type { PromptGraph } from "@trama/core/protocol";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { useController } from "../../app/controller.ts";
import { PILL } from "../../ui/Button.tsx";
import { classes } from "../../ui/classes.ts";
import { Menu } from "../../ui/Menu.tsx";
import { Panel, Section } from "./DetailPanel.tsx";
import { revealHidden } from "./diff.ts";
import { FileList } from "./FileList.tsx";
import { type FileChanges, groupByFile } from "./files.ts";

/** Changes that no step accounts for. */
export function OutsideDetail({ prompt }: { prompt: PromptGraph }) {
  const changes = prompt.changes.filter(({ stepId }) => stepId === null);
  return (
    <Panel
      prompt={prompt}
      eyebrow={
        <span className="flex items-center gap-1.5 text-alert">
          <TriangleAlert size={14} aria-hidden="true" />
          Outside the plan
        </span>
      }
      title="Changes without a step"
    >
      <p className="text-ink-2">
        {changes.length === 0
          ? "Every change now belongs to a step."
          : "These files changed while Claude worked on this prompt, and no approved step accounts for them. Open each one to see what it was."}
      </p>
      {changes.length > 0 && (
        <Section title="Files">
          <FileList prompt={prompt} changes={changes} what="these changes" />
        </Section>
      )}
      <Assign prompt={prompt} files={groupByFile(changes.filter(({ undone }) => !undone))} />
    </Panel>
  );
}

/** Only a step that did some work can explain a change. */
function Assign({ prompt, files }: { prompt: PromptGraph; files: FileChanges[] }) {
  const controller = useController();
  const steps = prompt.steps.filter(
    ({ kind, status }) => kind !== "constraint" && !["proposed", "skipped"].includes(status),
  );
  if (steps.length === 0 || files.length === 0) return null;
  return (
    <Section title="Assign to a step">
      <ul className="grid gap-1.5">
        {files.map(({ file, changes }) => (
          <li key={file} className="flex items-center gap-2">
            <span title={file} className="min-w-0 flex-1 truncate font-mono text-small text-ink-2">
              {revealHidden(file)}
            </span>
            <Menu
              label={`Assign ${file} to a step`}
              align="end"
              className={classes(PILL, "border-line text-ink-2 hover:bg-fill-hover hover:text-ink")}
              items={steps.map(({ id, ordinal, title }) => ({
                key: id,
                label: title,
                hint: `S${ordinal}`,
                onSelect: () =>
                  void controller.assign(
                    prompt.id,
                    changes.map((change) => change.id),
                    id,
                  ),
              }))}
            >
              Step
              <ChevronDown size={14} aria-hidden="true" />
            </Menu>
          </li>
        ))}
      </ul>
    </Section>
  );
}
