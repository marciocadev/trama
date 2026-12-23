import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  assignChange,
  closeTerminalPrompt,
  planUndo,
  reviewChanges,
  undoChanges,
} from "../src/decisions.ts";
import {
  createAppPrompt,
  finishPrompt,
  finishStep,
  getPrompt,
  markUndosDelivered,
  readChangeContent,
  readGraph,
  recordToolChanges,
  recordUnexplained,
  relatedSteps,
  snapshotFile,
  snapshotGit,
  snapshotPrompt,
  startStep,
  undeliveredUndos,
} from "../src/index.ts";
import {
  createFolder,
  createProject,
  git,
  OTHER_SESSION,
  SESSION,
  step,
  type TestProject,
  writeFile,
} from "./project.ts";

const isWindows = process.platform === "win32";
let tools = 0;

/** Runs `change` between the two hooks of an edit tool. */
function edit({ db, root }: TestProject, file: string, change: () => void, sessionId = SESSION) {
  const at = { root, sessionId, toolUseId: `edit-${++tools}` };
  snapshotFile(db, { ...at, file });
  change();
  recordToolChanges(db, at);
}

const write = (project: TestProject, file: string, content: string) =>
  edit(project, file, () => writeFile(project.root, file, content));

/** Runs `change` between the two hooks of a shell command. */
function shell({ db, root }: TestProject, change: () => void) {
  const at = { root, sessionId: SESSION, toolUseId: `shell-${++tools}` };
  snapshotGit(db, at);
  change();
  recordToolChanges(db, at);
}

/** One prompt with a step for each function, which does the work of that step. */
function run(project: TestProject, ...work: (() => void)[]) {
  const { db } = project;
  const promptId = project.prompt();
  const plan = project.propose(work.map((_, index) => step(`step ${index + 1}`)));
  project.approve(plan.planId);
  for (const [index, change] of work.entries()) {
    startStep(db, SESSION, plan.id(`step ${index + 1}`));
    change();
    finishStep(db, SESSION, plan.id(`step ${index + 1}`), []);
  }
  finishPrompt(db, promptId, { kind: "completed", answer: null });
  return { promptId, steps: plan.steps.map(({ id }) => id) };
}

const changes = ({ db, root }: TestProject) =>
  readGraph(db, root, null).prompts.flatMap((prompt) => prompt.changes);
const idsOf = (project: TestProject, stepId: string | null | undefined, file?: string) =>
  changes(project)
    .filter((change) => change.stepId === stepId && (file === undefined || change.file === file))
    .map(({ id }) => id);
const read = ({ root }: TestProject, file: string) => readFileSync(join(root, file), "utf8");
const plan = ({ db, root }: TestProject, ids: string[]) => planUndo(db, root, ids);
const undo = ({ db, root }: TestProject, ids: string[]) => undoChanges(db, root, ids);

function commitAll(root: string): void {
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "Files");
}

