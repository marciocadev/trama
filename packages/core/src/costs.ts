/**
 * Splits what a prompt used between its plan, its steps and the rest. Claude Code only says one cost
 * for each model, so that cost is divided by the relative prices of the tokens. The parts always add
 * up to it.
 */
import { modelName } from "./model.ts";
import type { ModelShare, ModelUsage, UsagePart } from "./protocol.ts";

export type Part = Pick<UsagePart, "kind" | "stepId">;

/** One answer of the API, in the part of the prompt that it belongs to. */
export type Response = Part & {
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** The part of `cacheWrite` that is kept for an hour, which has another price. */
  cacheWriteHour: number;
  output: number;
  /** False when Claude Code only said how the output began. */
  isFinal: boolean;
  bySubagent: boolean;
};

const COUNTS = ["input", "cacheRead", "cacheWrite", "output"] as const;
const NOTHING = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const PLAN: Part = { kind: "plan", stepId: null };
const REST: Part = { kind: "rest", stepId: null };

/**
 * What a token costs next to one of input. Only the reading of the cache depends on the model:
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
const OUTPUT = 5;
const CACHE_WRITE = 1.25;
const CACHE_WRITE_HOUR = 2;
const CACHE_READ = new Map<string, number>(
  [
    { times: 0.025, names: ["Fable 5.2", "Mythos 5.2", "Fable 5.1", "Mythos 5.1"] },
    { times: 0.05, names: ["Opus 5.6", "Opus 5.5", "Sonnet 5.6", "Sonnet 5.5"] },
    { times: 0.1, names: ["Fable 5", "Mythos 5", "Haiku 5.5", "Haiku 4.5"] },
    { times: 0.1, names: ["Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Opus 4.5"] },
    {
      times: 0.1,
      names: ["Opus 4.1", "Opus 4", "Sonnet 5", "Sonnet 4.6", "Sonnet 4.5", "Sonnet 4"],
    },
  ].flatMap(({ times, names }) => names.map((name) => [name, times] as const)),
);
/** Every token of a long prompt costs more in this model. */
const LONG = { name: "Haiku 5.5", above: 100_000, times: 5 };

type Costs = NonNullable<ModelShare["costs"]>;

/** Null for a model whose prices are not known here. */
function weigh(name: string, response: Response): Costs | null {
  const read = CACHE_READ.get(name);
  if (read === undefined) return null;
  const { input, cacheRead, cacheWrite, cacheWriteHour, output } = response;
  const isLong = name === LONG.name && input + cacheRead + cacheWrite > LONG.above;
  const times = isLong ? LONG.times : 1;
  return {
    input: times * input,
    cacheRead: times * read * cacheRead,
    cacheWrite:
      times * (CACHE_WRITE * (cacheWrite - cacheWriteHour) + CACHE_WRITE_HOUR * cacheWriteHour),
    output: times * OUTPUT * output,
  };
}

const sum = (counts: Costs): number => COUNTS.reduce((total, key) => total + counts[key], 0);

/** The plan comes first, then the steps in the order they started. Empty when no answer is known. */
export function splitUsage(
  models: readonly ModelUsage[],
  responses: readonly Response[],
): UsagePart[] {
  const shares = models.flatMap((total) => shareOut(total, responses));
  if (!shares.some(({ isKnown }) => isKnown)) return [];
  const parts = new Map<string, UsagePart>();
  const steps = responses.filter(({ kind }) => kind === "step");
  for (const { kind, stepId } of [PLAN, ...steps, REST]) {
    parts.set(`${kind} ${stepId}`, { kind, stepId, models: [], subagents: null });
  }
  const unpriced = new Set<UsagePart>();
  for (const { part, share, bySubagent } of shares) {
    const into = parts.get(`${part.kind} ${part.stepId}`);
    if (!into) continue;
    const model = into.models.find(({ name }) => name === share.name);
    if (model) addTo(model, share);
    else into.models.push({ ...share, costs: share.costs && { ...share.costs } });
    if (!bySubagent) continue;
    if (share.cost === null) unpriced.add(into);
    else into.subagents = (into.subagents ?? 0) + share.cost;
  }
  for (const part of unpriced) part.subagents = null;
  return [...parts.values()].filter((part) => part.models.length > 0);
}

function addTo(model: ModelShare, share: ModelShare): void {
  for (const key of COUNTS) model[key] += share[key];
  if (model.cost === null || share.cost === null || !model.costs || !share.costs) {
    model.cost = null;
    model.costs = null;
    return;
  }
  model.cost += share.cost;
  for (const key of COUNTS) model.costs[key] += share.costs[key];
}

type Share = { part: Part; share: ModelShare; bySubagent: boolean; isKnown: boolean };

/** What each answer used of one model, and what is in none of them. */
function shareOut(total: ModelUsage, responses: readonly Response[]): Share[] {
  const { name } = total;
  const own = responses
    .filter(({ model }) => modelName(model) === name)
    .map((response) => ({ ...response }));
  const missing = (key: (typeof COUNTS)[number]) =>
    Math.max(0, total[key] - own.reduce((all, response) => all + response[key], 0));

  // Claude Code only says the whole output of a subagent in the total.
  const begun = own.filter(({ isFinal }) => !isFinal);
  const output = missing("output");
  for (const [index, response] of begun.entries()) {
    response.output += Math.floor((output + index) / begun.length);
  }
  const rest: Response = {
    ...REST,
    model: name,
    ...NOTHING,
    cacheWriteHour: 0,
    isFinal: true,
    bySubagent: false,
  };
  for (const key of COUNTS) rest[key] = missing(key);

  const all = COUNTS.some((key) => rest[key] > 0) ? [...own, rest] : own;
  const weighed = all.map((response) => weigh(name, response));
  const whole = weighed.reduce((all, weights) => all + (weights ? sum(weights) : 0), 0);
  return all.map((response, index) => {
    const weights = weighed[index];
    const { kind, stepId, input, cacheRead, cacheWrite, bySubagent } = response;
    const counts = { name, input, cacheRead, cacheWrite, output: response.output };
    const part = { kind, stepId };
    const isKnown = response !== rest;
    if (total.cost === null || !weights || whole === 0) {
      return { part, share: { ...counts, cost: null, costs: null }, bySubagent, isKnown };
    }
    const costs = { ...NOTHING };
    for (const key of COUNTS) costs[key] = (weights[key] / whole) * total.cost;
    return { part, share: { ...counts, cost: sum(costs), costs }, bySubagent, isKnown };
  });
}
