// @vitest-environment jsdom
import "./setup.ts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";

const LAST = "Create a login endpoint with JWT and protect the admin routes.";

/** The whole app over the demonstration project. */
async function open(situation: string | null = null) {
  const { backend, storage } = createDemo(situation);
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  if (situation === null) await screen.findAllByText(LAST);
  const box = () => screen.getByRole<HTMLTextAreaElement>("combobox");
  return { user: userEvent.setup(), controller, backend, storage, box };
}

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const isSelected = (name: RegExp) => tab(name).getAttribute("aria-selected") === "true";

describe("prompt screen", () => {
  const keys = () =>
    [...(screen.queryByRole("list", { name: "Keys of the box" })?.children ?? [])].map(
      ({ textContent }) => textContent,
    );

  test("says which keys work in the box, and only the ones that do something", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "What do you want to build?" })).toBeTruthy();
    expect(keys()).toEqual([
      "Entersend",
      "Shift+Enternew line",
      "@mention a file",
      "Ctrl+Vpaste an image",
      "↑last prompt",
    ]);
  });

  test("without a project there are no files or prompts to offer", async () => {
    await open("empty");
    expect(keys()).toEqual(["Entersend", "Shift+Enternew line", "Ctrl+Vpaste an image"]);
  });

  test("a notice takes the place of the keys", async () => {
    await open("missing");
    expect(await screen.findByText("Claude Code is not installed")).toBeTruthy();
    expect(keys()).toEqual([]);
  });
});

