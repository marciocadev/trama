import { describe, expect, test } from "vitest";
import { styleOf } from "../src/features/code/colours.ts";
import { parseDiff, revealHidden } from "../src/features/detail/diff.ts";
import { cut } from "../src/features/detail/looks.ts";
import { changedWords, LONGEST } from "../src/features/detail/words.ts";

/** The lines that have something marked, with the marks between brackets. */
function marked(removed: string[], added: string[]): string[] {
  const all = [...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)];
  const lines = parseDiff(`@@ -1,${removed.length} +1,${added.length} @@\n${all.join("\n")}\n`);
  return [...changedWords(lines)]
    .filter(([, ranges]) => ranges.length > 0)
    .sort(([a], [b]) => a - b)
    .map(([index, ranges]) => {
      const { text } = lines[index] ?? { text: "" };
      const shown = cut(text, [], ranges).map(({ isMarked, pieces }) => {
        const part = pieces.map((piece) => piece.text).join("");
        return isMarked ? `[${part}]` : part;
      });
      return shown.join("");
    });
}

describe("the words that changed", () => {
  test("only what is different, on both sides", () => {
    expect(marked(['app.get("/old", list);'], ['app.get("/new", list);'])).toEqual([
      'app.get("/[old]", list);',
      'app.get("/[new]", list);',
    ]);
    expect(marked(["const a = b;"], ["const a = b + 1;"])).toEqual(["const a = b[ + 1];"]);
  });

  test("words in a row are one mark, with the space between them", () => {
    expect(marked(["return the first one of them"], ["return the last two of them"])).toEqual([
      "return the [first one] of them",
      "return the [last two] of them",
    ]);
  });

  test("a line that has little in common with the other is all new", () => {
    expect(marked(["throw new Error(message);"], ["const limit = perAddress(3, 60);"])).toEqual([]);
    expect(marked([""], ["x"])).toEqual([]);
    expect(marked([], ["const a = 1;"])).toEqual([]);
  });

  test("a line finds the one that it replaced, when others came between them", () => {
    expect(
      marked(
        ['  app.post("/reset", async ({ body }) => send(body.address));'],
        [
          "  const limit = perAddress({ max: 3 });",
          '  app.post("/reset", { preHandler: limit }, async ({ body }) => send(body.address));',
        ],
      ),
    ).toEqual([
      '  app.post("/reset", [{ preHandler: limit }, ]async ({ body }) => send(body.address));',
    ]);
  });

  test("lines keep their order", () => {
    expect(marked(["one = first(1);", "two = second(2);"], ["two = second(3);"])).toEqual([
      "two = second([2]);",
      "two = second([3]);",
    ]);
    // `b` cannot be both after and before `a`.
    expect(marked(["a(aaaa, 1);", "b(bbbb, 1);"], ["b(bbbb, 2);", "a(aaaa, 2);"])).toHaveLength(2);
  });

  test("a different space or line end is a change too", () => {
    expect(marked(["  save();"], ["    save();"])).toEqual(["[  ]save();", "[    ]save();"]);
    expect(marked(["save();\r"], ["save();"])).toEqual(["save();[\r]"]);
  });

  test("a file without a line end at its end does not hide the next line", () => {
    const patch = "@@ -1,1 +1,1 @@\n-let a = 1;\n\\ No newline at end of file\n+let a = 2;\n";
    expect([...changedWords(parseDiff(patch))]).toEqual([
      [1, [[8, 9]]],
      [3, [[8, 9]]],
    ]);
  });

  test("a line that nobody wrote by hand is left alone", () => {
    const long = "a, ".repeat(LONGEST / 3 + 1);
    expect(marked([`${long}b`], [`${long}c`])).toEqual([]);
  });

  test("many lines are compared in the place where they are", () => {
    const lines = (value: number) => Array.from({ length: 60 }, (_, n) => `row(${n}, ${value});`);
    expect(marked(lines(1), lines(2))).toHaveLength(120);
    expect(marked(lines(1), [...lines(2), "row();"])).toEqual([]);
  });
});

describe("the parts of a line", () => {
  const [keyword, string] = [styleOf("keyword.ts"), styleOf("string.ts")];

  test("a line without looks is one piece, and an empty one has none", () => {
    expect(cut("const a;")).toEqual([
      { isMarked: false, pieces: [{ text: "const a;", style: null }] },
    ]);
    expect(cut("")).toEqual([]);
  });

  test("a mark holds the colours that are in it", () => {
    const spans = [
      { offset: 0, style: keyword },
      { offset: 5, style: null },
      { offset: 6, style: string },
    ];
    expect(cut('const "ab"', spans, [[3, 8]])).toEqual([
      { isMarked: false, pieces: [{ text: "con", style: keyword }] },
      {
        isMarked: true,
        pieces: [
          { text: "st", style: keyword },
          { text: " ", style: null },
          { text: '"a', style: string },
        ],
      },
      { isMarked: false, pieces: [{ text: 'b"', style: string }] },
    ]);
  });

  test("marks that touch the ends of the line", () => {
    expect(cut("ab", [], [[0, 2]])).toMatchObject([{ isMarked: true, pieces: [{ text: "ab" }] }]);
    const both = cut(
      "abcd",
      [],
      [
        [0, 1],
        [3, 4],
      ],
    );
    expect(both.map(({ isMarked }) => isMarked)).toEqual([true, false, true]);
  });

  test("a character is never cut in two, so a hidden one is always shown", () => {
    // Both have two halves, and Monaco may start a part between them.
    const text = "a\u{e0041}b😀c";
    const everywhere = Array.from(text, (_, index) => ({
      offset: index,
      style: index % 2 ? keyword : string,
    }));
    const parts = cut(text, [...everywhere, { offset: 6, style: null }], [[2, 5]]);
    const shown = parts.flatMap(({ pieces }) => pieces.map((piece) => revealHidden(piece.text)));
    expect(shown.join("")).toBe("a⟨U+E0041⟩b😀c");
    expect(shown.filter((part) => /\p{Surrogate}/u.test(part))).toEqual([]);
  });

  test("the whole text is there, whatever the parts are", () => {
    const text = 'if (a) return "x" + 1; // y';
    const spans = [40, 30, 3, 0].map((offset) => ({ offset, style: keyword })).reverse();
    const parts = cut(text, spans, [
      [2, 9],
      [12, 90],
    ]);
    expect(parts.flatMap(({ pieces }) => pieces.map((piece) => piece.text)).join("")).toBe(text);
  });
});

describe("the names of the parts", () => {
  test("the longest name that is known wins", () => {
    expect(styleOf("comment.doc.ts")).toEqual({ colour: "ink-3", font: "italic" });
    expect(styleOf("string.yaml")?.colour).toBe("done");
    expect(styleOf("string.key.json")?.colour).toBe("running");
    expect(styleOf("attribute.value.number.css")?.colour).toBe("inferred");
  });

  test("a name that is not known looks like the text around it", () => {
    for (const name of ["", "identifier.ts", "constructor", "toString.js", "keywords"]) {
      expect(styleOf(name), name).toBeNull();
    }
  });
});
