// @vitest-environment jsdom
import "./setup.ts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { isOlder } from "../src/app/updates.ts";
import { createDemo } from "../src/demo/backend.ts";
import { type Backend, BackendError, type NewVersion } from "../src/lib/backend.ts";
import { loadSettings, type SettingsStorage } from "../src/lib/settings.ts";

const NEW: NewVersion = { version: "0.6.0", notes: "- Colours in the diffs", canInstall: true };

/** A promise that the test settles. */
function wait() {
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { done, finish };
}

/** The app in a situation of the demonstration, with what happens to an update written down. */
async function open({
  situation = "done",
  storage,
  ...changes
}: Partial<Backend> & { situation?: string; storage?: SettingsStorage } = {}) {
  const demo = createDemo(situation, 0.05);
  const saved = storage ?? demo.storage;
  const log: string[] = [];
  const backend: Backend = {
    ...demo.backend,
    readVersion: async () => "0.5.0",
    findUpdate: async () => {
      log.push("find");
      return NEW;
    },
    downloadUpdate: async () => {
      log.push("download");
    },
    // The app ends here.
    installUpdate: () => {
      log.push("install");
      return new Promise(() => {});
    },
    ...changes,
  };
  const controller = new Controller(backend, saved);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const isReady = () =>
    waitFor(() =>
      expect(controller.store.get().project?.store.get().connection, "the project").toBe("ready"),
    );
  await isReady();
  return { user: userEvent.setup(), controller, storage: saved, log, isReady };
}

/** The first one: the other parts of the page have headers too. */
const titleBar = () => within(screen.getAllByRole("banner")[0] as HTMLElement);
const mark = (name: string | RegExp = "Update") => titleBar().findByRole("button", { name });
const dialog = () => within(screen.getByRole("dialog", { name: /^Trama 0\.6\.0|^Updates$/ }));
const isClosed = () => expect(screen.queryByRole("dialog")).toBeNull();
const press = (name: string) => dialog().getByRole("button", { name });
const failWith = (message: string) => async () => {
  throw new BackendError("update_refused", message);
};

afterEach(() => {
  vi.useRealTimers();
});

