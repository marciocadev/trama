import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { undoChanges } from "../src/decisions.ts";
import {
  authorsOf,
  type Db,
  finishPrompt,
  finishStep,
  readGraph,
  readReasons,
  recordToolChanges,
  recordUnexplained,
  snapshotFile,
  snapshotPrompt,
  startStep,
  type Version,
} from "../src/index.ts";
import { createProject, SESSION, step, type TestProject, writeFile } from "./project.ts";

/** One letter for each line: the author, `?` when nobody recorded it, `.` when it is not known. */
function authors(versions: Version[], text: string, settled = true): string {
  const blocks = authorsOf(versions, text, { settled });
  return Array.from({ length: text.split(/\n/).length - 1 }, (_, index) => {
    const block = blocks?.find(({ first, last }) => first <= index + 1 && index + 1 <= last);
    return block ? (block.by ?? "?") : ".";
  }).join("");
}
const lines = (letters: string) => [...letters].map((letter) => `${letter}\n`).join("");
const by = (author: string | null, before: string | null, after: string | null): Version => ({
  by: author,
  before: before === null ? null : lines(before),
  after: after === null ? null : lines(after),
});

describe("who wrote each line", () => {
  test("a change writes the lines that it adds, and the others keep their author", () => {
    expect(authors([by("A", "", "abc")], lines("abc"))).toBe("AAA");
    expect(authors([by("A", "xy", "xay")], lines("xay"))).toBe(".A.");
    const both = [by("A", "", "abc"), by("B", "abc", "aBcd")];
    expect(authors(both, lines("aBcd"))).toBe("ABAB");
  });

  test("what is new between two changes, or after the last one, is by nobody that Trama knows", () => {
    expect(authors([by("A", "", "ab"), by("B", "axb", "axbc")], lines("axbcy"))).toBe("A?AB?");
    expect(authors([by("A", "", "ab"), by(null, "ab", "abc")], lines("abc"))).toBe("AA?");
  });

  test("while Claude works, a new line may be from a tool that is not over", () => {
    expect(authors([by("A", "", "ab"), by("B", "axb", "axbc")], lines("axbcy"), false)).toBe(
      "A?AB.",
    );
  });

  test("a text that was not kept leaves no wrong author", () => {
    expect(authors([by("A", "", "ab"), by("B", "ab", null)], lines("abc"))).toBe("AA.");
    expect(authors([by("A", "", "ab"), by("B", null, null)], lines("abc"))).toBe("AA.");
    expect(authors([by("A", "", "ab"), by("B", null, "abc")], lines("abc"))).toBe("AA.");
    const later = [by("A", "", "ab"), by("B", "ab", null), by("C", "abcd", "abcde")];
    expect(authors(later, lines("abcdey"))).toBe("AA..C?");
  });

  test("the end of the lines and of the file make no difference", () => {
    const version = { by: "A", before: "x\r\n", after: "x\r\na\r\n" };
    expect(authorsOf([version], "x\na", { settled: true })).toEqual([
      { first: 2, last: 2, by: "A" },
    ]);
    const blank = { by: "A", before: "", after: "x\n\ny\n" };
    expect(authorsOf([blank], "x\n\ny\n", { settled: true })).toEqual([
      { first: 1, last: 3, by: "A" },
    ]);
    expect(authorsOf([by("A", "", "a")], "", { settled: true })).toEqual([]);
    expect(authorsOf([], lines("abc"), { settled: true })).toEqual([]);
  });

  test("texts that take too long to compare have no authors", () => {
    const text = (seed: number) =>
      Array.from({ length: 20_000 }, (_, index) => `${index * seed}\n`).join("");
    const started = performance.now();
    const version = { by: "A", before: text(3), after: text(7) };
    expect(authorsOf([version], text(11), { settled: true, limit: 50 })).toBeNull();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("why a file is as it is", () => {
  let tools = 0;
  /** Claude writes the file with a tool of the active step. */
  function write({ db, root }: TestProject, file: string, content: string): void {
    tools += 1;
    const at = { root, sessionId: SESSION, toolUseId: `tool-${tools}` };
    snapshotFile(db, { ...at, file: join(root, file) });
    writeFile(root, file, content);
    recordToolChanges(db, at);
  }
  /** What the page gets, with one line for each block. */
  function read(db: Db, file: string, text: string | null) {
    const { reasons, blocks } = readReasons(db, file, text);
    const names = reasons.map(({ promptNumber, step: from }) =>
      from ? `P${promptNumber} ${from.title}` : `P${promptNumber}`,
    );
    return {
      reasons: reasons.map(({ lines: count }, index) => `${names[index]}: ${count}`),
      blocks: blocks.map(({ first, last, reason }) => {
        return `${first}-${last} ${reason === null ? "nobody" : names[reason]}`;
      }),
    };
  }
  const done = (db: Db, promptId: string) =>
    finishPrompt(db, promptId, { kind: "completed", answer: "" });

  /** Two steps of a prompt that both write to the same file. */
  function twoSteps() {
    const project = createProject();
    const { db, prompt, propose, approve } = project;
    writeFile(project.root, "a.txt", lines("xy"));
    const promptId = prompt("Say hello, please");
    const plan = propose([
      step("one", { kind: "asked", reason: undefined, prompt_quote: "Say hello" }),
      step("two", { reason: "Because" }),
    ]);
    approve(plan.planId);
    for (const [title, text] of [
      ["one", "xaby"],
      ["two", "xaBy"],
    ] as const) {
      startStep(db, SESSION, plan.id(title));
      write(project, "a.txt", lines(text));
      finishStep(db, SESSION, plan.id(title), []);
    }
    return { ...project, project, promptId, plan };
  }

  test("a second step takes over only the lines that it writes", () => {
    const { db, promptId, plan } = twoSteps();
    done(db, promptId);
    expect(read(db, "a.txt", lines("xaBy"))).toEqual({
      reasons: ["P1 two: 1", "P1 one: 1"],
      blocks: ["2-2 P1 one", "3-3 P1 two"],
    });
    expect(readReasons(db, "a.txt", null).reasons).toMatchObject([
      { promptId, step: { id: plan.id("two"), kind: "inferred", quote: null, reason: "Because" } },
      { promptId, step: { id: plan.id("one"), kind: "asked", quote: "Say hello", reason: null } },
    ]);
    expect(readReasons(db, "b.txt", "x\n")).toEqual({ reasons: [], blocks: [] });
  });

  test("a line that the user wrote is not from a step", () => {
    const { db, promptId } = twoSteps();
    expect(read(db, "a.txt", lines("xaBzy")).blocks).toEqual(["2-2 P1 one", "3-3 P1 two"]);
    done(db, promptId);
    expect(read(db, "a.txt", lines("xaBzy")).blocks).toEqual([
      ...["2-2 P1 one", "3-3 P1 two"],
      "4-4 nobody",
    ]);
  });

  test("an undo gives the lines back to who had them", () => {
    const { db, root, project, promptId, plan } = twoSteps();
    done(db, promptId);
    const change = readGraph(db, root, promptId).prompts[0]?.changes.find(
      ({ stepId }) => stepId === plan.id("two"),
    );
    undoChanges(db, root, [change?.id ?? ""]);
    expect(read(db, "a.txt", lines("xaby"))).toEqual({
      reasons: ["P1 one: 2"],
      blocks: ["2-3 P1 one"],
    });

    // The next change starts from the text that the undo left.
    const next = project.work();
    write(project, "a.txt", lines("xabyc"));
    done(db, next.promptId);
    expect(read(db, "a.txt", lines("xabyc")).blocks).toEqual(["2-3 P1 one", "5-5 P2 work"]);
  });

  test("a change outside the plan is from its prompt", () => {
    const { db, root, work } = createProject({ git: true });
    const { promptId } = work();
    snapshotPrompt(db, { root, sessionId: SESSION });
    writeFile(root, "b.txt", lines("ab"));
    recordUnexplained(db, { root, sessionId: SESSION });
    done(db, promptId);
    expect(read(db, "b.txt", lines("ab"))).toEqual({ reasons: ["P1: 2"], blocks: ["1-2 P1"] });
  });

  test("files without a text still say what changed them", () => {
    const project = createProject();
    const { promptId } = project.work();
    write(project, ".env", "A=1\n");
    write(project, "gone.txt", lines("a"));
    rmSync(join(project.root, "gone.txt"));
    write(project, "big.txt", lines("a"));
    write(project, "big.txt", "a\n".repeat(1_100_000));
    done(project.db, promptId);
    expect(read(project.db, ".env", null)).toEqual({ reasons: ["P1 work: null"], blocks: [] });
    expect(read(project.db, "gone.txt", "")).toEqual({ reasons: ["P1 work: 0"], blocks: [] });
    // It had a text when it changed, and now it is too large to show.
    expect(read(project.db, "gone.txt", null).reasons).toEqual(["P1 work: null"]);
    // It has a text again, but not the one that the last change left.
    expect(read(project.db, "big.txt", lines("ab"))).toEqual({
      reasons: ["P1 work: null"],
      blocks: ["1-1 P1 work"],
    });
  });
});
