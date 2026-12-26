import type { CheckRun, PromptGraph } from "@trama/core/protocol";
import {
  CircleCheck,
  CirclePause,
  CircleX,
  LoaderCircle,
  SearchX,
  TimerOff,
  TriangleAlert,
} from "lucide-react";
import { useId } from "react";
import { isActive, useChecks, useController, useProject } from "../../app/controller.ts";
import { Pill } from "../../ui/Button.tsx";
import { type Look, StateLabel } from "../../ui/Status.tsx";
import { timeAgo } from "../../ui/time.ts";
import { revealHidden } from "../detail/diff.ts";
import { duration } from "../usage/words.ts";

const LOOKS: Record<CheckRun["status"], Look> = {
  running: { label: "Checking", Icon: LoaderCircle, tone: "text-running", alive: true },
  passed: { label: "Checks passed", Icon: CircleCheck, tone: "text-done" },
  failed: { label: "Checks failed", Icon: CircleX, tone: "text-alert" },
  not_found: { label: "Checks did not run", Icon: SearchX, tone: "text-alert" },
  timed_out: { label: "Checks took too long", Icon: TimerOff, tone: "text-alert" },
  stopped: { label: "Checks stopped", Icon: CirclePause, tone: "text-ink-3" },
};

/** What the command of the user says about the project after this prompt. */
export function PromptChecks({ prompt }: { prompt: PromptGraph }) {
  const controller = useController();
  const { command } = useChecks();
  const title = useId();
  // One at a time, and not while Claude changes the files.
  const isBusy = useProject(
    ({ prompts, graphs }) =>
      prompts.some(({ source, status }) => source === "app" && isActive(status)) ||
      Object.values(graphs).some(({ checks }) => checks?.status === "running"),
  );
  const { checks } = prompt;
  const isRunning = checks?.status === "running";
  const canCheck = !isActive(prompt.status) && !prompt.imported && prompt.changes.length > 0;
  if (!checks && !canCheck) return null;
  // The conversation of a terminal may still be open there.
  const canAsk =
    (checks?.status === "failed" || checks?.status === "timed_out") &&
    prompt.source === "app" &&
    prompt.resumable;
  return (
    <section aria-labelledby={title} className="flex flex-col gap-2">
      <h3 id={title} className="-mb-0.5 text-label font-semibold text-ink-3">
        Checks
      </h3>
      {checks && <Result checks={checks} number={prompt.number} />}
      {!checks && (
        <p className="text-ink-2">
          {command
            ? "The project was not checked after this prompt."
            : "No command checks this project, so only Claude says that this works."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {isRunning && <Pill onClick={() => void controller.stopChecks()}>Stop</Pill>}
        {canAsk && <Pill onClick={() => controller.askToFix(prompt)}>Ask Claude to fix it</Pill>}
        {!isRunning && command && (
          <Pill
            disabled={isBusy}
            title={isBusy ? "Something else is working on the files" : command}
            onClick={() => void controller.runChecks(prompt.id)}
          >
            {checks ? "Run again" : "Run the checks"}
          </Pill>
        )}
        {!isRunning && (
          <Pill onClick={() => controller.showChecks(true)}>
            {command ? "Change…" : "Choose a command…"}
          </Pill>
        )}
      </div>
    </section>
  );
}

function Result({ checks, number }: { checks: CheckRun; number: number }) {
  const { status, command, startedAt, endedAt, exitCode, output, isCut, filesChanged } = checks;
  return (
    <>
      <p role="status" className="flex flex-wrap items-center gap-x-2">
        <StateLabel look={LOOKS[status]} />
        {endedAt !== null && (
          <span className="text-small text-ink-3">
            {duration(endedAt - startedAt)}, {timeAgo(endedAt)}
          </span>
        )}
      </p>
      <p className="font-mono text-small break-all text-ink-2 select-text">
        {revealHidden(command)}
      </p>
      {status === "not_found" && (
        <p className="text-ink-2">
          A program of this command was not found, so nothing is known about the project.
        </p>
      )}
      {status === "failed" && exitCode !== null && (
        <p className="text-small text-ink-3">Exit code {exitCode}</p>
      )}
      {filesChanged && (
        <p className="flex gap-1.5 text-ink-2">
          <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-inferred" />
          Files changed before the checks ended, so this may not be about what P{number} left.
        </p>
      )}
      {output && (
        // What passed is only interesting to whoever asks.
        <details open={status !== "passed"}>
          <summary className="w-fit cursor-default rounded-control text-small text-ink-3 hover:text-ink">
            {isCut ? "The end of the output" : "Output"}
          </summary>
          <pre
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard has to scroll it
            tabIndex={0}
            className="mt-1.5 max-h-64 overflow-auto rounded-control border border-line-soft bg-page-b p-2 font-mono text-small whitespace-pre-wrap wrap-anywhere text-ink-2 select-text"
          >
            {revealHidden(output)}
          </pre>
        </details>
      )}
    </>
  );
}
