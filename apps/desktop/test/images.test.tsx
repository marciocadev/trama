// @vitest-environment jsdom
import "./setup.ts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { Controller, ControllerProvider } from "../src/app/controller.ts";
import { createDemo } from "../src/demo/backend.ts";
import { followDrops } from "../src/lib/drops.ts";
import { type ImageStorage, inMemory } from "../src/lib/image-storage.ts";
import { pastedFiles, prepareImage } from "../src/lib/images.ts";
import { picture, saved, sizeOf, standIn, transfer } from "./images.ts";

const MB = 1024 * 1024;
const STORE = "/home/ana/code/storefront";

standIn();

describe("an image for Claude", () => {
  const made = async (file: File) => {
    const image = await prepareImage(file);
    return [sizeOf(await image.text()), image.type];
  };

  test("goes as it is when Claude reads it", async () => {
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      const file = picture("a", "2576x900", { type, bytes: 2 * MB });
      const image = await prepareImage(file);
      expect([await image.text(), image.type]).toEqual([await file.text(), type]);
    }
  });

  test("goes with the format that it has, not the one of its name", async () => {
    const jpeg = picture("a.png", "30x20", { type: "image/jpeg", as: "image/png" });
    expect(await made(jpeg)).toEqual(["30x20", "image/jpeg"]);
    const unnamed = picture("a", "30x20", { type: "image/webp", as: "" });
    expect(await made(unnamed)).toEqual(["30x20", "image/webp"]);
  });

  test("stays when its file is moved before it is sent", async () => {
    const file = picture("a.png", "30x20");
    const image = await prepareImage(file);
    expect(image).not.toBe(file);
    expect(image).not.toBeInstanceOf(File);
  });

  test("becomes smaller when it is larger than Claude sees", async () => {
    expect(await made(picture("wide.png", "5152x1000"))).toEqual(["2576x500", "image/png"]);
    expect(await made(picture("line.png", "1x9000"))).toEqual(["1x2576", "image/png"]);
  });

  test("becomes a PNG when it is in another format", async () => {
    const bmp = picture("a.bmp", "30x20", { type: "image/bmp" });
    expect(await made(bmp)).toEqual(["30x20", "image/png"]);
  });

  test("becomes a JPEG when it is too heavy, and a photo does not try a PNG first", async () => {
    saved["image/png"] = 3 * MB;
    const heavy = { bytes: 2 * MB + 1 };
    expect(await made(picture("a.png", "30x20", heavy))).toEqual(["30x20", "image/jpeg"]);
    saved["image/png"] = 100;
    const photo = picture("a.jpg", "30x20", { type: "image/jpeg", ...heavy });
    expect(await made(photo)).toEqual(["30x20", "image/jpeg"]);
  });

  test("says why it cannot be one", async () => {
    await expect(prepareImage(new File(["%PDF"], "notes.pdf"))).rejects.toThrow(
      "notes.pdf is not an image that Trama can read. Use a PNG, JPEG, GIF or WebP image.",
    );
    saved["image/png"] = 3 * MB;
    saved["image/jpeg"] = 3 * MB;
    await expect(prepareImage(picture("a.png", "30x20", { bytes: 3 * MB }))).rejects.toThrow(
      "a.png is too large, also after Trama made it smaller.",
    );
  });
});

describe("what a paste brings", () => {
  const files = (list: File[], text = "", types = ["Files"]) =>
    pastedFiles(transfer(list, text, types) as unknown as DataTransfer);
  const image = picture("image.png");

  test("text wins, except when it is the name of the file", () => {
    expect(files([], "some text")).toBeNull();
    expect(files([image], "a cell of a sheet")).toBeNull();
    expect(files([image], "image.png")).toEqual([image]);
    expect(files([image])).toEqual([image]);
  });

  test("a clipboard that says nothing about itself may still have an image", () => {
    expect(files([])).toEqual([]);
  });
});

