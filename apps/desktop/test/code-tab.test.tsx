// @vitest-environment jsdom
import "./setup.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import type { LineMark } from "../src/features/code/authors.ts";
import type { Reader } from "../src/features/code/monaco.ts";

/** Monaco needs a real browser. This one shows the text and remembers what it was asked. */
const editor = vi.hoisted(() => ({
  line: 1,
  wentTo: [] as number[],
  marks: [] as readonly LineMark[],
  choose: (_line: number) => {},
  broken: false,
}));
vi.mock("../src/features/code/monaco.ts", () => ({
  tokenize: async () => null,
  createReader: (host: HTMLElement, onChoose: (line: number | null) => void): Reader => {
    if (editor.broken) throw new Error("It is broken.");
    const code = host.appendChild(document.createElement("pre"));
    code.dataset.testid = "code";
    editor.choose = onChoose;
    let shown: string | null = null;
    return {
      show: (file, text) => {
        code.textContent = text;
        if (file !== shown) onChoose(null);
        shown = file;
      },
      mark: (marks) => {
        editor.marks = marks;
      },
      goTo: (line) => {
        editor.wentTo.push(line);
        onChoose(line);
      },
      line: () => editor.line,
      place: () => null,
      dispose: () => code.remove(),
    };
  },
}));

async function open(situation: string | null = "done") {
  Object.assign(editor, { line: 1, wentTo: [], marks: [], broken: false });
  const { backend, storage } = createDemo(situation);
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  if (situation === "done") await screen.findByRole("list", { name: "Keys of the box" });
  await user.keyboard("{Control>}3{/Control}");
  return { user, controller, backend, project: () => controller.store.get().project };
}

const tree = () => screen.findByRole("tree", { name: "Files of the project" });
const line = async (name: RegExp) => within(await tree()).findByRole("treeitem", { name });
const names = async () =>
  within(await tree())
    .getAllByRole("treeitem")
    .map(({ title }) => title);