describe("what goes back", () => {
  test("a modified file, a created one and a deleted one, without git", () => {
    const project = createProject();
    const { root } = project;
    writeFile(root, "modified.txt", "one\n");
    writeFile(root, "old/deleted.txt", "bye\n");
    const { steps } = run(project, () => {
      write(project, "modified.txt", "two\n");
      write(project, "modified.txt", "three\n");
      write(project, "new/created.txt", "new\n");
      edit(project, "old/deleted.txt", () => rmSync(join(root, "old"), { recursive: true }));
    });

    const ids = idsOf(project, steps[0]);
    const before = changes(project).map(({ id }) => readChangeContent(project.db, id));
    expect(plan(project, ids)).toEqual({
      running: null,
      files: [
        { file: "modified.txt", action: "restore", kept: null, conflict: null },
        { file: "new/created.txt", action: "delete", kept: null, conflict: null },
        { file: "old/deleted.txt", action: "create", kept: null, conflict: null },
      ],
      changeIds: expect.arrayContaining(ids),
      later: [],
    });
    expect(read(project, "modified.txt")).toBe("three\n");

    undo(project, ids);
    expect(read(project, "modified.txt")).toBe("one\n");
    expect(read(project, "old/deleted.txt")).toBe("bye\n");
    expect(existsSync(join(root, "new/created.txt"))).toBe(false);
    expect(changes(project).map(({ undone }) => undone)).toEqual([true, true, true, true]);
    // The diff of the change is still there.
    expect(changes(project).map(({ id }) => readChangeContent(project.db, id))).toEqual(before);
    expect(() => undo(project, ids)).toThrow(/already undone/);
  });

  test("one file of a step, and the others stay", () => {
    const project = createProject();
    const { steps } = run(project, () => {
      write(project, "a.txt", "a\n");
      write(project, "b.txt", "b\n");
    });
    undo(project, idsOf(project, steps[0], "a.txt"));
    expect(readdirSync(project.root).sort()).toEqual([".trama", "b.txt"]);
    expect(changes(project).map(({ file, undone }) => [file, undone])).toEqual([
      ["a.txt", true],
      ["b.txt", false],
    ]);
  });

  test("a change outside the plan", () => {
    const project = createProject({ git: true });
    const { db, root } = project;
    const promptId = project.prompt();
    snapshotPrompt(db, { root, sessionId: SESSION });
    writeFile(root, "sneaky.txt", "x\n");
    recordUnexplained(db, { root, sessionId: SESSION });
    finishPrompt(db, promptId, { kind: "completed", answer: null });
    undo(project, idsOf(project, null));
    expect(existsSync(join(root, "sneaky.txt"))).toBe(false);
  });

  test("the exact bytes: line endings, a mark at the start and no line at the end", () => {
    const project = createProject();
    const before = "\ufeffone\r\ntwo\nthree\r\nend";
    writeFile(project.root, "mixed.txt", before);
    const { steps } = run(project, () => write(project, "mixed.txt", "one\ntwo\n"));
    undo(project, idsOf(project, steps[0]));
    expect(readFileSync(join(project.root, "mixed.txt"))).toEqual(Buffer.from(before));
  });

  test("the line endings of a checkout with core.autocrlf", () => {
    const project = createProject({ git: true });
    const { root } = project;
    git(root, "config", "core.autocrlf", "true");
    writeFile(root, "windows.txt", "one\r\ntwo\r\n");
    writeFile(root, "unix.txt", "one\ntwo\n");
    commitAll(root);
    const { steps } = run(project, () =>
      shell(project, () => {
        writeFile(root, "windows.txt", "one\r\n2\r\n");
        writeFile(root, "unix.txt", "one\n2\n");
      }),
    );
    undo(project, idsOf(project, steps[0]));
    expect(read(project, "windows.txt")).toBe("one\r\ntwo\r\n");
    expect(read(project, "unix.txt")).toBe("one\ntwo\n");
  });

  test("a renamed file, and git keeps its commits and its index", () => {
    const project = createProject({ git: true });
    const { root } = project;
    // A file that a command deletes returns as git would check it out.
    git(root, "config", "core.autocrlf", "false");
    writeFile(root, "old.txt", "text\n");
    commitAll(root);
    const { steps } = run(project, () =>
      shell(project, () => {
        renameSync(join(root, "old.txt"), join(root, "new.txt"));
        commitAll(root);
      }),
    );
    const head = git(root, "rev-parse", "HEAD");
    undo(project, idsOf(project, steps[0]));
    expect(existsSync(join(root, "new.txt"))).toBe(false);
    expect(read(project, "old.txt")).toBe("text\n");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "ls-files").split("\n")).toContain("new.txt");
  });

  test("a file that git ignored until now is not new, so it is never deleted", () => {
    const project = createProject({ git: true });
    const { root } = project;
    writeFile(root, ".gitignore", "*.local\n");
    commitAll(root);
    writeFile(root, "notes.local", "of the user\n");
    // The files are there for longer than the clock of the disk can be wrong.
    const later = Date.now() + 10_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    onTestFinished(() => clock.mockRestore());
    const { steps } = run(project, () => shell(project, () => writeFile(root, ".gitignore", "\n")));
    const files = plan(project, idsOf(project, steps[0])).files;
    expect(files.find(({ file }) => file === "notes.local")).toMatchObject({
      action: "keep",
      kept: "unknown",
    });
  });

  test("a file that git cannot read is not new either", () => {
    const project = createProject({ git: true });
    const { root } = project;
    writeFile(root, "picture.txt", "one\n");
    commitAll(root);
    // As with Git LFS on a computer that does not have it.
    writeFile(root, ".git/info/attributes", "picture.txt filter=gone\n");
    git(root, "config", "filter.gone.clean", "cat");
    git(root, "config", "filter.gone.smudge", "trama-no-such-program");
    git(root, "config", "filter.gone.required", "true");
    const { steps } = run(project, () =>
      shell(project, () => writeFile(root, "picture.txt", "two\n")),
    );
    const files = plan(project, idsOf(project, steps[0])).files;
    expect(files).toMatchObject([{ file: "picture.txt", action: "keep", kept: "unknown" }]);
  });

  test("nothing is written when the file is already as it was", () => {
    const project = createProject();
    const { steps } = run(project, () => {
      write(project, "brief.txt", "x\n");
      edit(project, "brief.txt", () => rmSync(join(project.root, "brief.txt")));
    });
    const ids = idsOf(project, steps[0]);
    expect(plan(project, ids).files).toMatchObject([{ action: "keep", kept: "same" }]);
    undo(project, ids);
    expect(existsSync(join(project.root, "brief.txt"))).toBe(false);
    expect(changes(project).every(({ undone }) => undone)).toBe(true);
  });
});

