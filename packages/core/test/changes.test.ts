import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { assignChange, reviewChanges } from "../src/decisions.ts";
import {
  isInScope,
  isSensitive,
  isTramaPath,
  previewEdit,
  projectPath,
  readChangeContent,
  readGraph,
  recordPendingTools,
  recordToolChanges,
  recordUnexplained,
  releaseStep,
  requestPermission,
  snapshotFile,
  snapshotGit,
  snapshotPrompt,
} from "../src/index.ts";
import {
  createProject,
  git,
  OTHER_SESSION,
  SESSION,
  type TestProject,
  writeFile,
} from "./project.ts";

let tools = 0;

/** Runs `change` between the two hooks of an edit tool. */
function edit({ db, root }: TestProject, file: string, change: () => void, sessionId = SESSION) {
  const at = { root, sessionId, toolUseId: `edit-${++tools}` };
  snapshotFile(db, { ...at, file });
  change();
  recordToolChanges(db, at);
}

/** Runs `change` between the two hooks of a shell command. */
function shell({ db, root }: TestProject, change: () => void, sessionId = SESSION) {
  const at = { root, sessionId, toolUseId: `shell-${++tools}` };
  snapshotGit(db, at);
  change();
  recordToolChanges(db, at);
}

const changes = ({ db, root }: TestProject) =>
  readGraph(db, root, null).prompts.flatMap((prompt) => prompt.changes);
const summary = (project: TestProject) =>
  changes(project).map(({ operation, file, added, removed }) => [operation, file, added, removed]);

function commitAll(root: string): void {
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "Files");
}

test("an edit is recorded with its diff, its contents and its step", () => {
  const project = createProject();
  const { stepId } = project.work(["src/**"]);
  writeFile(project.root, "src/a.ts", "one\ntwo\n");
  edit(project, "src/a.ts", () => writeFile(project.root, "src/a.ts", "one\nTWO\nthree\n"));

  const [change] = changes(project);
  expect(change).toMatchObject({
    stepId,
    file: "src/a.ts",
    operation: "modified",
    added: 2,
    removed: 1,
    outOfScope: false,
    skippedReason: null,
  });
  const content = readChangeContent(project.db, change?.id ?? "");
  expect(content.before).toBe("one\ntwo\n");
  expect(content.after).toBe("one\nTWO\nthree\n");
  expect(content.patch).toContain("-two\n+TWO\n+three");
});

test("an edit that changes nothing is not recorded", () => {
  const project = createProject();
  project.work();
  writeFile(project.root, "a.txt", "same\n");
  edit(project, "a.txt", () => writeFile(project.root, "a.txt", "same\n"));
  expect(changes(project)).toEqual([]);
});

test("an edit outside the scope is marked, inside or outside the project", () => {
  const project = createProject();
  project.work(["src/**"]);
  edit(project, "docs/a.md", () => writeFile(project.root, "docs/a.md", "x\n"));
  const outside = join(project.root, "../outside.txt");
  edit(project, outside, () => writeFileSync(outside, "x\n"));
  rmSync(outside);
  expect(changes(project).map(({ outOfScope }) => outOfScope)).toEqual([true, true]);
});