describe("prompt box", () => {
  test("has the focus when the app opens, and again with a new prompt", async () => {
    const { user, box } = await open();
    expect(document.activeElement).toBe(box());
    await user.click(tab(/Graph/));
    await user.keyboard("{Control>}n{/Control}");
    expect(document.activeElement).toBe(box());
  });

  test("Enter sends, and the Graph tab opens on the new prompt", async () => {
    const { user, box } = await open();
    await user.type(box(), "Why is it slow?{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Why is it slow?" })).toBeTruthy();
    expect(isSelected(/Graph/)).toBe(true);
    await user.click(tab(/Prompt/));
    expect(box().value).toBe("");
  });

  test("Shift+Enter breaks the line, and an empty box sends nothing", async () => {
    const { user, box, backend } = await open();
    const send = vi.spyOn(backend, "send");
    await user.type(box(), "  {Enter}");
    await user.clear(box());
    await user.type(box(), "one{Shift>}{Enter}{/Shift}two");
    expect(box().value).toBe("one\ntwo");
    expect(send).not.toHaveBeenCalled();
    expect(isSelected(/Prompt/)).toBe(true);
  });

  test("Enter that ends the composition of a character does not send", async () => {
    const { user, box, controller } = await open();
    const submit = vi.spyOn(controller, "submit");
    await user.type(box(), "にほん");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(submit).toHaveBeenCalledOnce();
  });

  test("the up arrow brings the last prompt back, only when the box is empty", async () => {
    const { user, box } = await open();
    await user.type(box(), "text{ArrowUp}");
    expect(box().value).toBe("text");
    await user.clear(box());
    await user.type(box(), "{ArrowUp}");
    expect(box().value).toBe(LAST);
  });

  test("each project keeps its own draft, also after the app closes", async () => {
    const { user, box, backend, storage } = await open();
    await user.type(box(), "For the api");
    await user.click(screen.getByRole("button", { name: "storefront" }));
    await waitFor(() => expect(box().value).toBe(""));
    await user.type(box(), "For the store");
    await user.click(screen.getByRole("button", { name: "my-api" }));
    await waitFor(() => expect(box().value).toBe("For the api"));
    expect(new Controller(backend, storage).draft()).toBe("For the api");
  });

  const setup = () => screen.getByRole("button", { name: /^Model, effort, plan and commands: / });
  const choice = (name: RegExp) => screen.getByRole("menuitemradio", { name });
  const sent = (send: { mock: { calls: unknown[][] } }) =>
    send.mock.calls.map(([, request]) => request);

  test("the chosen model and level go with the prompt, and stay chosen", async () => {
    const { user, box, backend, storage } = await open();
    const send = vi.spyOn(backend, "send");
    expect(setup().textContent).toBe("Default model and effort");
    await user.click(setup());
    await user.click(choice(/^Opus 5\.6/));
    await user.click(setup());
    await user.click(choice(/^High/));
    expect(setup().textContent).toBe("Opus 5.6 · High");
    expect(new Controller(backend, storage).store.get().settings).toMatchObject({
      model: "opus",
      effort: "high",
    });
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual(
        expect.objectContaining({ op: "prompt.submit", model: "opus", effort: "high" }),
      ),
    );
  });

  test("an earlier version of a model can be chosen, with the levels that it has", async () => {
    const { user, box, backend } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    const earlier = within(screen.getByRole("group", { name: "Earlier versions" }));
    expect(
      earlier.getAllByRole("menuitemradio", { name: /^Opus/ }).map((item) => item.textContent),
    ).toEqual(["Opus 5.5", "Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6"]);
    await user.click(choice(/^Extra high/));
    await user.click(setup());
    await user.click(choice(/^Opus 4\.6/));
    // It runs one level below, and the button does not promise more.
    expect(setup().textContent).toBe("Opus 4.6 · High");
    await user.click(setup());
    const missing = choice(/^Extra high/);
    expect([missing.textContent, missing.matches(":disabled")]).toEqual([
      "Extra highnot in Opus 4.6",
      true,
    ]);
    expect(choice(/^High/).ariaChecked).toBe("true");
    await user.keyboard("{Escape}");
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual(
        expect.objectContaining({ model: "claude-opus-4-6", effort: "high" }),
      ),
    );
  });

  test("a model without levels sends none, and the level comes back with another", async () => {
    const { user, box, backend } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    await user.click(choice(/^Max/));
    await user.click(setup());
    await user.click(choice(/^Haiku 4\.5/));
    expect(setup().textContent).toBe("Haiku 4.5");
    await user.click(setup());
    await user.click(choice(/^Haiku 5\.5/));
    expect(setup().textContent).toBe("Haiku 5.5 · Max");
    await user.click(setup());
    await user.click(choice(/^Haiku 4\.5/));
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual({
        id: expect.any(Number),
        op: "prompt.submit",
        text: "Hi",
        model: "claude-haiku-4-5",
      }),
    );
  });

  test("the defaults send nothing, and the menu says what they were the last time", async () => {
    const { user, box, backend } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    expect(choice(/^Default model/).textContent).toBe("Default modellast: Opus 5.6");
    expect(choice(/^Default effort/).textContent).toBe("Default effortlast: Medium");
    await user.click(choice(/^Haiku 5/));
    await user.click(setup());
    // No prompt says what the default of this model is.
    expect(choice(/^Default effort/).textContent).toBe("Default effort");
    await user.click(choice(/^Default model/));
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual({
        id: expect.any(Number),
        op: "prompt.submit",
        text: "Hi",
      }),
    );
  });

  test("the user may leave commands to Claude Code, and the choice stays", async () => {
    const { user, box, backend, storage } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    expect(choice(/^Ask me/).ariaChecked).toBe("true");
    expect(choice(/^Auto/).textContent).toContain("The plan and edits outside it still ask you.");
    await user.click(choice(/^Auto/));
    expect(setup().textContent).toBe("Default model and effort · Auto");
    expect(new Controller(backend, storage).store.get().settings.auto).toBe(true);
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual({
        id: expect.any(Number),
        op: "prompt.submit",
        text: "Hi",
        auto: true,
      }),
    );
  });

  test("the user may let plans start right away, with auto mode, and go back", async () => {
    const { user, box, backend, storage } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    expect(choice(/^Review first/).ariaChecked).toBe("true");
    await user.click(choice(/^Start right away/));
    expect(setup().textContent).toBe("Default model and effort · Right away");
    expect(new Controller(backend, storage).store.get().settings.direct).toBe(true);
    await user.click(setup());
    expect(choice(/^Auto/).ariaChecked).toBe("true");
    expect(choice(/^Ask me/).matches(":disabled")).toBe(true);
    await user.keyboard("{Escape}");
    await user.type(box(), "Hi{Enter}");
    await waitFor(() =>
      expect(sent(send)).toContainEqual({
        id: expect.any(Number),
        op: "prompt.submit",
        text: "Hi",
        auto: true,
        direct: true,
      }),
    );
    await user.click(setup());
    await user.click(choice(/^Haiku 4\.5/));
    expect(setup().textContent).toBe("Haiku 4.5");
    await user.click(setup());
    expect(choice(/^Start right away/).textContent).toContain("Not in Haiku 4.5.");
    expect(choice(/^Review first/).ariaChecked).toBe("true");
    await user.click(choice(/^Review first/));
    // What the user had chosen for commands is still there.
    expect(new Controller(backend, storage).store.get().settings).toMatchObject({
      direct: false,
      auto: false,
    });
  });

  test("a model without auto mode asks, and says so", async () => {
    const { user, box, backend } = await open();
    const send = vi.spyOn(backend, "send");
    await user.click(setup());
    await user.click(choice(/^Auto/));
    await user.click(setup());
    await user.click(choice(/^Haiku 4\.5/));
    expect(setup().textContent).toBe("Haiku 4.5");
    await user.click(setup());
    const auto = choice(/^Auto/);
    expect([auto.textContent, auto.matches(":disabled"), auto.ariaChecked]).toEqual([
      "AutoNot in Haiku 4.5.",
      true,
      "false",
    ]);
    expect(choice(/^Ask me/).ariaChecked).toBe("true");
    await user.keyboard("{Escape}");
    await user.type(box(), "Hi{Enter}");
    await waitFor(() => expect(sent(send)).toContainEqual(expect.objectContaining({ text: "Hi" })));
    expect(sent(send)).not.toContainEqual(expect.objectContaining({ auto: true }));
  });

  test("the keyboard goes through the columns of the menu", async () => {
    const { user } = await open();
    act(() => setup().focus());
    await user.keyboard("{ArrowDown}");
    const columns = screen.getAllByRole("group").slice(-5);
    expect(columns.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Model",
      "Plan",
      "Earlier versions",
      "Effort",
      "Commands",
    ]);
    expect(document.activeElement).toBe(choice(/^Default model/));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(choice(/^Auto/));
    // Sideways, to what is chosen in the other column, or to its first item.
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(choice(/^Opus 5\.5/));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(choice(/^Default model/));
    await user.keyboard("{ArrowLeft}{ArrowRight}{ArrowRight}");
    expect(document.activeElement).toBe(choice(/^Default effort/));
    await user.keyboard("{End}{ArrowUp}{ArrowUp}{ArrowUp}{Enter}");
    expect(setup().textContent).toBe("Default model · Extra high");
    expect(document.activeElement).toBe(setup());
  });

  test("the keyboard reaches the plan below the models, and leaves them sideways", async () => {
    const { user } = await open();
    act(() => setup().focus());
    await user.keyboard("{ArrowDown}{ArrowRight}{ArrowLeft}");
    for (const name of [
      /^Opus 5\.6/,
      /^Sonnet 5\.6/,
      /^Fable 5\.2/,
      /^Haiku 5\.5/,
      /^Review first/,
      /^Start right away/,
    ]) {
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(choice(name));
    }
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(choice(/^Opus 5\.5/));
    await user.keyboard("{ArrowUp}{Enter}");
    expect(setup().textContent).toBe("Default model and effort · Right away");
  });
});