describe.skipIf(isWindows)("links and permissions", () => {
  test.each([
    ["with git", true],
    ["without git", false],
  ])("a link comes back as a link, %s", (_, withGit) => {
    const project = createProject({ git: withGit });
    const { root } = project;
    const links = ["deleted", "moved", "replaced"];
    writeFile(root, "target.txt", "target\n");
    for (const name of links) symlinkSync("target.txt", join(root, name));
    if (withGit) commitAll(root);
    const work = () => {
      rmSync(join(root, "deleted"));
      rmSync(join(root, "moved"));
      symlinkSync("elsewhere", join(root, "moved"));
      rmSync(join(root, "replaced"));
      writeFileSync(join(root, "replaced"), "text\r\n");
      symlinkSync("target.txt", join(root, "created"));
    };
    const { steps } = run(project, () => {
      if (withGit) {
        shell(project, work);
        return;
      }
      // An edit tool follows the links, so only their snapshots are of use here.
      const at = { root, sessionId: SESSION };
      for (const name of [...links, "created"]) {
        snapshotLink(project, name);
      }
      work();
      for (const name of [...links, "created"]) {
        recordToolChanges(project.db, { ...at, toolUseId: `link ${name}` });
      }
    });
    expect(changes(project)).toHaveLength(4);
    undo(project, idsOf(project, steps[0]));
    for (const name of links) expect(readlinkSync(join(root, name))).toBe("target.txt");
    expect(lstatSync(join(root, "created"), { throwIfNoEntry: false })).toBeUndefined();
    expect(read(project, "target.txt")).toBe("target\n");
  });

  /** As `snapshotFile`, for the link and not for what it leads to. */
  function snapshotLink({ db, root }: TestProject, name: string): void {
    snapshotFile(db, { root, sessionId: SESSION, toolUseId: `link ${name}`, file: "any" });
    const row = db.prepare("SELECT state FROM snapshots WHERE id = ?").get(`link ${name}`);
    expect(row).toBeDefined();
    const stat = lstatSync(join(root, name), { throwIfNoEntry: false });
    const file = stat
      ? { kind: "text", text: `link to ${readlinkSync(join(root, name))}\n`, mode: stat.mode }
      : { kind: "absent" };
    const state = { kind: "file", head: null, files: { [name]: file } };
    db.prepare("UPDATE snapshots SET state = ? WHERE id = ?").run(
      deflateSync(JSON.stringify(state)),
      `link ${name}`,
    );
  }

  test("a file that says the same as a link is not one", () => {
    const project = createProject();
    const { root } = project;
    writeFile(root, "note.txt", "link to home\n");
    const { steps } = run(project, () => write(project, "note.txt", "other\n"));
    undo(project, idsOf(project, steps[0]));
    expect(lstatSync(join(root, "note.txt")).isFile()).toBe(true);
    expect(read(project, "note.txt")).toBe("link to home\n");

    // The other way round: the user put a link where the step had left that text.
    const next = run(project, () => write(project, "note.txt", "link to other\n"));
    rmSync(join(root, "note.txt"));
    symlinkSync("other", join(root, "note.txt"));
    const ids = idsOf(project, next.steps[0]);
    expect(plan(project, ids).files).toMatchObject([{ action: "keep", conflict: "edited" }]);
  });

  test("a deleted script comes back executable, from the disk and from git", () => {
    const project = createProject({ git: true });
    const { root } = project;
    for (const name of ["disk.sh", "git.sh", "private.txt"]) writeFile(root, name, "true\n");
    chmodSync(join(root, "disk.sh"), 0o750);
    chmodSync(join(root, "git.sh"), 0o755);
    chmodSync(join(root, "private.txt"), 0o600);
    commitAll(root);
    const { steps } = run(project, () => {
      edit(project, "disk.sh", () => rmSync(join(root, "disk.sh")));
      edit(project, "private.txt", () => rmSync(join(root, "private.txt")));
      shell(project, () => rmSync(join(root, "git.sh")));
    });
    undo(project, idsOf(project, steps[0]));
    const mode = (file: string) => statSync(join(root, file)).mode & 0o777;
    expect([mode("disk.sh"), mode("git.sh"), mode("private.txt")]).toEqual([0o750, 0o755, 0o600]);
  });

  test("only permissions that the change touched go back", () => {
    const project = createProject();
    const { root } = project;
    for (const name of ["user.sh", "claude.sh"]) {
      writeFile(root, name, "one\n");
      chmodSync(join(root, name), 0o640);
    }
    const { steps } = run(project, () => {
      write(project, "user.sh", "two\n");
      edit(project, "claude.sh", () => {
        writeFile(root, "claude.sh", "two\n");
        chmodSync(join(root, "claude.sh"), 0o750);
      });
    });
    chmodSync(join(root, "user.sh"), 0o700);
    undo(project, idsOf(project, steps[0]));
    const mode = (file: string) => statSync(join(root, file)).mode & 0o777;
    expect([mode("user.sh"), mode("claude.sh")]).toEqual([0o700, 0o640]);
  });
});