test.each([
  [".env", "TOKEN=abc", "sensitive"],
  ["config/.env.production", "TOKEN=abc", "sensitive"],
  ["certs/server.pem", "-----BEGIN", "sensitive"],
  ["image.png", Buffer.from([0x89, 0x50, 0, 1]), "binary"],
  ["latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9]), "binary"],
  ["huge.txt", "x".repeat(2 * 1024 * 1024 + 1), "too_large"],
])("the text of %s is never stored", (file, content, reason) => {
  const project = createProject({ git: true });
  project.work();
  edit(project, file, () => writeFile(project.root, file, content));
  shell(project, () => writeFile(project.root, `copy/${file}`, content));

  expect(changes(project).map((change) => change.skippedReason)).toEqual([reason, reason]);
  for (const { id, added } of changes(project)) {
    expect(added).toBeNull();
    expect(readChangeContent(project.db, id)).toMatchObject({
      patch: null,
      before: null,
      after: null,
    });
  }
});

test("a snapshot does not keep the text of sensitive files either", () => {
  const project = createProject({ git: true });
  project.work();
  writeFile(project.root, ".env", "TOKEN=first");
  shell(project, () => writeFile(project.root, ".env", "TOKEN=second"));
  expect(summary(project)).toEqual([["modified", ".env", null, null]]);
  // Nothing changed since, although the text cannot be compared.
  shell(project, () => {});
  recordUnexplained(project.db, { root: project.root, sessionId: SESSION });
  expect(changes(project)).toHaveLength(1);
});

test("a permission request hides the text of a sensitive file", () => {
  const { db, root, prompt } = createProject();
  prompt();
  const ask = (input: Record<string, unknown>) =>
    requestPermission(db, { sessionId: SESSION, toolName: "Write", input });
  ask({ file_path: "/project/.env", content: "TOKEN=abc" });
  ask({ file_path: "/project/a.txt", content: "text" });
  const requests = readGraph(db, root, null).prompts[0]?.permissions ?? [];
  expect(requests.map(({ input }) => input)).toEqual([
    { file_path: "/project/.env", content_hidden: true },
    { file_path: "/project/a.txt", content: "text" },
  ]);
  expect(requests[0]?.edit).toMatchObject({ patch: null, skippedReason: "sensitive" });
});

test("an edit that waits for permission shows what it would do", () => {
  const { root } = createProject();
  writeFile(root, "a.txt", "one\ntwo\nthen two\n");
  const preview = (toolName: string, input: Record<string, unknown>) =>
    previewEdit(root, { toolName, input: { file_path: join(root, "a.txt"), ...input } }, []);
  const lines = (patch = "") => patch.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line));

  const once = preview("Edit", { old_string: "two", new_string: "$&!" });
  expect(once?.file).toBe("a.txt");
  expect(lines(once?.patch ?? "")).toEqual(["-two", "+$&!"]);
  const all = preview("Edit", { old_string: "two", new_string: "2", replace_all: true });
  expect(lines(all?.patch ?? "")).toEqual(["-two", "-then two", "+2", "+then 2"]);
  // Writing over a file must show what is lost.
  expect(lines(preview("Write", { content: "one\n" })?.patch ?? "")).toEqual(["-two", "-then two"]);
  expect(preview("Write", { file_path: "new.txt", content: "x\n" })?.patch).toContain("/dev/null");

  expect(preview("Edit", { old_string: "gone", new_string: "x" })?.patch).toBe(null);
  expect(preview("Write", { file_path: ".env", content: "A=1" })).toMatchObject({
    patch: null,
    skippedReason: "sensitive",
  });
  expect(preview("Bash", { command: "ls" })).toBe(null);
});

test("an edit that waits for permission says whether the active step announced it", () => {
  const { db, root, work } = createProject();
  work(["src/**"]);
  for (const file of ["src/a.ts", "docs/a.md"]) {
    const input = { file_path: join(root, file), content: "x" };
    requestPermission(db, { sessionId: SESSION, toolName: "Write", input });
  }
  const [prompt] = readGraph(db, root, null).prompts;
  expect(prompt?.permissions.map(({ edit }) => edit?.outOfScope)).toEqual([false, true]);
});

test("which names are sensitive", () => {
  const sensitive = [".env", "a/.env.local", "id_rsa", "x/server.KEY", ".aws/config", ".npmrc"];
  const fine = ["src/env.ts", "src/credentials.ts", "keyboard.ts", "docs/secrets.md"];
  expect(sensitive.filter((path) => !isSensitive(path))).toEqual([]);
  expect(isSensitive("/home/someone/.ssh/config")).toBe(true);
  expect(isSensitive("google-credentials.json")).toBe(true);
  expect(fine.filter(isSensitive)).toEqual([]);
});

test("a shell command is compared with the state of git before it", () => {
  const project = createProject({ git: true });
  const { root } = project;
  writeFile(root, "committed.txt", "one\n");
  writeFile(root, "removed.txt", "bye\n");
  commitAll(root);
  writeFile(root, "dirty.txt", "mine\n");
  project.work();
  shell(project, () => {
    writeFile(root, "committed.txt", "one\ntwo\n");
    rmSync(join(root, "removed.txt"));
    writeFile(root, "new/file.txt", "new\n");
  });
  expect(summary(project)).toEqual([
    ["modified", "committed.txt", 1, 0],
    ["created", "new/file.txt", 1, 0],
    ["deleted", "removed.txt", 0, 1],
  ]);
});