/** Once the text is there, and not only the place for it. */
const code = async () => {
  const shown = await screen.findByTestId("code");
  await waitFor(() => expect(shown.textContent).not.toBe(""));
  return shown.textContent;
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const active = () => {
  const id = document.activeElement?.getAttribute("aria-activedescendant");
  return document.getElementById(id ?? "")?.title;
};

describe("tabs", () => {
  test("the arrow keys go through the three and around", async () => {
    const { user } = await open();
    const selected = () => screen.getByRole("tab", { selected: true }).textContent;
    expect(selected()).toBe("Code");
    act(() => screen.getByRole("tab", { name: "Code" }).focus());
    await user.keyboard("{ArrowRight}");
    expect(selected()).toBe("Prompt");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(selected()).toBe("Graph");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Graph" }));
  });

  test("without a project, it offers to open one", async () => {
    const { user, controller } = await open("empty");
    const pick = vi.spyOn(controller.backend, "pickFolder").mockResolvedValue(null);
    const panel = screen.getByRole("tabpanel");
    await user.click(within(panel).getByRole("button", { name: "Open" }));
    expect(pick).toHaveBeenCalledOnce();
  });

  test("a project whose engine stopped says so", async () => {
    await open("stopped");
    expect(await screen.findByText(/database disk image is malformed/)).toBeTruthy();
  });
});

describe("explorer", () => {
  test("opens folders and reads the file that the user chooses", async () => {
    const { user } = await open();
    expect(await names()).toEqual([
      ...["docs", "src", "test"],
      ...[".env.example", "package-lock.json", "package.json", "README.md"],
    ]);
    await user.click(await line(/^src/));
    await user.click(await line(/^mailer\.ts/));
    expect(await code()).toContain("Tries three times");
    expect((await line(/^mailer\.ts/)).getAttribute("aria-selected")).toBe("true");
    await user.click(await line(/^src/));
    expect(await names()).not.toContain("src/mailer.ts");
  });

  test("is one stop of the keyboard, and the arrows do the rest", async () => {
    const { user } = await open();
    act(() => screen.getByRole("tree").focus());
    expect(active()).toBe("docs");
    await user.keyboard("{ArrowDown}{ArrowRight}{ArrowRight}");
    expect(active()).toBe("src/reset");
    await user.keyboard("s{Enter}");
    expect(active()).toBe("src/server.ts");
    expect(await code()).toContain("app.listen");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(active()).toBe("src");
    expect((await line(/^src/)).getAttribute("aria-expanded")).toBe("false");
    // The next stop is outside of the tree.
    await user.tab();
    expect(document.activeElement?.closest('[role="tree"]')).toBeNull();
  });

  test("marks what the prompt changed, and can show only that", async () => {
    const { user } = await open();
    expect((await line(/^src/)).textContent).toContain("P12 changed files inside");
    await user.click(button("Changed by P12"));
    expect(await names()).toEqual([
      ...["docs", "docs/flow.png"],
      ...["src", "src/reset", "src/reset/tokens.ts", "src/routes", "src/routes/reset.ts"],
      ...[".env.example", "package-lock.json"],
    ]);
    expect((await line(/^reset\.ts/)).textContent).toBe("reset.ts+5S2S5");
    expect((await line(/^package-lock/)).textContent).toBe("package-lock.json+1P12");
    await user.click(button("Previous prompt"));
    // The tab stays, with what the other prompt has to show.
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Code");
    expect(button(/^Changed by P11/)).toBeTruthy();
  });

  test("finds a file by its name, and shows where it is", async () => {
    const { user } = await open();
    await tree();
    await user.click(button("Find a file"));
    await user.keyboard("order");
    const list = await screen.findByRole("listbox", { name: "Files that match" });
    await within(list).findByRole("option", { name: /orders\.test\.ts/ });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await code()).toContain("starts without orders");
    expect(await names()).toContain("test/orders.test.ts");
    expect(document.activeElement).toBe(await tree());
    expect(active()).toBe("test/orders.test.ts");

    await user.click(button("Find a file"));
    await user.keyboard("nothing like it");
    expect(await screen.findByText("No file matches.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(await tree());
  });

  test("draws only some of the lines of a large project", async () => {
    const { controller, project } = await open();
    await tree();
    const files = Array.from({ length: 20_000 }, (_, n) => `file-${n}.ts`);
    act(() => project()?.store.update({ files: { files, truncated: true } }));
    expect((await names()).length).toBeLessThan(100);
    expect(screen.getByText(/The first 20,000 files/)).toBeTruthy();
    const [first] = within(await tree()).getAllByRole("treeitem");
    expect(first?.getAttribute("aria-setsize")).toBe("20000");
    // A line that is far away exists while it is the active one.
    act(() => controller.readFile("file-19999.ts"));
    act(() => screen.getByRole("tree").focus());
    expect(active()).toBe("file-19999.ts");
  });
});

describe("file", () => {
  test("says why the text is not there", async () => {
    const { user, controller } = await open();
    await user.click(await line(/^\.env/));
    expect(await screen.findByText(/may hold secrets, so Trama does not show/)).toBeTruthy();
    act(() => controller.readFile("docs/flow.png"));
    expect(await screen.findByText("This file is not text.")).toBeTruthy();
    expect(screen.queryByTestId("code")).toBeNull();
  });

  test("goes to the diff, and the diff comes back to the line", async () => {
    const { user } = await open();
    await user.click(button("Changed by P12"));
    await user.click(await line(/^reset\.ts/));
    await code();
    await user.click(button("Diff"));
    expect(
      await screen.findByRole("region", { name: "Changes in src/routes/reset.ts" }),
    ).toBeTruthy();
    expect(await screen.findByText(/const limit = perAddress/)).toBeTruthy();
    await user.click(button("Code"));
    expect(await code()).toContain("perAddress");
    expect(editor.wentTo).toEqual([2]);
    // Once: the next time, the place is the one where the user was.
    await user.keyboard("{Control>}1{/Control}{Control>}3{/Control}");
    await code();
    expect(editor.wentTo).toEqual([2]);
  });

  test("a file that no prompt on screen changed has no diff", async () => {
    const { controller } = await open();
    act(() => controller.readFile("src/server.ts"));
    await code();
    expect(screen.queryByRole("button", { name: "Diff" })).toBeNull();
  });

  test("opens in the editor at the line on screen", async () => {
    const { user, controller, backend } = await open();
    const openFile = vi.spyOn(backend, "openFile");
    act(() => controller.readFile("src/server.ts"));
    await code();
    editor.line = 7;
    await user.click(button("Open in editor"));
    await user.click(await screen.findByRole("radio", { name: "Cursor" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /^(?:Open|Use)/ }),
    );
    await waitFor(() => expect(openFile).toHaveBeenCalledOnce());
    expect(openFile.mock.calls[0]?.slice(1, 3)).toEqual(["src/server.ts", 7]);
  });

  test("reads it again when it may have changed, and when the window comes back", async () => {
    const { user, controller, project } = await open();
    act(() => controller.readFile("src/server.ts"));
    await code();
    const read = vi.spyOn(project() ?? expect.fail(), "readFile");
    const plain = { skippedReason: null, reasons: [], blocks: [] };
    read.mockResolvedValue({ text: "// new\n", ...plain });
    await user.click(button("Refresh"));
    await waitFor(async () => expect(await code()).toBe("// new\n"));
    read.mockResolvedValue({ text: null, ...plain });
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText("This file is not in the project anymore.")).toBeTruthy();
    read.mockRejectedValue(new Error("The disk is gone."));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText("The disk is gone.")).toBeTruthy();
  });

  test("says when the code editor does not start", async () => {
    const { controller } = await open();
    editor.broken = true;
    act(() => controller.readFile("src/server.ts"));
    expect(await screen.findByText("The code did not open. It is broken.")).toBeTruthy();
  });

  test("each project has its own file on screen", async () => {
    const { user, controller } = await open();
    act(() => controller.readFile("src/server.ts"));
    await code();
    await user.click(button("storefront"));
    expect(await screen.findByText("Choose a file to read it.")).toBeTruthy();
    await user.click(button("my-api"));
    expect(await code()).toContain("app.listen");
  });
});

