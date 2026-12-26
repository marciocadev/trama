import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { assignChange, reviewChanges, undoChanges } from "../src/decisions.ts";
import {
  activeStep,
  exportHistory,
  finishPrompt,
  finishStep,
  getPrompt,
  importHistory,
  listPrompts,
  openProjectDb,
  readChangeContent,
  readGraph,
  recordPrompt,
  recordToolChanges,
  registerSession,
  relatedSteps,
  snapshotFile,
  startStep,
} from "../src/index.ts";
import {
  createFolder,
  createProject,
  finish,
  git,
  OTHER_SESSION,
  SESSION,
  step,
  type TestProject,
  writeFile,
} from "./project.ts";

const folder = (root: string) => join(root, ".trama/history");
const files = (root: string) => (existsSync(folder(root)) ? readdirSync(folder(root)) : []);
const read = (root: string, id: string) =>
  JSON.parse(readFileSync(join(folder(root), `${id}.json`), "utf8"));

/** Writes a file as an edit tool does. */
function edit({ root, db }: TestProject, file: string, content: string): void {
  const at = { root, sessionId: SESSION, toolUseId: `${file} ${content}`, file };
  snapshotFile(db, at);
  writeFile(root, file, content);
  recordToolChanges(db, at);
}

/** A prompt with everything that must not leave the computer. */
function finished(project: TestProject) {
  const { db, prompt, propose, approve } = project;
  const promptId = prompt("Greet the user, and keep the API");
  const plan = propose([
    step("greet", {
      kind: "asked",
      prompt_quote: "Greet the user",
      scope: ["src/**"],
      criteria: ["Says hello"],
    }),
    step("left out"),
    step("after", { depends_on: ["greet"] }),
  ]);
  approve(
    plan.planId,
    plan.steps.filter(({ title }) => title !== "left out"),
  );
  startStep(db, SESSION, plan.id("greet"));
  edit(project, "src/hello.ts", "export const SECRET_CODE = 1;\n");
  edit(project, "src/hello.ts", "export const SECRET_CODE = 2;\nmore();\n");
  edit(project, "other.ts", "export {};\n");
  const [criterion] = readGraph(db, project.root, promptId).prompts[0]?.steps[0]?.criteria ?? [];
  finishStep(db, SESSION, plan.id("greet"), [
    { id: criterion?.id ?? "", met: true, evidence: "SECRET_OUTPUT of the command" },
  ]);
  finishPrompt(db, promptId, { kind: "completed", answer: "SECRET_ANSWER" });
  return { promptId, ...plan };
}

/** Another clone of the project, after a commit and a pull. */
function clone({ root }: TestProject) {
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message", "Work");
  const copy = join(createFolder(), "clone");
  execFileSync("git", ["clone", "--quiet", root, copy]);
  const db = openProjectDb(copy);
  onTestFinished(() => db.close());
  return { root: copy, db };
}

