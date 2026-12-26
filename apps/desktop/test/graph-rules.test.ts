import type { PromptGraph, StepView } from "@trama/core/protocol";
import { describe, expect, test } from "vitest";
import { NEW_VIEW } from "../src/app/view.ts";
import { LOGIN_PLAN, largePlan, toSteps } from "../src/demo/plans.ts";
import { parseDiff, revealHidden } from "../src/features/detail/diff.ts";
import {
  NODE,
  nodeInDirection,
  placePrompts,
  placeSteps,
  type Shape,
  viewOf,
} from "../src/features/graph/layout.ts";
import { segmentPrompt } from "../src/features/graph/quotes.ts";
import { stateOf } from "../src/features/graph/stepState.ts";
import { approvalOf, leftOut, notesOf, toggleStep } from "../src/features/plan/review.ts";
import type { Positions } from "../src/lib/settings.ts";

/** Steps named after their dependencies: `{ b: ["a"] }` is a step b that depends on a. */
function steps(graph: Record<string, string[]>, change: Partial<StepView> = {}): StepView[] {
  const [example] = toSteps("plan", "", LOGIN_PLAN, "proposed");
  if (!example) throw new Error("The demonstration has no steps");
  return Object.entries(graph).map(([id, dependsOn], index) => ({
    ...example,
    id,
    ordinal: index + 1,
    dependsOn,
    kind: "asked",
    criteria: [{ id: `${id}-criterion`, text: "Works", met: null, evidence: null }],
    ...change,
  }));
}

/** A prompt whose plan waits for the user. */
const inReview = (list: StepView[]): PromptGraph => ({
  id: "prompt",
  number: 1,
  text: "",
  status: "awaiting_approval",
  source: "app",
  createdAt: 0,
  images: 0,
  chosen: null,
  ran: [],
  auto: null,
  sessionId: "",
  resumable: true,
  imported: false,
  answer: null,
  failure: null,
  finishedAt: null,
  usage: null,
  checks: null,
  attempt: null,
  plans: [
    {
      id: "plan",
      revision: 1,
      summary: "",
      status: "pending",
      asked: null,
      revised: null,
    },
  ],
  steps: list,
  changes: [],
  permissions: [],
});

describe("choosing steps", () => {
  const chain = steps({ a: [], b: ["a"], c: ["b"], d: [] });

  test("a step leaves with everything that depends on it", () => {
    expect([...leftOut(chain, ["b"])]).toEqual(["b", "c"]);
    expect([...leftOut(chain, ["a"])]).toEqual(["a", "b", "c"]);
  });

  test("a step comes back with everything it depends on, and nothing else", () => {
    const skipped = toggleStep(chain, [], "a");
    expect([...leftOut(chain, toggleStep(chain, skipped, "b"))]).toEqual([]);
    const both = toggleStep(chain, toggleStep(chain, [], "c"), "a");
    expect([...leftOut(chain, toggleStep(chain, both, "b"))]).toEqual(["c"]);
  });

  test("the approval has what stayed, and says what left on its own", () => {
    const view = { ...NEW_VIEW, skipped: ["b"], dropped: ["a-criterion", "b-criterion"] };
    expect(approvalOf(inReview(chain), view)).toMatchObject({
      stepIds: ["a", "d"],
      // The criterion of a step that left is not sent: the engine would refuse it.
      droppedCriteria: ["a-criterion"],
      dragged: [{ id: "c" }],
      possible: true,
    });
  });

  test("a plan with only constraints cannot be approved", () => {
    const list = [...steps({ a: [] }), ...steps({ b: [] }, { kind: "constraint" })];
    expect(approvalOf(inReview(list), { ...NEW_VIEW, skipped: ["a"] }).possible).toBe(false);
  });
});

