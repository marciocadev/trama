// @vitest-environment jsdom
import "./setup.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelUsage, UsageTotal } from "@trama/core/protocol";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { PromptUsage } from "../src/features/usage/PromptUsage.tsx";
import { duration, periods, price, shortCount, totalPrice } from "../src/features/usage/words.ts";

const model = (name: string, cost: number | null): ModelUsage => ({
  name,
  input: 12,
  cacheRead: 1_234_567,
  cacheWrite: 26_940,
  output: 950,
  cost,
});

describe("words", () => {
  test("a time has at most two units", () => {
    const times = [0, 400, 38_000, 59_600, 60_000, 252_000, 3_600_000, 3_900_000];
    expect(times.map(duration)).toEqual([
      "1 s",
      "1 s",
      "38 s",
      "1 min",
      "1 min",
      "4 min 12 s",
      "1 h",
      "1 h 5 min",
    ]);
  });

  test("a count is short, and a small price is never nothing", () => {
    expect([12, 950, 26_940, 1_234_567].map(shortCount)).toEqual(["12", "950", "26.9K", "1.23M"]);
    expect([0.0017, 0.42, 1_234.5].map(price)).toEqual(["less than $0.01", "$0.42", "$1,234.50"]);
  });

  test("a model without a price is named, and nothing is said without any price", () => {
    expect(totalPrice([model("Opus 5.6", 0.4), model("Haiku 5.5", 0.02)])).toBe("$0.42");
    expect(totalPrice([model("Opus 5.6", 0.4), model("mine", null)])).toBe("$0.40, without mine");
    expect(totalPrice([model("mine", null)])).toBeNull();
    expect(totalPrice([])).toBeNull();
  });

  test("a week starts on Monday, at the midnight of the user", () => {
    const starts = (now: Date) => periods(now).map(({ since }) => new Date(since));
    // A Thursday, a Sunday and a Monday.
    for (const day of [24, 27, 21]) {
      expect(starts(new Date(2026, 11, day, 15))).toEqual([
        new Date(2026, 11, 21),
        new Date(2026, 11, 1),
      ]);
    }
    // A week that started in another month, and in another year.
    expect(starts(new Date(2027, 0, 2))).toEqual([new Date(2026, 11, 28), new Date(2027, 0, 1)]);
    expect(periods(new Date(2026, 11, 24)).map(({ from }) => from)).toEqual([
      "Mon, Dec 21",
      "Tue, Dec 1",
    ]);
  });
});

async function open(answer?: (since: number) => Promise<UsageTotal>) {
  const { backend, storage } = createDemo("done", 0.05);
  const controller = new Controller(backend, storage);
  if (answer) Object.assign(controller, { readUsage: answer });
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}2{/Control}");
  await screen.findByRole("complementary", { name: "Detail" });
  return { user, controller };
}
const detail = () => within(screen.getByRole("complementary", { name: "Detail" }));
const usage = () => within(screen.getByRole("region", { name: "Usage" }));
const cells = (row: HTMLElement) =>
  [...row.querySelectorAll("th, td")].map(({ textContent }) => textContent);

