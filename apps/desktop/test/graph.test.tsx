// @vitest-environment jsdom
import "./setup.ts";
import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { folderName } from "../src/app/project.ts";
import { createDemo } from "../src/demo/backend.ts";

/** The Graph tab over the demonstration project, whose last prompt is in the given situation. */
async function open(situation: string | null = null) {
  const { backend, storage } = createDemo(situation, 0.05);
  const controller = new Controller(backend, storage);
  render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  const user = userEvent.setup();
  const sent = vi.spyOn(backend, "send");
  const requests = (op: string) =>
    sent.mock.calls.map(([, request]) => request).filter((request) => request.op === op);
  await user.keyboard("{Control>}2{/Control}");
  await screen.findByRole("complementary", { name: "Detail" });
  return { user, controller, backend, storage, requests };
}

/** Click on one with `fireEvent`: the simulated mouse of user-event breaks the code that drags. */
const node = (name: string | RegExp) => screen.getByRole("group", { name });
const detail = () => within(screen.getByRole("complementary", { name: "Detail" }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const isLit = (element: Element | null) => element?.className.includes("border-ink-2") ?? false;
const quote = (text: string) => screen.getByText(text);

describe("prompt and steps", () => {
  test("a quote and its step light up together, both ways", async () => {
    const { user } = await open();
    const box = () => node(/^S2/).querySelector(".rounded-panel");
    expect(isLit(box())).toBe(false);

    await user.hover(quote("login endpoint with JWT"));
    expect(isLit(box())).toBe(true);
    expect(isLit(node(/^S3/).querySelector(".rounded-panel"))).toBe(false);
    await user.unhover(quote("login endpoint with JWT"));
    expect(isLit(box())).toBe(false);

    await user.hover(node(/^S3/));
    expect(quote("protect the admin routes").dataset.highlighted).toBe("true");
    expect(quote("login endpoint with JWT").dataset.highlighted).toBeUndefined();
    await user.unhover(node(/^S3/));

    button("S1: Store password hashes").focus();
    await waitFor(() => expect(isLit(node(/^S1/).querySelector(".rounded-panel"))).toBe(true));
  });

  test("quotes inside others light up every step that they belong to", async () => {
    const { user } = await open("done");
    await user.hover(quote("by email"));
    const lit = screen
      .getAllByRole("group")
      .filter((element) => isLit(element.querySelector(".rounded-panel")))
      .map((element) => element.getAttribute("aria-label"));
    expect(lit).toEqual(["S2: Send the link", "S3: Text of the message"]);
  });

  test("clicking on a quote opens the step", async () => {
    const { user } = await open();
    await user.click(quote("login endpoint with JWT"));
    expect(
      detail().getByRole("heading", { name: "Login endpoint that returns a JWT" }),
    ).toBeTruthy();
  });
});

describe("keyboard", () => {
  test("the graph is one stop, the arrows move between nodes and Enter opens", async () => {
    const { user } = await open();
    const stops = () => screen.getAllByRole("group").filter((element) => element.tabIndex === 0);
    expect(stops()).toEqual([node("Prompt P12")]);
    node("Prompt P12").focus();
    await user.keyboard("{ArrowRight}{ArrowUp}{ArrowDown}");
    expect(document.activeElement).toBe(node(/^S2/));
    expect(stops()).toEqual([node(/^S2/)]);
    await user.keyboard("{ArrowRight}{Enter}");
    expect(detail().getByRole("heading", { level: 2 }).textContent).toMatch(/^Protect the admin/);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "Detail" })).toBeNull();
    expect(document.activeElement).toBe(node(/^S3/));
  });

  test("the space bar includes and leaves out", async () => {
    const { user } = await open();
    node(/^S3/).focus();
    await user.keyboard(" ");
    expect(within(node(/^S3/)).getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
    expect(screen.getByText("2 of 3 steps")).toBeTruthy();
  });
});