describe("what stops an undo", () => {
  test("a later step, which can go back in the same undo", () => {
    const project = createProject();
    writeFile(project.root, "a.txt", "0\n");
    const first = run(
      project,
      () => {
        write(project, "a.txt", "1\n");
        write(project, "only-first.txt", "x\n");
      },
      () => {
        write(project, "a.txt", "2\n");
        write(project, "only-second.txt", "x\n");
      },
    );
    const ids = idsOf(project, first.steps[0]);
    const blocked = plan(project, ids);
    expect(blocked.files).toMatchObject([
      { file: "a.txt", action: "keep", conflict: "later" },
      { file: "only-first.txt", action: "delete", conflict: null },
    ]);
    expect(blocked.later).toEqual([
      {
        promptNumber: 1,
        step: { ordinal: 2, title: "step 2" },
        changeIds: idsOf(project, first.steps[1]),
      },
    ]);
    // Nothing else of that undo is written.
    expect(() => undo(project, ids)).toThrow(/"a.txt" changed since/);
    expect(existsSync(join(project.root, "only-first.txt"))).toBe(true);
    expect(changes(project).some(({ undone }) => undone)).toBe(false);

    undo(project, [...ids, ...(blocked.later[0]?.changeIds ?? [])]);
    expect(read(project, "a.txt")).toBe("0\n");
    expect(readdirSync(project.root).sort()).toEqual([".trama", "a.txt"]);
  });

  test("one step after the other, from the last to the first", () => {
    const project = createProject();
    const { steps } = run(
      project,
      () => write(project, "a.txt", "1\n"),
      () => write(project, "a.txt", "2\n"),
      () => write(project, "a.txt", "3\n"),
    );
    undo(project, idsOf(project, steps[2]));
    expect(read(project, "a.txt")).toBe("2\n");
    undo(project, idsOf(project, steps[1]));
    expect(read(project, "a.txt")).toBe("1\n");
    // A new change on top of what is left is in the way again.
    run(project, () => write(project, "a.txt", "4\n"));
    expect(plan(project, idsOf(project, steps[0])).later).toMatchObject([{ promptNumber: 2 }]);
  });

  test("an edit of the user, after the step or between two of its changes", () => {
    const project = createProject();
    const { root } = project;
    const { steps } = run(project, () => {
      write(project, "after.txt", "claude\n");
      write(project, "between.txt", "claude\n");
      writeFile(root, "between.txt", "claude\nuser\n");
      write(project, "between.txt", "claude\nuser\nclaude\n");
      write(project, "gone.txt", "claude\n");
      write(project, "fine.txt", "claude\n");
    });
    writeFile(root, "after.txt", "claude\nuser\n");
    rmSync(join(root, "gone.txt"));
    const ids = idsOf(project, steps[0]);
    expect(plan(project, ids).files.map(({ file, conflict }) => [file, conflict])).toEqual([
      ["after.txt", "edited"],
      ["between.txt", "edited"],
      ["fine.txt", null],
      ["gone.txt", "edited"],
    ]);
    expect(() => undo(project, ids)).toThrow(/Nothing was undone/);
    expect(read(project, "between.txt")).toBe("claude\nuser\nclaude\n");
    // The last change alone does not touch what the user wrote.
    const last = idsOf(project, steps[0], "between.txt").slice(-1);
    undo(project, last);
    expect(read(project, "between.txt")).toBe("claude\nuser\n");
  });

  test("a file without a stored text is listed, and the others can go back", () => {
    const project = createProject();
    const { root } = project;
    const { steps } = run(project, () => {
      write(project, ".env", "TOKEN=abc");
      edit(project, "image.png", () => writeFile(root, "image.png", Buffer.from([0x89, 0, 1])));
      write(project, "huge.txt", "x".repeat(2 * 1024 * 1024 + 1));
      write(project, "a.txt", "x\n");
    });
    const { files, changeIds } = plan(project, idsOf(project, steps[0]));
    expect(files.map(({ file, action, kept }) => [file, action, kept])).toEqual([
      [".env", "keep", "sensitive"],
      ["a.txt", "delete", null],
      ["huge.txt", "keep", "too_large"],
      ["image.png", "keep", "binary"],
    ]);
    expect(changeIds).toEqual(idsOf(project, steps[0], "a.txt"));
    expect(() => undo(project, idsOf(project, steps[0]))).toThrow(/cannot put ".env" back/);
    undo(project, changeIds);
    expect(readdirSync(root).sort()).toEqual([".env", ".trama", "huge.txt", "image.png"]);
  });

  test("a file outside the project, or that a link now leads outside", () => {
    const project = createProject();
    const { root } = project;
    const elsewhere = createFolder();
    const { steps } = run(project, () => {
      write(project, "folder/a.txt", "x\n");
      edit(project, join(elsewhere, "b.txt"), () => writeFile(elsewhere, "b.txt", "x\n"));
    });
    rmSync(join(root, "folder"), { recursive: true });
    writeFile(elsewhere, "a.txt", "x\n");
    symlinkSync(elsewhere, join(root, "folder"), "junction");
    const ids = idsOf(project, steps[0]);
    expect(plan(project, ids).files.map(({ kept }) => kept)).toEqual(["outside", "outside"]);
    expect(() => undo(project, ids)).toThrow(/Nothing was undone/);
    expect(readdirSync(elsewhere).sort()).toEqual(["a.txt", "b.txt"]);
  });

  test("a change that an earlier version recorded, which may be a link", () => {
    const project = createProject();
    const { root } = project;
    const files = { "one-line.txt": "target", "link.txt": "link to x\n", "text.txt": "a\nb\n" };
    for (const [file, text] of Object.entries(files)) writeFile(root, file, text);
    const { steps } = run(project, () => {
      for (const file of Object.keys(files)) {
        edit(project, file, () => rmSync(join(root, file)));
      }
    });
    project.db.exec("UPDATE change_contents SET before_mode = NULL, after_mode = NULL");
    expect(
      plan(project, idsOf(project, steps[0])).files.map(({ file, kept }) => [file, kept]),
    ).toEqual([
      ["link.txt", "link"],
      ["one-line.txt", "link"],
      ["text.txt", null],
    ]);
  });

  test("a prompt that is not over, in the app or in a terminal", () => {
    const project = createProject();
    const { db } = project;
    const { steps } = run(project, () => write(project, "a.txt", "x\n"));
    const ids = idsOf(project, steps[0]);

    const terminal = project.prompt("More", OTHER_SESSION);
    expect(plan(project, ids).running).toEqual({ id: terminal, number: 2, source: "terminal" });
    expect(() => undo(project, ids)).toThrow(/P2 is not over yet/);
    expect(existsSync(join(project.root, "a.txt"))).toBe(true);
    closeTerminalPrompt(db, terminal);
    expect(getPrompt(db, terminal)?.status).toBe("interrupted");
    expect(() => closeTerminalPrompt(db, terminal)).toThrow(/not running/);

    const app = createAppPrompt(db, OTHER_SESSION, "More");
    expect(() => closeTerminalPrompt(db, app)).toThrow(/not running/);
    expect(() => undo(project, ids)).toThrow(/P3 is not over yet/);
    finishPrompt(db, app, { kind: "interrupted" });
    expect(plan(project, ids).running).toBeNull();
    undo(project, ids);
  });

  test("a file that cannot be written puts the ones before it back", () => {
    const project = createProject();
    const { root } = project;
    writeFile(root, "a.txt", "one\n");
    writeFile(root, "m/n/deleted.txt", "bye\n");
    writeFile(root, "z/last.txt", "bye\n");
    const { steps } = run(project, () => {
      write(project, "a.txt", "two\n");
      write(project, "b.txt", "new\n");
      for (const file of ["m/n/deleted.txt", "z/last.txt"]) {
        edit(project, file, () => rmSync(join(root, file)));
      }
    });
    // Its folder cannot be created again, because now there is a file.
    rmSync(join(root, "m"), { recursive: true });
    rmSync(join(root, "z"), { recursive: true });
    writeFile(root, "z", "a file\n");
    const ids = idsOf(project, steps[0]);
    expect(plan(project, ids).files.every(({ conflict, kept }) => !conflict && !kept)).toBe(true);
    expect(() => undo(project, ids)).toThrow(/Nothing was undone/);
    expect(readdirSync(root).sort()).toEqual([".trama", "a.txt", "b.txt", "z"]);
    expect([read(project, "a.txt"), read(project, "b.txt")]).toEqual(["two\n", "new\n"]);
    expect(changes(project).some(({ undone }) => undone)).toBe(false);
  });
});