describe("notes and revised plans", () => {
  const list = steps({ a: [], b: [], c: [], d: [] });
  const revised = {
    asked: { feedback: "", notes: [] },
    steps: [
      { id: "a", change: "new" as const, parts: [] },
      { id: "b", change: "changed" as const, parts: ["title" as const] },
      { id: "c", change: "same" as const, parts: [] },
      { id: "d", change: null, parts: [] },
    ],
    gone: [],
  };
  const [plan] = inReview(list).plans;
  if (!plan) throw new Error("There is no plan");
  const statesOf = (prompt: PromptGraph) => list.map((step) => stateOf(step, prompt));

  test("only text counts as a note, and only on a step under review", () => {
    const notes = { c: " Third ", a: "First", b: " \n", other: "Of another plan" };
    const found = notesOf(inReview(list), { ...NEW_VIEW, notes });
    expect(found.map(({ step, text }) => [step.id, text])).toEqual([
      ["a", "First"],
      ["c", "Third"],
    ]);
    const over = { ...inReview(list), status: "running" as const };
    expect(notesOf(over, { ...NEW_VIEW, notes })).toEqual([]);
  });

  test("a step says how it is next to the plan before, only while the plan waits", () => {
    const prompt = { ...inReview(list), plans: [{ ...plan, revised }] };
    expect(statesOf(prompt)).toEqual(["added", "changed", "kept", "proposed"]);
    expect(statesOf(inReview(list))).toEqual(list.map(() => "proposed"));
    expect(statesOf({ ...prompt, status: "interrupted" })).toEqual(list.map(() => "undecided"));
  });
});

describe("quotes", () => {
  const text = "Reset the password by email. Once.";
  const quote = (words: string) => {
    const start = text.indexOf(words);
    return { quote: { start, end: start + words.length } };
  };
  const cut = (list: StepView[]) =>
    segmentPrompt(text, list).map((segment) => [
      segment.text,
      segment.quotes.map(({ step, lane }) => `${step.id}${lane}`).join(" "),
    ]);

  test("every letter is kept, and quotes that overlap get different lines", () => {
    const list = [
      ...steps({ a: [] }, quote("Reset the password by email.")),
      ...steps({ b: [] }, quote("password by email. Once")),
      ...steps({ c: [] }, quote("Once")),
    ];
    expect(cut(list)).toEqual([
      ["Reset the ", "a0"],
      ["password by email.", "a0 b1"],
      [" ", "b1"],
      ["Once", "b1 c0"],
      [".", ""],
    ]);
  });

  test("a quote out of the text is ignored, and without quotes the text is whole", () => {
    expect(cut(steps({ a: [] }, { quote: { start: 5, end: 500 } }))).toEqual([[text, ""]]);
    expect(cut(steps({ a: [] }, { quote: null }))).toEqual([[text, ""]]);
  });
});

function overlaps(positions: Positions): string[] {
  const all = Object.entries(positions);
  return all.flatMap(([a, one], index) =>
    all
      .slice(index + 1)
      .filter(
        ([, other]) =>
          Math.abs(one.x - other.x) < NODE.width && Math.abs(one.y - other.y) < NODE.height,
      )
      .map(([b]) => `${a} covers ${b}`),
  );
}