describe("layout", () => {
  const drag = (element: HTMLElement, x: number, y: number) => {
    const fire = (
      target: Element | Window,
      type: "mouseDown" | "mouseMove" | "mouseUp",
      by = 0,
    ) => {
      const at = { clientX: 10 + x * by, clientY: 10 + y * by, button: 0 };
      const event = createEvent[type](target, at);
      // The code that drags asks an event in which window it was, and simulated ones do not know.
      Object.defineProperty(event, "view", { value: window });
      fireEvent(target, event);
    };
    fire(element, "mouseDown");
    fire(window, "mouseMove", 0.5);
    fire(window, "mouseMove", 1);
    fire(window, "mouseUp", 1);
  };
  const place = (name: string | RegExp) => node(name).style.transform;

  test("a node stays where the user left it, also after the app closes, until it is restored", async () => {
    const { user, backend, storage } = await open();
    const [first, second] = [place(/^S1/), place(/^S2/)];
    drag(node(/^S1/), 200, 90);
    const moved = place(/^S1/);
    expect(moved).not.toBe(first);

    await user.click(button("Approve"));
    await screen.findByText(/Everything you approved is done/, undefined, { timeout: 3_000 });
    expect([place(/^S1/), place(/^S2/)]).toEqual([moved, second]);
    expect(new Controller(backend, storage).layoutOf("prompt-0012")).toMatchObject({
      "prompt-0012-plan-1-step-1": { x: expect.any(Number), y: expect.any(Number) },
    });

    await user.keyboard("{Control>}1{/Control}{Control>}2{/Control}");
    expect(place(/^S1/)).toBe(moved);
    await user.click(button("Restore the layout"));
    expect(place(/^S1/)).toBe(first);
    expect(screen.queryByRole("button", { name: "Restore the layout" })).toBeNull();
  });
});