/** What jsdom has not. */
class FakeTransfer {
  readonly files: File[] = [];
  readonly types = ["Files"];
  readonly items = { add: (file: File) => this.files.push(file) };
}
class FakeDrag extends MouseEvent {
  readonly dataTransfer: unknown;
  constructor(type: string, { dataTransfer, ...options }: DragEventInit) {
    super(type, options);
    this.dataTransfer = dataTransfer;
  }
}

/** The whole app over the demonstration project. */
async function open(situation: string | null = "done", images: ImageStorage = inMemory()) {
  const { backend, storage } = createDemo(situation);
  const send = vi.fn(backend.send);
  const controller = new Controller({ ...backend, send }, storage, images);
  const { unmount } = render(
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>,
  );
  if (situation !== "empty") {
    await waitFor(() =>
      expect(controller.store.get().project?.store.get().connection).toBe("ready"),
    );
  }
  const names = (list: string) => {
    const found = screen.queryByRole("list", { name: list });
    return found ? within(found).getAllByRole("button", { name: /^Show/ }).length : 0;
  };
  return {
    user: userEvent.setup(),
    controller,
    images,
    send,
    unmount,
    box: () => screen.getByRole<HTMLTextAreaElement>("combobox"),
    waiting: () => names("Images to send"),
    ofPrompt: () => names("Images of the prompt"),
    prompts: () =>
      send.mock.calls.flatMap(([, request]) => (request.op === "prompt.submit" ? [request] : [])),
    alert: () => screen.getByRole("alert").textContent,
  };
}

const paste = (element: Element, clipboardData: ReturnType<typeof transfer>) =>
  fireEvent.paste(element, { clipboardData });
const drop = (element: Element, dataTransfer: ReturnType<typeof transfer>) =>
  fireEvent.drop(element, { dataTransfer });

