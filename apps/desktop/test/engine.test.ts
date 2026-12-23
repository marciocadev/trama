import { cpSync, existsSync, readFileSync } from "node:fs";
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

test("Rust accepts exactly the operations of the protocol", () => {
  const source = readFileSync(join(REPOSITORY, "apps/desktop/src-tauri/src/engine.rs"), "utf8");
  const list = /const OPERATIONS[^=]*= \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  const accepted = [...list.matchAll(/"([^"]+)"/g)].map(([, op]) => op);
  expect(accepted).toEqual(Request.options.map(({ shape }) => shape.op.value));
});
