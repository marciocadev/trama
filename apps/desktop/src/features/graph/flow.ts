import type { ExternalStep, PromptGraph, StepView } from "@trama/core/protocol";
import type { Edge, Node } from "@xyflow/react";
import { OUTSIDE_NODE, PROMPT_NODE } from "../../app/view.ts";
import { newestFirst } from "../../lib/order.ts";
import { countLines, groupByFile, type LineCount } from "../detail/files.ts";
import { leftOut, stepsToReview } from "../plan/review.ts";
import { nodePrice } from "../usage/words.ts";
import type { Shape } from "./layout.ts";
import { type StepState, stateOf } from "./stepState.ts";

export type PromptData = {
  promptId: string;
  number: number;
  text: string;
  status: PromptGraph["status"];
  failure: PromptGraph["failure"];
  /** Whether Claude waits for a permission. */
  asks: boolean;
  steps: number;
  done: number;
  lines: LineCount | null;
  /** What it is estimated to have cost. Null when that is not known. */
  cost: string | null;
};
export type StepData = {
  promptId: string;
  ordinal: number;
  title: string;
  kind: StepView["kind"];
  state: StepState;
  /** Null when there is nothing to choose. */
  included: boolean | null;
  criteria: number;
  met: number;
  files: number;
  undoneFiles: number;
  lines: LineCount | null;
  outOfScope: boolean;
  cost: string | null;
};
export type ExternalData = {
  promptId: string;
  promptNumber: number;
  ordinal: number;
  title: string;
  status: ExternalStep["status"];
  undone: boolean;
};
export type OutsideData = { files: number; undone: boolean; lines: LineCount | null };

export type FlowNode =
  | Node<PromptData, "prompt">
  | Node<StepData, "step">
  | Node<ExternalData, "external">
  | Node<OutsideData, "outside">;
type Unplaced<N> = N extends FlowNode
  ? Pick<N, "id" | "type" | "data"> & { ariaLabel: string }
  : never;
/** The canvas decides the position and how the node takes the focus. */
export type FlowItem = Unplaced<FlowNode>;
export type Flow = { items: FlowItem[]; edges: Edge[]; shape: Shape };

/** `next` with the objects of `before` wherever they say the same, so that they are not drawn again. */
export function reuse(before: Flow, next: Flow): Flow {
  const known = new Map(before.items.map((item) => [item.id, item]));
  const same = <T>(old: T | undefined, now: T): T =>
    old !== undefined && JSON.stringify(old) === JSON.stringify(now) ? old : now;
  return {
    items: next.items.map((item) => same(known.get(item.id), item)),
    edges: same(before.edges, next.edges),
    shape: same(before.shape, next.shape),
  };
}

const DASHED = "[&_path]:[stroke-dasharray:5_5]";
const ALERT = "[&_path]:stroke-alert [&_path]:[stroke-dasharray:5_5]";

function toFlow(
  items: FlowItem[],
  links: { from: string; to: string; className?: string }[],
): Flow {
  return {
    items,
    edges: links.map(({ from, to, className }) => ({
      id: `${from}-${to}`,
      source: from,
      target: to,
      ...(className ? { className } : {}),
    })),
    shape: { ids: items.map(({ id }) => id), links: links.map(({ from, to }) => [from, to]) },
  };
}