describe("layout", () => {
  const shapeOf = (list: StepView[]): Shape => ({
    ids: ["prompt", ...list.map(({ id }) => id)],
    links: list.flatMap(({ id, dependsOn }) =>
      (dependsOn.length > 0 ? dependsOn : ["prompt"]).map((from) => [from, id] as const),
    ),
  });
  const large = shapeOf(toSteps("plan", "", largePlan(60), "proposed"));

  test("60 steps go from left to right, in order, and none covers another", () => {
    const positions = placeSteps(large, {});
    expect(Object.keys(positions)).toHaveLength(61);
    expect(overlaps(positions)).toEqual([]);
    for (const [from, to] of large.links) {
      expect(positions[to]?.x).toBeGreaterThan(positions[from]?.x ?? Number.NaN);
    }
    const first = (ordinal: number) => positions[`plan-step-${ordinal}`]?.y ?? Number.NaN;
    expect(first(1)).toBeLessThan(first(6));
    expect(first(6)).toBeLessThan(first(56));
  });

  test("nothing moves when there is nothing new", () => {
    const positions = placeSteps(large, {});
    expect(placeSteps(large, positions)).toBe(positions);
  });

  test("new steps find a free place, and the others stay where the user left them", () => {
    const before = shapeOf(steps({ a: [], b: ["a"], c: ["b"] }));
    const moved = { ...placeSteps(before, {}), b: { x: 900, y: -700 } };
    const after = shapeOf(steps({ a: [], b: ["a"], c: ["b"], d: ["b"], e: ["d"], f: ["a"] }));
    const positions = placeSteps(after, moved);
    expect(positions).toMatchObject(moved);
    expect(overlaps(positions)).toEqual([]);
    // Beside the step it depends on, wherever that one is now.
    expect(positions.d?.x).toBeGreaterThan(900);
    expect(Math.abs((positions.d?.y ?? 0) + 700)).toBeLessThan(400);
  });

  test("a new plan does not cover the one that the prompt had", () => {
    const old = placeSteps(large, {});
    const next = shapeOf(steps({ x: [], y: ["x"] }));
    const { prompt, x, y } = placeSteps(next, old);
    expect(prompt).toEqual(old.prompt);
    expect(overlaps({ prompt, x, y } as Positions)).toEqual([]);
  });

  test("prompts without links fill rows, and linked ones stay together", () => {
    const ids = Array.from({ length: 30 }, (_, index) => `p${index}`);
    const shape: Shape = {
      ids,
      links: [
        ["p9", "p2"],
        ["p20", "p9"],
      ],
    };
    const positions = placePrompts(shape, {});
    expect(overlaps(positions)).toEqual([]);
    expect(positions.p2?.x).toBeGreaterThan(positions.p9?.x ?? Number.NaN);
    expect(Math.max(...Object.values(positions).map(({ x }) => x))).toBeLessThan(1_300);
    const more = placePrompts({ ...shape, ids: ["new", ...ids] }, positions);
    expect(more).toMatchObject(positions);
    expect(overlaps(more)).toEqual([]);
  });

  test("the first view shows everything, or a readable part with the focus in it", () => {
    const area = { width: 900, height: 500 };
    const small = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
    ];
    expect(viewOf(small, area, small[0], 0.75).zoom).toBe(1);
    const positions = placeSteps(large, {});
    const focus = positions.prompt;
    const { x, y, zoom } = viewOf(Object.values(positions), area, focus, 0.75);
    expect(zoom).toBe(0.75);
    const [left, top] = [(focus?.x ?? 0) * zoom + x, (focus?.y ?? 0) * zoom + y];
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThan(0);
    expect(top + NODE.height * zoom).toBeLessThan(area.height);
  });

  test("the arrows go to the closest node of that side", () => {
    const positions = {
      a: { x: 0, y: 0 },
      b: { x: 300, y: -80 },
      c: { x: 300, y: 70 },
      d: { x: 600, y: 0 },
    };
    const go = (from: string, key: string) =>
      nodeInDirection(Object.keys(positions), positions, from, key);
    expect(go("a", "ArrowRight")).toBe("c");
    expect(go("c", "ArrowUp")).toBe("b");
    expect(go("b", "ArrowDown")).toBe("c");
    expect(go("d", "ArrowLeft")).toBe("c");
    expect(go("a", "ArrowLeft")).toBeNull();
    expect(go("a", "a")).toBeNull();
  });
});

describe("diffs", () => {
  test("each line has its number on each side", () => {
    const patch =
      "--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@\n one\n-two\n+2\n three\n\\ No newline at end of file\n";
    expect(parseDiff(patch)).toEqual([
      { kind: "hunk", text: "@@ -3,3 +3,3 @@" },
      { kind: "same", old: 3, new: 3, text: "one" },
      { kind: "removed", old: 4, new: null, text: "two" },
      { kind: "added", old: null, new: 4, text: "2" },
      { kind: "same", old: 5, new: 5, text: "three" },
      { kind: "note", old: null, new: null, text: "No newline at end of file" },
    ]);
  });

  test("a line that looks like a header is still a line", () => {
    const lines = parseDiff("--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n--- old\n+++ new\n");
    expect(lines.slice(1)).toMatchObject([
      { kind: "removed", text: "-- old" },
      { kind: "added", text: "++ new" },
    ]);
  });

  test("line ends of Windows show only when they change", () => {
    const patch = (end: string) => `@@ -1,1 +1,1 @@\n-one\r\n+one${end}\n`;
    expect(parseDiff(patch("\r")).map(({ text }) => text)).toEqual([
      "@@ -1,1 +1,1 @@",
      "one",
      "one",
    ]);
    expect(parseDiff(patch("")).map(({ text }) => revealHidden(text))).toContain("one␍");
  });

  test("characters that hide or reorder the text are shown", () => {
    expect(revealHidden("rm \u202e/ #\u200b\u0007")).toBe("rm ⟨U+202E⟩/ #⟨U+200B⟩⟨U+0007⟩");
    expect(revealHidden("tag\u{e0041}")).toBe("tag⟨U+E0041⟩");
    expect(revealHidden("a\tb\nção 日本 ✔️")).toBe("a\tb\nção 日本 ✔️");
  });
});