test("other line endings than those of a checkout are not a change", () => {
  const project = createProject({ git: true });
  const { root } = project;
  // As Git for Windows is installed.
  git(root, "config", "core.autocrlf", "true");
  writeFile(root, "unix.txt", "one\ntwo\n");
  writeFile(root, "windows.txt", "one\r\ntwo\r\n");
  commitAll(root);
  git(root, "config", "core.autocrlf", "false");
  writeFile(root, "converted.txt", "one\ntwo\n");
  commitAll(root);
  project.work();
  git(root, "config", "core.autocrlf", "true");
  shell(project, () => {
    writeFile(root, "unix.txt", "one\ntwo\nthree\n");
    writeFile(root, "windows.txt", "one\r\ntwo\r\nthree\r\n");
  });
  git(root, "config", "core.autocrlf", "false");
  shell(project, () => writeFile(root, "converted.txt", "one\r\ntwo\r\n"));
  expect(summary(project)).toEqual([
    ["modified", "unix.txt", 1, 0],
    ["modified", "windows.txt", 1, 0],
    ["modified", "converted.txt", 2, 2],
  ]);
});

test("a commit changes no file, and a checkout does", () => {
  const project = createProject({ git: true });
  const { root } = project;
  writeFile(root, "a.txt", "main\n");
  commitAll(root);
  git(root, "checkout", "--quiet", "-b", "other");
  writeFile(root, "a.txt", "other\n");
  commitAll(root);
  project.work();
  writeFile(root, "b.txt", "b\n");
  shell(project, () => commitAll(root));
  expect(changes(project)).toEqual([]);
  shell(project, () => git(root, "checkout", "--quiet", "-"));
  expect(summary(project)).toEqual([
    ["modified", "a.txt", 1, 1],
    ["deleted", "b.txt", 0, 1],
  ]);
});

