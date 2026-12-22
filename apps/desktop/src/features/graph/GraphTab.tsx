import type { PromptGraph } from "@trama/core/protocol";
import type { ReactNode } from "react";
import { isActive, useApp, useController, useProject } from "../../app/controller.ts";
import type { Live } from "../../app/project.ts";
import { Pill } from "../../ui/Button.tsx";
import { Status } from "../../ui/Status.tsx";
import { OfflineNotice } from "../prompt/ProjectNotice.tsx";

/** Follows one prompt. Phase 3 puts the graph, the approval and the diffs here. */
export function GraphTab() {
  const controller = useController();
  const { project } = useApp();
  const { connection, problem, selectedId, graphs, live, prompts } = useProject();
  const prompt = selectedId ? graphs[selectedId] : undefined;

  if (project && connection === "offline") {
    return (
      <Centered>
        <OfflineNotice problem={problem} />
      </Centered>
    );
  }
  if (prompt) return <Prompt key={prompt.id} prompt={prompt} live={live[prompt.id]} />;
  if (project && (connection === "loading" || prompts.length > 0)) {
    return (
      <Centered>
        <p role="status" className="animate-breathe text-ink-3">
          Loading…
        </p>
      </Centered>
    );
  }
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

function Prompt({ prompt, live }: { prompt: PromptGraph; live: Live | undefined }) {
  const controller = useController();
  const { status, failure, steps, source } = prompt;
  const proposed = steps.filter((step) => step.status === "proposed").length;
  const answer = prompt.answer ?? live?.text;
  const active = isActive(status);
  return (
    <article className="absolute inset-0 overflow-y-auto px-[18px] pb-6">
      <h1 className="border-b border-line-soft pt-1.5 pb-4 text-title leading-[1.9] break-words whitespace-pre-wrap select-text">
        {prompt.text}
      </h1>
      <div className="grid max-w-[720px] gap-4 pt-4">
        <div className="flex min-h-8 items-center gap-3">
          <span className="text-ink-3">P{prompt.number}</span>
          <Status status={status} failure={failure} />
          {active && status !== "awaiting_approval" && live?.activity && (
            <span className="min-w-0 truncate font-mono text-small text-ink-3">
              {live.activity}
            </span>
          )}
          <span className="flex-1" />
          {active && source === "app" && (
            <Pill onClick={() => void controller.cancel()}>Cancel</Pill>
          )}
          {["failed", "interrupted", "rejected"].includes(status) && (
            <Pill onClick={() => controller.editAgain(prompt)}>Edit and send again</Pill>
          )}
        </div>
        {status === "awaiting_approval" && (
          <p className="text-ink-2">
            Claude proposed {proposed} {proposed === 1 ? "step" : "steps"}. This version of Trama
            cannot show or approve the plan yet.
          </p>
        )}
        {failure && <p className="break-words text-alert select-text">{failure.message}</p>}
        {answer && (
          <p className="leading-relaxed break-words whitespace-pre-wrap text-ink-2 select-text">
            {answer}
          </p>
        )}
      </div>
    </article>
  );
}
