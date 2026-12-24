import { existsSync } from "node:fs";
import { join } from "node:path";
import { enableProject } from "@trama/core";
import { expect, test } from "vitest";
import { hasStatus, open, openPlan, runInTerminal, type State, selected, until } from "./engine.ts";

test("a plan is approved in part, and only that part is done", async () => {
  const { root, controller, project, prompt, step, now, notified } =
    await openPlan("[complete] Go");
  await expect.poll(() => notified).toEqual(["P1 has a plan for you"]);
  controller.toggleStep(prompt.id, step("model"));
  await controller.approve();
  await until(project, hasStatus("done"));
  expect(now()?.steps.map(({ title, status }) => [title, status])).toEqual([
    ["model", "skipped"],
    ["route", "skipped"],
    ["docs", "done"],
  ]);
  expect(existsSync(join(root, "src"))).toBe(false);

  const [change] = now()?.changes ?? [];
  expect((await project.readChange(change?.id ?? "")).patch).toContain("+docs");
  await controller.review([change?.id ?? ""], true);
  await until(project, (state) => selected(state)?.changes[0]?.reviewed === true);
  expect(controller.store.get().error).toBeNull();
});

test("changes are asked for, and then the plan is rejected", async () => {
  const { controller, project, prompt, now, notified, send } = await openPlan("[revise] Go");
  controller.changeView(prompt.id, { feedback: "Use another name" });
  await controller.requestChanges(prompt);
  await until(project, (state) => selected(state)?.steps[0]?.title === "Use another name");
  expect(controller.viewOf(prompt.id).feedback).toBeNull();
  await controller.reject(now() ?? prompt);
  await until(project, hasStatus("rejected"));
  expect(controller.store.get().error).toBeNull();
  // Whoever rejects a plan knows that it ended.
  await send("[answer] And now?");
  await until(project, hasStatus("answered"));
  await expect.poll(() => notified.at(-1)).toBe("P2 has an answer");
  expect(notified.slice(0, -1)).toEqual(["P1 has a plan for you", "P1 has a plan for you"]);
});

test("a step is changed by its note, and the notes are gone after they are sent", async () => {
  const { controller, project, prompt, step, now } = await openPlan("[notes] Go");
  controller.setNote(prompt.id, step("route"), "Use another path");
  await controller.approve();
  expect(controller.viewOf(prompt.id).leavingNotes).toBe(true);
  expect(now()?.status).toBe("awaiting_approval");
  await controller.requestChanges(prompt);
  await until(project, (state) => selected(state)?.plans[0]?.revision === 2);
  expect(controller.viewOf(prompt.id).notes).toEqual({});
  expect(now()?.plans[0]?.revised?.steps.map(({ change }) => change)).toEqual([
    "same",
    "changed",
    "new",
  ]);
  expect(controller.store.get().error).toBeNull();
});

test("Claude stops before the end, and the user hears about it", async () => {
  const { controller, project, notified } = await openPlan("[lazy] Go");
  await controller.approve();
  await until(project, hasStatus("interrupted"));
  await expect.poll(() => notified.at(-1)).toBe("P1 stopped before the end");
});

test("a command is allowed and an edit out of the scope is denied", async () => {
  const { root, controller, project, notified } = await openPlan("[permissions] Go");
  await controller.approve();
  const request = async (toolName: string) => {
    const has = (state: State) => selected(state)?.permissions[0]?.toolName === toolName;
    return selected(await until(project, has))?.permissions[0];
  };
  const command = await request("Bash");
  expect(command?.input.command).toBe("echo generated > generated.txt");
  await controller.answerPermission(command?.id ?? "", true);
  const edit = await request("Write");
  expect(edit?.edit).toMatchObject({ file: "outside.txt", outOfScope: true });
  expect(edit?.edit?.patch).toContain("+outside");
  await controller.answerPermission(edit?.id ?? "", false);
  await until(project, hasStatus("done"));
  expect(existsSync(join(root, "generated.txt"))).toBe(true);
  expect(existsSync(join(root, "outside.txt"))).toBe(false);
  await expect
    .poll(() => notified)
    .toEqual([
      "P1 has a plan for you",
      "P1 asks for permission",
      "P1 asks for permission",
      "P1 is done",
    ]);
});

