/** The undo of the page with the real engine, over real files. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openProjectDb, recordPrompt } from "@trama/core";
import { expect, test } from "vitest";
import { writeFile } from "../../../packages/core/test/project.ts";
import { hasStatus, openPlan, selected, until } from "./engine.ts";

async function finish() {
  const app = await openPlan("[complete] Add a greeting");
  const { root, controller, project } = app;
  await controller.approve();
  const prompt = selected(await until(project, hasStatus("done")));
  return {
    ...app,
    ids: prompt?.changes.map(({ id }) => id) ?? [],
    undoing: () => controller.store.get().undoing,
    has: (file: string) => existsSync(join(root, file)),
  };
}

test("a file that changes while the question is open stops the undo, and the list says it", async () => {
  const { root, controller, project, ids, undoing, has } = await finish();
  await controller.askToUndo("S1", ids);
  expect(undoing()?.plan.files.map(({ file, action }) => [file, action])).toEqual([
    ["docs/docs.txt", "delete"],
    ["src/model.txt", "delete"],
    ["src/route.txt", "delete"],
  ]);
  writeFile(root, "src/model.txt", "mine\n");
  await controller.undo();
  expect(undoing()?.problem).toMatch(/"src\/model.txt" changed since. Nothing was undone/);
  expect(undoing()?.plan.files[1]).toMatchObject({ action: "keep", conflict: "edited" });
  expect(has("docs/docs.txt")).toBe(true);

  controller.dismissUndo();
  const [model, ...others] = ids;
  await controller.askToUndo("S2", others);
  await controller.undo();
  expect(undoing()).toBeNull();
  await until(project, (state) => selected(state)?.changes.at(-1)?.undone === true);
  expect(has("docs/docs.txt")).toBe(false);
  expect(readFileSync(join(root, "src/model.txt"), "utf8")).toBe("mine\n");
  expect(selected(project.store.get())?.changes[0]).toMatchObject({ id: model, undone: false });
});

test("a terminal that is gone does not hold the files for ever", async () => {
  const { root, controller, ids, undoing, has } = await finish();
  const db = openProjectDb(root);
  recordPrompt(db, { sessionId: "terminal", runId: null, text: "Lost" });
  db.close();
  await controller.askToUndo("S1", ids);
  expect(undoing()?.plan.running).toMatchObject({ number: 2, source: "terminal" });
  await controller.undo();
  expect(undoing()?.problem).toMatch(/P2 is not over yet/);
  expect(has("src/model.txt")).toBe(true);
  await controller.closeRunning();
  expect(undoing()).toMatchObject({ problem: null, plan: { running: null } });
  await controller.undo();
  expect(undoing()).toBeNull();
  expect(has("src/model.txt")).toBe(false);
});
