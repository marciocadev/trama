import { Effort, type Model, modelName, type PromptSummary } from "@trama/core/protocol";
import { describe, expect, test } from "vitest";
import {
  choiceLabel,
  describeSetup,
  hasAuto,
  lastDefaults,
  levelOn,
  modelsToChoose,
} from "../src/features/prompt/models.ts";

const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-4-5-20251001";
const NOTHING = { model: null, effort: null, auto: false, direct: false };

test("a model has the name that people use", () => {
  expect(modelName("claude-opus-4-6[1m]")).toBe("Opus 4.6");
  expect(modelName("claude-sonnet-5")).toBe("Sonnet 5");
  expect(modelName(HAIKU)).toBe("Haiku 4.5");
  expect(modelName("claude-opus-4-20250514")).toBe("Opus 4");
  expect(modelName("us.anthropic.claude-opus-5-5-v1:0")).toBe("Opus 5.5");
  expect(modelName("my-gateway/model")).toBe("my-gateway/model");
});

/** In the order of Claude Code, which goes by date. */
const OFFERED: Model[] = [
  ["opus", "Opus 5.6"],
  ["haiku", "Haiku 5.5"],
  ["claude-opus-5-5", "Opus 5.5"],
  [HAIKU, "Haiku 4.5"],
  ["claude-other-1", "Other 1"],
  ["claude-opus-4-6", "Opus 4.6"],
].map(([value = "", name = ""]) => ({
  value,
  name,
  efforts: Effort.options.filter(
    (level) => value !== HAIKU && !(value === "claude-opus-4-6" && level === "xhigh"),
  ),
  auto: value !== HAIKU,
  earlier: value.startsWith("claude-"),
}));

describe("the models to choose from", () => {
  const names = (models: readonly Model[]) => models.map(({ name }) => name);

  test("are the newest, and then the earlier versions of each", () => {
    const earlier = ["Opus 5.5", "Opus 4.6", "Haiku 4.5", "Other 1"];
    expect(names(modelsToChoose(OFFERED, null))).toEqual(["Opus 5.6", "Haiku 5.5", ...earlier]);
    expect(names(modelsToChoose(OFFERED, HAIKU))).toHaveLength(6);
  });

  test("keep the chosen one when it is not offered any more", () => {
    expect(names(modelsToChoose(OFFERED, "claude-opus-4-1")).at(-1)).toBe("Opus 4.1");
    expect(names(modelsToChoose(OFFERED, "fable")).at(-1)).toBe("Fable");
  });

  test("have no version when Claude Code does not say it", () => {
    expect(names(modelsToChoose([], "opus"))).toEqual(["Fable", "Opus", "Sonnet", "Haiku"]);
  });
});

test("a level that a model does not have becomes the one below", () => {
  expect(levelOn(OFFERED, "claude-opus-4-6", "xhigh")).toBe("high");
  expect(levelOn(OFFERED, "claude-opus-4-6", "max")).toBe("max");
  expect(levelOn(OFFERED, HAIKU, "max")).toBeNull();
  // Nothing is known about these.
  expect(levelOn(OFFERED, null, "xhigh")).toBe("xhigh");
  expect(levelOn([], "opus", "xhigh")).toBe("xhigh");
  expect(levelOn(OFFERED, "opus", null)).toBeNull();
});

test("the button says both choices, and never guesses a default", () => {
  const label = (model: string | null, effort: Effort | null) =>
    choiceLabel(modelsToChoose(OFFERED, model), { model, effort, auto: false, direct: false });
  expect(label(null, null)).toBe("Default model and effort");
  expect(label("opus", null)).toBe("Opus 5.6 · Default effort");
  expect(label(null, "xhigh")).toBe("Default model · Extra high");
  expect(label("claude-opus-5-5", "high")).toBe("Opus 5.5 · High");
  expect(label("claude-opus-4-6", "xhigh")).toBe("Opus 4.6 · High");
  expect(label(HAIKU, "high")).toBe("Haiku 4.5");
  const opus = { model: "opus", effort: "high", auto: true, direct: false } as const;
  expect(choiceLabel(modelsToChoose([], "opus"), opus)).toBe("Opus · High · Auto");
});

test("auto mode is said only where the model has it", () => {
  const label = (model: string | null) =>
    choiceLabel(modelsToChoose(OFFERED, model), { model, effort: null, auto: true, direct: false });
  expect(label(null)).toBe("Default model and effort · Auto");
  expect(label("opus")).toBe("Opus 5.6 · Default effort · Auto");
  expect(label(HAIKU)).toBe("Haiku 4.5");
  expect(hasAuto(OFFERED, HAIKU)).toBe(false);
  // Nothing is known about the default model.
  expect(hasAuto(OFFERED, null)).toBe(true);
});