describe("a prompt", () => {
  test("says its time, its tokens by model and what they cost", async () => {
    await open();
    expect(detail().getByText("Claude worked for 4 min 12 s.")).toBeTruthy();
    const rows = usage().getAllByRole("row").map(cells);
    expect(rows[0]).toEqual(["Tokens", "Input", "Cache read", "Cache write", "Output"]);
    expect(rows[1]).toEqual(["Opus 5.6", "3.02K", "1.23M", "103K", "24.2K"]);
    expect(detail().getByTitle("1,227,240")).toBeTruthy();
    expect(detail().getByText(/^Estimated cost: \$1\.\d\d$/)).toBeTruthy();
  });

  test("whose tokens are not known only says its time", () => {
    const { backend, storage } = createDemo("empty");
    render(
      <ControllerProvider value={new Controller(backend, storage)}>
        <PromptUsage usage={{ worked: 40_000, models: [] }} />
      </ControllerProvider>,
    );
    expect(usage().getByText("Claude worked for 40 s.")).toBeTruthy();
    expect(usage().queryByRole("table")).toBeNull();
    expect(usage().queryByText(/cost/)).toBeNull();
  });

  test("of the terminal or of the history says nothing about it", async () => {
    const { controller } = await open();
    await act(() => controller.loadMore());
    for (const number of [4, 6]) {
      const id = controller.store
        .get()
        .project?.store.get()
        .prompts.find((prompt) => prompt.number === number)?.id;
      act(() => controller.showPrompt(id ?? ""));
      await waitFor(() => expect(detail().getByText(`Prompt P${number}`)).toBeTruthy());
      expect(screen.queryByRole("region", { name: "Usage" })).toBeNull();
      expect(detail().queryByText(/Claude worked/)).toBeNull();
    }
  });
});

describe("the project", () => {
  const TOTAL: UsageTotal = {
    worked: 3_900_000,
    models: [model("Opus 5.6", 3.5), model("mine", null)],
    prompts: 4,
    missing: 2,
  };
  const none: UsageTotal = { worked: 0, models: [], prompts: 0, missing: 1 };

  test("has the total of the week and of the month, and says what is not in it", async () => {
    const answer = vi.fn(async (since: number) =>
      since === periods()[0]?.since ? none : { ...TOTAL },
    );
    // On the first of a month that is a Monday, both would start together.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 12) });
    const { user } = await open(answer);
    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Usage…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Usage of my-api" }));

    const month = within(await dialog.findByRole("region", { name: "This month" }));
    expect(month.getByText("since Tue, Dec 1")).toBeTruthy();
    expect(month.getByText("Claude worked for 1 h 5 min.")).toBeTruthy();
    expect(month.getByText("Estimated cost: $3.50, without mine")).toBeTruthy();
    expect(month.getAllByRole("row").map(cells)).toEqual([
      ["Tokens", "Input", "Cache read", "Cache write", "Output", "Estimated cost"],
      ["Opus 5.6", "12", "1.23M", "26.9K", "950", "$3.50"],
      ["mine", "12", "1.23M", "26.9K", "950", "no price"],
    ]);
    expect(month.getByText(/^4 prompts counted\. Trama does not know what 2 others/)).toBeTruthy();

    const week = within(dialog.getByRole("region", { name: "This week" }));
    expect(week.getByText("No prompt said what it used.")).toBeTruthy();
    expect(week.queryByRole("table")).toBeNull();
    expect(week.getByText(/^Trama does not know what one more used/)).toBeTruthy();

    await user.click(dialog.getByRole("button", { name: "Close the usage" }));
    expect(screen.queryByRole("dialog", { name: "Usage of my-api" })).toBeNull();
    vi.useRealTimers();
  });

  test("has nothing to show before Trama is on", async () => {
    const { backend, storage } = createDemo("new", 0.05);
    render(
      <ControllerProvider value={new Controller(backend, storage)}>
        <App />
      </ControllerProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Trama menu" }));
    const item = screen.getByRole("menuitem", { name: "Usage…" });
    expect(item.hasAttribute("disabled")).toBe(true);
  });

  test("opens from a prompt with what the engine says, and says why it cannot", async () => {
    const { user, controller } = await open();
    await user.click(detail().getByRole("button", { name: "Usage of the project…" }));
    expect((await screen.findAllByText(/^Claude worked for/)).length).toBeGreaterThan(1);
    act(() => controller.showUsage(false));

    Object.assign(controller, {
      readUsage: () => Promise.reject(new Error("The engine is gone.")),
    });
    await user.click(await detail().findByRole("button", { name: "Usage of the project…" }));
    expect(await screen.findByText("The engine is gone.")).toBeTruthy();
  });
});