export function promptFlow(
  prompt: PromptGraph,
  externals: Readonly<Record<string, ExternalStep>>,
  skipped: readonly string[],
): Flow {
  const { steps, changes } = prompt;
  const inReview = stepsToReview(prompt);
  const reviewed = new Set(inReview.map(({ id }) => id));
  const out = leftOut(inReview, skipped);
  const own = new Set(steps.map(({ id }) => id));
  const outside = changes.filter(({ stepId }) => stepId === null);
  const earlier = [...new Set(steps.flatMap(({ dependsOn }) => dependsOn))].flatMap(
    (id) => (own.has(id) ? undefined : externals[id]) ?? [],
  );

  const items: FlowItem[] = [
    promptItem(PROMPT_NODE, prompt),
    ...earlier.map(
      ({ id, ...data }): FlowItem => ({
        id,
        type: "external",
        ariaLabel: `P${data.promptNumber}, S${data.ordinal}: ${data.title}`,
        data,
      }),
    ),
    ...steps.map((step): FlowItem => {
      const files = groupByFile(changes.filter(({ stepId }) => stepId === step.id));
      const mine = changes.filter(({ stepId, undone }) => stepId === step.id && !undone);
      return {
        id: step.id,
        type: "step",
        ariaLabel: `S${step.ordinal}: ${step.title}`,
        data: {
          promptId: prompt.id,
          ordinal: step.ordinal,
          title: step.title,
          kind: step.kind,
          state: stateOf(step, prompt),
          included: reviewed.has(step.id) ? !out.has(step.id) : null,
          criteria: step.criteria.length,
          met: step.criteria.filter(({ met }) => met).length,
          files: files.length,
          undoneFiles: files.filter(({ undone }) => undone).length,
          lines: countLines(mine),
          outOfScope: mine.some(({ outOfScope }) => outOfScope),
          cost: nodePrice(
            prompt.usage?.parts.find(({ stepId }) => stepId === step.id)?.models ?? [],
          ),
        },
      };
    }),
  ];
  const links: Parameters<typeof toFlow>[1] = steps.flatMap(({ id, kind, dependsOn }) => {
    const sources = dependsOn.filter((other) => own.has(other) || externals[other]);
    if (sources.some((other) => own.has(other)) && kind !== "inferred") {
      return sources.map((from) => ({ from, to: id }));
    }
    // An inferred step always says that it came from the prompt without being asked for there.
    const fromPrompt = {
      from: PROMPT_NODE,
      to: id,
      ...(kind === "inferred" ? { className: DASHED } : {}),
    };
    return [fromPrompt, ...sources.map((from) => ({ from, to: id }))];
  });
  if (outside.length > 0) {
    const files = groupByFile(outside);
    const left = files.filter(({ undone }) => !undone);
    items.push({
      id: OUTSIDE_NODE,
      type: "outside",
      ariaLabel: "Outside the plan",
      data: {
        files: left.length || files.length,
        undone: left.length === 0,
        lines: countLines(outside.filter(({ undone }) => !undone)),
      },
    });
    links.push({
      from: PROMPT_NODE,
      to: OUTSIDE_NODE,
      className: left.length > 0 ? ALERT : DASHED,
    });
  }
  return toFlow(items, links);
}

/**
 * Every prompt, newest first. A solid line means that steps of one depend on steps of the other,
 * and a dashed one that it continues the same conversation.
 */
export function projectFlow(prompts: readonly PromptGraph[]): Flow {
  const ordered = newestFirst(prompts);
  const owner = new Map(ordered.flatMap(({ id, steps }) => steps.map((step) => [step.id, id])));
  const links = ordered.flatMap((prompt) => {
    const sources = new Set(
      prompt.steps
        .flatMap(({ dependsOn }) => dependsOn)
        .flatMap((id) => owner.get(id) ?? [])
        .filter((id) => id !== prompt.id),
    );
    const before = ordered.find(
      ({ sessionId, id }) => sessionId === prompt.sessionId && id < prompt.id,
    );
    return [
      ...[...sources].map((from) => ({ from, to: prompt.id })),
      ...(before && !sources.has(before.id)
        ? [{ from: before.id, to: prompt.id, className: DASHED }]
        : []),
    ];
  });
  return toFlow(
    ordered.map((prompt) => promptItem(prompt.id, prompt)),
    links,
  );
}

function promptItem(node: string, prompt: PromptGraph): FlowItem {
  return {
    id: node,
    type: "prompt",
    ariaLabel: `Prompt P${prompt.number}`,
    data: promptData(prompt),
  };
}

function promptData(prompt: PromptGraph): PromptData {
  const { id, number, text, status, failure, permissions, steps, changes } = prompt;
  const accepted = steps.filter((step) => !["proposed", "skipped"].includes(step.status));
  return {
    promptId: id,
    number,
    text,
    status,
    failure,
    asks: permissions.length > 0,
    steps: status === "awaiting_approval" ? steps.length : accepted.length,
    done: accepted.filter((step) => step.status === "done").length,
    lines: countLines(changes.filter(({ undone }) => !undone)),
    cost: nodePrice(prompt.usage?.models ?? []),
  };
}