describe("the box of the prompt", () => {
  test("takes images that are pasted, dropped and chosen, and sends them in order", async () => {
    const { user, box, waiting, ofPrompt, prompts } = await open();
    expect(paste(box(), transfer([picture("a.png", "1x1")]))).toBe(false);
    await waitFor(() => expect(waiting()).toBe(1));
    box().blur();
    drop(screen.getByRole("heading", { name: "What do you want to build?" }), transfer([], "text"));
    drop(screen.getByRole("button", { name: "Go" }), transfer([picture("b.png", "2x2")]));
    await waitFor(() => expect(waiting()).toBe(2));
    expect(document.activeElement).toBe(box());
    await user.upload(screen.getByLabelText("Images"), [
      picture("c.png", "3x3"),
      picture("d.png", "4x4"),
    ]);
    await waitFor(() => expect(waiting()).toBe(4));
    // Or the system would not say anything when the same file is chosen again.
    expect(screen.getByLabelText<HTMLInputElement>("Images").files).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Take out image 2" }));
    expect(document.activeElement).toBe(box());
    await user.type(box(), "Do like this{Enter}");
    await waitFor(() => expect(prompts()).toHaveLength(1));
    const [prompt] = prompts();
    expect(prompt?.text).toBe("Do like this");
    expect(prompt?.images?.map(({ data }) => sizeOf(atob(data)))).toEqual(["1x1", "3x3", "4x4"]);
    await waitFor(() => expect(ofPrompt()).toBe(3));

    await user.click(screen.getByRole("tab", { name: "Prompt" }));
    expect(waiting()).toBe(0);
  });

  test("text is pasted as always, and images alone are not a prompt", async () => {
    const { user, box, waiting, prompts } = await open();
    expect(paste(box(), transfer([], "some text"))).toBe(true);
    expect(waiting()).toBe(0);
    paste(box(), transfer([picture("a.png")]));
    await waitFor(() => expect(waiting()).toBe(1));
    await user.type(box(), "{Enter}");
    expect(prompts()).toEqual([]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Go" }).disabled).toBe(true);
    expect(box().placeholder).toBe("Say what the image is for");
  });

  test("on Linux the paste does not say that it brings an image", async () => {
    const { box, waiting, alert } = await open();
    const image = picture("", "5x5");
    const read = vi.fn(async () => [{ types: ["image/png"], getType: async () => image }]);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { read } } }));
    paste(box(), transfer([]));
    await waitFor(() => expect(waiting()).toBe(1));
    read.mockResolvedValue([]);
    paste(box(), transfer([]));
    await waitFor(() => expect(alert()).toContain("Trama found nothing to paste."));
    read.mockRejectedValue(new DOMException("Not allowed", "NotAllowedError"));
    paste(box(), transfer([]));
    await waitFor(() => expect(alert()).toContain("Trama found nothing to paste."));
    expect(waiting()).toBe(1);
  });

  test("the good files stay when another one is refused, and so does the text", async () => {
    const { user, box, waiting, alert } = await open();
    await user.type(box(), "Like this");
    paste(box(), transfer([new File(["%PDF"], "notes.pdf"), picture("a.png")]));
    await waitFor(() => expect(alert()).toContain("notes.pdf is not an image"));
    expect(waiting()).toBe(1);
    expect(box().value).toBe("Like this");
    const many = Array.from({ length: 11 }, (_, index) => picture(`${index}.png`));
    paste(box(), transfer(many));
    await waitFor(() => expect(alert()).toContain("A prompt takes up to 10 images."));
    expect(waiting()).toBe(10);
  });

  test("Enter right after the paste waits for the image", async () => {
    const { box, prompts } = await open();
    fireEvent.change(box(), { target: { value: "Like this" } });
    paste(box(), transfer([picture("a.png", "7x7")]));
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(prompts()).toHaveLength(1));
    expect(prompts()[0]?.images).toHaveLength(1);
  });

  test("the arrow brings the last prompt back with its images, but not over an image", async () => {
    const { user, box, waiting, ofPrompt } = await open();
    paste(box(), transfer([picture("a.png", "8x8")]));
    await user.type(box(), "With an image{Enter}");
    await waitFor(() => expect(ofPrompt()).toBe(1));
    await user.click(screen.getByRole("tab", { name: "Prompt" }));
    paste(box(), transfer([picture("b.png"), picture("c.png")]));
    await waitFor(() => expect(waiting()).toBe(2));
    await user.type(box(), "{ArrowUp}");
    expect(box().value).toBe("");
    await user.click(screen.getByRole("button", { name: "Take out image 2" }));
    await user.click(screen.getByRole("button", { name: "Take out image 1" }));
    await user.type(box(), "{ArrowUp}");
    expect(box().value).toBe("With an image");
    await waitFor(() => expect(waiting()).toBe(1));
  });

  test("a file that is dropped beside the box does not open in the place of the app", async () => {
    const { box, waiting } = await open();
    const heading = screen.getByRole("heading", { name: "What do you want to build?" });
    expect(drop(heading, transfer([picture("a.png")]))).toBe(false);
    expect(fireEvent.dragOver(heading, { dataTransfer: transfer([picture("a.png")]) })).toBe(false);
    // A link would take the place of the app too. Text still goes into a box.
    expect(drop(heading, transfer([], "https://example.com"))).toBe(false);
    expect(drop(box(), transfer([], "some text"))).toBe(true);
    const other = document.body.appendChild(document.createElement("textarea"));
    expect(drop(other, transfer([], "some text"))).toBe(true);
    expect(drop(other, transfer([picture("a.png")]))).toBe(false);
    other.remove();
    expect(waiting()).toBe(0);
  });

  test("the pointer says where a file can be dropped", async () => {
    const { box } = await open();
    const effect = (element: Element) => {
      const dataTransfer = { ...transfer([picture("a.png")]), dropEffect: "" };
      fireEvent.dragOver(element, { dataTransfer });
      return dataTransfer.dropEffect;
    };
    expect(effect(box())).toBe("copy");
    expect(effect(screen.getByRole("heading", { name: "What do you want to build?" }))).toBe(
      "none",
    );
  });

  test("on Linux the drop comes from Rust, with the files that WebKit hides", async () => {
    const { controller, box, waiting, alert } = await open();
    vi.stubGlobal("DataTransfer", FakeTransfer);
    vi.stubGlobal("DragEvent", FakeDrag);
    const files = [picture("a.png", "1x1"), new File([], "folder"), picture("b.jpg", "2x2")];
    const onDrop = followDrops(async (index) => {
      if (index === 1) throw new Error("A folder");
      return (files[index] as File).arrayBuffer();
    });
    const addresses = { types: ["text/uri-list", "text/html"], files: [], getData: () => "" };
    // Only WebKit on Linux says so little. In the others these are links.
    expect(fireEvent.dragOver(box(), { dataTransfer: addresses })).toBe(true);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("X11; Linux x86_64 AppleWebKit/605");
    expect(fireEvent.dragOver(box(), { dataTransfer: addresses })).toBe(false);
    await onDrop(files.map(({ name }) => name));
    await waitFor(() => expect(alert()).toContain("folder is not an image that Trama can read."));
    expect(waiting()).toBe(2);

    // Beside the box, where nothing takes it.
    fireEvent.dragOver(screen.getByRole("tab", { name: "Prompt" }), { dataTransfer: addresses });
    await onDrop(["a.png"]);
    await controller.images.settled(controller.promptBox());
    expect(waiting()).toBe(2);
  });
});

