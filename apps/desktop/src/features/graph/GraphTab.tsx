import type { PromptGraph } from "@trama/core/protocol";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useController, useProject, useView } from "../../app/controller.ts";
import { PROMPT_NODE } from "../../app/view.ts";
import { Pill } from "../../ui/Button.tsx";
import { DetailPanel } from "../detail/DetailPanel.tsx";
import { DiffView } from "../detail/DiffView.tsx";
import { PermissionCard } from "../detail/PermissionCard.tsx";
import { BottomBar } from "../plan/BottomBar.tsx";
import { OfflineNotice } from "../prompt/ProjectNotice.tsx";
import { Canvas } from "./Canvas.tsx";
import { type Flow, projectFlow, promptFlow, reuse } from "./flow.ts";
import { createHighlight, HighlightContext } from "./highlight.ts";
import { placePrompts, placeSteps } from "./layout.ts";
import { PromptStrip } from "./PromptStrip.tsx";
import { ScopeSwitch } from "./ScopeSwitch.tsx";

export function GraphTab() {
  const controller = useController();
  const project = useApp((state) => state.project);
  const scope = useApp((state) => state.scope);
  const connection = useProject((state) => state.connection);
  const problem = useProject((state) => state.problem);
  const isEmpty = useProject((state) => state.prompts.length === 0);
  const prompt = useProject(({ graphs, selectedId }) =>
    selectedId ? graphs[selectedId] : undefined,
  );

  if (project && connection === "offline") {
    return (
      <Centered>
        <OfflineNotice problem={problem} />
      </Centered>
    );
  }
  if (project && scope === "all" && !isEmpty) return <AllPrompts key={project.root} />;
  if (prompt) return <OnePrompt key={prompt.id} prompt={prompt} />;
  if (project && (connection === "loading" || !isEmpty)) return <Loading />;
  return (
    <Centered>
      <p className="text-ink-2">
        {project ? "The steps of your first prompt will appear here." : "Open a project to start."}
      </p>
      <Pill className="mt-4" onClick={controller.newPrompt}>
        New prompt
      </Pill>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 pb-24">
      {children}
    </div>
  );
}

function Loading() {
  return (
    <Centered>
      <p role="status" className="animate-breathe text-ink-3">
        Loading…
      </p>
    </Centered>
  );
}

function useStable(flow: Flow): Flow {
  const before = useRef(flow);
  const stable = useMemo(() => reuse(before.current, flow), [flow]);
  useEffect(() => {
    before.current = stable;
  }, [stable]);
  return stable;
}

function OnePrompt({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const externals = useProject((state) => state.externals);
  const { open, file, skipped } = useView(prompt.id);
  const [highlight] = useState(createHighlight);
  const flow = useStable(
    useMemo(() => promptFlow(prompt, externals, skipped), [prompt, externals, skipped]),
  );

  const openNode = (id: string) => {
    const external = externals[id];
    if (!external || prompt.steps.some((step) => step.id === id)) {
      controller.openNode(prompt.id, id);
      return;
    }
    controller.showPrompt(external.promptId);
    controller.openNode(external.promptId, id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (file !== null) controller.changeView(prompt.id, { file: null });
    else controller.openNode(prompt.id, null);
  };

  return (
    <HighlightContext value={highlight}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape closes what is open inside */}
      <div className="absolute inset-0 flex flex-col" onKeyDown={onKeyDown}>
        <PromptStrip prompt={prompt} />
        <div className="flex min-h-0 flex-1">
          <div className="relative min-w-0 flex-1">
            <div inert={file !== null} className="absolute inset-0">
              <Canvas
                graph={prompt.id}
                flow={flow}
                place={placeSteps}
                label={`Steps of P${prompt.number}`}
                current={open}
                onOpen={openNode}
              >
                <ScopeSwitch />
              </Canvas>
            </div>
            {file !== null && open !== null && (
              <DiffView key={`${open} ${file}`} prompt={prompt} node={open} file={file} />
            )}
            <PermissionCard prompt={prompt} />
          </div>
          {open !== null && <DetailPanel prompt={prompt} node={open} />}
        </div>
        <BottomBar prompt={prompt} />
      </div>
    </HighlightContext>
  );
}

function AllPrompts() {
  const controller = useController();
  const root = useApp(({ project }) => project?.root ?? "");
  const graphs = useProject((state) => state.graphs);
  const complete = useProject((state) => state.complete);
  const selectedId = useProject((state) => state.selectedId);
  const flow = useStable(useMemo(() => projectFlow(Object.values(graphs)), [graphs]));
  if (!complete) return <Loading />;
  return (
    <Canvas
      graph={`all ${root}`}
      flow={flow}
      place={placePrompts}
      label="All prompts"
      current={selectedId}
      onOpen={(id) => {
        controller.showPrompt(id);
        controller.openNode(id, PROMPT_NODE);
      }}
    >
      <ScopeSwitch />
    </Canvas>
  );
}