describe("review", () => {
  test("approving a part leaves out what depends on it, and says so", async () => {
    const { user, requests } = await open();
    await user.click(within(node(/^S2/)).getByRole("checkbox"));
    expect(screen.getByText(/S3 also leaves/)).toBeTruthy();
    fireEvent.click(node(/^S1/));
    await user.click(detail().getByRole("checkbox", { name: "Existing users keep working" }));
    await user.click(button("Approve 1"));
    expect(requests("plan.decide")).toMatchObject([
      {
        planId: "prompt-0012-plan-1",
        decision: {
          kind: "approve",
          stepIds: ["prompt-0012-plan-1-step-1"],
          droppedCriteria: ["prompt-0012-plan-1-step-1-criterion-2"],
        },
      },
    ]);
    await waitFor(() => expect(within(node(/^S1/)).getByText("Done")).toBeTruthy());
    expect(within(node(/^S3/)).getByText("Left out")).toBeTruthy();
    expect(within(node(/^S1/)).getByText(/1 of 1 criterion/)).toBeTruthy();
  });

  test("nothing to do cannot be approved, also not with the keyboard", async () => {
    const { user, requests } = await open();
    await user.click(within(node(/^S1/)).getByRole("checkbox"));
    expect(screen.getByText(/S3 also leaves/)).toBeTruthy();
    await user.click(within(node(/^S2/)).getByRole("checkbox"));
    expect(screen.getByText("0 of 3 steps")).toBeTruthy();
    expect(button("Approve")).toHaveProperty("disabled", true);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(requests("plan.decide")).toEqual([]);
  });

  test("Ctrl+Enter approves on the Graph tab, and not on the Prompt tab", async () => {
    const { user, requests } = await open();
    await user.keyboard("{Control>}1{/Control}");
    screen.getByRole("tab", { name: /Prompt/ }).focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(requests("plan.decide")).toEqual([]);
    await user.keyboard("{Control>}2{/Control}{Control>}{Enter}{/Control}");
    await waitFor(() => expect(requests("plan.decide")).toHaveLength(1));
    await screen.findByText(/Everything you approved is done/, undefined, { timeout: 3_000 });
  });

  test("asking for changes sends the text, never approves, and brings another plan", async () => {
    const { user, requests } = await open();
    await user.click(within(node(/^S3/)).getByRole("checkbox"));
    await user.click(button("Request changes"));
    await user.keyboard("{Enter}Limit the attempts{Control>}{Enter}{/Control}");
    expect(requests("plan.decide")).toMatchObject([
      { decision: { kind: "request_changes", feedback: "Limit the attempts" } },
    ]);
    await waitFor(() => expect(node("S4: Limit the attempts to sign in")).toBeTruthy());
    // The choices were about the other plan.
    expect(screen.getByText("Review 4 steps")).toBeTruthy();
  });

  test("the keyboard approves once, and never while changes are being asked for", async () => {
    const { user, controller, requests } = await open();
    await user.click(button("Request changes"));
    node(/^S1/).focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(requests("plan.decide")).toEqual([]);
    await user.click(button("Cancel"));
    await Promise.all([controller.approve(), controller.approve()]);
    expect(requests("plan.decide")).toHaveLength(1);
  });

  test("Escape leaves the text, and rejecting ends the prompt", async () => {
    const { user, requests } = await open();
    await user.click(button("Request changes"));
    await user.keyboard("No{Escape}");
    expect(screen.queryByLabelText("What should change in the plan?")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Detail" })).toBeTruthy();
    await user.click(button("Reject"));
    expect(requests("plan.decide")).toMatchObject([{ decision: { kind: "reject" } }]);
    await waitFor(() => expect(within(node(/^S1/)).getByText("Rejected")).toBeTruthy());
    expect(button("Edit and send again")).toBeTruthy();
  });
});

describe("while Claude works", () => {
  test("a permission shows everything, and each answer goes to its request", async () => {
    const { user, requests } = await open("permission");
    const card = async (name: string) => {
      await screen.findByRole("heading", { name });
      return within(screen.getByRole("region", { name: "Permission request" }));
    };
    const command = await card("Claude wants to run a command");
    expect(command.getByText(/docker compose down --volumes/)).toBeTruthy();
    expect(command.getByText("1 more after this")).toBeTruthy();
    expect(within(node("Prompt P12")).getByText("Waiting for your permission")).toBeTruthy();
    await user.click(command.getByRole("button", { name: "Deny" }));
    const edit = await card("Claude wants to change a file");
    expect(edit.getByText("src/config.ts")).toBeTruthy();
    expect(edit.getByText(/process.env.JWT_SECRET/)).toBeTruthy();
    await user.click(edit.getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Permission/ })).toBeNull());
    expect(requests("permission.decide")).toMatchObject([
      { requestId: "prompt-0012-permission-1", allow: false },
      { requestId: "prompt-0012-permission-2", allow: true },
    ]);
  });

  test("the user is told once when a plan or a permission waits", async () => {
    const { user, backend } = await open();
    const notify = vi.spyOn(backend, "notify");
    await user.keyboard("{Control>}n{/Control}Add a login{Enter}");
    await waitFor(() =>
      expect(notify.mock.calls).toEqual([["P13 has a plan for you", "Add a login"]]),
    );
    await user.click(button("Approve"));
    await screen.findByRole("region", { name: "Permission request" });
    expect(notify.mock.calls.slice(1)).toEqual([["P13 asks for permission", "Add a login"]]);
    for (const answer of ["Allow once", "Allow once"])
      await user.click(await screen.findByRole("button", { name: answer }));
    await waitFor(
      () => expect(notify.mock.calls.slice(2)).toEqual([["P13 is done", "Add a login"]]),
      { timeout: 10_000 },
    );
  });

  test("with more than one project open, the user is told which one has news", async () => {
    const { user, controller, backend } = await open();
    const notify = vi.spyOn(backend, "notify");
    const [first = "", second = ""] = controller.store.get().settings.projects;
    await user.keyboard("{Control>}n{/Control}Why is it slow?{Enter}");
    await controller.openProject(second);
    await waitFor(() =>
      expect(notify.mock.calls).toEqual([
        [`P13 has an answer · ${folderName(first)}`, "Why is it slow?"],
      ]),
    );
  });

  test("another prompt that waits is one click away", async () => {
    const { user } = await open();
    await user.keyboard("{Control>}n{/Control}Why is it slow?{Enter}");
    await user.click(await screen.findByRole("button", { name: "P12 is waiting for you" }));
    expect(button("Approve")).toBeTruthy();
  });
});