describe("files", () => {
  test("@ finds files, and the keyboard picks one", async () => {
    const { user, box } = await open();
    await user.type(box(), "Fix @rout");
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(4));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(box().value).toBe("Fix @src/routes/cart.ts ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(isSelected(/Prompt/)).toBe(true);
  });

  test("the button starts a mention at the caret, and Escape leaves it", async () => {
    const { user, box } = await open();
    await user.type(box(), "See");
    await user.click(screen.getByRole("button", { name: "Add a file" }));
    expect(box().value).toBe("See @");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("an address with @ is not a mention", async () => {
    const { user, box } = await open();
    await user.type(box(), "Write to ana@example");
    expect(box().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("opening a project", () => {
  test("sending without a project asks for the folder, for trust, and then waits", async () => {
    const { user, box, controller } = await open("empty");
    await user.type(box(), "Build a parser{Enter}");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("/home/ana/code/new-idea")).toBeTruthy();
    expect(controller.store.get().project).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Trust and open" }));
    const history = await screen.findByRole<HTMLInputElement>("checkbox");
    expect(box().value).toBe("Build a parser");
    expect(controller.store.get().project?.store.get().view?.enabled).toBe(false);

    await user.click(history);
    await user.type(box(), "{Enter}");
    await screen.findByRole("heading", { level: 1, name: "Build a parser" });
    expect(controller.store.get().project?.store.get().view).toMatchObject({
      enabled: true,
      history: false,
    });
  });

  const bar = () => within(screen.getByRole("navigation", { name: "Projects" }));
  /** Without the × of each letter, which only the mouse shows. */
  const names = () =>
    bar()
      .getAllByRole("button")
      .map((button) => button.ariaLabel)
      .filter((name) => !name?.startsWith("Close "));
  const current = () => bar().getByRole("button", { current: true }).ariaLabel;

  describe("with the + beside the projects", () => {
    const plus = () => bar().getByRole("button", { name: "Open a project" });

    test("a new project appears at once, selected, and the + stays last", async () => {
      const { user } = await open();
      expect(names()).toEqual(["my-api", "storefront", "tools", "Open a project"]);

      await user.click(plus());
      await user.click(await screen.findByRole("button", { name: "Trust and open" }));
      await waitFor(() => expect(current()).toBe("new-idea"));
      expect(names()).toEqual(["my-api", "new-idea", "storefront", "tools", "Open a project"]);
    });

    test("a fifth project takes the place of the one opened longest ago", async () => {
      const { user, controller, backend } = await open();
      for (const name of ["new-idea", "website"]) {
        vi.spyOn(backend, "pickFolder").mockResolvedValueOnce(`/home/ana/code/${name}`);
        await user.click(plus());
        await user.click(await screen.findByRole("button", { name: "Trust and open" }));
        await waitFor(() => expect(current()).toBe(name));
      }
      expect(names()).toEqual(["my-api", "new-idea", "storefront", "website", "Open a project"]);
      expect(controller.store.get().settings.projects).toContain("/home/ana/code/tools");
    });

    test("choosing no folder, or not trusting it, changes nothing", async () => {
      const { user, controller, backend } = await open();
      const start = vi.spyOn(backend, "startEngine");
      const { project, settings } = controller.store.get();

      const pick = vi.spyOn(backend, "pickFolder").mockResolvedValueOnce(null);
      await user.click(plus());
      expect(pick).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();

      await user.click(plus());
      const dialog = within(await screen.findByRole("dialog"));
      await user.click(dialog.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();

      expect(controller.store.get()).toMatchObject({ project, settings, error: null });
      expect(names()).toEqual(["my-api", "storefront", "tools", "Open a project"]);
      expect(start).not.toHaveBeenCalled();
    });

    test("without a project, one button opens the first", async () => {
      const { user } = await open("empty");
      expect(bar().getAllByRole("button")).toHaveLength(1);
      await user.click(bar().getByRole("button", { name: "Open" }));
      await user.click(await screen.findByRole("button", { name: "Trust and open" }));
      await waitFor(() => expect(names()).toEqual(["new-idea", "Open a project"]));
    });
  });

  describe("closing it", () => {
    const cross = (name: string) => bar().getByRole("button", { name: `Close ${name}` });
    const colour = (name: string) =>
      bar()
        .getByRole("button", { name })
        .firstElementChild?.className.match(/\bbg-\w+/)?.[0];
    const send = async (user: ReturnType<typeof userEvent.setup>, box: HTMLElement) => {
      await user.type(box, "Why?{Enter}");
      await screen.findByRole("heading", { level: 1, name: "Why?" });
    };

    test("the letter goes, the project used before comes back, and no colour changes", async () => {
      const { user } = await open();
      const before = ["my-api", "tools"].map(colour);
      await user.click(bar().getByRole("button", { name: "storefront" }));
      await waitFor(() => expect(current()).toBe("storefront"));
      await user.click(cross("storefront"));
      await waitFor(() => expect(current()).toBe("my-api"));
      expect(names()).toEqual(["my-api", "tools", "Open a project"]);
      expect(["my-api", "tools"].map(colour)).toEqual(before);
      expect(new Set(before).size).toBe(2);
    });

    test("one that is not on screen goes without changing what is", async () => {
      const { user, controller } = await open();
      const { project } = controller.store.get();
      await user.click(cross("tools"));
      expect(names()).toEqual(["my-api", "storefront", "Open a project"]);
      expect(controller.store.get().project).toBe(project);
    });

    test("it opens again from the list of the prompt box, without asking about trust", async () => {
      const { user } = await open();
      await user.keyboard("{Control>}w{/Control}");
      await waitFor(() => expect(current()).toBe("storefront"));
      await user.click(screen.getByRole("button", { name: "Project: storefront" }));
      await user.click(screen.getByRole("menuitemradio", { name: "my-api" }));
      await waitFor(() => expect(current()).toBe("my-api"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(names()).toEqual(["my-api", "storefront", "tools", "Open a project"]);
    });

    test("after the last one there is none, also when the app starts again", async () => {
      const { user, backend, storage } = await open();
      const menu = async () => user.click(screen.getByRole("button", { name: "Trama menu" }));
      for (const name of ["my-api", "storefront", "tools"]) {
        await waitFor(() => expect(current()).toBe(name));
        await menu();
        await user.click(screen.getByRole("menuitem", { name: new RegExp(`^Close ${name}`) }));
      }
      expect(bar().getAllByRole("button")).toHaveLength(1);
      expect(bar().getByRole("button", { name: "Open" })).toBeTruthy();
      await menu();
      const item = screen.getByRole<HTMLButtonElement>("menuitem", { name: /^Close the project/ });
      expect(item.disabled).toBe(true);
      expect(new Controller(backend, storage).store.get().project).toBeNull();
    });

    test("a prompt that is not finished is not stopped without asking", async () => {
      const { user, box, controller } = await open();
      await send(user, box());
      const running = () => controller.store.get().project?.store.get().prompts[0]?.status;
      await user.keyboard("{Control>}w{/Control}");
      const dialog = within(await screen.findByRole("dialog", { name: "Close my-api?" }));
      expect(dialog.getByText(/^P13 is not finished/)).toBeTruthy();
      // What the shortcut would do is covered.
      await user.keyboard("{Control>}w{/Control}");
      await user.click(dialog.getByRole("button", { name: "Keep it open" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(current()).toBe("my-api");
      expect(running()).not.toBe("interrupted");

      await user.click(cross("my-api"));
      await user.click(await screen.findByRole("button", { name: "Stop and close" }));
      await waitFor(() => expect(current()).toBe("storefront"));
      await user.click(screen.getByRole("tab", { name: /Prompt/ }));
      await user.click(screen.getByRole("button", { name: "Project: storefront" }));
      await user.click(screen.getByRole("menuitemradio", { name: "my-api" }));
      await waitFor(() => expect(running()).toBe("interrupted"));
    });

    test("a prompt of the terminal goes on, so there is nothing to ask", async () => {
      const { user, controller } = await open("running");
      await waitFor(() =>
        expect(controller.store.get().project?.store.get().prompts[0]).toMatchObject({
          source: "terminal",
          status: "running",
        }),
      );
      await user.click(cross("my-api"));
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(current()).toBe("storefront"));
    });
  });

  test("a folder that is not trusted is not opened nor remembered", async () => {
    const { user, controller, backend } = await open("empty");
    const start = vi.spyOn(backend, "startEngine");
    await user.keyboard("{Control>}o{/Control}");
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(controller.store.get()).toMatchObject({ project: null, settings: { projects: [] } });
    expect(start).not.toHaveBeenCalled();
  });

  test.each([
    ["missing", "Claude Code is not installed", "curl -fsSL https://claude.ai/install.sh | bash"],
    ["logged_out", "Claude Code is not signed in", "claude auth login"],
  ])("%s: says the command, and sends nothing", async (situation, title, command) => {
    const { user, box, controller } = await open(situation);
    await screen.findByRole("heading", { name: title });
    expect(screen.getByText(command)).toBeTruthy();
    await user.type(box(), "Hi{Enter}");
    await waitFor(() => expect(controller.store.get().tab).toBe("prompt"));
    expect(box().value).toBe("Hi");
  });

  test.each([
    ["already_open", "This project is open in another window"],
    ["loading", /Opening my-api/],
  ])("%s: says what is wrong", async (situation, text) => {
    await open(situation);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  test("a project in WSL without Node: says the command, and where to run it", async () => {
    await open("no_node");
    await screen.findByRole("heading", { name: "Node is missing or too old" });
    expect(screen.getByText(/did not find Node.* from a terminal of Ubuntu/s)).toBeTruthy();
    expect(screen.getByText(/nvm.*NODE_VERSION=24 bash$/)).toBeTruthy();
  });

  test("a project in WSL uses the Claude Code of the distribution, also on Windows", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
    const { controller } = await open("missing");
    void controller.openProject(String.raw`\\wsl$\Debian\srv\api`);
    controller.answerTrust(true);
    await screen.findByText(/Claude Code of Debian. Install it from a terminal of Debian/);
    expect(screen.getByText("curl -fsSL https://claude.ai/install.sh | bash")).toBeTruthy();
  });

  test("what WSL prints when it cannot start is shown, and is not taken for an answer", async () => {
    const { controller, backend } = await open();
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(backend, "startEngine").mockImplementation(async (_, output) => {
      output({ type: "line", line: "There is no distribution with the supplied name." });
      output({ type: "exited", stderr: "", problem: null });
    });
    void controller.openProject(String.raw`\\wsl.localhost\Gone\srv`);
    controller.answerTrust(true);
    await screen.findByText("There is no distribution with the supplied name.");
    report.mockRestore();
  });

  test("an engine that stopped can be started again", async () => {
    const { user } = await open("stopped");
    await user.click(await screen.findByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(screen.queryByText(/lost its connection/)).toBeNull());
    expect(screen.getAllByText(LAST).length).toBeGreaterThan(0);
  });
});

describe("window", () => {
  test("the button that maximizes says what it will do, also when the system did it", async () => {
    const { user, backend } = await open();
    const button = (name: string) => screen.queryByRole("button", { name });
    expect(button("Restore")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Maximize" }));
    expect(button("Restore")).toBeTruthy();
    expect(button("Maximize")).toBeNull();

    act(() => backend.toggleMaximize());
    expect(button("Maximize")).toBeTruthy();
  });

  test("a new prompt starts from the keyboard, with no button for it in the title bar", async () => {
    const { user, box } = await open();
    expect(
      within(screen.getByRole("banner")).queryByRole("button", { name: "New prompt" }),
    ).toBeNull();
    await user.keyboard("{Control>}2{/Control}");
    expect(isSelected(/Graph/)).toBe(true);
    await user.keyboard("{Control>}n{/Control}");
    expect(isSelected(/Prompt/)).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  test("shortcuts change tabs and toggle the history", async () => {
    const { user } = await open();
    await user.keyboard("{Control>}2{/Control}");
    expect(isSelected(/Graph/)).toBe(true);
    await user.keyboard("{Control>}1{/Control}");
    expect(isSelected(/Prompt/)).toBe(true);
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.getByRole("complementary", { name: "History" })).toBeTruthy();
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.queryByRole("complementary", { name: "History" })).toBeNull();
  });

  test("a prompt that runs can be cancelled with the keyboard and edited again", async () => {
    const { user, box } = await open();
    await user.type(box(), "Why?{Enter}");
    await screen.findByRole("button", { name: "Cancel" });
    await user.keyboard("{Control>}.{/Control}");
    await user.click(await screen.findByRole("button", { name: "Edit and send again" }));
    expect(box().value).toBe("Why?");
    expect(document.activeElement).toBe(box());
  });

  test("the history opens a prompt, loads older ones, and the arrows move between them", async () => {
    const { user } = await open();
    await user.keyboard("{Control>}b{/Control}");
    const panel = screen.getByRole("complementary", { name: "History" });
    const count = () => within(panel).getAllByRole("listitem").length;
    expect(count()).toBe(8);
    await user.click(within(panel).getByRole("button", { name: "Show older prompts" }));
    await waitFor(() => expect(count()).toBe(12));

    const title = (name: string) => screen.findByRole("heading", { level: 1, name });
    await user.click(within(panel).getByRole("button", { name: /Replace the logger/ }));
    await title("Replace the logger");
    const detail = screen.getByRole("complementary", { name: "Detail" });
    expect(within(detail).getByText("Usage limit reached")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Previous prompt" }));
    await title("Paginate the list of orders");
    await user.click(screen.getByRole("button", { name: "Next prompt" }));
    await user.click(screen.getByRole("button", { name: "Next prompt" }));
    await title("Upgrade the database driver");
  });

  test("the Graph tab counts the steps that wait for approval", async () => {
    await open();
    await waitFor(() => expect(tab(/Graph/).textContent).toContain("3 steps wait"));
  });

  test("menus work with the keyboard and give the focus back", async () => {
    const { user } = await open();
    const button = screen.getByRole("button", { name: "Trama menu" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement?.textContent).toContain("New prompt");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Open a project");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