describe("finding a new version", () => {
  test("only the title bar says so, until the user asks", async () => {
    const { user, log } = await open();
    const button = await mark();
    isClosed();
    await user.click(button);
    expect(dialog().getByRole("heading", { name: "Trama 0.6.0 is available" })).toBeTruthy();
    expect(dialog().getByText("You have version 0.5.0.")).toBeTruthy();
    expect(dialog().getByRole("listitem").textContent).toBe("Colours in the diffs");
    // What it found does not change under the eyes of the user.
    expect(log).toEqual(["find"]);
  });

  test("the menu says which version is installed, and looks again", async () => {
    const findUpdate = vi.fn(async (): Promise<NewVersion | null> => null);
    const { user } = await open({ findUpdate });
    await waitFor(() => expect(findUpdate).toHaveBeenCalledTimes(1));
    expect(titleBar().queryByRole("button", { name: "Update" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    await user.click(screen.getByRole("menuitem", { name: /^Check for updates….*0\.5\.0/ }));
    await waitFor(() =>
      expect(dialog().getByText("You have version 0.5.0. It is the latest one.")).toBeTruthy(),
    );
    expect(findUpdate).toHaveBeenCalledTimes(2);
    // It would change what is below the dialog.
    await user.keyboard("{Control>}2{/Control}");
    expect(screen.getByRole("tab", { name: "Graph" }).ariaSelected).not.toBe("true");
    await user.click(press("Close the updates"));
    isClosed();
  });

  test("without a connection, only whoever asks hears of it", async () => {
    const { user } = await open({ findUpdate: failWith("GitHub did not answer.") });
    expect(screen.queryByText("GitHub did not answer.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    await user.click(screen.getByRole("menuitem", { name: /^Check for updates/ }));
    expect((await dialog().findByRole("alert")).textContent).toBe("GitHub did not answer.");
    expect(dialog().queryByText(/latest one/)).toBeNull();
  });

  test("the app does not look by itself once the user turns it off", async () => {
    const { user, storage } = await open();
    await user.click(await mark());
    await user.click(
      dialog().getByRole("checkbox", { name: /^Look for a new version once a day/ }),
    );
    expect(loadSettings(storage).findUpdates).toBe(false);

    const findUpdate = vi.fn(async () => null);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { updates } = new Controller({ ...createDemo(null).backend, findUpdate }, storage);
    await vi.advanceTimersByTimeAsync(50 * 60 * 60 * 1_000);
    expect(findUpdate).not.toHaveBeenCalled();
    updates.show();
    expect(findUpdate).toHaveBeenCalledTimes(1);
  });

  test("it looks once a day while it stays open", async () => {
    vi.useFakeTimers();
    const findUpdate = vi.fn(async () => null);
    const { backend, storage } = createDemo("empty");
    new Controller({ ...backend, findUpdate }, storage);
    expect(findUpdate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(23 * 60 * 60 * 1_000);
    expect(findUpdate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(25 * 60 * 60 * 1_000);
    expect(findUpdate).toHaveBeenCalledTimes(3);
  });

  test("a look that fails does not take away what an earlier one found", async () => {
    vi.useFakeTimers();
    const findUpdate = vi.fn(async (): Promise<NewVersion | null> => NEW);
    const { backend, storage } = createDemo("empty");
    const { updates } = new Controller({ ...backend, findUpdate }, storage);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
    findUpdate.mockImplementation(failWith("GitHub did not answer."));
    await vi.advanceTimersByTimeAsync(25 * 60 * 60 * 1_000);
    expect(findUpdate).toHaveBeenCalledTimes(2);
    expect(updates.store.get()).toMatchObject({ found: NEW, stage: "idle", problem: null });
  });

  test("a package of the system is not replaced", async () => {
    const openReleasePage = vi.fn(async () => {});
    const { user } = await open({
      findUpdate: async () => ({ ...NEW, canInstall: false }),
      openReleasePage,
    });
    await user.click(await mark());
    expect(dialog().getByText(/a \.deb or a \.rpm/)).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Update" })).toBeNull();
    await user.click(press("Open the download page"));
    expect(openReleasePage).toHaveBeenCalledTimes(1);
  });

  test("a browser that does not open leaves the address", async () => {
    const { user } = await open({
      findUpdate: async () => ({ ...NEW, canInstall: false }),
      openReleasePage: failWith("No browser."),
    });
    await user.click(await mark());
    await user.click(press("Open the download page"));
    const alert = await dialog().findByRole("alert");
    expect(alert.textContent).toContain("github.com/marciocadev/trama/releases");
  });
});

describe("installing it", () => {
  test("one press is enough when nothing is running", async () => {
    const { user, log } = await open();
    await user.click(await mark());
    await user.click(press("Update"));
    await dialog().findByText(/^Installing/);
    expect(log).toEqual(["find", "download", "install"]);
    // Nothing takes the message away while the app is being replaced.
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(press("Close the updates")).toHaveProperty("disabled", true);
    expect(dialog().getByRole("status")).toBeTruthy();
  });

  test("a user who went back to work decides when", async () => {
    const { done, finish } = wait();
    let tell: (percent: number) => void = () => {};
    const { user, log } = await open({
      downloadUpdate: (onProgress) => {
        tell = onProgress;
        return done;
      },
    });
    await user.click(await mark());
    await user.click(press("Update"));
    act(() => tell(45));
    expect(dialog().getByRole("progressbar", { name: "Download" })).toHaveProperty("value", 45);
    await user.click(press("Close the updates"));
    await mark("Downloading 45%");

    finish();
    await user.click(await mark("Restart to update"));
    expect(log).toEqual(["find"]);
    await user.click(press("Restart and update"));
    await dialog().findByText(/^Installing/);
    expect(log).toEqual(["find", "install"]);
  });

  test("a prompt that is running is never stopped without a question", async () => {
    const { user, controller, log } = await open();
    act(() => controller.setDraft("Add a health check"));
    await act(() => controller.submit());
    // It goes on in a project that is not on screen.
    await act(() => controller.openProject("/home/ana/code/tools"));
    await user.click(await mark());
    await user.click(press("Update"));
    await dialog().findByText(/^P\d+ of my-api is not finished, and the update stops it\./);
    expect(log).toEqual(["find", "download"]);
    await user.click(press("Later"));
    isClosed();

    await user.click(await mark("Restart to update"));
    await user.click(press("Restart and update"));
    expect(log).toEqual(["find", "download"]);
    await user.click(press("Stop and update"));
    await dialog().findByText(/^Installing/);
    expect(log).toEqual(["find", "download", "install"]);
  });

  test("a prompt of the terminal goes on without the app, so nobody is asked", async () => {
    const { user, controller } = await open({ situation: "permission" });
    const prompts = controller.store.get().project?.store.get().prompts ?? [];
    expect(prompts.map(({ source, status }) => `${source} ${status}`)).toContain(
      "terminal running",
    );
    await user.click(await mark());
    await user.click(press("Update"));
    await dialog().findByText(/^Installing/);
  });

  test("a download that is not from Trama is not installed, and can be tried again", async () => {
    const downloadUpdate = vi
      .fn<Backend["downloadUpdate"]>()
      .mockImplementationOnce(failWith("The download is damaged, or is not from Trama."))
      .mockResolvedValue();
    const { user, log } = await open({ downloadUpdate });
    await user.click(await mark());
    await user.click(press("Update"));
    expect((await dialog().findByRole("alert")).textContent).toMatch(/not from Trama/);
    expect(log).toEqual(["find"]);
    expect(press("Open the download page")).toBeTruthy();
    await user.click(press("Update"));
    await dialog().findByText(/^Installing/);
    expect(dialog().queryByRole("alert")).toBeNull();
  });

  test("the project comes back when the installation fails", async () => {
    const demo = createDemo("done", 0.05);
    const { user, controller, isReady } = await open({
      ...demo.backend,
      installUpdate: async () => {
        // The engines are gone by now, as `update.rs` does.
        await demo.backend.stopEngine(controller.store.get().project?.root ?? "");
        throw new BackendError("update_failed", "Access is denied.");
      },
      findUpdate: async () => NEW,
      storage: demo.storage,
    });
    await user.click(await mark());
    await user.click(press("Update"));
    expect((await dialog().findByRole("alert")).textContent).toBe("Access is denied.");
    await isReady();
    // The download is still here.
    expect(press("Restart and update")).toBeTruthy();
  });
});

describe("the plugin of the terminal", () => {
  const TITLE = "The plugin in your terminal is older than Trama";

  test("the Prompt tab says that it is old, until the user hides it", async () => {
    const { user, controller, storage } = await open({ situation: "old_plugin" });
    const note = await screen.findByRole("heading", { name: TITLE });
    expect(note.parentElement?.textContent).toMatch(/version 0\.1\.0, and the app is 0\.5\.0/);
    expect(screen.getByText("claude plugin update trama@trama")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("heading", { name: TITLE })).toBeNull();
    expect(screen.getByRole("list", { name: "Keys of the box" })).toBeTruthy();
    expect(loadSettings(storage).pluginNoteHidden).toBe("0.5.0");
    // The next version may need it again.
    act(() => controller.updates.store.update({ installed: "0.6.0" }));
    expect(screen.getByRole("heading", { name: TITLE })).toBeTruthy();
  });

  test("nothing is said without one, or when it is not older", async () => {
    const { controller } = await open();
    const { project } = controller.store.get();
    await act(() => controller.setTab("prompt"));
    for (const terminalPlugin of [null, "0.5.0", "0.10.0"]) {
      act(() => project?.store.update({ terminalPlugin }));
      expect(screen.queryByRole("heading", { name: TITLE })).toBeNull();
    }
  });

  test("versions are compared by their numbers", () => {
    expect(isOlder("0.9.0", "0.10.0")).toBe(true);
    expect(isOlder("0.10.0", "0.9.0")).toBe(false);
    expect(isOlder("0.5.0", "0.5.0")).toBe(false);
  });
});