describe("why a file changed", () => {
  const why = () => within(screen.getByRole("complementary", { name: "Why this file changed" }));
  const isThere = () =>
    screen.queryByRole("complementary", { name: "Why this file changed" }) !== null;
  const marks = () =>
    editor.marks.map(({ first, last, label, tone }) => [first, last, label, tone]);
  const chosen = () => editor.marks.filter((mark) => mark.chosen).map(({ label }) => label);
  const current = () =>
    why()
      .getAllByRole("article")
      .find((card) => card.getAttribute("aria-current") === "true")?.textContent;

  async function read(file: string) {
    const opened = await open();
    act(() => opened.controller.readFile(file));
    await waitFor(() => expect(screen.getByRole("region", { name: file })).toBeTruthy());
    return opened;
  }

  test("each line has the step that wrote it, and the panel has the reasons", async () => {
    await read("src/routes/reset.ts");
    await code();
    expect(marks()).toEqual([
      [1, 1, "S2", "asked"],
      [2, 2, "S5", "inferred"],
      [3, 3, "You", "none"],
      [4, 4, "S5", "inferred"],
      [5, 5, "S2", "asked"],
    ]);
    expect(
      why()
        .getAllByRole("article")
        .map((card) => card.textContent),
    ).toEqual([
      expect.stringMatching(/^P12 · S5Inferred.*Without it, anyone could fill.*2 lines/),
      expect.stringMatching(/^P12 · S2Asked.*Let people reset their password by email\..*2 lines/),
      "Outside Trama1 line is not from a recorded prompt.",
    ]);
    expect(why().getByText("Choose a line to see what it is from.")).toBeTruthy();
    expect([chosen(), current()]).toEqual([[], undefined]);
  });

  test("the step of the chosen line stands out, with all its lines", async () => {
    const { user } = await read("src/routes/reset.ts");
    await code();
    act(() => editor.choose(4));
    expect(why().getByText("Line 4 is from S5 of P12")).toBeTruthy();
    expect(chosen()).toEqual(["S5", "S5"]);
    expect(current()).toContain("Limit the requests of one address");
    act(() => editor.choose(3));
    expect(why().getByText("Line 3 is not from a recorded prompt")).toBeTruthy();
    expect([chosen(), current()]).toEqual([["You"], expect.stringContaining("Outside Trama")]);
    act(() => editor.choose(6));
    expect(why().getByText("Trama has no record of line 6.")).toBeTruthy();
    expect([chosen(), current()]).toEqual([[], undefined]);

    const [limit] = why().getAllByRole("button", { name: "2 lines" });
    for (const next of [2, 4, 2]) {
      await user.click(limit ?? expect.fail());
      expect(editor.wentTo.at(-1)).toBe(next);
    }
  });

  test("a card opens its step in the graph", async () => {
    const { user, controller } = await read("src/routes/reset.ts");
    await code();
    await user.click(why().getByRole("button", { name: "Send the link" }));
    expect(controller.store.get().tab).toBe("graph");
    const detail = await screen.findByRole("complementary", { name: "Detail" });
    expect(within(detail).getByRole("heading", { name: "Send the link" })).toBeTruthy();
  });

  test("the steps of a prompt that is not selected have the name of the prompt", async () => {
    const { controller } = await read("src/routes/reset.ts");
    await code();
    act(() => controller.step(-1));
    await waitFor(() => expect(marks().map(([, , label]) => label)).toContain("P12"));
    expect(marks().map(([, , label]) => label)).toEqual(["P12", "P12", "You", "P12", "P12"]);
    expect(editor.marks[1]?.title).toBe("S5 of P12");
  });

  test("a change outside the plan is from its prompt", async () => {
    await read("package-lock.json");
    await code();
    expect(marks()).toEqual([[3, 3, "P12", "none"]]);
    act(() => editor.choose(3));
    expect(why().getByText("Line 3 is from P12, outside the plan")).toBeTruthy();
    expect(current()).toContain("No step accounts for this change.");
  });

  test("a file without its text still says why it changed, and nothing of the last one", async () => {
    const { controller } = await read("src/routes/reset.ts");
    await code();
    act(() => editor.choose(4));
    act(() => controller.readFile(".env.example"));
    await screen.findByText(/may hold secrets/);
    expect(why().getByText("Lines not known")).toBeTruthy();
    expect(why().queryByText(/^Line 4|no record|Choose a line/)).toBeNull();
    expect(current()).toBeUndefined();
  });

  test("the panel can be closed, and is not there when no prompt changed the file", async () => {
    const { user, controller } = await read("src/routes/reset.ts");
    await code();
    await user.click(button("Hide why this file changed"));
    expect(isThere()).toBe(false);
    expect(marks()).toHaveLength(5);
    await user.click(button("Show why this file changed"));
    expect(isThere()).toBe(true);
    act(() => controller.readFile("src/server.ts"));
    await waitFor(async () => expect(await code()).toContain("app.listen"));
    expect([isThere(), marks()]).toEqual([false, []]);
    expect(screen.queryByRole("button", { name: /why this file changed/ })).toBeNull();
  });
});
