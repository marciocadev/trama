// @vitest-environment jsdom
import "./setup.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { SHORTCUTS, type ShortcutName } from "../src/app/shortcuts.ts";
import { createDemo } from "../src/demo/backend.ts";
import type { Backend } from "../src/lib/backend.ts";
import { resetEditor } from "./fake-monaco.ts";

vi.mock("../src/features/code/monaco.ts", () => import("./fake-monaco.ts"));

async function open(situation = "done", platform: Backend["platform"] = "linux") {
  resetEditor();
  const { backend, storage } = createDemo(situation);
  const controller = new Controller({ ...backend, platform }, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  if (situation === "done") await screen.findByRole("list", { name: "Keys of the box" });
  return { user: userEvent.setup(), controller, state: () => controller.store.get() };
}

const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ctrlKey: true, ...more });
const search = () => screen.findByRole<HTMLInputElement>("combobox", { name: "Find a file" });
/** Enter chooses this one, while the files of a name that is half written may have others first. */
const highlighted = (name: RegExp) => screen.findByRole("option", { name, selected: true });
const code = async () => {
  const shown = await screen.findByTestId("code");
  await waitFor(() => expect(shown.textContent).not.toBe(""));
  return shown;
};
const rows = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("term")
    .map((term) => `${term.nextElementSibling?.textContent} ${term.textContent}`);