describe("images that were not sent", () => {
  test("are there after a restart, in their project only", async () => {
    const first = await open();
    paste(first.box(), transfer([picture("a.png"), picture("b.png")]));
    await waitFor(() => expect(first.waiting()).toBe(2));
    await first.controller.images.settled(first.controller.promptBox());
    first.unmount();

    const second = await open("done", first.images);
    await waitFor(() => expect(second.waiting()).toBe(2));
    await second.controller.openProject(STORE);
    await waitFor(() => expect(second.waiting()).toBe(0));
    await second.controller.openProject("/home/ana/code/my-api");
    await second.controller.images.settled(second.controller.promptBox());
    await waitFor(() => expect(second.waiting()).toBe(2));
    second.unmount();

    // What was sent is not brought back.
    const third = await open("done", first.images);
    await waitFor(() => expect(third.waiting()).toBe(2));
    await third.user.type(third.box(), "Go{Enter}");
    await waitFor(() => expect(third.ofPrompt()).toBe(2));
    third.unmount();
    const fourth = await open("done", first.images);
    await fourth.controller.images.settled(fourth.controller.promptBox());
    expect(fourth.waiting()).toBe(0);
  });

  test("go to the first project, with the text that was written before there was one", async () => {
    const { user, controller, box, waiting } = await open("empty");
    paste(box(), transfer([picture("a.png")]));
    await user.type(box(), "An idea");
    await waitFor(() => expect(waiting()).toBe(1));
    const opened = controller.openProject(STORE);
    controller.answerTrust(true);
    await opened;
    await waitFor(() => expect(waiting()).toBe(1));
    expect(box().value).toBe("An idea");
    expect(controller.images.of({ project: "" })).toEqual([]);
  });

  test("stay where they are when the project has a text of its own", async () => {
    const { controller, box, waiting } = await open("done");
    controller.setDraft("Mine");
    for (const { root } of controller.store.get().settings.open) controller.closeProject(root);
    await waitFor(() => expect(controller.store.get().project).toBeNull());
    paste(box(), transfer([picture("a.png")]));
    await waitFor(() => expect(waiting()).toBe(1));
    await controller.openProject("/home/ana/code/my-api");
    await controller.images.settled(controller.promptBox());
    expect(box().value).toBe("Mine");
    expect(waiting()).toBe(0);
    expect(controller.images.of({ project: "" })).toHaveLength(1);
  });

  test("do not replace one that is pasted while they are read", async () => {
    let answer = (_: readonly Blob[]) => {};
    const slow = new Promise<readonly Blob[]>((resolve) => {
      answer = resolve;
    });
    const write = vi.fn(async () => {});
    const read = (root: string) => (root === "" ? Promise.resolve([]) : slow);
    const { controller, box, waiting } = await open("done", { read, write });
    controller.images.store.update({
      boxes: {
        [`project ${controller.store.get().project?.root}`]: [{ id: 99, image: picture("a") }],
      },
    });
    paste(box(), transfer([picture("b.png")]));
    answer([picture("c.png")]);
    await waitFor(() => expect(waiting()).toBe(3));

    // A reply is lost when the app closes, so nothing of it is written.
    write.mockClear();
    await controller.images.add({ reply: "p1" }, [picture("d.png")]);
    expect(write).not.toHaveBeenCalled();
  });

  test("still go to Claude when this computer cannot keep them", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = async () => {
      throw new Error("No room");
    };
    const { user, box, waiting, prompts } = await open("done", { read: broken, write: broken });
    paste(box(), transfer([picture("a.png")]));
    await waitFor(() => expect(waiting()).toBe(1));
    await user.type(box(), "Go{Enter}");
    await waitFor(() => expect(prompts()[0]?.images).toHaveLength(1));
  });
});

