import { MAX_IMAGES } from "@trama/core/protocol";
import type { ImageStorage } from "../lib/image-storage.ts";
import { prepareImage } from "../lib/images.ts";
import { Store } from "../lib/store.ts";
import { reportError } from "./project.ts";

/** An image that was not sent yet. */
export type Attached = { id: number; image: Blob };

/** Where images wait: in the prompt box of a project, by its folder, or in a reply, by its prompt. */
export type Box = { project: string } | { reply: string };

export type ImagesState = { boxes: Readonly<Record<string, readonly Attached[]>> };

const NONE: readonly Attached[] = [];
const keyOf = (box: Box) => ("project" in box ? `project ${box.project}` : `reply ${box.reply}`);

export const imagesIn = ({ boxes }: ImagesState, box: Box): readonly Attached[] =>
  boxes[keyOf(box)] ?? NONE;

/** The images that go with the next prompt of each project, and with each reply. */
export class Images {
  readonly store = new Store<ImagesState>({ boxes: {} });
  readonly #storage: ImageStorage;
  /** The last work on each box. It has to end before the next one, and before the box is sent. */
  readonly #working = new Map<string, Promise<unknown>>();
  readonly #restored = new Set<string>();
  #lastId = 0;

  constructor(storage: ImageStorage) {
    this.#storage = storage;
  }

  /** Brings back what was left in the box of a project when the app closed. */
  readonly restore = (project: string): void => {
    if (this.#restored.has(project)) return;
    this.#restored.add(project);
    const box = { project };
    const read = async () => {
      const left = await this.#storage.read(project);
      if (left.length > 0) this.#set(box, [...left.map(this.#name), ...this.of(box)]);
    };
    void this.#after(box, read).catch(reportError);
  };

  /** Adds the files that are images. Fails for the others, once the good ones are in the box. */
  readonly add = (box: Box, files: readonly Blob[]): Promise<void> =>
    this.#after(box, async () => {
      let problem: unknown = null;
      for (const file of files) {
        if (this.of(box).length >= MAX_IMAGES) {
          problem ??= new Error(`A prompt takes up to ${MAX_IMAGES} images.`);
          break;
        }
        try {
          this.#set(box, [...this.of(box), this.#name(await prepareImage(file))]);
        } catch (error) {
          problem ??= error;
        }
      }
      this.#save(box);
      if (problem) throw problem;
    });

  readonly remove = (box: Box, id: number): void => {
    this.#set(
      box,
      this.of(box).filter((attached) => attached.id !== id),
    );
    this.#save(box);
  };

  /** Puts images that are ready in the place of the ones that were there. */
  readonly replace = (box: Box, images: readonly Blob[]): Promise<void> =>
    this.#after(box, async () => {
      this.#set(box, images.map(this.#name));
      this.#save(box);
    });

  /** Takes what is in one box to the end of another one. */
  readonly move = (from: Box, to: Box): Promise<void> =>
    this.#after(to, async () => {
      const moved = await this.settled(from);
      if (moved.length === 0) return;
      this.#set(from, []);
      this.#save(from);
      this.#set(to, [...this.of(to), ...moved].slice(0, MAX_IMAGES));
      this.#save(to);
    });

  /** What is in the box once everything that the user added is there. */
  readonly settled = async (box: Box): Promise<readonly Attached[]> => {
    await this.#after(box, async () => {});
    return this.of(box);
  };

  readonly of = (box: Box): readonly Attached[] => imagesIn(this.store.get(), box);

  readonly #name = (image: Blob): Attached => {
    this.#lastId += 1;
    return { id: this.#lastId, image };
  };

  #after(box: Box, work: () => Promise<void>): Promise<void> {
    const key = keyOf(box);
    const done = (this.#working.get(key) ?? Promise.resolve()).then(work);
    this.#working.set(
      key,
      done.catch(() => {}),
    );
    return done;
  }

  #set(box: Box, images: readonly Attached[]): void {
    this.store.update({ boxes: { ...this.store.get().boxes, [keyOf(box)]: images } });
  }

  /** A reply is lost when the app closes, and its images with it. */
  #save(box: Box): void {
    if (!("project" in box)) return;
    const images = this.of(box).map(({ image }) => image);
    // Without it they are only lost when the app closes.
    this.#storage.write(box.project, images).catch(reportError);
  }
}
