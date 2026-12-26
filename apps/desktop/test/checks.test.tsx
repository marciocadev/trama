// @vitest-environment jsdom
import "./setup.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CheckRun, PromptGraph } from "@trama/core/protocol";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { PromptChecks } from "../src/features/checks/PromptChecks.tsx";
import { NO_CHECKS } from "../src/lib/checks.ts";
import { loadSettings } from "../src/lib/settings.ts";

const API = "/home/ana/code/my-api";

async function open(situation = "done", pace = 0.05) {
  const { backend, storage } = createDemo(situation, pace);
  const sent = vi.spyOn(backend, "send");
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}2{/Control}");
  await screen.findByRole("complementary", { name: "Detail" });
  const asked = (op: string) =>
    sent.mock.calls.flatMap(([, request]) => (request.op === op ? [request] : []));
  return { user, controller, storage, asked };
}
const checks = () => within(screen.getByRole("region", { name: "Checks" }));
const reply = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Continue this conversation" });

describe("the checks of a prompt", () => {
  test("say what failed, and the reply waits for the user", async () => {
    const { user, asked } = await open();
    expect(checks().getByText("Checks failed")).toBeTruthy();
    expect(checks().getByText(/^38 s, /)).toBeTruthy();
    expect(checks().getByText("Exit code 1")).toBeTruthy();
    expect(checks().getByText(/expected 200 to be 429/)).toBeTruthy();

    await user.type(reply(), "It is the limit.");
    await user.click(checks().getByRole("button", { name: "Ask Claude to fix it" }));
    await user.click(checks().getByRole("button", { name: "Ask Claude to fix it" }));
    expect(reply().value).toMatch(/^It is the limit\.\n\nMake the checks of this project pass: /);
    expect(reply().value.split("expected 200 to be 429")).toHaveLength(2);
    expect(asked("prompt.submit")).toEqual([]);
  });

  test("run again, and can be stopped", async () => {
    // Slow enough for them not to end by themselves.
    const { user } = await open("done", 100);
    await user.click(checks().getByRole("button", { name: "Run again" }));
    await user.click(await checks().findByRole("button", { name: "Stop" }));
    expect(await checks().findByText("Checks stopped")).toBeTruthy();
    await user.click(checks().getByRole("button", { name: "Run again" }));
    expect(await checks().findByText("Checking")).toBeTruthy();
    expect(checks().queryByRole("button", { name: "Run again" })).toBeNull();
  });

  test("run again, and there is nothing to fix when they pass", async () => {
    const { user } = await open();
    await user.click(checks().getByRole("button", { name: "Run again" }));
    expect(await checks().findByText("Checks passed")).toBeTruthy();
    expect(checks().queryByRole("button", { name: "Ask Claude to fix it" })).toBeNull();
  });

  const show = async (change: Partial<CheckRun> | null, more: Partial<PromptGraph> = {}) => {
    const { controller } = await open();
    const { graphs, selectedId } = controller.store.get().project?.store.get() ?? {};
    const prompt = graphs?.[selectedId ?? ""];
    if (!prompt?.checks) throw new Error("The demonstration has no checks");
    const shown = { ...prompt, ...more, checks: change && { ...prompt.checks, ...change } };
    const { container } = render(
      <ControllerProvider value={controller}>
        <PromptChecks prompt={shown} />
      </ControllerProvider>,
    );
    return within(container);
  };

  test("that took too long can go to Claude too", async () => {
    const slow = await show({ status: "timed_out", exitCode: null });
    expect(slow.getByText("Checks took too long")).toBeTruthy();
    expect(slow.getByRole("button", { name: "Ask Claude to fix it" })).toBeTruthy();
  });

  test("tell a missing program apart from a failure", async () => {
    const missing = await show({ status: "not_found", exitCode: 127 });
    expect(missing.getByText("Checks did not run")).toBeTruthy();
    expect(missing.getByText(/A program of this command was not found/)).toBeTruthy();
    expect(missing.queryByRole("button", { name: "Ask Claude to fix it" })).toBeNull();
  });

  test("of a prompt of the terminal only show the result", async () => {
    const shown = await show({ filesChanged: true }, { source: "terminal" });
    expect(shown.getByText("Checks failed")).toBeTruthy();
    expect(shown.getByText(/^Files changed before the checks ended/)).toBeTruthy();
    expect(shown.queryByRole("button", { name: "Ask Claude to fix it" })).toBeNull();
  });

  test("are not offered for a prompt that changed nothing", async () => {
    const shown = await show(null, { changes: [] });
    expect(shown.queryByRole("region", { name: "Checks" })).toBeNull();
  });
});

describe("the command", () => {
  test("is asked for when there is none, and goes to the engine of its project", async () => {
    const { user, controller, storage, asked } = await open("done");
    await act(() => controller.setChecks(NO_CHECKS));
    await user.click(checks().getByRole("button", { name: "Choose a command…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Checks of my-api" }));
    expect(dialog.getByText(/nobody asks for your permission each time/)).toBeTruthy();
    expect(dialog.getByRole("spinbutton", { name: /^At most/ }).hasAttribute("disabled")).toBe(
      true,
    );
    await user.type(dialog.getByRole("textbox"), "  pnpm test ");
    const minutes = dialog.getByRole("spinbutton", { name: /^Stop it after/ });
    await user.clear(minutes);
    await user.type(minutes, "5");
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    const saved = { command: "pnpm test", minutes: 5, sends: true, attempts: 3 };
    expect(loadSettings(storage).checks).toEqual({ [API]: saved });
    await waitFor(() =>
      expect(asked("checks.set").at(-1)).toMatchObject({
        command: "pnpm test",
        limit: 300_000,
        attempts: 3,
      }),
    );
    // Without the option, the engine never sends anything.
    await act(() => controller.setChecks({ ...saved, sends: false }));
    expect(asked("checks.set").at(-1)).toMatchObject({ attempts: 0 });
  });

  test("goes to each engine that starts, and nothing is saved by closing the dialog", async () => {
    const { user, storage, asked } = await open();
    expect(asked("checks.set")).toMatchObject([{ command: "pnpm test", attempts: 0 }]);
    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Checks…" }));
    await user.type(screen.getByRole("textbox", { name: "Command that checks the project" }), "x");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(loadSettings(storage).checks[API]?.command).toBe("pnpm test");
  });

  test("that is damaged in the settings checks nothing, and keeps the rest", () => {
    const saved = { projects: [API], checks: { [API]: { command: 7 } } };
    const settings = loadSettings({ getItem: () => JSON.stringify(saved), setItem: () => {} });
    expect(settings).toMatchObject({ projects: [API], checks: {} });
  });
});