describe("in the graph", () => {
  test("a reply takes images too, and each prompt has its own", async () => {
    const { user, waiting, ofPrompt, prompts } = await open();
    await user.click(screen.getByRole("tab", { name: "Graph" }));
    const reply = await screen.findByLabelText("Continue this conversation");
    paste(reply, transfer([picture("a.png", "9x9")]));
    await waitFor(() => expect(waiting()).toBe(1));
    expect(ofPrompt()).toBe(0);
    await user.type(reply, "And now this{Enter}");
    await waitFor(() => expect(ofPrompt()).toBe(1));
    expect(prompts()[0]?.images).toHaveLength(1);
    expect(waiting()).toBe(0);
  });

  test("a click shows the image in its full size, and Escape closes it", async () => {
    const { user, box, ofPrompt } = await open();
    paste(box(), transfer([picture("a.png")]));
    await user.type(box(), "Go{Enter}");
    await waitFor(() => expect(ofPrompt()).toBe(1));
    await user.click(screen.getByRole("button", { name: "Show image 1" }));
    const dialog = screen.getByRole("dialog", { name: "Image" });
    expect(dialog.querySelector("img")?.src).toMatch(/^blob:/);
    await user.click(within(dialog).getByRole("button", { name: "Close the image" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("an image that could not be read is asked for again", async () => {
    const { user, controller, box, ofPrompt, send } = await open();
    paste(box(), transfer([picture("a.png"), picture("b.png")]));
    await user.type(box(), "Go{Enter}");
    await waitFor(() => expect(ofPrompt()).toBe(2));
    const { project } = controller.store.get();
    const id = project?.store.get().selectedId ?? "";
    const asked = () => send.mock.calls.filter(([, { op }]) => op === "prompt.image").length;
    const before = asked();
    await project?.readImage(id, 0);
    expect(asked()).toBe(before);
    await expect(project?.readImage(id, 7)).rejects.toThrow("no such image");
    await expect(project?.readImage(id, 7)).rejects.toThrow("no such image");
    expect(asked()).toBe(before + 2);
  });

  test("a prompt that is edited comes back with its images, and an image that is gone says so", async () => {
    const { user, controller, box, waiting, ofPrompt, alert } = await open();
    paste(box(), transfer([picture("a.png"), picture("b.png")]));
    await user.type(box(), "Go{Enter}");
    await waitFor(() => expect(ofPrompt()).toBe(2));
    const project = controller.store.get().project;
    const prompt = Object.values(project?.store.get().graphs ?? {}).find(
      ({ text }) => text === "Go",
    );
    if (!project || !prompt) throw new Error("The prompt was not sent");
    await controller.editAgain(prompt);
    expect(waiting()).toBe(2);
    expect(box().value).toBe("Go");

    vi.spyOn(project, "readImage").mockRejectedValue(
      new Error("The image is no longer on this computer."),
    );
    await controller.editAgain(prompt);
    await waitFor(() => expect(alert()).toContain("no longer on this computer"));
    expect(waiting()).toBe(0);
    expect(box().value).toBe("Go");
  });
});
