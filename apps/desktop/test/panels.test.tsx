// @vitest-environment jsdom
import "./setup.ts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { cssWidth, fitWidth, PANELS, type PanelName, widthOf } from "../src/lib/panels.ts";
import { loadSettings } from "../src/lib/settings.ts";

/** The smallest window without its frame. */
const SMALLEST = 880 - 18;
const NAMES = Object.keys(PANELS) as PanelName[];

describe("the limits", () => {
  test.each(NAMES)("%s stays between its smallest and its largest", (name) => {
    const { width, min, max } = PANELS[name];
    expect(widthOf({}, name)).toBe(width);
    expect(widthOf({ [name]: 1 }, name)).toBe(min);
    expect(widthOf({ [name]: 9_999 }, name)).toBe(max);
    expect(widthOf({ [name]: min + 10.4 }, name)).toBe(min + 10);
  });

  test("leave room for the rest, also in the smallest window", () => {
    const history = fitWidth("history", 9_999, SMALLEST);
    const main = SMALLEST - history;
    expect(main).toBe(640);
    for (const name of ["files", "detail"] as const) {
      const width = fitWidth(name, 9_999, main);
      expect(width).toBeGreaterThanOrEqual(PANELS[name].min);
      expect(main - width).toBeGreaterThanOrEqual(380);
    }
    // It is beside the code from this width on.
    expect(fitWidth("why", 9_999, 680)).toBe(300);
  });

  test("are the same for the browser", () => {
    expect(cssWidth("detail", 500)).toBe("max(260px, min(500px, 100% - 380px))");
  });
});

test("a damaged width falls back alone", () => {
  const load = (panels: unknown) =>
    loadSettings({
      getItem: () => JSON.stringify({ historyOpen: true, panels }),
      setItem: () => {},
    });
  const { panels, historyOpen } = load({ history: "wide", files: null, detail: 400, other: 1 });
  expect(NAMES.map((name) => widthOf(panels, name))).toEqual([260, 260, 300, 400]);
  expect(historyOpen).toBe(true);
  expect(load("damaged")).toMatchObject({ historyOpen: true, panels: {} });
  expect(load(undefined).panels).toEqual({});
});

