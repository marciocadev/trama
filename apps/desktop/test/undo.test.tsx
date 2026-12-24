// @vitest-environment jsdom
import "./setup.ts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";

// The colours cut the lines of a diff into parts, and `diff.test.tsx` is about them.
vi.mock("../src/features/code/monaco.ts", () => ({ tokenize: async () => null }));

function show(controller: Controller) {
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
}

/** The demonstration project, with a prompt that is done. */
async function open() {
  const { backend, storage } = createDemo("done", 0.05);
  const sent = vi.spyOn(backend, "send");
  const controller = new Controller(backend, storage);
  show(controller);
  const user = userEvent.setup();
  await user.keyboard("{Control>}2{/Control}");
  await screen.findByRole("complementary", { name: "Detail" });
  const applied = () =>
    sent.mock.calls.flatMap(([, request]) =>
      request.op === "undo.apply" ? [request.changeIds.length] : [],
    );
  return { user, controller, applied };
}

const node = (name: string | RegExp) => screen.getByRole("group", { name });
const detail = () => within(screen.getByRole("complementary", { name: "Detail" }));
const dialog = async (name: string) => within(await screen.findByRole("dialog", { name }));
const isClosed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("the question", () => {
  test("a step goes back only after the user reads what happens to its files", async () => {
    const { user, controller, applied } = await open();
    fireEvent.click(node(/^S1/));
    await user.click(detail().getByRole("button", { name: "Undo S1" }));
    const question = await dialog("Undo S1?");
    expect(question.getByRole("heading", { name: "Are deleted (1)" })).toBeTruthy();
    expect(question.getByText("src/reset/tokens.ts")).toBeTruthy();
    // The app is behind the question, so its shortcuts wait.
    await user.keyboard("{Control>}1{/Control}");
    expect(controller.store.get().tab).toBe("graph");
    await user.click(question.getByRole("button", { name: "Cancel" }));
    await isClosed();
    expect(applied()).toEqual([]);

    await user.click(detail().getByRole("button", { name: "Undo S1" }));
    await user.click((await dialog("Undo S1?")).getByRole("button", { name: "Undo 1 file" }));
    await isClosed();
    // Both edits of the file.
    expect(applied()).toEqual([2]);
    expect(await within(node(/^S1/)).findByText("Undone")).toBeTruthy();
    expect(within(node(/^S1/)).queryByText(/criteria/)).toBeNull();
    expect(detail().getAllByText("Undone")).toHaveLength(2);
    expect(detail().queryByRole("button", { name: "Undo S1" })).toBeNull();
  });

  test("the diff of a file that went back is still there, and says so", async () => {
    const { user } = await open();
    fireEvent.click(node(/^S1/));
    await user.click(detail().getByRole("button", { name: /tokens\.ts/ }));
    const diff = within(
      await screen.findByRole("region", { name: "Changes in src/reset/tokens.ts" }),
    );
    await user.click(diff.getByRole("button", { name: "Undo" }));
    const question = await dialog("Undo tokens.ts?");
    await user.click(question.getByRole("button", { name: "Undo 1 file" }));
    expect(await diff.findByText("Undone")).toBeTruthy();
    expect(diff.queryByRole("button", { name: /^Undo$|reviewed/i })).toBeNull();
    expect(await diff.findByText(/export function useToken/)).toBeTruthy();
  });

  test("a later step is in the way until it goes back too, and secrets stay", async () => {
    const { user, applied } = await open();
    fireEvent.click(node(/^S2/));
    await user.click(detail().getByRole("button", { name: "Undo S2" }));
    let question = await dialog("Undo S2?");
    expect(question.getByRole("heading", { name: "Changed since (1)" })).toBeTruthy();
    expect(question.getByText(/^S5 of P\d+ came later/)).toBeTruthy();
    expect(question.getByText(/may hold secrets/)).toBeTruthy();
    const confirm = () =>
      question.getByRole<HTMLButtonElement>("button", { name: /^Undo( \d.*)?$/ });
    expect(confirm().disabled).toBe(true);

    await user.click(question.getByRole("button", { name: /^Undo S5 of P\d+ too$/ }));
    question = await dialog("Undo S2 and S5 of P12?");
    expect(question.queryByText(/came later/)).toBeNull();
    await user.click(confirm());
    await isClosed();
    expect(applied()).toEqual([2]);
    expect(await within(node(/^S5/)).findByText("Undone")).toBeTruthy();
    // One of its files has no text to put back.
    expect(within(node(/^S2/)).getByText("Done")).toBeTruthy();
    expect(within(node(/^S2/)).getByText(/2 files · 1 undone/)).toBeTruthy();
    fireEvent.click(node(/^S2/));
    expect(detail().queryByRole("button", { name: "Undo S2" })).toBeNull();
  });

  test("a question that the user closed stays closed", async () => {
    const { user, controller } = await open();
    fireEvent.click(node(/^S2/));
    await user.click(detail().getByRole("button", { name: "Undo S2" }));
    await dialog("Undo S2?");
    const slow = controller.undoLaterToo();
    controller.dismissUndo();
    await slow;
    expect(controller.store.get()).toMatchObject({ undoing: null, error: null });

    await user.click(detail().getByRole("button", { name: "Undo S2" }));
    await dialog("Undo S2?");
    const { project } = controller.store.get();
    if (!project) throw new Error("There is no project");
    vi.spyOn(project, "undo").mockRejectedValueOnce(new Error("The disk is full."));
    const failing = controller.undo();
    controller.dismissUndo();
    await failing;
    expect(controller.store.get()).toMatchObject({ undoing: null, error: "The disk is full." });
  });

  test("the files outside the plan go back too", async () => {
    const { user } = await open();
    fireEvent.click(node("Outside the plan"));
    await user.click(detail().getByRole("button", { name: "Undo these changes" }));
    const question = await dialog("Undo these changes?");
    expect(question.getByText("This file is not text.")).toBeTruthy();
    await user.click(question.getByRole("button", { name: "Undo 1 file" }));
    expect(await within(node("Outside the plan")).findByText(/1 file changed/)).toBeTruthy();
    // What went back needs no explanation any more.
    expect(screen.queryByRole("button", { name: "Assign package-lock.json to a step" })).toBeNull();
    expect(screen.getByRole("button", { name: "Assign docs/flow.png to a step" })).toBeTruthy();
  });

  test("a prompt of a terminal that is gone can be closed", async () => {
    const { user, controller, applied } = await open();
    const project = controller.store.get().project;
    if (!project) throw new Error("There is no project");
    const plan = await project.previewUndo(
      Object.values(project.store.get().graphs)
        .flatMap(({ changes }) => changes)
        .filter(({ file }) => file === "src/reset/tokens.ts")
        .map(({ id }) => id),
    );
    const running = { id: "lost", number: 40, source: "terminal" as const };
    vi.spyOn(project, "previewUndo").mockResolvedValueOnce({ ...plan, running });
    const cancel = vi.spyOn(project, "cancel").mockResolvedValueOnce();
    fireEvent.click(node(/^S1/));
    await user.click(detail().getByRole("button", { name: "Undo S1" }));
    const question = await dialog("Undo S1?");
    expect(question.getByText(/P40 is still open in a terminal/)).toBeTruthy();
    const confirm = question.getByRole<HTMLButtonElement>("button", { name: "Undo 1 file" });
    expect(confirm.disabled).toBe(true);
    await user.click(question.getByRole("button", { name: "Close P40" }));
    expect(cancel).toHaveBeenCalledWith("lost");
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);
    await isClosed();
    expect(applied()).toEqual([2]);
  });
});
