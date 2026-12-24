// @vitest-environment jsdom
import "./setup.ts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { type Backend, BackendError } from "../src/lib/backend.ts";

// The colours cut the lines of a diff into parts, and `diff.test.tsx` is about them.
vi.mock("../src/features/code/monaco.ts", () => ({ tokenize: async () => null }));

const FILE = "src/routes/reset.ts";

/** The diff of one file, on a computer with three editors. */
async function openDiff(changes: Partial<Backend> = {}) {
  const { backend, storage } = createDemo("done", 0.05);
  const openFile = vi.fn<Backend["openFile"]>(async () => {});
  const controller = new Controller({ ...backend, openFile, ...changes }, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}2{/Control}");
  await screen.findByRole("complementary", { name: "Detail" });
  fireEvent.click(screen.getByRole("group", { name: /^S2/ }));
  await user.click(await screen.findByRole("button", { name: /reset\.ts/ }));
  const diff = within(await screen.findByRole("region", { name: `Changes in ${FILE}` }));
  const press = () => user.click(diff.getByRole("button", { name: "Open in editor" }));
  return { user, controller, storage, openFile, diff, press };
}

const dialog = () => screen.getByRole("dialog", { name: "Choose your editor" });
const isClosed = () => expect(screen.queryByRole("dialog")).toBeNull();
const use = () => screen.getByRole("button", { name: "Use this editor" });

test("the first use asks for the editor, and the next ones do not", async () => {
  const { user, controller, storage, openFile, press } = await openDiff();
  const root = controller.store.get().project?.root ?? "";
  await press();
  expect(openFile).not.toHaveBeenCalled();
  await user.click(await within(dialog()).findByRole("radio", { name: "Cursor" }));
  // The app is behind the dialog, so its shortcuts wait.
  await user.keyboard("{Control>}1{/Control}");
  expect(controller.store.get().tab).toBe("graph");
  await user.click(use());
  isClosed();
  const cursor = expect.objectContaining({ name: "Cursor", args: ["--goto", "{file}:{line}"] });
  await waitFor(() =>
    expect(openFile.mock.calls).toEqual([[root, FILE, expect.any(Number), cursor]]),
  );

  await press();
  await waitFor(() => expect(openFile).toHaveBeenCalledTimes(2));
  isClosed();
  // It is still there after the app closes.
  expect(new Controller(createDemo(null).backend, storage).store.get().settings.editor).toEqual(
    cursor,
  );
});

test("closing the question opens nothing and changes nothing", async () => {
  const { user, controller, openFile, press } = await openDiff();
  await press();
  await screen.findByRole("radio", { name: "Cursor" });
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  isClosed();
  expect(controller.store.get().settings.editor).toBeNull();
  expect(openFile).not.toHaveBeenCalled();
});

test("the menu changes the editor to a command, and opens nothing", async () => {
  const { user, controller, openFile } = await openDiff();
  const choose = async () => {
    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Editor…" }));
    await screen.findByRole("radio", { name: "Cursor" });
  };
  await choose();
  await user.click(screen.getByRole("radio", { name: "Another program" }));
  const box = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Command of the editor" });
  await user.type(box(), "nothing{Enter}");
  expect(await screen.findByText(/did not find the program nothing/)).toBeTruthy();
  await user.clear(box());
  await user.type(box(), "mate -w{Enter}");
  await waitFor(isClosed);
  expect(controller.store.get().settings.editor).toMatchObject({
    name: "mate",
    args: ["-w", "{file}"],
  });
  expect(openFile).not.toHaveBeenCalled();

  await choose();
  expect(box().value).toBe("mate -w");
});

test("an editor that is gone is asked for again, and then the file opens", async () => {
  const openFile = vi
    .fn<Backend["openFile"]>()
    .mockRejectedValueOnce(new BackendError("editor_missing", "Trama did not find the editor."))
    .mockResolvedValue();
  const { user, press } = await openDiff({ openFile });
  await press();
  await user.click(await screen.findByRole("radio", { name: "Cursor" }));
  await user.click(use());
  expect(await screen.findByText(/did not find Cursor/)).toBeTruthy();
  await user.click(await screen.findByRole("radio", { name: "WebStorm" }));
  await user.click(use());
  await waitFor(() => expect(openFile).toHaveBeenCalledTimes(2));
  expect(openFile.mock.calls[1]?.[3]).toMatchObject({ name: "WebStorm" });
  isClosed();
});

test("other failures are shown", async () => {
  const message = "The editor stopped with an error (exit status: 1).";
  const { user, press } = await openDiff({
    openFile: async () => {
      throw new BackendError("editor_failed", message);
    },
  });
  await press();
  await screen.findByRole("radio", { name: "Cursor" });
  await user.click(use());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(message));
});

test("a file that is gone turns the button off and says why, until it is back", async () => {
  const message = "This file is no longer in the project.";
  let gone = true;
  const { diff } = await openDiff({
    checkFile: async () => {
      if (gone) throw new BackendError("file_missing", message);
    },
  });
  const button = () => diff.getByRole<HTMLButtonElement>("button", { name: "Open in editor" });
  await waitFor(() => expect(button().disabled).toBe(true));
  expect(button().title).toBe(message);
  gone = false;
  act(() => void window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(button().disabled).toBe(false));
});
