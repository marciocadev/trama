import type { PromptGraph } from "@trama/core/protocol";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useController } from "../../app/controller.ts";
import { SidePanel } from "../../app/SidePanel.tsx";
import { OUTSIDE_NODE } from "../../app/view.ts";
import { IconButton } from "../../ui/Button.tsx";
import { OutsideDetail } from "./OutsideDetail.tsx";
import { PromptDetail } from "./PromptDetail.tsx";
import { StepDetail } from "./StepDetail.tsx";

/** What there is to know about the open node. */
export function DetailPanel({ prompt, node }: { prompt: PromptGraph; node: string }) {
  const step = prompt.steps.find(({ id }) => id === node);
  if (step) return <StepDetail key={step.id} prompt={prompt} step={step} />;
  if (node === OUTSIDE_NODE) return <OutsideDetail prompt={prompt} />;
  return <PromptDetail prompt={prompt} />;
}

export function Panel({
  prompt,
  eyebrow,
  title,
  children,
}: {
  prompt: PromptGraph;
  eyebrow: ReactNode;
  title: string;
  children: ReactNode;
}) {
  const controller = useController();
  return (
    <SidePanel
      name="detail"
      label="Detail"
      className="relative flex flex-col gap-4 overflow-y-auto border-l border-line-soft p-[18px]"
    >
      <header className="pr-7">
        <div className="flex items-center gap-2 text-small text-ink-3">{eyebrow}</div>
        <h2 className="mt-1 text-title leading-snug font-semibold break-words select-text">
          {title}
        </h2>
      </header>
      <IconButton
        label="Close the detail"
        onClick={() => controller.openNode(prompt.id, null)}
        className="absolute top-3 right-3"
      >
        <X size={14} />
      </IconButton>
      {children}
    </SidePanel>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-label font-semibold text-ink-3">{title}</h3>
      {children}
    </section>
  );
}