describe("after an undo", () => {
  test("the next change starts from the text that is there", () => {
    const project = createProject({ git: true });
    const { db, root } = project;
    writeFile(root, "a.txt", "one\n");
    commitAll(root);
    // The start of a prompt stays as the baseline of its session after it ends.
    snapshotPrompt(db, { root, sessionId: SESSION });
    const { steps } = run(project, () => write(project, "a.txt", "one\ntwo\n"));
    undo(project, idsOf(project, steps[0]));
    recordUnexplained(db, { root, sessionId: SESSION });
    expect(changes(project)).toHaveLength(1);

    writeFile(root, "a.txt", "one\nthree\n");
    recordUnexplained(db, { root, sessionId: SESSION });
    const next = changes(project).at(-1);
    expect(next).toMatchObject({ operation: "modified", added: 1, removed: 0, undone: false });
    expect(readChangeContent(db, next?.id ?? "").before).toBe("one\n");
  });

  test("the user can still review and assign the others", () => {
    const project = createProject({ git: true });
    const { db, root } = project;
    const promptId = project.prompt();
    const { planId, steps } = project.propose([step("work")]);
    project.approve(planId);
    startStep(db, SESSION, steps[0]?.id ?? "");
    snapshotPrompt(db, { root, sessionId: SESSION });
    writeFile(root, "a.txt", "x\n");
    writeFile(root, "b.txt", "x\n");
    recordUnexplained(db, { root, sessionId: SESSION });
    finishPrompt(db, promptId, { kind: "completed", answer: null });
    const [a, b] = idsOf(project, null);
    undo(project, [a ?? ""]);
    reviewChanges(db, [b ?? ""], true);
    assignChange(db, b ?? "", steps[0]?.id ?? "");
    expect(changes(project)).toMatchObject([
      { file: "a.txt", stepId: null, undone: true },
      { file: "b.txt", reviewed: true, undone: false },
    ]);
  });

  test("Claude hears once what was undone, in the session that did it", () => {
    const project = createProject();
    const { db } = project;
    writeFile(project.root, "old.txt", "x\n");
    const { steps } = run(project, () => {
      write(project, "new.txt", "1\n");
      write(project, "new.txt", "2\n");
      write(project, "old.txt", "y\n");
    });
    expect(undeliveredUndos(db, SESSION)).toEqual([]);
    undo(project, idsOf(project, steps[0]));
    expect(undeliveredUndos(db, OTHER_SESSION)).toEqual([]);
    expect(undeliveredUndos(db, SESSION)).toEqual([
      {
        prompt: "P1",
        step: { id: steps[0], title: "step 1" },
        files: [
          { file: "new.txt", now: "deleted" },
          { file: "old.txt", now: "as before" },
        ],
      },
    ]);
    markUndosDelivered(db, SESSION);
    expect(undeliveredUndos(db, SESSION)).toEqual([]);
  });

  test("new plans cannot count on a step that is gone", () => {
    const project = createProject();
    const { db } = project;
    const { steps } = run(
      project,
      () => write(project, "gone.txt", "x\n"),
      () => {
        write(project, "half.txt", "x\n");
        write(project, "kept.txt", "x\n");
      },
    );
    undo(project, idsOf(project, steps[0]));
    undo(project, idsOf(project, steps[1], "half.txt"));
    project.prompt("Another step with work");
    expect(relatedSteps(db, SESSION).map(({ title }) => title)).toEqual(["step 2"]);
    const next = (id: string | undefined) => step("next", { depends_on: [id ?? ""] });
    expect(() => project.propose([next(steps[0])])).toThrow(/the user undid it/);
    const { planId } = project.propose([next(steps[1])]);
    const later = readGraph(db, project.root, null).prompts.find(({ plans }) =>
      plans.some(({ id }) => id === planId),
    );
    const { externalSteps } = readGraph(db, project.root, later?.id ?? "");
    expect(externalSteps).toMatchObject([{ id: steps[1], undone: false }]);
  });
});