describe("the edge", () => {
  // The pointer of these tests does not exist, and jsdom does not let an element take it.
  Element.prototype.setPointerCapture = () => {};

  async function open(situation: string | null = "done") {
    const { backend, storage } = createDemo(situation);
    const controller = new Controller(backend, storage);
    render(
      <ControllerProvider value={controller}>
        <App />
      </ControllerProvider>,
    );
    const user = userEvent.setup();
    await user.keyboard("{Control>}b{/Control}");
    const edge = (label = "History") =>
      screen.getByRole("separator", { name: `Width of ${label}` });
    const panel = (label = "History") => screen.getByRole("complementary", { name: label });
    /** The row has no size in jsdom. */
    const setSpace = (space: number, label = "History") =>
      Object.defineProperty(panel(label).parentElement, "clientWidth", {
        configurable: true,
        value: space,
      });
    const drag = (by: number, label = "History") => {
      fireEvent.pointerDown(edge(label), { button: 0, clientX: 500 });
      fireEvent.pointerMove(edge(label), { clientX: 500 + by });
    };
    const drop = (label = "History") => fireEvent.lostPointerCapture(edge(label));
    const shown = (label = "History") => {
      const width = /min\((\d+)px/.exec(panel(label).style.getPropertyValue("--width"))?.[1];
      expect(edge(label).getAttribute("aria-valuenow")).toBe(width);
      return Number(width);
    };
    const saved = () => loadSettings(storage).panels;
    return { user, controller, edge, panel, setSpace, drag, drop, shown, saved };
  }

  test("moves the panel during a drag, and saves it at the end", async () => {
    const { controller, setSpace, drag, drop, shown, saved } = await open();
    setSpace(1_600);
    let changes = 0;
    controller.store.subscribe(() => changes++);
    drag(60);
    expect(shown()).toBe(320);
    expect([changes, saved()]).toEqual([0, {}]);
    drop();
    expect([shown(), saved()]).toEqual([320, { history: 320 }]);
    // Nothing moves after the button is released.
    fireEvent.pointerMove(screen.getByRole("separator", { name: "Width of History" }), {
      clientX: 900,
    });
    expect(shown()).toBe(320);
    drag(-900);
    drop();
    expect(saved()).toEqual({ history: PANELS.history.min });
  });

  test("on the right it goes the other way", async () => {
    const { user, controller, edge, drag, drop, setSpace, saved } = await open();
    const id = controller.store.get().project?.store.get().prompts[0]?.id ?? "";
    controller.showPrompt(id);
    await screen.findByRole("complementary", { name: "Detail" });
    setSpace(1_600, "Detail");
    drag(-50, "Detail");
    drop("Detail");
    expect(saved()).toEqual({ detail: 390 });
    edge("Detail").focus();
    await user.keyboard("{ArrowLeft}");
    expect(saved()).toEqual({ detail: 406 });
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(saved()).toEqual({ detail: 374 });
  });

  test("goes with the keyboard to every width, and back to the first one", async () => {
    const { user, edge, setSpace, shown, saved } = await open();
    setSpace(1_600);
    const { min, max } = PANELS.history;
    expect(edge().getAttribute("aria-valuemin")).toBe(String(min));
    expect(edge().getAttribute("aria-valuemax")).toBe(String(max));
    edge().focus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}");
    expect(shown()).toBe(276);
    await user.keyboard("{Home}{ArrowLeft}");
    expect(shown()).toBe(min);
    await user.keyboard("{End}{ArrowRight}");
    expect([shown(), saved()]).toEqual([max, { history: max }]);
    await user.keyboard("{Enter}");
    expect([shown(), saved()]).toEqual([260, {}]);
  });

  test("a double click restores the width, and leaves the other panels alone", async () => {
    const { user, controller, edge, setSpace, drag, drop, shown, saved } = await open();
    setSpace(1_600);
    act(() => controller.setPanelWidth("detail", 400));
    drag(100);
    drop();
    expect(saved()).toEqual({ history: 360, detail: 400 });
    await user.dblClick(edge());
    expect([shown(), saved()]).toEqual([260, { detail: 400 }]);
  });

  test("in a small window it goes only as far as there is room, and a click changes nothing", async () => {
    const { controller, setSpace, drag, drop, shown, saved } = await open();
    act(() => controller.setPanelWidth("history", 480));
    setSpace(SMALLEST);
    // What was saved is for when there is room again.
    drag(0);
    drop();
    expect([shown(), saved()]).toEqual([480, { history: 480 }]);
    drag(300);
    drop();
    expect(saved()).toEqual({ history: 480 });
    drag(-10);
    drop();
    expect(saved()).toEqual({ history: 212 });
  });

  test("another button of the mouse does not take it", async () => {
    const { edge, setSpace, shown, saved } = await open();
    setSpace(1_600);
    fireEvent.pointerDown(edge(), { button: 2, clientX: 500 });
    fireEvent.pointerMove(edge(), { clientX: 700 });
    fireEvent.lostPointerCapture(edge());
    expect([shown(), saved()]).toEqual([260, {}]);
  });

  test("is there for the four panels", async () => {
    const { user, controller, panel } = await open();
    const file = "src/routes/reset.ts";
    controller.setTab("code");
    await screen.findByRole("complementary", { name: "Files" });
    controller.changeCode({ file, why: true });
    await screen.findByRole("complementary", { name: "Why this file changed" });
    const names = () => screen.getAllByRole("separator").map((edge) => edge.ariaLabel);
    expect(names()).toEqual([
      "Width of History",
      "Width of Files",
      "Width of Why this file changed",
    ]);
    for (const edge of screen.getAllByRole("separator")) {
      const controls = document.getElementById(edge.getAttribute("aria-controls") ?? "");
      expect(edge.ariaLabel).toBe(`Width of ${controls?.ariaLabel}`);
    }
    await user.keyboard("{Control>}2{/Control}");
    expect(within(panel("Detail")).queryByRole("separator")).toBeNull();
    expect(names()).toEqual(["Width of History", "Width of Detail"]);
  });
});
