// @vitest-environment jsdom
import "./setup.ts";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Diff } from "../src/features/detail/Diff.tsx";
import type { Source } from "../src/features/detail/looks.ts";

// Monaco itself: what it gives for each part of a line is what these tests are about.
const { tokenize } = await import("../src/features/code/monaco.ts");
const always = () => true;

beforeAll(async () => {
  // The first file of a language loads it.
  await tokenize("a.ts", [""], always);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const HEAD = "--- a/x\n+++ b/x\n";
const show = (patch: string, source?: Source) =>
  render(<Diff patch={HEAD + patch} {...(source && { source })} />);

/** The line of the diff, without its numbers. */
const line = (text: string) => {
  const row = screen.getAllByRole("row").find((row) => row.lastElementChild?.textContent === text);
  if (!row?.lastElementChild) throw new Error(`no line is ${JSON.stringify(text)}`);
  return row.lastElementChild;
};
/** The parts of a line that have a style, as `text: classes`. */
const parts = (text: string) =>
  [...line(text).querySelectorAll("span")].map((part) => `${part.textContent}: ${part.className}`);
const marks = (text: string) =>
  [...line(text).querySelectorAll("mark")].map((mark) => mark.textContent);

describe("the colours of a diff", () => {
  const PATCH = '@@ -1,2 +1,2 @@\n const a = 1;\n-return "b";\n+return "c";\n';
  const source = {
    file: "src/a.ts",
    before: 'const a = 1;\nreturn "b";\n',
    after: 'const a = 1;\nreturn "c";\n',
  };

  test("the text is there at once, and the colours come later", async () => {
    show(PATCH, source);
    expect(line('return "c";').innerHTML).toBe('return "c";');
    await waitFor(() => expect(parts("const a = 1;")).toContain("const: text-asked"));
    // On the green and on the red they are lighter.
    expect(parts('return "c";')).toContain("return: text-change-asked");
    expect(parts('return "b";')).toContain("return: text-change-asked");
    await waitFor(() => expect(marks('return "b";')).toEqual(["b"]));
    expect(marks('return "c";')).toEqual(["c"]);
  });

  test("whoever does not see the colours still knows what was added", async () => {
    show(PATCH, source);
    await waitFor(() => expect(parts("const a = 1;")).not.toEqual([]));
    const signs = screen.getAllByRole("row").map((row) => row.children[2]?.textContent);
    expect(signs).toEqual([undefined, "", "−removed", "+added"]);
  });

  test("a comment that begins above the part shown is a comment in it", async () => {
    const above = Array.from({ length: 9 }, () => " * more");
    const before = ["/*", ...above, " * const old = 1;", " */", "const b = 2;"].join("\n");
    show(
      "@@ -10,4 +10,4 @@\n  * more\n- * const old = 1;\n+ * const now = 1;\n  */\n const b = 2;\n",
      { file: "a.ts", before, after: before.replace("old", "now") },
    );
    await waitFor(() => expect(parts("const b = 2;")).toContain("const: text-asked"));
    // The words and the colours come in any order.
    await waitFor(() => expect(marks(" * const now = 1;")).toEqual(["now"]));
    expect(parts(" * more")).toEqual([" * more: text-ink-3 italic"]);
    const comment = (part: string) => `${part}: text-change-ink-3 italic`;
    expect(parts(" * const now = 1;")).toEqual([" * const ", "now", " = 1;"].map(comment));
    expect(parts(" * const old = 1;")).toEqual([" * const ", "old", " = 1;"].map(comment));
  });

  test("each side has the colours of its own file", async () => {
    show("@@ -1,2 +1,3 @@\n+/*\n-const a = 1;\n+const a = 2;\n */\n", {
      file: "a.ts",
      before: "const a = 1;\n*/\n",
      after: "/*\nconst a = 2;\n*/\n",
    });
    await waitFor(() => expect(parts("const a = 1;")).toContain("const: text-change-asked"));
    await waitFor(() => expect(parts("const a = 2;")[0]).toMatch(/italic/));
  });

  test("a language without colours keeps the words that changed", async () => {
    const [before, after] = ["The first note.\n", "The second note.\n"];
    show("@@ -1,1 +1,1 @@\n-The first note.\n+The second note.\n", {
      file: "notes.unknown",
      before,
      after,
    });
    await waitFor(() => expect(marks("The second note.")).toEqual(["second"]));
    expect(await tokenize("notes.unknown", [after], always)).toBeNull();
    expect(parts("The second note.")).toEqual([]);
  });

  test("the characters that hide or reorder the text are shown in a coloured line", async () => {
    const text = 'const a = "\u202e\u{e0041}x"; // \u200bnote';
    show(`@@ -0,0 +1,1 @@\n+${text}\n`, { file: "a.ts", before: null, after: `${text}\n` });
    const shown = 'const a = "⟨U+202E⟩⟨U+E0041⟩x"; // ⟨U+200B⟩note';
    await waitFor(() => expect(parts(shown)).toContain("const: text-change-asked"));
    expect(line(shown).textContent).toBe(shown);
  });

  test("a line that is not the one of the file has no colours", async () => {
    show("@@ -1,2 +1,2 @@\n const a = 1;\n const b = 2;\n", {
      file: "a.ts",
      before: null,
      after: "const a = 1;\nconst other = 2;\n",
    });
    await waitFor(() => expect(parts("const a = 1;")).not.toEqual([]));
    expect(parts("const b = 2;")).toEqual([]);
  });

  test("the line ends of Windows change no colour", async () => {
    show("@@ -1,2 +1,2 @@\n const a = 1;\r\n-let b;\r\n+let c;\r\n", {
      file: "a.ts",
      before: "const a = 1;\r\nlet b;\r\n",
      after: "const a = 1;\r\nlet c;\r\n",
    });
    await waitFor(() => expect(parts("let c;")).toContain("let: text-change-asked"));
    expect(parts("const a = 1;")).toContain("const: text-asked");
  });

  test("a line much longer than the others has no colours, and the next ones do", async () => {
    const long = `const a = "${"x".repeat(2_000)}";`;
    show(`@@ -1,2 +1,2 @@\n ${long}\n const b = 2;\n`, {
      file: "a.ts",
      before: null,
      after: `${long}\nconst b = 2;\n`,
    });
    await waitFor(() => expect(parts("const b = 2;")).not.toEqual([]));
    expect(parts(long)).toEqual([]);
  });

  test("another diff in the same place does not keep the looks of the last one", async () => {
    const { rerender } = show(PATCH, source);
    await waitFor(() => expect(parts('return "c";')).not.toEqual([]));
    rerender(<Diff patch={`${HEAD}@@ -1,1 +1,1 @@\n text\n-one\n+two\n`} />);
    expect(line("text").innerHTML).toBe("text");
    expect(line("one").innerHTML).toBe("one");
  });

  test("without the file, as in a permission, only the words stand out", async () => {
    show(PATCH);
    await waitFor(() => expect(marks('return "c";')).toEqual(["c"]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(parts('return "c";')).toEqual([]);
    expect(parts("const a = 1;")).toEqual([]);
  });
});

describe("what Monaco gives", () => {
  const types = (lines: { type: string }[][] | null) =>
    lines?.map((line) => line.map((t) => t.type));

  test("a language that is inside another one is read too", async () => {
    const lines = ["<style>", "a { color: red }", "</style>"];
    expect(types(await tokenize("a.html", lines, always))?.[1]).toContain("attribute.name.css");
  });

  test("the first line tells the language of a file without an ending", async () => {
    const lines = ["#!/usr/bin/env node", "const a = 1;"];
    expect(types(await tokenize("bin/run", lines, always))?.[1]).toContain("keyword.js");
  });

  test("a long file leaves the page free many times, and stops when nobody wants it", async () => {
    const lines = Array.from(
      { length: 10_000 },
      (_, n) => `const row${n} = first(${n}, "a"); // b`,
    );
    let asked = 0;
    const read = await tokenize("a.ts", lines, () => ++asked > 0);
    expect(read).toHaveLength(10_000);
    expect(asked).toBeGreaterThan(1);
    expect(await tokenize("a.ts", lines, () => false)).toBeNull();
  });
});