describe("writing", () => {
  test("a finished prompt goes to its own file, without code, answers or evidence", () => {
    const project = createProject({ git: true });
    const { promptId, id } = finished(project);
    exportHistory(project.db, project.root);
    expect(files(project.root)).toEqual([`${promptId}.json`]);
    expect(read(project.root, promptId)).toMatchObject({
      format: 1,
      id: promptId,
      number: 1,
      text: "Greet the user, and keep the API",
      source: "terminal",
      status: "interrupted",
      plans: [
        {
          status: "approved",
          steps: [
            {
              id: id("greet"),
              quote: { start: 0, end: 14 },
              scope: ["src/**"],
              status: "done",
              criteria: [{ text: "Says hello", met: true }],
            },
            { title: "left out", status: "skipped" },
            { title: "after", status: "approved", dependsOn: [id("greet")] },
          ],
        },
      ],
      changes: [
        {
          file: "src/hello.ts",
          operation: "created",
          step: id("greet"),
          outOfScope: false,
          added: 3,
          removed: 1,
        },
        { file: "other.ts", operation: "created", outOfScope: true, added: 1, removed: 0 },
      ],
    });
    expect(readFileSync(join(folder(project.root), `${promptId}.json`), "utf8")).not.toMatch(
      /SECRET|more\(\)|evidence|patch|answer/,
    );
  });

  test("a prompt that goes on is not written, and git sees nothing else", () => {
    const project = createProject({ git: true });
    project.prompt();
    exportHistory(project.db, project.root);
    expect(files(project.root)).toEqual([]);
    const { promptId } = finished(project);
    exportHistory(project.db, project.root);
    git(project.root, "add", "--all");
    const staged = git(project.root, "diff", "--cached", "--name-only", "--", ".trama");
    expect(staged.trim().split("\n")).toEqual([
      ".trama/.gitignore",
      ".trama/config.json",
      ...listPrompts(project.db, { limit: 9 })
        .map(({ id }) => `.trama/history/${id}.json`)
        .sort(),
    ]);
    expect(files(project.root)).toContain(`${promptId}.json`);
  });

  test("it changes only when the prompt says something else", () => {
    const { root, db, prompt, propose, approve } = createProject({ git: true });
    const promptId = prompt();
    const plan = propose([step("work", { scope: ["src/**"] })]);
    approve(plan.planId);
    // Before the step starts, so nothing explains the change.
    const at = { root, sessionId: SESSION, toolUseId: "loose", file: "loose.ts" };
    snapshotFile(db, at);
    writeFile(root, "loose.ts", "x\n");
    recordToolChanges(db, at);
    finishPrompt(db, promptId, { kind: "completed", answer: null });
    exportHistory(db, root);
    const [change] = readGraph(db, root, promptId).prompts[0]?.changes ?? [];
    expect(read(root, promptId).changes).toMatchObject([{ step: null }]);

    const before = statSync(join(folder(root), `${promptId}.json`)).mtimeMs;
    reviewChanges(db, [change?.id ?? ""], true);
    exportHistory(db, root);
    expect(statSync(join(folder(root), `${promptId}.json`)).mtimeMs).toBe(before);

    assignChange(db, change?.id ?? "", plan.id("work"));
    exportHistory(db, root);
    expect(read(root, promptId).changes).toMatchObject([
      { step: plan.id("work"), outOfScope: true },
    ]);
    expect(readdirSync(join(root, ".trama/local")).filter((file) => file.endsWith("tmp"))).toEqual(
      [],
    );
  });

  test("what the user undid is marked, apart from what is still there", () => {
    const project = createProject({ git: true });
    const { root, db } = project;
    const promptId = project.prompt();
    const plan = project.propose([step("work"), step("gone")]);
    project.approve(plan.planId);
    startStep(db, SESSION, plan.id("work"));
    for (const content of ["1\n", "1\n2\n"]) edit(project, "half.ts", content);
    finish(db, plan.id("work"));
    startStep(db, SESSION, plan.id("gone"));
    edit(project, "gone.ts", "x\n");
    finish(db, plan.id("gone"));
    finishPrompt(db, promptId, { kind: "completed", answer: null });
    exportHistory(db, root);
    expect(JSON.stringify(read(root, promptId))).not.toContain("undone");

    const [, last, gone] = readGraph(db, root, promptId).prompts[0]?.changes ?? [];
    undoChanges(db, root, [last?.id ?? "", gone?.id ?? ""]);
    exportHistory(db, root);
    const undone = [
      { file: "half.ts", operation: "created", added: 1 },
      { file: "half.ts", operation: "modified", added: 1, undone: true },
      { file: "gone.ts", operation: "created", added: 1, undone: true },
    ];
    expect(read(root, promptId).changes).toMatchObject(undone);

    const copy = clone(project);
    importHistory(copy.db, copy.root);
    expect(readGraph(copy.db, copy.root, null).prompts[0]?.changes).toMatchObject([
      { file: "half.ts", undone: false },
      { file: "half.ts", undone: true },
      { file: "gone.ts", undone: true },
    ]);
    // Its code is not in the project, so no plan here can count on it either.
    recordPrompt(copy.db, { sessionId: SESSION, runId: null, text: "Work that is gone" });
    expect(relatedSteps(copy.db, SESSION).map(({ title }) => title)).toEqual(["work"]);
  });

  test("what ends while the history is off never gets into it", () => {
    const project = createProject({ git: true });
    const config = (history: boolean) =>
      writeFile(project.root, ".trama/config.json", JSON.stringify({ history }));
    config(false);
    const { promptId } = finished(project);
    exportHistory(project.db, project.root);
    expect(files(project.root)).toEqual([]);

    config(true);
    const next = project.prompt("Something else");
    finishPrompt(project.db, next, { kind: "completed", answer: null });
    finishPrompt(project.db, promptId, { kind: "completed", answer: null });
    exportHistory(project.db, project.root);
    expect(files(project.root)).toEqual([`${next}.json`]);
  });
});

