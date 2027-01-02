import { Handle, type Node, type NodeProps, type NodeTypes, Position } from "@xyflow/react";
import { MessageSquareText, TriangleAlert } from "lucide-react";
import { memo, type ReactNode } from "react";
import { isActive, useApp, useController, useProject } from "../../app/controller.ts";
import { OUTSIDE_NODE, PROMPT_NODE } from "../../app/view.ts";
import { classes } from "../../ui/classes.ts";
import { Lines } from "../../ui/Lines.tsx";
import { StateLabel, Status } from "../../ui/Status.tsx";
import { ESTIMATE } from "../usage/words.ts";
import type { ExternalData, OutsideData, PromptData, StepData } from "./flow.ts";
import { useIsHighlighted } from "./highlight.ts";
import { KINDS } from "./kinds.ts";
import { lookOf } from "./stepState.ts";

/** The same box for every node, so that a change of its content never moves the others. */
function Box({
  label,
  hint,
  title,
  open = false,
  tone,
  children,
}: {
  label: ReactNode;
  hint: ReactNode;
  title: string;
  open?: boolean;
  tone?: string | false | undefined;
  children: ReactNode;
}) {
  return (
    <div
      className={classes(
        "flex h-full flex-col rounded-panel border bg-raised px-3.5 py-2.5",
        open ? "border-focus" : tone || "border-line hover:border-ink-3",
      )}
    >
      <div className="flex items-center justify-between gap-2 text-label text-ink-3">
        <span className="flex items-center gap-1.5">{label}</span>
        <span className="truncate">{hint}</span>
      </div>
      <div className="mt-1 flex-1">
        <p className="line-clamp-2 leading-[1.35] font-semibold break-words">{title}</p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5 text-small text-ink-3">{children}</div>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

function useIsOpen(promptId: string, node: string): boolean {
  return useApp(
    ({ scope, views }) =>
      scope === "prompt" &&
      (views[promptId]?.open === node || (!views[promptId] && node === PROMPT_NODE)),
  );
}

const PromptNode = memo(({ id, data }: NodeProps<Node<PromptData>>) => {
  const { promptId, number, text, status, failure, asks, steps, done, lines, cost } = data;
  const open = useIsOpen(promptId, id);
  const activity = useProject(({ live }) => live[promptId]?.activity ?? null);
  const progress =
    status === "awaiting_approval"
      ? `${steps} ${steps === 1 ? "step" : "steps"} proposed`
      : `${done} of ${steps} ${steps === 1 ? "step" : "steps"}`;
  return (
    <Box label={`P${number}`} hint="Prompt" title={text} open={open}>
      <Status status={status} failure={failure} asks={asks} />
      <span className="flex h-[17px] items-center justify-between gap-2">
        {isActive(status) && status !== "awaiting_approval" && activity ? (
          <span className="truncate font-mono text-label">{activity}</span>
        ) : (
          <span className="truncate">{steps > 0 && progress}</span>
        )}
        <span className="flex shrink-0 items-center gap-2">
          <Cost cost={cost} />
          {lines && <Lines {...lines} />}
        </span>
      </span>
    </Box>
  );
});

function Cost({ cost }: { cost: string | null }) {
  return (
    cost && (
      <span title={ESTIMATE} className="shrink-0 tabular-nums">
        <span className="sr-only">Estimated cost: </span>
        {cost}
      </span>
    )
  );
}

const StepNode = memo(({ id, data }: NodeProps<Node<StepData>>) => {
  const { promptId, ordinal, title, kind, state, included, outOfScope, cost } = data;
  const controller = useController();
  const open = useIsOpen(promptId, id);
  const highlighted = useIsHighlighted(id);
  const noted = useApp(
    ({ views }) => included !== null && Boolean(views[promptId]?.notes[id]?.trim()),
  );
  const running = state === "running";
  const left = included === false || state === "skipped";
  return (
    <>
      {running && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-1 animate-breathe rounded-[20px] border-2 border-running/50"
        />
      )}
      <div className={classes("h-full", left && "opacity-55")}>
        <Box
          label={
            <>
              {included !== null && (
                <input
                  type="checkbox"
                  aria-label={`Include S${ordinal}`}
                  checked={included}
                  tabIndex={-1}
                  onClick={(event) => event.stopPropagation()}
                  onChange={() => controller.toggleStep(promptId, id)}
                  className="nodrag nopan size-3.5 accent-action"
                />
              )}
              S{ordinal}
            </>
          }
          hint={<span className={KINDS[kind].text}>{KINDS[kind].label}</span>}
          title={title}
          open={open}
          tone={running ? "border-running" : highlighted && "border-ink-2"}
        >
          <span className="flex items-center justify-between gap-2">
            <StateLabel look={included === false ? lookOf("skipped") : lookOf(state)} />
            <span className="flex shrink-0 items-center gap-2">
              <Cost cost={cost} />
              {noted && (
                <span className="flex shrink-0 items-center gap-1 text-ink-2">
                  <MessageSquareText size={12} aria-hidden="true" />
                  Your note
                </span>
              )}
              {outOfScope && (
                <span className="flex shrink-0 items-center gap-1 text-alert">
                  <TriangleAlert size={12} aria-hidden="true" />
                  Out of scope
                </span>
              )}
            </span>
          </span>
          <Facts {...data} />
        </Box>
      </div>
    </>
  );
});

function Facts({ state, criteria, met, files, undoneFiles, lines }: StepData) {
  const noun = criteria === 1 ? "criterion" : "criteria";
  const judged = state === "done" || state === "failed";
  const facts = [
    // They were checked on code that is gone.
    criteria > 0 &&
      state !== "undone" &&
      (judged ? `${met} of ${criteria} ${noun}` : `${criteria} ${noun}`),
    files > 0 && `${files} ${files === 1 ? "file" : "files"}`,
    undoneFiles > 0 && undoneFiles < files && `${undoneFiles} undone`,
  ].filter(Boolean);
  return (
    <span className="flex h-[17px] items-center justify-between gap-2">
      <span className="truncate">{facts.join(" · ")}</span>
      {lines && <Lines {...lines} />}
    </span>
  );
}

const ExternalNode = memo(({ data }: NodeProps<Node<ExternalData>>) => {
  const state = data.undone ? "undone" : data.status === "proposed" ? "undecided" : data.status;
  return (
    <Box label={`P${data.promptNumber} · S${data.ordinal}`} hint="Earlier step" title={data.title}>
      <StateLabel look={lookOf(state)} />
      <span className="h-[17px]" />
    </Box>
  );
});

const OutsideNode = memo(({ data }: NodeProps<Node<OutsideData>>) => {
  const promptId = useProject(({ selectedId }) => selectedId ?? "");
  const open = useIsOpen(promptId, OUTSIDE_NODE);
  return (
    <Box
      label={
        <span className={classes("flex items-center gap-1.5", !data.undone && "text-alert")}>
          <TriangleAlert size={12} aria-hidden="true" />
          Outside the plan
        </span>
      }
      hint=""
      title={`${data.files} ${data.files === 1 ? "file" : "files"} changed without a step`}
      open={open}
      tone={!data.undone && "border-alert/60 hover:border-alert"}
    >
      <span className="h-[17px]">{data.undone && <StateLabel look={lookOf("undone")} />}</span>
      <span className="h-[17px]">{data.lines && <Lines {...data.lines} />}</span>
    </Box>
  );
});

/** Outside the components: a new object would mount every node again. */
export const NODE_TYPES = {
  prompt: PromptNode,
  step: StepNode,
  external: ExternalNode,
  outside: OutsideNode,
} satisfies NodeTypes;
