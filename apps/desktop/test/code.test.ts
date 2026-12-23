/** The rules of the Code tab: the tree, what a prompt changed, and how a text becomes another. */
import type { ChangeView, PromptGraph } from "@trama/core/protocol";
import { describe, expect, test } from "vitest";
import { type Edit, editBetween, splitLines } from "../src/features/code/lines.ts";
import { markedFolders, marksOf } from "../src/features/code/marks.ts";
import { buildTree, foldersOf, moveIn, type Row, rowsOf } from "../src/features/code/tree.ts";

const FILES = ["b.ts", "src/file10.ts", "src/file2.ts", "src/a/deep/x.ts", ".env", "docs/A.md"];
const all = () => true;
const show = (rows: Row[]) => rows.map(({ level, name }) => `${"  ".repeat(level - 1)}${name}`);

describe("tree", () => {
  test("puts folders first, and names in the order that people count", () => {
    expect(show(rowsOf(buildTree(FILES), all))).toEqual([
      "docs",
      "  A.md",
      "src",
      "  a",
      "    deep",
      "      x.ts",
      "  file2.ts",
      "  file10.ts",
      ".env",
      "b.ts",
    ]);
  });

  test("a closed folder hides everything inside, and each line knows its place", () => {
    const rows = rowsOf(buildTree(FILES), (folder) => folder !== "src/a");
    expect(show(rows)).not.toContain("    deep");
    expect(rows.find(({ path }) => path === "src/a")).toEqual({
      path: "src/a",
      name: "a",
      level: 2,
      open: false,
      position: 1,
      siblings: 3,
    });
    expect(rows.find(({ path }) => path === "src/file10.ts")).toMatchObject({
      open: null,
      position: 3,
      siblings: 3,
    });
  });

  test("names that mean something to JavaScript are only names", () => {
    const rows = rowsOf(buildTree(["__proto__/constructor.ts", "constructor/__proto__"]), all);
    expect(show(rows)).toEqual(["__proto__", "  constructor.ts", "constructor", "  __proto__"]);
  });

  test("a project with 50,000 files does not take long", () => {
    const files = Array.from({ length: 50_000 }, (_, n) => `src/${n % 500}/deep/file-${n}.ts`);
    const start = performance.now();
    expect(rowsOf(buildTree(files), all)).toHaveLength(50_000 + 500 * 2 + 1);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  test("the folders of a file go from the outside in", () => {
    expect(foldersOf("src/a/deep/x.ts")).toEqual(["src", "src/a", "src/a/deep"]);
    expect(foldersOf("b.ts")).toEqual([]);
  });

  test("the keys move through the lines and open and close the folders", () => {
    // docs, src, src/a, src/file2.ts, src/file10.ts, .env, b.ts
    const rows = rowsOf(buildTree(FILES), (folder) => folder === "src");
    const at = (path: string) => rows.findIndex((row) => row.path === path);
    const press = (path: string, key: string) => moveIn(rows, at(path), key, 3);

    expect(press("docs", "ArrowDown")).toEqual({ to: at("src") });
    expect(press("docs", "ArrowUp")).toEqual({ to: 0 });
    expect(press("b.ts", "ArrowDown")).toEqual({ to: at("b.ts") });
    expect(press("b.ts", "Home")).toEqual({ to: 0 });
    expect(press("docs", "End")).toEqual({ to: at("b.ts") });
    expect(press("docs", "PageDown")).toEqual({ to: 3 });
    expect(press("src/a", "PageUp")).toEqual({ to: 0 });

    expect(press("docs", "ArrowRight")).toEqual({ toggle: "docs" });
    expect(press("src", "ArrowRight")).toEqual({ to: at("src/a") });
    expect(press("b.ts", "ArrowRight")).toBeNull();
    expect(press("src", "ArrowLeft")).toEqual({ toggle: "src" });
    expect(press("src/file10.ts", "ArrowLeft")).toEqual({ to: at("src") });
    expect(press("docs", "ArrowLeft")).toBeNull();

    expect(press("src", "Enter")).toEqual({ toggle: "src" });
    expect(press("b.ts", " ")).toEqual({ choose: "b.ts" });
    expect(press("src/file2.ts", "f")).toEqual({ to: at("src/file10.ts") });
    expect(press("src/file10.ts", "F")).toEqual({ to: at("src/file2.ts") });
    expect(press("docs", "z")).toBeNull();
    expect(press("docs", "Escape")).toBeNull();
    expect(moveIn([], 0, "ArrowDown", 3)).toBeNull();
  });
});

describe("what a prompt changed", () => {
  const step = (ordinal: number, kind = "asked") => ({ id: `s${ordinal}`, ordinal, kind });
  let count = 0;
  const change = (file: string, stepId: string | null, more: Partial<ChangeView> = {}) => ({
    id: `c${++count}`,
    file,
    stepId,
    operation: "modified",
    added: 2,
    removed: 1,
    undone: false,
    skippedReason: null,
    ...more,
  });
  const promptWith = (...changes: object[]) =>
    ({ steps: [step(1), step(2, "inferred")], changes }) as unknown as PromptGraph;

  test("adds up the steps of each file, in the order of the plan", () => {
    const marks = marksOf(
      promptWith(change("a.ts", "s2"), change("a.ts", "s1"), change("src/b.ts", "s1")),
    );
    expect(marks.get("a.ts")).toEqual({
      steps: [step(1), step(2, "inferred")],
      added: 4,
      lastStepId: "s1",
      deleted: false,
    });
    expect([...markedFolders(marks)]).toEqual(["src"]);
  });

  test("what was undone does not count, and what was outside of the plan has no step", () => {
    const marks = marksOf(
      promptWith(
        change("gone.ts", "s1", { undone: true }),
        change("half.ts", "s1", { undone: true }),
        change("half.ts", "s2"),
        change("outside.ts", null),
        change("deleted.ts", "s1", { operation: "deleted" }),
        change(".env", "s1", { added: null, removed: null, skippedReason: "sensitive" }),
      ),
    );
    expect(marks.has("gone.ts")).toBe(false);
    expect(marks.get("half.ts")).toMatchObject({ steps: [{ ordinal: 2 }], added: 2 });
    expect(marks.get("outside.ts")).toMatchObject({ steps: [], lastStepId: null });
    expect(marks.get("deleted.ts")?.deleted).toBe(true);
    expect(marks.get(".env")?.added).toBeNull();
    expect(marksOf(undefined).size).toBe(0);
  });
});

describe("the edit between two texts", () => {
  /** What the editor does with an edit. */
  function apply(text: string, edit: Edit | null): string {
    if (!edit) return text;
    const lines = text.split("\n");
    const offset = ({ line, column }: Edit["from"]) =>
      lines.slice(0, line - 1).reduce((sum, { length }) => sum + length + 1, 0) + column - 1;
    return text.slice(0, offset(edit.from)) + edit.text + text.slice(offset(edit.to));
  }

  test("any text becomes any other", () => {
    const texts = [
      "",
      "\n",
      "a",
      "a\n",
      "a\nb",
      "a\nb\n",
      "b\na\n",
      "a\nx\nb\n",
      "a\na\na\n",
      "x\n\n",
    ];
    for (const before of texts) {
      for (const after of texts) {
        const edit = editBetween(before.split("\n"), after.split("\n"));
        expect(apply(before, edit), JSON.stringify([before, after])).toBe(after);
        expect(edit === null).toBe(before === after);
      }
    }
  });

  test("touches only the lines that are different", () => {
    const before = ["one", "two", "three", "four"];
    expect(editBetween(before, ["zero", ...before])).toEqual({
      from: { line: 1, column: 1 },
      to: { line: 1, column: 1 },
      text: "zero\n",
    });
    expect(editBetween(before, ["one", "2", "three", "four"])).toEqual({
      from: { line: 2, column: 1 },
      to: { line: 3, column: 1 },
      text: "2\n",
    });
  });

  test("the line ends of the three systems are the same", () => {
    expect(splitLines("a\r\nb\rc\nd")).toEqual(["a", "b", "c", "d"]);
  });
});
