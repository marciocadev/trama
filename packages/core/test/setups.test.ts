import { describe, expect, test } from "vitest";
import {
  createAppPrompt,
  type Db,
  finishPrompt,
  getPrompt,
  readGraph,
  recordAuto,
  recordRan,
  setupsOf,
  touchedSince,
} from "../src/index.ts";
import { createProject, SESSION } from "./project.ts";

const HIGH = { model: "claude-opus-5-5", effort: "high" };
const MAX = { ...HIGH, effort: "max" };

function ran(db: Db, promptId: string, setup: typeof HIGH): void {
  const prompt = getPrompt(db, promptId);
  if (prompt) recordRan(db, prompt, setup);
}

describe("the model and the level of a prompt", () => {
  test("keep what the user chose, also when it was nothing", () => {
    const { db } = createProject();
    const chosen = { model: "opus", effort: "max", auto: true };
    expect(setupsOf(db, createAppPrompt(db, SESSION, "One", chosen))).toEqual({
      chosen,
      ran: [],
      auto: null,
    });
    expect(setupsOf(db, createAppPrompt(db, SESSION, "Two"))).toEqual({
      chosen: { model: null, effort: null, auto: false },
      ran: [],
      auto: null,
    });
  });

  test("of the terminal have no choice, because nobody knows it", () => {
    const { db, root, prompt } = createProject();
    ran(db, prompt(), HIGH);
    expect(readGraph(db, root, null).prompts[0]).toMatchObject({ chosen: null, ran: [HIGH] });
  });

  test("are written when they change, in order, and each time the app is told", () => {
    const { db, prompt } = createProject();
    const promptId = prompt();
    const changes = [HIGH, HIGH, MAX, MAX, HIGH].map((setup) => {
      const { touched } = touchedSince(db, 0);
      ran(db, promptId, setup);
      return touchedSince(db, touched).prompts.length;
    });
    expect(changes).toEqual([1, 0, 1, 0, 1]);
    expect(setupsOf(db, promptId).ran).toEqual([HIGH, MAX, HIGH]);
  });

  test("do not change after the end of the prompt", () => {
    const { db, prompt } = createProject();
    const promptId = prompt();
    ran(db, promptId, HIGH);
    finishPrompt(db, promptId, { kind: "completed", answer: "Done" });
    ran(db, promptId, MAX);
    expect(setupsOf(db, promptId).ran).toEqual([HIGH]);
  });

  test("say whether auto mode was on, and what an earlier Trama wrote did not choose it", () => {
    const { db } = createProject();
    const promptId = createAppPrompt(db, SESSION, "One");
    const prompt = getPrompt(db, promptId);
    if (!prompt) throw new Error("No prompt");
    recordAuto(db, prompt, false);
    recordAuto(db, prompt, true);
    db.prepare("UPDATE events SET detail = ? WHERE kind = 'prompt.chosen'").run(
      JSON.stringify({ model: "opus", effort: null }),
    );
    expect(setupsOf(db, promptId)).toMatchObject({ chosen: { auto: false }, auto: true });
  });

  test("need no new version of the database", () => {
    const { db } = createProject();
    // Version 0.4.0 refuses a greater one.
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
  });
});
