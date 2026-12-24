import {
  type Effort,
  type Model,
  modelName,
  type PromptSummary,
  type Setup,
} from "@trama/core/protocol";

/** What `claude --effort` accepts. Without one, Claude Code follows its own rules. */
export const EFFORTS: readonly { value: Effort | null; label: string; hint?: string }[] = [
  { value: null, label: "Default effort" },
  { value: "low", label: "Low", hint: "uses the least" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max", hint: "uses the most of your plan" },
];

const LEVELS = EFFORTS.flatMap(({ value }) => value ?? []);

/** What `claude --model` always accepts, for when Claude Code does not say which models it has. */
const ALIASES: readonly Model[] = [
  { value: "fable", name: "Fable" },
  { value: "opus", name: "Opus" },
  { value: "sonnet", name: "Sonnet" },
  { value: "haiku", name: "Haiku" },
].map((alias) => ({ ...alias, efforts: LEVELS, earlier: false }));

/**
 * The models to choose from: the newest ones, and then the earlier versions of each. The chosen one
 * is always there, also when Claude Code does not offer it any more.
 */
export function modelsToChoose(offered: readonly Model[], chosen: string | null): Model[] {
  const list = offered.length > 0 ? offered : ALIASES;
  const newest = list.filter(({ earlier }) => !earlier);
  const families = [...new Set(newest.map(familyOf))];
  const earlier = list.filter((model) => model.earlier);
  const missing = chosen !== null && !list.some(({ value }) => value === chosen);
  return [
    ...newest,
    // Claude Code has them by date. The versions of one family are easier to find together.
    ...families.flatMap((family) => earlier.filter((model) => familyOf(model) === family)),
    ...earlier.filter((model) => !families.includes(familyOf(model))),
    ...(missing ? [named(chosen)] : []),
  ];
}

/**
 * The level that a model runs at. One that it does not have becomes the highest one below, as Claude
 * Code does. Nothing is known about the default model.
 */
export function levelOn(
  models: readonly Model[],
  model: string | null,
  effort: Effort | null,
): Effort | null {
  const efforts = models.find(({ value }) => value === model)?.efforts;
  if (!efforts || effort === null) return effort;
  const below = LEVELS.slice(0, LEVELS.indexOf(effort) + 1);
  return below.filter((level) => efforts.includes(level)).at(-1) ?? null;
}

/** What the button of the prompt box says. */
export function choiceLabel(
  models: readonly Model[],
  model: string | null,
  effort: Effort | null,
): string {
  if (model === null && effort === null) return "Default model and effort";
  const chosen = models.find(({ value }) => value === model);
  if (chosen?.efforts.length === 0) return chosen.name;
  return `${chosen?.name ?? "Default model"} · ${effortName(levelOn(models, model, effort))}`;
}

/**
 * What a prompt ran with, and what the user had chosen when that was something else: "Opus 5.5 · High,
 * you chose Max". Null when nothing is known.
 */
export function describeSetup({
  chosen,
  ran,
}: Pick<PromptSummary, "chosen" | "ran">): string | null {
  const [first, ...later] = ran;
  if (!first) return null;
  const parts = [describe(first)];
  if (chosen) {
    const { model, effort } = chosen;
    const missed = [
      model !== null && first.model !== null && !isModel(first.model, model)
        ? named(model).name
        : null,
      effort !== null && effort !== first.effort ? effortName(effort) : null,
    ].filter((name) => name !== null);
    if (missed.length > 0) parts.push(`you chose ${missed.join(" · ")}`);
  }
  let before = first;
  for (const setup of later) {
    const sameModel = setup.model === before.model;
    parts.push(`then ${sameModel ? describe({ ...setup, model: null }) : describe(setup)}`);
    before = setup;
  }
  return parts.join(", ");
}

/**
 * What the defaults of Claude Code were for the last prompt that used them. The level depends on
 * the model, so only a prompt with the same choice of model tells it.
 */
export function lastDefaults(prompts: readonly PromptSummary[], model: string | null): Setup {
  const sent = prompts.flatMap(({ chosen, ran: [first] }) =>
    chosen && first ? [{ chosen, first }] : [],
  );
  return {
    model: sent.find(({ chosen }) => chosen.model === null)?.first.model ?? null,
    effort:
      sent.find(({ chosen }) => chosen.effort === null && chosen.model === model)?.first.effort ??
      null,
  };
}

export const effortName = (level: string | null): string =>
  EFFORTS.find(({ value }) => value === level)?.label ?? String(level);

/** A model without levels is shown alone. */
function describe({ model, effort }: Setup): string {
  const names = [model && modelName(model), effort && effortName(effort)].filter(Boolean);
  return names.join(" · ") || "no effort level";
}

/** Whether what ran is what was chosen. An alias stands for any version of its family. */
function isModel(ran: string, chosen: string): boolean {
  const name = modelName(chosen);
  return name === chosen ? ran.includes(chosen.replace(/\[.*$/, "")) : name === modelName(ran);
}

/** A model that is known only by what `--model` received. */
function named(value: string): Model {
  const alias = ALIASES.find((model) => model.value === value);
  return alias ?? { value, name: modelName(value), efforts: LEVELS, earlier: true };
}

const familyOf = ({ name }: Model): string => name.split(" ")[0] ?? name;
