/** The command that checks a project, on every system: `sh`, or `cmd` on Windows. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { createFolder, writeFile } from "../../core/test/project.ts";
import { CommandRun, readable } from "../src/command.ts";

const isWindows = process.platform === "win32";

/** Runs a script in a new folder. The path has a space, as many have. */
function start(script: string, { command = "node check.mjs", limitMs = 30_000 } = {}) {
  const cwd = join(createFolder(), "my project");
  writeFile(cwd, "check.mjs", script);
  return { cwd, run: new CommandRun(command, { cwd, limitMs }) };
}

/** Starts another process, which writes to a file until somebody ends it. */
const ENDLESS = `
  import { spawn } from "node:child_process";
  const beat = "setInterval(() => require('fs').appendFileSync('beat.txt', '.'), 20)";
  spawn(process.execPath, ["-e", beat], { stdio: "inherit" });
  setInterval(() => {}, 1000);
  console.log("watching");
`;

const beats = (cwd: string) => {
  const file = join(cwd, "beat.txt");
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
};

async function expectNothingLeft(cwd: string) {
  const before = beats(cwd);
  expect(before).toBeGreaterThan(0);
  await sleep(500);
  expect(beats(cwd)).toBe(before);
}

describe("a command", () => {
  test("passes with what it wrote, in both outputs and without colours", async () => {
    const { run } = start(`
      console.log("\\u001b[32mall good\\u001b[0m");
      console.error("a warning");
    `);
    const result = await run.finished;
    expect(result).toMatchObject({ status: "passed", exitCode: 0, isCut: false });
    expect(result.output.split("\n").sort()).toEqual(["a warning", "all good"]);
  });

  test("fails with its code, also behind another one of the same line", async () => {
    const command = "node --version && node check.mjs";
    const { run } = start(`console.log("1 failed"); process.exitCode = 3;`, { command });
    const result = await run.finished;
    expect(result).toMatchObject({ status: "failed", exitCode: 3 });
    expect(result.output).toMatch(/^v\d+[\s\S]*1 failed$/);
  });

  test("that does not exist says so", async () => {
    const { run } = start("", { command: "trama-has-no-such-program --all" });
    const result = await run.finished;
    // `cmd` ends with 1, as a test that fails does. Its message is all there is.
    expect(result.status).toBe(isWindows ? "failed" : "not_found");
    expect(result.output).toContain("trama-has-no-such-program");
  });

  test("that asks for something gets no answer, and goes on", async () => {
    const { run } = start(`
      import { text } from "node:stream/consumers";
      console.log("read:" + (await text(process.stdin)));
    `);
    expect(await run.finished).toMatchObject({ status: "passed", output: "read:" });
  });

  test("ends at the limit, with everything that it started", async () => {
    const { cwd, run } = start(ENDLESS, { limitMs: 3_000 });
    const result = await run.finished;
    expect(result).toMatchObject({ status: "timed_out", exitCode: null, output: "watching" });
    await expectNothingLeft(cwd);
  });

  test("ends when the user stops it, with everything that it started", async () => {
    const { cwd, run } = start(ENDLESS);
    await expect.poll(() => beats(cwd), { timeout: 20_000 }).toBeGreaterThan(0);
    run.stop();
    expect(await run.finished).toMatchObject({ status: "stopped", exitCode: null });
    await expectNothingLeft(cwd);
  });

  test.skipIf(isWindows)("that ignores the request to stop is ended by force", async () => {
    const script = `process.on("SIGTERM", () => {});${ENDLESS}`;
    const { cwd, run } = start(script);
    await expect.poll(() => beats(cwd), { timeout: 20_000 }).toBeGreaterThan(0);
    run.stop();
    expect(await run.finished).toMatchObject({ status: "stopped" });
    await expectNothingLeft(cwd);
  });
});

describe("the output", () => {
  test("has the end of a long text, in whole lines", () => {
    const lines = Array.from({ length: 10_000 }, (_, index) => `line ${index}`);
    const { text, isCut } = readable(lines.join("\n"));
    expect(isCut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(32_000);
    expect(text).toMatch(/^line \d+\n/);
    expect(text).toMatch(/line 9999$/);
  });

  test("has a progress bar as it was at the end, and no control characters", () => {
    expect(readable("10%\r50%\r100%\r\ndone\u0007\r\n")).toEqual({
      text: "100%\ndone",
      isCut: false,
    });
  });
});
