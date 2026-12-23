import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { Worker } from "node:worker_threads";
import { expect, test } from "vitest";
import {
  dataVersion,
  enableProject,
  openProjectDb,
  RuleError,
  readConfig,
  touchedSince,
  transaction,
} from "../src/index.ts";
import { createFolder, createProject, step, writeFile } from "./project.ts";

const file = (root: string) => join(root, ".trama/local/trama.db");

test("the database survives being opened again and refuses a newer version", () => {
  const root = createFolder();
  enableProject(root, { history: false });
  openProjectDb(root).close();
  openProjectDb(root).close();
  const db = new DatabaseSync(file(root));
  db.exec("PRAGMA user_version = 999");
  db.close();
  expect(() => openProjectDb(root)).toThrow(/newer version/);
});

test("a damaged database is an error, not an empty project", () => {
  const root = createFolder();
  enableProject(root, { history: true });
  writeFileSync(file(root), "this is not a database, just text");
  expect(() => openProjectDb(root)).toThrow(/not a database/);
});

test("a failed transaction leaves nothing behind, inner ones included", () => {
  const { db, prompt } = createProject();
  expect(() =>
    transaction(db, () => {
      prompt("Inner");
      throw new RuleError("Outer failed");
    }),
  ).toThrow("Outer failed");
  expect(db.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(0);
  prompt("After");
  expect(db.prepare("SELECT count(*) AS n FROM prompts").get()?.n).toBe(1);
});

test("processes that start together create the database once and number prompts in order", async () => {
  const root = createFolder();
  enableProject(root, { history: true });
  const source = new URL("../src/index.ts", import.meta.url).href;
  const script = `
    const { openProjectDb, recordPrompt } = await import(${JSON.stringify(source)});
    const db = openProjectDb(${JSON.stringify(root)});
    for (let n = 0; n < 5; n += 1) {
      recordPrompt(db, { sessionId: String(process.pid), runId: null, text: "x" });
    }
    db.close();`;
  const codes = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      const closed = new Promise((resolve) => child.on("close", resolve));
      const errors = await text(child.stderr);
      return (await closed) === 0 ? 0 : errors;
    }),
  );
  expect(codes).toEqual([0, 0, 0, 0]);
  const db = openProjectDb(root);
  const row = db.prepare("SELECT count(*) AS n, max(number) AS last FROM prompts").get();
  db.close();
  expect({ ...row }).toEqual({ n: 20, last: 20 });
});

test("two processes can create the same database at the same instant", async () => {
  const folder = createFolder();
  const script = `
    const { workerData: { source, folder, arrived } } = require("node:worker_threads");
    import(source).then(({ openDb }) => {
      for (let round = 0; round < arrived.length; round += 1) {
        Atomics.add(arrived, round, 1);
        while (Atomics.load(arrived, round) < 2);
        openDb(folder + "/" + round + ".db").close();
      }
    });`;
  const workerData = {
    source: new URL("../src/db.ts", import.meta.url).href,
    folder,
    arrived: new Int32Array(new SharedArrayBuffer(4 * 40)),
  };
  const workers = [1, 2].map(() => new Worker(script, { eval: true, workerData }));
  try {
    await Promise.all(workers.map((worker) => once(worker, "exit")));
  } finally {
    // When one fails, the other would wait for it forever.
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
});

test("a write from another process says which prompt changed", () => {
  const { db, root, prompt, propose, approve } = createProject();
  const first = prompt("First");
  const { planId } = propose([step("a")]);
  prompt("Second");
  const { touched } = touchedSince(db, 0);
  const version = dataVersion(db);
  expect(touchedSince(db, touched).prompts).toEqual([]);

  const other = openProjectDb(root);
  other.prepare("UPDATE plans SET summary = 'New' WHERE id = ?").run(planId);
  other.close();
  expect(dataVersion(db)).not.toBe(version);
  expect(touchedSince(db, touched).prompts.map(({ id }) => id)).toEqual([first]);
  approve(planId);
  expect(touchedSince(db, touched).prompts.map(({ id }) => id)).toEqual([first]);
});

test("a broken config falls back to the defaults", () => {
  const root = createFolder();
  enableProject(root, { history: false });
  expect(readConfig(root)).toEqual({ history: false, ignore: [] });
  writeFile(root, ".trama/config.json", "{}");
  expect(readConfig(root)).toEqual({ history: true, ignore: [] });
  // What the user may have turned off must not be published.
  writeFile(root, ".trama/config.json", "{ not json");
  expect(readConfig(root)).toEqual({ history: false, ignore: [] });
});
