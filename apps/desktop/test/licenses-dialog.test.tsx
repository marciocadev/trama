// @vitest-environment jsdom
import "./setup.ts";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { BackendError } from "../src/lib/backend.ts";

async function open(readLicenses: () => Promise<string>) {
  const { backend, storage } = createDemo(null);
  const controller = new Controller({ ...backend, readLicenses }, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Trama menu" }));
  await user.click(screen.getByRole("menuitem", { name: "Licenses…" }));
  return { user, controller, dialog: screen.getByRole("dialog", { name: "Licenses" }) };
}

test("the menu shows the licenses, and closing them goes back to the app", async () => {
  const { user, controller, dialog } = await open(async () => "react 19 (MIT)");
  expect(await screen.findByText("react 19 (MIT)")).toBeTruthy();

  // The app is behind the dialog, so its shortcuts wait.
  await user.keyboard("{Control>}2{/Control}");
  expect(controller.store.get().tab).toBe("prompt");

  await user.click(screen.getByRole("button", { name: "Close the licenses" }));
  expect(dialog.isConnected).toBe(false);
  await user.keyboard("{Control>}2{/Control}");
  expect(controller.store.get().tab).toBe("graph");
});

test("a file that cannot be read says why", async () => {
  await open(async () => {
    throw new BackendError("internal", "The file is not there.");
  });
  expect(await screen.findByText("The file is not there.")).toBeTruthy();
});