describe("the list", () => {
  /** What each one asks for. A new shortcut does not compile without its line here. */
  const CALLS: Record<ShortcutName, [keyof Controller, ...unknown[]]> = {
    prompt: ["setTab", "prompt"],
    graph: ["setTab", "graph"],
    code: ["setTab", "code"],
    newPrompt: ["newPrompt"],
    findFile: ["findFile"],
    openProject: ["pickProject"],
    closeProject: ["closeProject"],
    history: ["toggleHistory"],
    cancel: ["cancel"],
    shortcuts: ["showShortcuts", true],
    approve: ["approve"],
  };

  test("each has its keys to itself and does what it says", async () => {
    const { controller } = await open();
    const names = Object.keys(CALLS) as ShortcutName[];
    const keys = names.map((name) => SHORTCUTS[name].key);
    expect(new Set(keys).size).toBe(Object.keys(SHORTCUTS).length);
    for (const name of names) {
      const { key } = SHORTCUTS[name];
      const [method, ...args] = CALLS[name];
      const called = vi.spyOn(controller, method as "setTab").mockReturnValue(undefined);
      // False when the page keeps the key from the browser, which prints with Ctrl+P.
      expect(press(key.length === 1 ? key.toLowerCase() : key)).toBe(false);
      expect(called.mock.calls, name).toEqual([args]);
      // A key that the user holds down counts once.
      press(key, { repeat: true });
      expect(called).toHaveBeenCalledOnce();
      called.mockRestore();
    }
  });

  test("the dialog has every one of them, and the menu opens it", async () => {
    const { user, controller, state } = await open();
    const button = screen.getByRole("button", { name: "Trama menu" });
    await user.click(button);
    await user.click(screen.getByRole("menuitem", { name: /Keyboard shortcuts….*Ctrl\+\// }));
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    const shown = rows(dialog);
    for (const { key, does } of Object.values(SHORTCUTS))
      expect(shown).toContain(`Ctrl+${key} ${does}`);
    const graph = within(dialog).getByRole("region", { name: "In the graph" });
    expect(rows(graph)).toEqual([
      "Ctrl+Enter Approve the plan",
      "↑ ↓ ← → Go to the step beside",
      "Enter Open the step",
      "Space Check or uncheck the step",
      "Esc Close the diff or the step",
    ]);

    // The app is behind it, so the others wait, and the browser still does not print.
    expect(press("p")).toBe(false);
    expect(state().tab).toBe("prompt");
    await user.click(screen.getByRole("button", { name: "Close the shortcuts" }));
    expect(controller.store.get().shortcutsOpen).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  test("a Mac has the names of its keys, and not the one that closes its window", async () => {
    await open("done", "macos");
    press("/");
    expect(screen.queryByRole("dialog")).toBeNull();
    press("/", { ctrlKey: false, metaKey: true });
    const shown = rows(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
    expect(shown).toContain("⌘P Find a file");
    expect(shown).toContain("⌘F Find in the file");
    expect(shown).toContain("⇧Enter New line");
    expect(shown.join()).not.toMatch(/Ctrl|Shift|Close the project/);
  });

  test("only the list writes shortcuts and listens to them", () => {
    const root = join(import.meta.dirname, "../src");
    const others = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
      (file) => /\.tsx?$/.test(file) && !file.endsWith("shortcuts.ts"),
    );
    expect(others.length).toBeGreaterThan(100);
    const own = others.filter((file) =>
      /Ctrl\+|⌘|\w\.addEventListener\("keydown"/.test(readFileSync(join(root, file), "utf8")),
    );
    expect(own).toEqual([]);
  });

  test("what the keyboard writes counts, and not where the key is", async () => {
    const { state } = await open();
    // Shift is part of a letter only when the user means another shortcut.
    press("P", { shiftKey: true });
    expect(state().tab).toBe("prompt");
    // With Caps Lock on.
    press("P");
    expect(state().tab).toBe("code");
    // On a German keyboard, `/` is Shift+7.
    press("/", { shiftKey: true, code: "Digit7" });
    expect(state().shortcutsOpen).toBe(true);
  });

  test("a menu does not stay over what a shortcut opens", async () => {
    const { user } = await open();
    const button = screen.getByRole("button", { name: "Trama menu" });
    await user.click(button);
    press("/");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close the shortcuts" }));
    expect(document.activeElement).toBe(button);
  });
});

describe("Ctrl+P", () => {
  test.each(["1", "2", "3"])(
    "finds a file from tab %s and gives the keyboard to its code",
    async (tab) => {
      const { user, state } = await open();
      press(tab);
      press("p");
      expect(state().tab).toBe("code");
      await waitFor(async () => expect(document.activeElement).toBe(await search()));
      await user.keyboard("mailer.ts");
      await highlighted(/mailer\.ts/);
      await user.keyboard("{Enter}");
      await waitFor(async () => expect(document.activeElement).toBe(await code()));
      expect((await code()).textContent).toContain("Tries three times");
      expect(screen.queryByRole("combobox", { name: "Find a file" })).toBeNull();
    },
  );

  test("from the code, Escape goes back to it, and the file on screen can be chosen again", async () => {
    const { user, controller } = await open();
    act(() => controller.readFile("src/server.ts"));
    const shown = await code();
    act(() => shown.focus());
    press("p");
    expect(document.activeElement).toBe(await search());
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(shown);

    press("p");
    await user.keyboard("server.ts");
    await highlighted(/server\.ts/);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(shown);
  });

  test("a key that stays down chooses the file once", async () => {
    const { user, state } = await open();
    const project = state().project;
    if (!project) throw new Error("There is no project.");
    const read = project.readFile.bind(project);
    let arrive = () => {};
    const isSlow = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    vi.spyOn(project, "readFile").mockImplementation((file) => isSlow.then(() => read(file)));
    press("p");
    await search();
    await user.keyboard("mailer.ts");
    await highlighted(/mailer\.ts/);
    await user.keyboard("{Enter}");
    // The code is on its way, and the tree has the keyboard until then.
    expect(document.activeElement).toBe(screen.getByRole("tree"));
    press("Enter", { ctrlKey: false, repeat: true });
    arrive();
    await waitFor(async () => expect(document.activeElement).toBe(await code()));
  });

  test("a file without text to show leaves the keyboard in the tree", async () => {
    const { user, controller } = await open();
    act(() => controller.readFile("src/server.ts"));
    const shown = await code();
    act(() => shown.focus());
    press("p");
    await user.keyboard("flow.png");
    await highlighted(/flow\.png/);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("This file is not text.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("tree"));
  });

  test("again, it goes back to the box and selects what is there", async () => {
    const { user, controller } = await open();
    act(() => controller.readFile("src/server.ts"));
    const shown = await code();
    press("p");
    await user.keyboard("mail");
    act(() => shown.focus());
    press("p");
    const box = await search();
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 4]);
  });

  test("without a project, it shows how to open one", async () => {
    await open("empty");
    press("p");
    const panel = screen.getByRole("tabpanel", { name: "Code" });
    expect(within(panel).getByRole("button", { name: "Open" })).toBeTruthy();
  });
});
