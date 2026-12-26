import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Request } from "@trama/core/protocol";
import { expect, test } from "vitest";
import { hasStatus, open, REPOSITORY, selected, until } from "./engine.ts";

test("a prompt goes from the box to the answer", async () => {
  const { root, project, send } = await open();
  expect(existsSync(join(root, ".trama"))).toBe(false);
  await send("[answer] What is this?");
  const state = await until(project, hasStatus("answered"));
  expect(selected(state)?.answer).toBeTruthy();
  expect(state.live).toEqual({});
  expect(state.prompts).toMatchObject([{ number: 1, status: "answered" }]);
});

test("a prompt that waits for approval is counted and can be cancelled", async () => {
  const { controller, project, send, notified } = await open();
  await send("[complete] Add a greeting");
  await send("[answer] And then?");
  const queued = project.store.get().selectedId;
  expect(selected(project.store.get())?.status).toBe("queued");
  const [, first] = project.store.get().prompts;
  controller.showPrompt(first?.id ?? "");
  await until(project, hasStatus("awaiting_approval"));
  await controller.cancel();
  await until(project, hasStatus("interrupted"));
  controller.showPrompt(queued ?? "");
  await until(project, hasStatus("answered"));
  // Nothing about the first one, because the user is who stopped it.
  await expect.poll(() => notified).toEqual(["P1 has a plan for you", "P2 has an answer"]);
});

test("a usage limit is told apart from other failures", async () => {
  const { project, send, notified } = await open();
  await send("[limit]");
  const state = await until(project, hasStatus("failed"));
  expect(selected(state)?.failure?.code).toBe("usage_limit");
  await send("[crash]");
  await until(project, hasStatus("failed"));
  await expect.poll(() => notified).toEqual(["P1 reached the usage limit", "P2 failed"]);
});

test("prompts that ended before are not news", async () => {
  const first = await open();
  await first.send("[answer] What is this?");
  await until(first.project, hasStatus("answered"));
  await expect.poll(() => first.notified).toEqual(["P1 has an answer"]);
  await first.stop();
  await first.controller.reconnect();
  await until(first.project, ({ connection }) => connection === "ready");

  // The same history, as a colleague gets it with a pull while the app is open.
  const second = await open({ enabled: true });
  const history = ".trama/history";
  cpSync(join(first.root, history), join(second.root, history), { recursive: true });
  await second.controller.refresh();
  await until(second.project, hasStatus("answered"));

  for (const { project, send, notified } of [first, second]) {
    const before = notified.length;
    await send("[answer] And now?");
    await until(project, hasStatus("answered"));
    await expect.poll(() => notified.slice(before)).toEqual(["P2 has an answer"]);
  }
});

test("after the engine dies, the user can reconnect and nothing is lost", async () => {
  const { controller, project, send, stop } = await open();
  await send("[hang]");
  await until(project, ({ live }) => Object.values(live).some(({ text }) => text !== ""));
  await stop("SIGKILL");
  await until(project, ({ connection }) => connection === "offline");
  await controller.submit();
  await controller.reconnect();
  const state = await until(project, hasStatus("interrupted"));
  expect(state).toMatchObject({ connection: "ready", problem: null });
});

test("closing a project stops its prompt, and it can be opened again at once", async () => {
  const { root, controller, project, send, notified } = await open();
  await send("[hang]");
  await until(project, ({ live }) => Object.values(live).some(({ text }) => text !== ""));
  controller.closeProject();
  expect(controller.store.get()).toMatchObject({ project, closing: { root, prompts: [1] } });
  controller.answerClosing(true);
  expect(controller.store.get()).toMatchObject({
    project: null,
    closing: null,
    settings: { projects: [root], open: [] },
  });

  // Without waiting: the first engine still has the database, and Claude to stop.
  await controller.openProject(root);
  const again = controller.store.get().project;
  if (!again) throw new Error("The project was not opened again");
  expect(again).not.toBe(project);
  await until(again, hasStatus("interrupted"));
  expect(again.store.get()).toMatchObject({ connection: "ready", problem: null });
  await send("[answer] What is this?");
  await until(again, hasStatus("answered"));
  await expect.poll(() => notified).toEqual(["P2 has an answer"]);
});

test("Rust accepts exactly the operations of the protocol", () => {
  const source = readFileSync(join(REPOSITORY, "apps/desktop/src-tauri/src/engine.rs"), "utf8");
  const list = /const OPERATIONS[^=]*= \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  const accepted = [...list.matchAll(/"([^"]+)"/g)].map(([, op]) => op);
  expect(accepted).toEqual(Request.options.map(({ shape }) => shape.op.value));
});

test("the command of the settings checks a prompt, and nothing else is sent", async () => {
  const { root, controller, project, send } = await open();
  writeFileSync(join(root, "check.mjs"), "console.log('1 failed'); process.exitCode = 1;");
  await controller.setChecks({ command: "node check.mjs", minutes: 1, sends: false, attempts: 3 });
  await send("[complete] Add a greeting");
  await until(project, hasStatus("awaiting_approval"));
  await controller.approve();
  const state = await until(project, (now) => selected(now)?.checks?.status === "failed");
  expect(selected(state)?.checks).toMatchObject({ command: "node check.mjs", output: "1 failed" });
  expect(state.prompts).toHaveLength(1);
});