test("a project in a folder of a larger repository only sees its own files", () => {
  const project = createProject();
  const outer = join(project.root, "..", `outer-${process.pid}-${++tools}`);
  mkdirSync(join(outer, "app"), { recursive: true });
  try {
    git(outer, "init", "--quiet");
    writeFile(outer, "app/a.txt", "one\n");
    commitAll(outer);
    project.work();
    const inner = { ...project, root: join(outer, "app") };
    shell(inner, () => {
      writeFile(outer, "app/a.txt", "two\n");
      writeFile(outer, "elsewhere.txt", "x\n");
    });
    expect(summary(project)).toEqual([["modified", "a.txt", 1, 1]]);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("without git a shell command goes unnoticed, and nothing breaks", () => {
  const project = createProject();
  project.work();
  shell(project, () => writeFile(project.root, "a.txt", "x\n"));
  expect(changes(project)).toEqual([]);
});

test("a command that failed keeps its step, even if the next one runs later", () => {
  const project = createProject({ git: true });
  const { db, root } = project;
  const { stepId } = project.work();
  // No `PostToolUse` arrives for a command that exits with an error.
  snapshotGit(db, { root, sessionId: SESSION, toolUseId: "failed" });
  writeFile(root, "coverage.txt", "x\n");
  releaseStep(db, SESSION);
  recordPendingTools(db, { root, sessionId: SESSION });
  recordPendingTools(db, { root, sessionId: SESSION });
  expect(changes(project).map((change) => [change.file, change.stepId])).toEqual([
    ["coverage.txt", stepId],
  ]);
});

test("what no tool explains is recorded once, outside the plan", () => {
  const project = createProject({ git: true });
  const { db, root } = project;
  writeFile(root, "before.txt", "already there\n");
  const { stepId } = project.work();
  snapshotPrompt(db, { root, sessionId: SESSION });
  edit(project, "planned.txt", () => writeFile(root, "planned.txt", "x\n"));
  writeFile(root, "sneaky.txt", "x\n");
  recordUnexplained(db, { root, sessionId: SESSION });
  recordUnexplained(db, { root, sessionId: SESSION });
  expect(changes(project).map((change) => [change.file, change.stepId])).toEqual([
    ["planned.txt", stepId],
    ["sneaky.txt", null],
  ]);
});

test("two sessions at the same time do not record each other's work", () => {
  const project = createProject({ git: true });
  const { db, root } = project;
  const one = project.work([], SESSION);
  const two = project.work([], OTHER_SESSION);
  for (const sessionId of [SESSION, OTHER_SESSION]) snapshotPrompt(db, { root, sessionId });
  shell(project, () => {
    writeFile(root, "one.txt", "x\n");
    edit(project, "two.txt", () => writeFile(root, "two.txt", "x\n"), OTHER_SESSION);
  });
  for (const sessionId of [SESSION, OTHER_SESSION]) recordUnexplained(db, { root, sessionId });
  expect(
    changes(project)
      .map((change) => [change.file, change.stepId])
      .sort(),
  ).toEqual([
    ["one.txt", one.stepId],
    ["two.txt", two.stepId],
  ]);
});

test("ignored files and .trama are not recorded", () => {
  const project = createProject({ git: true });
  const { root } = project;
  writeFile(root, ".trama/config.json", JSON.stringify({ history: true, ignore: ["dist"] }));
  project.work();
  shell(project, () => {
    writeFile(root, "dist/bundle.js", "x\n");
    writeFile(root, ".trama/history/x.json", "{}");
    writeFile(root, "a.txt", "x\n");
  });
  expect(changes(project).map(({ file }) => file)).toEqual(["a.txt"]);
});

test("a command that touches hundreds of files stores the text of the first ones", () => {
  const project = createProject({ git: true });
  project.work();
  shell(project, () => {
    for (let n = 0; n < 230; n += 1) writeFile(project.root, `f${1000 + n}.txt`, "x\n");
  });
  const recorded = changes(project);
  expect(recorded).toHaveLength(230);
  expect(recorded.filter(({ skippedReason }) => skippedReason === "too_many")).toHaveLength(30);
});

test("the user reviews changes and assigns the ones outside the plan", () => {
  const project = createProject({ git: true });
  const { db, root } = project;
  const { stepId } = project.work(["src/**"]);
  snapshotPrompt(db, { root, sessionId: SESSION });
  writeFile(root, "sneaky.txt", "x\n");
  recordUnexplained(db, { root, sessionId: SESSION });
  const id = changes(project)[0]?.id ?? "";

  assignChange(db, id, stepId);
  reviewChanges(db, [id], true);
  expect(changes(project)[0]).toMatchObject({ stepId, outOfScope: true, reviewed: true });
  expect(() => assignChange(db, id, stepId)).toThrow(/already belongs/);
  reviewChanges(db, [id], false);
  expect(changes(project)[0]?.reviewed).toBe(false);
  expect(() => reviewChanges(db, [id, "ghost"], true)).toThrow(/no change/);
  expect(changes(project)[0]?.reviewed).toBe(false);
});

test("scope globs", () => {
  expect(isInScope(["src/**/*.ts"], "src/a/b.ts")).toBe(true);
  expect(isInScope(["src/**/*.ts"], "test/b.ts")).toBe(false);
  expect(isInScope(["./src/"], "src/a/b.ts")).toBe(true);
  expect(isInScope(["src"], "srcs/a.ts")).toBe(false);
  expect(isInScope(["src/**"], "src/.hidden/a")).toBe(true);
  expect(isInScope([], "anything.md")).toBe(true);
  expect(isInScope([], "/etc/hosts")).toBe(false);
});

test("links do not lead edits out of the project or into .trama", () => {
  const { root } = createProject();
  // Windows asks for no permission to create a junction. Other systems ignore the word.
  symlinkSync(join(root, ".trama"), join(root, "innocent"), "junction");
  symlinkSync(join(root, ".."), join(root, "up"), "junction");
  expect(isTramaPath(projectPath(root, join(root, "innocent/config.json")) ?? "")).toBe(true);
  expect(projectPath(root, join(root, "up/other/file.txt"))).toBeNull();
  expect(projectPath(root, join(root, "new/folder/file.txt"))).toBe("new/folder/file.txt");
  expect(projectPath(root, join(root, "../x"))).toBeNull();
  expect(isTramaPath(".TRAMA/config.json")).toBe(true);
  expect(isTramaPath(".trama-notes.md")).toBe(false);
});
