// @vitest-environment jsdom
import "./setup.ts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { editor, resetEditor } from "./fake-monaco.ts";

vi.mock("../src/features/code/monaco.ts", () => import("./fake-monaco.ts"));

type Demo = ReturnType<typeof createDemo>;

async function open({ backend, storage }: Demo = createDemo("done", 0.05)) {
  resetEditor();
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  const sent = vi.spyOn(backend, "send");
  const texts = () =>
    sent.mock.calls.flatMap(([, request]) => (request.op === "prompt.submit" ? request.text : []));
  const { project } = controller.store.get();
  if (!project) throw new Error("There is no project");
  const prompt = await waitFor(() => {
    const { graphs, selectedId } = project.store.get();
    return graphs[selectedId ?? ""] ?? expect.fail();
  });
  /** The diff of a file, from the step that changed it. */
  const openDiff = async (file: string) => {
    const change = prompt.changes.findLast((other) => other.file === file) ?? expect.fail();
    act(() => controller.showDiff(prompt.id, change.stepId ?? "outside", file));
    await screen.findAllByRole("button", { name: /^Comment on (old )?line/ });
  };
  const openCode = async (file: string) => {
    act(() => controller.readFile(file, 1));
    await waitFor(async () => expect((await screen.findByTestId("code")).textContent).not.toBe(""));
  };
  return {
    user,
    controller,
    project,
    prompt,
    texts,
    openDiff,
    openCode,
    demo: { backend, storage },
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const number = (name: string) => screen.getAllByRole("button", { name: `Comment on ${name}` });
const box = (name: string | RegExp) => screen.getByRole("textbox", { name });
const boxes = () =>
  screen
    .queryAllByRole<HTMLTextAreaElement>("textbox", { name: /^Comment on/ })
    .map((input) => `${input.getAttribute("aria-label")}: ${input.value}`);
const list = () => within(screen.getByRole("region", { name: "Comments to send" }));

const ROUTE = "src/routes/reset.ts";
const LOCK = "package-lock.json";

describe("in a diff", () => {
  test("the number of a line opens a box under it, and Enter leaves it there", async () => {
    const { user, openDiff } = await open();
    await openDiff(ROUTE);
    expect(screen.queryByRole("button", { name: /comments?$/ })).toBeNull();
    const [line] = number("line 2");
    await user.click(line ?? expect.fail());
    expect(document.activeElement).toBe(box("Comment on line 2 of reset.ts"));
    expect(line?.closest("tr")?.nextElementSibling?.contains(document.activeElement)).toBe(true);
    await user.keyboard("Four, please.{Enter}");
    expect(document.activeElement).toBe(line);
    expect(boxes()).toEqual(["Comment on line 2 of reset.ts: Four, please."]);
    expect(button("1 comment")).toBeTruthy();

    // The same line leads to the same box.
    await user.click(line ?? expect.fail());
    await user.keyboard(" Thanks.{Escape}");
    expect(boxes()).toEqual(["Comment on line 2 of reset.ts: Four, please. Thanks."]);
    await user.click(button("Delete this comment"));
    expect(boxes()).toEqual([]);
    expect(document.activeElement).toBe(line);
    expect(screen.queryByRole("button", { name: "1 comment" })).toBeNull();
  });

  test("a box without text goes away with the focus", async () => {
    const { user, openDiff } = await open();
    await openDiff(ROUTE);
    await user.click(number("line 2")[0] ?? expect.fail());
    expect(boxes()).toHaveLength(1);
    await user.click(number("line 3")[0] ?? expect.fail());
    expect(boxes()).toEqual(["Comment on line 3 of reset.ts: "]);
    await user.keyboard("{Escape}");
    expect(boxes()).toEqual([]);
    // Escape was for the box, and the diff is still open.
    expect(number("line 3").length).toBeGreaterThan(0);
  });

  test("the keyboard walks through the lines, and Shift takes more of them", async () => {
    const { user, openDiff } = await open();
    await openDiff(ROUTE);
    const lines = screen.getAllByRole("button", { name: /^Comment on (old )?line/ });
    const table = lines.at(-1)?.closest("table") ?? expect.fail();
    const own = within(table).getAllByRole("button");
    // Tab stops only once.
    expect(own.filter(({ tabIndex }) => tabIndex === 0)).toEqual([own[0]]);
    act(() => own[0]?.focus());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(own[1]);
    await user.keyboard("{End}{ArrowDown}");
    expect(document.activeElement).toBe(own.at(-1));
    await user.keyboard("{Home}{Shift>}{ArrowDown}{ArrowDown}{/Shift}{Enter}");
    expect(boxes()).toEqual(["Comment on lines 1-2 of reset.ts: "]);
  });

  test("a drag over the numbers takes all of them, also from below", async () => {
    const { user, openDiff } = await open();
    await openDiff(ROUTE);
    const [from, to] = [number("line 3").at(-1), number("line 1").at(-1)];
    if (!from || !to) return expect.fail();
    await user.pointer([
      { keys: "[MouseLeft>]", target: from },
      { target: to },
      { keys: "[/MouseLeft]", target: document.body },
    ]);
    expect(boxes()).toEqual(["Comment on lines 1-3 of reset.ts: "]);
  });

  test("the lines of a permission have no comments", async () => {
    await open(createDemo("permission", 0.05));
    await screen.findByRole("tab", { name: "Graph" });
    expect(screen.queryByRole("button", { name: /^Comment on/ })).toBeNull();
  });
});

describe("the message", () => {
  test("has the comments of several files, and says which lines are old", async () => {
    const { user, controller, texts, openDiff, openCode, prompt } = await open();
    await openDiff(ROUTE);
    await user.click(number("old line 2").at(-1) ?? expect.fail());
    await user.keyboard("Why did it go?{Enter}");
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it at the end.{Enter}");
    expect(button("2 comments")).toBeTruthy();
    await user.type(box("Anything else to say?"), "Two things.{Enter}");
    await waitFor(() => expect(texts()).toHaveLength(1));
    expect(texts()[0]).toBe(
      `Two things.

1. Why did it go?

${ROUTE}, line 2 of an older version, before a change of P${prompt.number}:
\`\`\`
  app.post("/reset", async ({ body }) => sendLink(body.address));
\`\`\`

2. Close it at the end.

src/mailer.ts, line 4:
\`\`\`
const transport = createTransport(config.mailServer);
\`\`\``,
    );
    await waitFor(() => expect(controller.store.get().tab).toBe("graph"));
    act(() => controller.showPrompt(prompt.id));
    await screen.findByRole("textbox", { name: "Continue this conversation" });
    expect(screen.queryByRole("button", { name: /comments?$/ })).toBeNull();
  });

  test("a comment alone is enough", async () => {
    const { user, texts, openCode } = await open();
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    await user.click(button("Go"));
    await waitFor(() => expect(texts()[0]).toMatch(/^Close it\.\n\nsrc\/mailer\.ts, line 4:/));
  });

  test("waits while lines are gone and the user was not told", async () => {
    const { user, project, texts, openCode } = await open();
    await openCode("src/mailer.ts");
    act(() => editor.comment(1));
    await user.keyboard("Why this one?{Enter}");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    const before = await project.readFile("src/mailer.ts");
    const text = before.text?.replace("const transport", "const mailer") ?? "";
    vi.spyOn(project, "readFile").mockResolvedValue({ ...before, text });

    await user.click(button("Go"));
    // It goes first, or the user may not see it.
    expect(list().getAllByRole("listitem")[0]?.textContent).toMatch(/^line 4 of mailer\.ts/);
    expect(list().getByText(/does not find these lines in the file any more/)).toBeTruthy();
    expect(texts()).toEqual([]);
    expect(button("2 comments 1 outdated")).toBeTruthy();
    await user.click(button("Go"));
    await waitFor(() => expect(texts()[0]).toContain("the file changed since then"));
  });

  test("says that lines are gone as soon as the user comes back", async () => {
    const { user, project, openCode } = await open();
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    const before = await project.readFile("src/mailer.ts");
    const lines = before.text?.split("\n") ?? [];
    const read = vi.spyOn(project, "readFile");
    read.mockResolvedValue({ ...before, text: ["// New", ...lines].join("\n") });
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(editor.boxes).toMatchObject([{ first: 5, last: 5 }]));
    expect(screen.queryByText(/does not find/)).toBeNull();

    read.mockResolvedValue({ ...before, text: "const other = 1;\n" });
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText(/does not find these lines/)).toBeTruthy();
    expect(button("1 comment 1 outdated")).toBeTruthy();
  });

  test("goes to a new prompt when the conversation cannot go on", async () => {
    const { user, controller, project, texts, openCode } = await open();
    const [imported] = await waitFor(() => {
      const found = project.store
        .get()
        .prompts.filter(({ id }) => id !== project.store.get().selectedId);
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    if (!imported) return;
    act(() => controller.showPrompt(imported.id));
    const graph = await waitFor(() => project.store.get().graphs[imported.id] ?? expect.fail());
    // As one from the history of someone else.
    act(() =>
      project.store.update({
        graphs: { ...project.store.get().graphs, [imported.id]: { ...graph, resumable: false } },
      }),
    );
    controller.setDraft("What I had there.");
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    expect(screen.queryByRole("button", { name: "Go" })).toBeNull();
    await user.click(button("1 comment"));
    expect(list().getByText(/there is no conversation to continue/)).toBeTruthy();
    await user.click(button("New prompt with them"));
    await waitFor(() => expect(controller.store.get().tab).toBe("prompt"));
    expect(controller.draft()).toMatch(
      /^What I had there\.\n\nClose it\.\n\nsrc\/mailer\.ts, line 4:/,
    );
    expect(Object.values(controller.store.get().settings.comments).flat()).toEqual([]);
    expect(texts()).toEqual([]);
  });

  test("waits for a prompt that is still running", async () => {
    const { user, openCode } = await open(createDemo("running", 1));
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    expect(screen.queryByRole("button", { name: "Go" })).toBeNull();
    await user.click(button("1 comment"));
    expect(list().getByText(/You can send them when P\d+ ends/)).toBeTruthy();
  });
});

describe("in the Code tab", () => {
  test("a box takes the focus, gives it back, and stays where the lines are", async () => {
    const { user, openCode } = await open();
    await openCode("src/mailer.ts");
    act(() => editor.comment(3, 4));
    expect(document.activeElement).toBe(box("Comment on lines 3-4 of mailer.ts"));
    expect(editor.boxes).toMatchObject([{ first: 3, last: 4 }]);
    expect(editor.revealed).toEqual([editor.boxes[0]?.id]);
    await user.keyboard("Close it.{Enter}");
    expect(document.activeElement).toBe(screen.getByTestId("code"));

    editor.line = 7;
    await user.click(button("Comment on the selected lines"));
    expect(document.activeElement).toBe(box("Comment on line 7 of mailer.ts"));
    // Another file has its own.
    await openCode("src/server.ts");
    expect(boxes()).toEqual([]);
    await openCode("src/mailer.ts");
    expect(boxes()[0]).toBe("Comment on lines 3-4 of mailer.ts: Close it.");
  });

  test("the list leads to the lines, in the place where the comment was written", async () => {
    const { user, controller, openDiff, openCode } = await open();
    await openDiff(ROUTE);
    await user.click(number("old line 2").at(-1) ?? expect.fail());
    await user.keyboard("Why?{Enter}");
    await openCode("src/mailer.ts");
    act(() => editor.comment(4));
    await user.keyboard("Close it.{Enter}");
    await openCode("src/server.ts");

    await user.click(button("2 comments"));
    await user.click(list().getByRole("button", { name: /^line 4 of mailer\.ts/ }));
    await waitFor(() => expect(document.activeElement).toBe(box("Comment on line 4 of mailer.ts")));
    expect(editor.wentTo.at(-1)).toBe(4);
    await user.click(button("2 comments"));
    await user.click(list().getByRole("button", { name: /^old line 2 of reset\.ts/ }));
    await waitFor(() =>
      expect(document.activeElement).toBe(box("Comment on old line 2 of reset.ts")),
    );
    expect(controller.store.get().tab).toBe("graph");
  });

  test("shares with the diff what is about the file as it is now", async () => {
    const { user, openDiff, openCode } = await open();
    await openDiff(LOCK);
    const line = number("line 3").at(-1) ?? expect.fail();
    await user.click(line);
    await user.keyboard("Not this one.{Enter}");
    const old = screen.queryAllByRole("button", { name: /^Comment on old line/ }).at(-1);
    await user.click(old ?? expect.fail());
    await user.keyboard("This was right.{Enter}");
    await openCode(LOCK);
    await waitFor(() => expect(boxes()).toEqual([`Comment on line 3 of ${LOCK}: Not this one.`]));
    act(() => editor.comment(2));
    await user.keyboard("Nor this.{Enter}");
    await openDiff(LOCK);
    expect(boxes()).toContain(`Comment on line 2 of ${LOCK}: Nor this.`);
    expect(boxes()).toHaveLength(3);
  });
});

test("of many changes of a file, only the last one has the lines of the Code tab", async () => {
  const { user, openDiff, openCode } = await open();
  const file = "src/reset/tokens.ts";
  await openCode(file);
  act(() => editor.comment(3));
  await user.keyboard("Say who asks.{Enter}");
  await openDiff(file);
  // Both changes show this line.
  expect(number("line 3")).toHaveLength(2);
  expect(boxes()).toEqual(["Comment on line 3 of tokens.ts: Say who asks."]);
  // The one of the cost has a name.
  const diffs = screen.getAllByRole("table").filter((table) => !table.hasAttribute("aria-label"));
  expect(diffs.at(-1)?.contains(box("Comment on line 3 of tokens.ts"))).toBe(true);
});

describe("the list", () => {
  test("changes and deletes a comment, and Escape closes it", async () => {
    const { user, openCode } = await open();
    await openCode("src/mailer.ts");
    for (const line of [4, 6]) {
      act(() => editor.comment(line));
      await user.keyboard(`About ${line}.{Enter}`);
    }
    await openCode("src/server.ts");
    await user.click(button("2 comments"));
    expect(list().getAllByRole("listitem")).toHaveLength(2);
    await user.type(list().getByRole("textbox", { name: /line 4/ }), " And more.{Enter}");
    expect(boxes()[0]).toBe("Comment on line 4 of mailer.ts: About 4. And more.");
    // One that is empty for a moment does not vanish under the hands of the user.
    await user.clear(list().getByRole("textbox", { name: /line 6/ }));
    expect(button("1 comment")).toBeTruthy();
    expect(list().getAllByRole("listitem")).toHaveLength(2);
    await user.tab();
    await user.click(list().getByRole("textbox", { name: /line 4/ }));
    expect(list().getAllByRole("listitem")).toHaveLength(1);
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("region", { name: "Comments to send" })).toBeNull();
    expect(document.activeElement).toBe(button("1 comment"));
  });
});

test("comments that were not sent are there after a restart, and an empty box is not", async () => {
  const { user, openCode, demo, prompt } = await open();
  await openCode("src/mailer.ts");
  act(() => editor.comment(4));
  await user.keyboard("Close it.{Enter}");
  act(() => editor.comment(6));
  cleanup();

  const again = await open({ ...createDemo("done", 0.05), storage: demo.storage });
  expect(again.prompt.id).toBe(prompt.id);
  await again.openCode("src/mailer.ts");
  await waitFor(() => expect(boxes()).toEqual(["Comment on line 4 of mailer.ts: Close it."]));
  expect(button("1 comment")).toBeTruthy();
});
