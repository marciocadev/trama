import { existsSync, readFileSync } from "node:fs";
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
  const { controller, project, send } = await open();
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
});

test("a usage limit is told apart from other failures", async () => {
  const { project, send } = await open();
  await send("[limit]");
  const state = await until(project, hasStatus("failed"));
  expect(selected(state)?.failure?.code).toBe("usage_limit");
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