describe("changes", () => {
  test("a file opens its diff, and is marked as reviewed", async () => {
    const { user } = await open("done");
    fireEvent.click(node(/^S2/));
    expect(detail().getByText("Outside the scope of the step")).toBeTruthy();
    await user.click(detail().getByRole("button", { name: /reset\.ts/ }));
    const diff = within(
      await screen.findByRole("region", { name: "Changes in src/routes/reset.ts" }),
    );
    expect(await diff.findByText(/app\.post\("\/reset"/)).toBeTruthy();
    await user.click(diff.getByRole("button", { name: "Mark as reviewed" }));
    expect(await diff.findByRole("button", { name: "Reviewed", pressed: true })).toBeTruthy();
    await user.click(diff.getByRole("button", { name: "Previous file" }));
    expect(await screen.findByText(/may hold secrets/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: /Changes in/ })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Detail" })).toBeTruthy();
  });

  test("a change outside the plan is assigned to a step", async () => {
    const { user } = await open("done");
    fireEvent.click(node("Outside the plan"));
    await user.click(button("Assign package-lock.json to a step"));
    // A constraint does no work, so it explains no change.
    expect(screen.queryByRole("menuitem", { name: /No new dependency/ })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: /Send the link/ }));
    await waitFor(() => expect(detail().getByText("package-lock.json")).toBeTruthy());
    expect(detail().getByRole("heading", { level: 2 }).textContent).toBe("Send the link");
    expect(within(node("Outside the plan")).getByText(/1 file changed/)).toBeTruthy();
  });

  test("the answer is Markdown, without links that lead anywhere", async () => {
    await open("done");
    expect(detail().getByRole("table")).toBeTruthy();
    expect(detail().getByText("once").tagName).toBe("STRONG");
    expect(detail().queryByRole("link")).toBeNull();
    expect(detail().getByText("(https://example.com/mailer)")).toBeTruthy();
  });
});

describe("the canvas", () => {
  test("shows nothing of the library that draws it, for one prompt and for all", async () => {
    const { user } = await open();
    expect(node("Prompt P12")).toBeTruthy();
    expect(screen.queryByText(/react flow/i)).toBeNull();
    await user.click(button("All prompts"));
    await waitFor(() => expect(node("Prompt P1")).toBeTruthy());
    expect(screen.queryByText(/react flow/i)).toBeNull();
  });
});

describe("other prompts", () => {
  test("a reply continues the conversation", async () => {
    const { user, controller, requests } = await open("done");
    const { graphs, selectedId } = controller.store.get().project?.store.get() ?? {};
    const session = graphs?.[selectedId ?? ""]?.sessionId;
    await user.type(
      screen.getByLabelText("Continue this conversation"),
      "And in Portuguese?{Enter}",
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "And in Portuguese?" }),
    ).toBeTruthy();
    expect(requests("prompt.submit")).toMatchObject([
      { text: "And in Portuguese?", resume: session },
    ]);
  });

  test("a step of another prompt leads to it", async () => {
    await open("done");
    fireEvent.click(node("P10, S1: Module for the mailer"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Extract the mailer" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(detail().getByRole("heading", { level: 2 }).textContent).toBe("Module for the mailer"),
    );
  });

  test("a prompt from the history of the repository says what it does not have", async () => {
    const { user, controller } = await open();
    await act(() => controller.loadMore());
    const imported = controller.store
      .get()
      .project?.store.get()
      .prompts.find(({ text }) => text.startsWith("Validate the body"));
    act(() => controller.showPrompt(imported?.id ?? ""));
    await waitFor(() => expect(detail().getByText(/no answers, evidence or code/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Continue this conversation" })).toBeNull();
    fireEvent.click(node(/^S1/));
    await user.click(await detail().findByRole("button", { name: /schemas\.ts/ }));
    expect(await screen.findByText(/on the computer that made it/)).toBeTruthy();
  });

  test("all prompts are together, and one of them opens", async () => {
    const { user } = await open();
    await user.click(button("All prompts"));
    await waitFor(() => expect(node("Prompt P1")).toBeTruthy());
    expect(screen.getAllByRole("group")).toHaveLength(12);
    fireEvent.click(node("Prompt P4"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Validate the body of every POST" }),
    ).toBeTruthy();
  });
});