test("a change outside the plan appears, and a reply goes on with the conversation", async () => {
  const { controller, project, send } = await open();
  await send("[unplanned] Go");
  const first = selected(
    await until(project, ({ graphs, selectedId }) => {
      const prompt = graphs[selectedId ?? ""];
      return prompt !== undefined && prompt.finishedAt !== null && prompt.changes.length > 0;
    }),
  );
  expect(first?.changes).toMatchObject([{ file: "sneaky.txt", stepId: null }]);
  if (!first) return;
  controller.changeView(first.id, { reply: "[resumed] And now?" });
  await controller.reply(first);
  const state = await until(project, hasStatus("answered"));
  expect(selected(state)).toMatchObject({ sessionId: first.sessionId, number: 2 });
  expect(selected(state)?.answer).toMatch(/^resumed/);
  await controller.showAll();
  expect(Object.keys(project.store.get().graphs)).toHaveLength(2);
});

test("images reach Claude with a prompt and with a reply, and come back to be edited", async () => {
  const { controller, project, send } = await open();
  // Larger than what goes into one call of a function, and every byte that there is.
  const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 256);
  const [first, second] = [bytes, bytes.slice(1)].map(
    (data) => new Blob([data], { type: "image/png" }),
  ) as [Blob, Blob];
  const answerOf = (data: Uint8Array) => `image/png ${Buffer.from(data).toString("base64")}`;
  await controller.images.replace(controller.promptBox(), [first]);
  await send("[images] Like this");
  const prompt = selected(await until(project, hasStatus("answered")));
  expect(prompt).toMatchObject({ images: 1, answer: answerOf(bytes) });
  expect(controller.images.of(controller.promptBox())).toEqual([]);
  if (!prompt) return;

  const box = { reply: prompt.id };
  await controller.images.replace(box, [second]);
  controller.changeView(prompt.id, { reply: "[images] And this?" });
  await controller.reply(prompt);
  const reply = selected(
    await until(project, (state) => selected(state)?.number === 2 && hasStatus("answered")(state)),
  );
  expect(reply?.answer).toBe(answerOf(bytes.slice(1)));
  expect(controller.images.of(box)).toEqual([]);

  await controller.editAgain(prompt);
  const [back] = controller.images.of(controller.promptBox());
  expect(new Uint8Array((await back?.image.arrayBuffer()) ?? [])).toEqual(bytes);
  expect(controller.store.get()).toMatchObject({ error: null, tab: "prompt" });
});

test.each(["before", "after"])(
  "a project turned on in the terminal %s the app opens it is approved in the app",
  async (order) => {
    const { root, controller, project, notified } = await open({ enabled: order === "before" });
    if (order === "after") enableProject(root, { history: true });
    const ended = runInTerminal(root, "[complete] Go");
    await expect.poll(() => notified, { timeout: 20_000 }).toEqual(["P1 has a plan for you"]);
    controller.setTab("graph");
    await until(project, hasStatus("awaiting_approval"));
    await controller.approve();
    await ended;
    const state = await until(project, hasStatus("done"));
    expect(selected(state)).toMatchObject({ source: "terminal", answer: "All done." });
    await expect.poll(() => notified.at(-1)).toBe("P1 is done");
    expect(state.view?.enabled).toBe(true);
    expect(existsSync(join(root, "src/route.txt"))).toBe(true);
  },
);

test("with 60 steps, what Claude does arrives in less than a second", async () => {
  const { controller, project, now } = await openPlan("[large] Go");
  const id = project.store.get().selectedId ?? "";
  for (const count of [20, 40, 60]) {
    await until(
      project,
      (state) => selected(state)?.steps.length === count && hasStatus("awaiting_approval")(state),
    );
    // One chain of the last plan is enough to measure. The others leave with their first step.
    const others = count === 60 ? [45, 50, 55] : [];
    for (const index of others) controller.toggleStep(id, now()?.steps[index]?.id ?? "");
    await controller.approve();
  }
  const delays = new Map<string, number>();
  const stop = project.store.subscribe(() => {
    for (const { id, startedAt } of now()?.steps ?? []) {
      if (startedAt && !delays.has(id)) delays.set(id, Date.now() - startedAt);
    }
  });
  await until(project, (state) => selected(state)?.finishedAt !== null);
  stop();
  expect(delays.size).toBe(5);
  expect(Math.max(...delays.values())).toBeLessThan(1_000);
});
