// @vitest-environment jsdom
import "./setup.ts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { loadSettings } from "../src/lib/settings.ts";
import { colourOf, SWATCHES, tokensOf } from "../src/lib/theme.ts";

async function open() {
  const { backend, storage } = createDemo(null);
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Trama menu" }));
  await user.click(screen.getByRole("menuitem", { name: "Theme…" }));
  const panel = within(screen.getByRole("dialog", { name: "Theme" }));
  return { user, controller, backend, storage, panel };
}

const token = (name: string) => document.documentElement.style.getPropertyValue(`--${name}`);
// The pointer of these tests does not exist, and jsdom does not let an element take it.
Element.prototype.setPointerCapture = () => {};

type Panel = Awaited<ReturnType<typeof open>>["panel"];
const slider = (panel: Panel, name: string) => panel.getByRole("slider", { name });
const valueText = (panel: Panel, name: string) =>
  slider(panel, name).getAttribute("aria-valuetext") ?? "";

test("the panel opens from the menu, and gives the focus back when it closes", async () => {
  const { user, panel } = await open();
  expect(document.activeElement).toBe(slider(panel, "Colour 1"));
  expect(document.documentElement.getAttribute("style") ?? "").toBe("");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Theme" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Trama menu" }));
});

test("a swatch colours the window at once, is saved, and Reset brings the old look back", async () => {
  const { user, controller, storage, panel } = await open();
  const reset = panel.getByRole<HTMLButtonElement>("button", { name: "Reset" });
  expect(reset.disabled).toBe(true);

  await user.click(panel.getByRole("radio", { name: "Blue" }));
  const theme = controller.theme.get().current;
  if (!theme) throw new Error("there is no theme");
  await waitFor(() => {
    for (const [name, value] of Object.entries(tokensOf(theme))) expect(token(name)).toBe(value);
  });
  expect(panel.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
  await waitFor(() => expect(loadSettings(storage).theme).toEqual(theme));

  await user.click(reset);
  await waitFor(() => expect(document.documentElement.getAttribute("style") ?? "").toBe(""));
  // The look without a theme is the pink one, and the row says so.
  expect(panel.getByRole("radio", { name: "Pink" }).getAttribute("aria-checked")).toBe("true");
  expect(valueText(panel, "Intensity")).toBe("60%");
  await waitFor(() => expect(loadSettings(storage).theme).toBeNull());
});

test("the theme is there when the app opens again, also behind the page", async () => {
  const { user, backend, storage, panel } = await open();
  await user.click(panel.getByRole("radio", { name: "Green" }));
  await waitFor(() => expect(loadSettings(storage).theme).not.toBeNull());
  const page = token("page-a");
  expect(page).not.toBe("");
  document.documentElement.removeAttribute("style");
  document.body.innerHTML = "";

  const calls: string[] = [];
  vi.spyOn(backend, "setBackground").mockImplementation((colour) => calls.push(colour));
  vi.spyOn(backend, "show").mockImplementation(() => calls.push("show"));
  render(
    <ControllerProvider value={new Controller(backend, storage)}>
      <App />
    </ControllerProvider>,
  );
  expect(token("page-a")).toBe(page);
  // The window shows only after it has its colour.
  expect(calls).toEqual([page, "show"]);
});

test("every control works with the keyboard and says its value", async () => {
  const { user, panel } = await open();
  await user.keyboard("{ArrowRight}{ArrowUp}{Shift>}{ArrowDown}{/Shift}");
  expect(valueText(panel, "Colour 1")).toBe("Hue 354°, saturation 48%, lightness 67%");

  // The first swatch, the pad and its buttons are all on the way of the Tab key.
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(panel.getByLabelText("Colour 1", { selector: "input" }));
  await user.tab();
  await user.tab();
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(panel.getByRole("radio", { checked: true }));
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(slider(panel, "Intensity"));
  await user.tab();
  await user.keyboard("{ArrowUp}{PageUp}");
  expect(valueText(panel, "Grain")).toBe("25%");
  await waitFor(() => expect(token("page-fill")).toContain("var(--grain)"));
  await user.keyboard("{End}{ArrowUp}");
  expect(valueText(panel, "Grain")).toBe("100%");
  await user.keyboard("{Home}");
  expect(valueText(panel, "Grain")).toBe("0%");

  fireEvent.change(slider(panel, "Intensity"), { target: { value: "0" } });
  expect(valueText(panel, "Intensity")).toBe("0%");
});

test("points are added and removed, and the arrows go round the swatches", async () => {
  const { user, panel } = await open();
  const [add, remove] = [/^Add/, /^Remove/].map((name) =>
    panel.getByRole<HTMLButtonElement>("button", { name }),
  );
  if (!add || !remove) throw new Error("no buttons");
  expect(remove.disabled).toBe(true);
  await user.click(add);
  await user.click(add);
  expect([add.disabled, remove.disabled]).toEqual([true, false]);
  expect(panel.getAllByRole("slider", { name: /^Colour/ })).toHaveLength(3);
  // The field follows the point that was just added, and then one that still exists.
  expect(panel.getByLabelText("Colour 3", { selector: "input" })).toBeTruthy();
  await user.click(remove);
  expect(panel.getByLabelText("Colour 2", { selector: "input" })).toBeTruthy();

  const chosen = () => panel.getByRole("radio", { checked: true }).getAttribute("aria-label");
  expect(chosen()).toBe("Pink");
  await user.click(panel.getByRole("button", { name: "Previous colour" }));
  await user.click(panel.getByRole("button", { name: "Previous colour" }));
  expect(chosen()).toBe("Plum");
  await user.click(panel.getByRole("button", { name: "Next colour" }));
  expect(chosen()).toBe("Grey");
});

test("dragging a point changes its hue and saturation, and the others turn with the first", async () => {
  const { user, controller, panel } = await open();
  await user.click(panel.getByRole("button", { name: "Add a colour" }));
  // Everything is at 0, 0 without a layout, so that is the centre of the pad.
  const [first, second] = [slider(panel, "Colour 1"), slider(panel, "Colour 2")];
  const points = () => controller.theme.get().current?.points ?? [];
  const drag = (element: Element, x: number, y: number) => {
    const { hue, saturation } = points()[element === first ? 0 : 1] ?? { hue: 0, saturation: 0 };
    const angle = (hue * Math.PI) / 180;
    const from = { x: Math.cos(angle) * saturation * 92, y: Math.sin(angle) * saturation * 92 };
    fireEvent.pointerDown(element, { button: 0, clientX: from.x, clientY: from.y });
    fireEvent.pointerMove(element, { clientX: x, clientY: y });
    fireEvent.pointerUp(element);
    fireEvent.pointerMove(element, { clientX: 5, clientY: 5 });
  };

  drag(first, 0, 46);
  expect(points()[0]?.hue).toBeCloseTo(90);
  expect(points()[0]?.saturation).toBeCloseTo(0.5);
  expect(points()[1]?.hue).toBeCloseTo(130);
  // Outside the circle it stays at the edge.
  drag(second, -400, 0);
  expect(points()[1]).toMatchObject({ hue: 180, saturation: 1 });
  expect(points()[0]?.hue).toBeCloseTo(90);
});

test("the grain dial turns clockwise from the top, and stops there", async () => {
  const { panel } = await open();
  const dial = slider(panel, "Grain");
  fireEvent.pointerDown(dial, { button: 0, clientX: 30, clientY: 0 });
  expect(valueText(panel, "Grain")).toBe("25%");
  fireEvent.pointerMove(dial, { clientX: 0, clientY: 30 });
  expect(valueText(panel, "Grain")).toBe("50%");
  fireEvent.pointerMove(dial, { clientX: -30, clientY: -1 });
  fireEvent.pointerMove(dial, { clientX: 5, clientY: -30 });
  expect(valueText(panel, "Grain")).toBe("100%");
  fireEvent.pointerUp(dial);
  fireEvent.pointerMove(dial, { clientX: 30, clientY: 0 });
  expect(valueText(panel, "Grain")).toBe("100%");
});

test("the lit part of the wave grows with the value, and the rest stays calm", async () => {
  const { panel } = await open();
  /** How far each part of the line goes from the middle: after the thumb, and before it. */
  const heights = (value: string) => {
    const range = slider(panel, "Intensity");
    fireEvent.change(range, { target: { value } });
    return [...(range.parentElement?.querySelectorAll("path") ?? [])].map((path) =>
      Math.max(
        ...[...(path.getAttribute("d") ?? "").matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(([, y]) =>
          Math.abs(Number(y) - 20),
        ),
      ),
    );
  };
  const [low, middle, high] = [heights("30"), heights("60"), heights("90")];
  for (const [calm] of [low, middle, high]) expect(calm).toBeLessThanOrEqual(2);
  expect(low[1]).toBeCloseTo(5.1, 0);
  expect(middle[1]).toBeCloseTo(8.3, 0);
  expect(high[1]).toBeCloseTo(11.4, 0);
});

test("a colour can be typed, and half a colour changes nothing", async () => {
  const { user, controller, panel } = await open();
  const field = panel.getByLabelText<HTMLInputElement>("Colour 1", { selector: "input" });
  await user.clear(field);
  expect(controller.theme.get().current).toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  await user.type(field, "#2f8cff");
  expect(field.getAttribute("aria-invalid")).toBe("false");
  const [point] = controller.theme.get().current?.points ?? [];
  expect(point && colourOf(point)).toBe("#2f8cff");
  await user.clear(field);
  await user.tab();
  expect(field.value).toBe("#2f8cff");
});

test("a drag does not draw the app again: only the colours change", async () => {
  const { controller } = await open();
  const updates = vi.fn();
  controller.store.subscribe(updates);
  const [, swatch] = SWATCHES;
  if (!swatch) throw new Error("no swatches");
  const theme = { points: [swatch], intensity: 0, grain: 0 };
  for (let step = 1; step <= 50; step++) controller.setTheme({ ...theme, intensity: step / 50 });
  expect(updates).not.toHaveBeenCalled();
  const last = tokensOf({ ...theme, intensity: 1 })["frame-a"];
  await waitFor(() => expect(token("frame-a")).toBe(last));
  await waitFor(() => expect(updates).toHaveBeenCalledOnce());
});