describe("what a prompt ran with", () => {
  const high = { model: OPUS, effort: "high" };

  test("is nothing until Claude says it", () => {
    expect(
      describeSetup({
        chosen: { model: "opus", effort: "max", auto: false, direct: false },
        ran: [],
      }),
    ).toBeNull();
  });

  test("is the model and the level", () => {
    expect(describeSetup({ chosen: null, ran: [high] })).toBe("Opus 5.5 · High");
    expect(describeSetup({ chosen: NOTHING, ran: [high] })).toBe("Opus 5.5 · High");
    expect(
      describeSetup({
        chosen: { model: "opus", effort: "high", auto: false, direct: false },
        ran: [high],
      }),
    ).toBe("Opus 5.5 · High");
  });

  test("comes with the choice when it was another", () => {
    expect(
      describeSetup({
        chosen: { model: "opus", effort: "max", auto: false, direct: false },
        ran: [high],
      }),
    ).toBe("Opus 5.5 · High, you chose Max");
    expect(
      describeSetup({
        chosen: { model: "fable", effort: "max", auto: false, direct: false },
        ran: [high],
      }),
    ).toBe("Opus 5.5 · High, you chose Fable · Max");
  });

  test("tells the versions of a model apart", () => {
    const ranOn = (model: string, chosen: string) =>
      describeSetup({
        chosen: { model: chosen, effort: null, auto: false, direct: false },
        ran: [{ model, effort: "high" }],
      });
    expect(ranOn(OPUS, OPUS)).toBe("Opus 5.5 · High");
    expect(ranOn(OPUS, "claude-opus-5")).toBe("Opus 5.5 · High, you chose Opus 5");
    expect(ranOn("claude-opus-5-6", OPUS)).toBe("Opus 5.6 · High, you chose Opus 5.5");
    expect(ranOn("claude-opus-4-6[1m]", "opus[1m]")).toBe("Opus 4.6 · High");
    expect(ranOn("claude-haiku-4-5", HAIKU)).toBe("Haiku 4.5 · High");
  });

  test("is the model alone when it has no levels", () => {
    const ran = [{ model: HAIKU, effort: null }];
    expect(describeSetup({ chosen: NOTHING, ran })).toBe("Haiku 4.5");
    expect(
      describeSetup({ chosen: { model: null, effort: "low", auto: false, direct: false }, ran }),
    ).toBe("Haiku 4.5, you chose Low");
  });

  test("is the level alone with an earlier Claude Code, also one that Trama does not know", () => {
    const chosen = { model: "opus", effort: null, auto: false, direct: false };
    expect(describeSetup({ chosen, ran: [{ model: null, effort: "huge" }] })).toBe("huge");
  });

  test("says what changed on the way", () => {
    const later = [
      { ...high, effort: "xhigh" },
      { model: HAIKU, effort: null },
    ];
    expect(describeSetup({ chosen: null, ran: [high, ...later] })).toBe(
      "Opus 5.5 · High, then Extra high, then Haiku 4.5",
    );
  });
});

test("the defaults are those of the last prompt that used them with the same model", () => {
  const sent = (
    chosen: PromptSummary["chosen"],
    model: string | null,
    effort: string | null,
  ): PromptSummary => ({
    id: "",
    number: 1,
    text: "",
    images: 0,
    status: "answered",
    source: "app",
    createdAt: 0,
    chosen,
    ran: model || effort ? [{ model, effort }] : [],
    auto: null,
  });
  const prompts = [
    // Still without an answer, and one of the terminal, where the level may have been chosen.
    sent(NOTHING, null, null),
    sent(null, HAIKU, "max"),
    sent({ ...NOTHING, model: "haiku" }, HAIKU, "low"),
    sent({ ...NOTHING, effort: "xhigh" }, OPUS, "xhigh"),
    sent(NOTHING, "claude-opus-5", "high"),
  ];
  expect(lastDefaults(prompts, null)).toEqual({ model: OPUS, effort: "high" });
  expect(lastDefaults(prompts, "haiku")).toEqual({ model: OPUS, effort: "low" });
  expect(lastDefaults(prompts, "fable")).toEqual({ model: OPUS, effort: null });
  expect(lastDefaults([], null)).toEqual({ model: null, effort: null });
});