describe("reading", () => {
  test("another clone shows the same prompt, without its code", () => {
    const project = createProject({ git: true });
    const { promptId, id } = finished(project);
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    expect(importHistory(db, root)).toEqual([]);

    const original = readGraph(project.db, project.root, promptId).prompts[0];
    const [copy] = readGraph(db, root, null).prompts;
    expect(copy).toMatchObject({
      id: promptId,
      number: 1,
      text: original?.text,
      status: "interrupted",
      source: "terminal",
      createdAt: original?.createdAt,
      finishedAt: original?.finishedAt,
      imported: true,
      resumable: false,
      answer: null,
    });
    const comparable = original?.steps.map(({ planId: _, criteria, ...other }) => ({
      ...other,
      criteria: criteria.map(({ text, met }) => ({ text, met, evidence: null })),
    }));
    expect(
      copy?.steps.map(({ planId: _, criteria, ...other }) => ({
        ...other,
        criteria: criteria.map(({ id: __, ...rest }) => rest),
      })),
    ).toEqual(comparable);
    expect(copy?.changes).toMatchObject([
      { file: "src/hello.ts", stepId: id("greet"), added: 3, removed: 1 },
      { file: "other.ts", stepId: id("greet"), outOfScope: true },
    ]);
    expect(readChangeContent(db, copy?.changes[0]?.id ?? "")).toEqual({
      patch: null,
      before: null,
      after: null,
      skippedReason: "imported",
    });

    // Once is enough, and what came from the history does not go back to it.
    rmSync(join(folder(root), `${promptId}.json`));
    importHistory(db, root);
    exportHistory(db, root);
    expect(files(root)).toEqual([]);
    expect(listPrompts(db, { limit: 9 })).toHaveLength(1);
  });

  test("a plan of an older version, whose steps have no criteria", () => {
    const project = createProject({ git: true });
    const { promptId } = finished(project);
    project.db.exec("DELETE FROM criteria");
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    expect(importHistory(db, root)).toEqual([]);
    const steps = readGraph(db, root, promptId).prompts[0]?.steps;
    expect(steps?.map(({ title, criteria }) => [title, criteria])).toEqual([
      ["greet", []],
      ["left out", []],
      ["after", []],
    ]);
  });

  test("a number that is taken gives way, and the order is still the one of the prompts", () => {
    const project = createProject({ git: true });
    const { promptId } = finished(project);
    exportHistory(project.db, project.root);
    const other = createProject();
    const own = other.prompt("Sent on another branch");
    writeFile(
      other.root,
      `.trama/history/${promptId}.json`,
      readFileSync(join(folder(project.root), `${promptId}.json`)),
    );
    importHistory(other.db, other.root);
    expect(listPrompts(other.db, { limit: 9 }).map(({ id, number }) => [id, number])).toEqual([
      [own, 1],
      [promptId, 2],
    ]);
    expect(listPrompts(other.db, { before: own, limit: 9 }).map(({ id }) => id)).toEqual([
      promptId,
    ]);
  });

  test("a step may depend on one of an earlier prompt", () => {
    const project = createProject({ git: true });
    const { id } = finished(project);
    const later = project.prompt("Go on");
    const plan = project.propose([step("next", { depends_on: [id("greet")] })]);
    project.approve(plan.planId);
    finishPrompt(project.db, later, { kind: "completed", answer: null });
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    importHistory(db, root);
    expect(readGraph(db, root, later)).toMatchObject({
      prompts: [{ number: 2, steps: [{ dependsOn: [id("greet")] }] }],
      externalSteps: [{ id: id("greet"), promptNumber: 1 }],
    });
  });

  test("an approval in a file authorises nothing", () => {
    const project = createProject({ git: true });
    const { promptId, id } = finished(project);
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    // What someone who can push to the repository could try.
    const forged = read(root, promptId);
    for (const { steps } of forged.plans) {
      for (const other of steps) Object.assign(other, { status: "running", scope: ["**"] });
    }
    writeFileSync(join(folder(root), `${promptId}.json`), JSON.stringify(forged));
    expect(importHistory(db, root)).toEqual([]);

    const victim = createSession(db);
    for (const title of ["greet", "left out", "after"]) {
      expect(() => startStep(db, victim, id(title))).toThrow(/did not approve it here/);
      expect(() => finishStep(db, victim, id(title), [])).toThrow(/did not approve it here/);
    }
    expect(activeStep(db, victim)).toBeNull();
    // Unfinished work of somebody else is not offered, and nothing can wait for it.
    expect(relatedSteps(db, victim)).toEqual([]);
  });

  test.each<[string, (prompt: Record<string, unknown>) => unknown, RegExp]>([
    ["is not JSON", () => "{", /JSON/],
    ["is of another format", (prompt) => ({ ...prompt, format: 2 }), /format/],
    ["has another id", (prompt) => ({ ...prompt, id: "0".repeat(26) }), /name of the file/],
    ["is not finished", (prompt) => ({ ...prompt, status: "awaiting_approval" }), /status/],
    ["is huge", (prompt) => ({ ...prompt, text: "x".repeat(5_000_000) }), /too large/],
  ])("a file that %s is left out, and the others are not", (_, change, problem) => {
    const project = createProject({ git: true });
    const { promptId } = finished(project);
    const next = project.prompt("Another one");
    finishPrompt(project.db, next, { kind: "completed", answer: null });
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    const changed = change(read(root, promptId));
    writeFileSync(
      join(folder(root), `${promptId}.json`),
      typeof changed === "string" ? changed : JSON.stringify(changed),
    );
    expect(importHistory(db, root)).toEqual([
      { file: `${promptId}.json`, problem: expect.stringMatching(problem) },
    ]);
    expect(getPrompt(db, promptId)).toBeNull();
    expect(getPrompt(db, next)).not.toBeNull();
  });

  test("words outside the prompt are never highlighted, and circles are refused", () => {
    const project = createProject({ git: true });
    const { promptId, id } = finished(project);
    exportHistory(project.db, project.root);
    const { root, db } = clone(project);
    const file = read(root, promptId);
    file.plans[0].steps[0].dependsOn = [id("after")];
    writeFileSync(join(folder(root), `${promptId}.json`), JSON.stringify(file));
    expect(importHistory(db, root)).toMatchObject([{ problem: /circle/ }]);

    file.plans[0].steps[0].dependsOn = [];
    file.plans[0].steps[0].quote = { start: 3, end: 9_999 };
    writeFileSync(join(folder(root), `${promptId}.json`), JSON.stringify(file));
    expect(importHistory(db, root)).toEqual([]);
    expect(readGraph(db, root, promptId).prompts[0]?.steps[0]?.quote).toBeNull();
  });
});

function createSession(db: TestProject["db"]): string {
  registerSession(db, OTHER_SESSION, null);
  recordPrompt(db, { sessionId: OTHER_SESSION, runId: null, text: "Greet the user after work" });
  return OTHER_SESSION;
}
