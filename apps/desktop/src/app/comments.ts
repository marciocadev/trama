import type { PromptGraph } from "@trama/core/protocol";
import { splitLines } from "../features/code/lines.ts";
import { codeOf, type LineComment, type Lines, locate, type Placed } from "../lib/comments.ts";
import type { Settings } from "../lib/settings.ts";
import { Store } from "../lib/store.ts";
import type { Project } from "./project.ts";

export type CommentsState = {
  /** Where the lines are now, by comment. Null for the ones that the file does not have any more. */
  places: Readonly<Record<string, Lines | null>>;
  /** The comment that must take the focus when it is on screen. */
  wanted: string | null;
  isListOpen: boolean;
};

/** The lines that the user chose, and where they read them. */
export type NewComment = Pick<LineComment, "promptId" | "file" | "changeId" | "isOld"> &
  Lines & { lines: readonly string[] };

type Saved = Settings["comments"];

type Options = {
  project: () => Project | null;
  /** The comments of every project. */
  read: () => Saved;
  save: (comments: Saved) => void;
};

export const isWritten = ({ text }: LineComment): boolean => text.trim() !== "";

/** What the user writes about lines of the code, until it goes to Claude. */
export class Comments {
  readonly store = new Store<CommentsState>({ places: {}, wanted: null, isListOpen: false });
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
    this.#tidy();
  }

  /** Opens a box under the lines, or goes to the one that is already there. */
  readonly start = ({ lines, ...chosen }: NewComment): void => {
    const root = this.#options.project()?.root;
    if (root === undefined) return;
    this.#tidy();
    const saved = this.#options.read();
    const others = saved[root] ?? [];
    const same = others.find((other) => KEYS.every((key) => other[key] === chosen[key]));
    if (same) {
      this.want(same.id);
      return;
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const comment = { id, ...chosen, ...codeOf(lines), text: "" };
    this.#options.save({ ...saved, [root]: [...others, comment] });
    this.want(id);
  };

  readonly write = (id: string, text: string): void =>
    this.#change((comments) =>
      comments.map((comment) => (comment.id === id ? { ...comment, text } : comment)),
    );

  /** The user is done with a box. Without text there is no comment. */
  readonly leave = (id: string): void =>
    this.#change((comments) =>
      comments.filter((comment) => comment.id !== id || isWritten(comment)),
    );

  readonly remove = (ids: readonly string[]): void =>
    this.#change((comments) => comments.filter(({ id }) => !ids.includes(id)));

  readonly want = (wanted: string | null): void => this.store.update({ wanted });

  readonly showList = (isListOpen: boolean): void => {
    if (isListOpen) this.#tidy();
    this.store.update({ isListOpen });
  };

  /** Looks for the lines in the files as they are now. */
  readonly place = async (
    project: Project,
    comments: readonly LineComment[],
  ): Promise<Placed[]> => {
    const files = new Set(comments.filter(({ isOld }) => !isOld).map(({ file }) => file));
    const texts = new Map(
      await Promise.all(
        [...files].map(async (file) => {
          const { text } = await project.readFile(file);
          return [file, text === null ? null : splitLines(text)] as const;
        }),
      ),
    );
    const placed = comments.map((comment) => {
      const { file, isOld, first, last } = comment;
      // The old text of a change stays what it was.
      const place = isOld ? { first, last } : locate(texts.get(file) ?? null, comment);
      return { comment, place };
    });
    this.store.update({
      places: Object.fromEntries(placed.map(({ comment, place }) => [comment.id, place])),
    });
    return placed;
  };

  /**
   * The comments of a prompt, ready to send. Null when lines are gone and the user was not told
   * yet: then the list opens, and says which ones.
   */
  readonly toSend = async (
    project: Project,
    prompt: PromptGraph | null,
  ): Promise<Placed[] | null> => {
    const known = this.store.get().places;
    const placed = await this.place(
      project,
      commentsOf(this.#options.read()[project.root] ?? [], prompt?.id ?? null),
    );
    const isNews = placed.some(
      ({ comment, place }) => place === null && known[comment.id] !== null,
    );
    if (!isNews) return placed;
    this.showList(true);
    return null;
  };

  /** An empty box that was left behind, as when the app closed, has nothing to keep. */
  #tidy(): void {
    const all = Object.values(this.#options.read()).flat();
    if (!all.every(isWritten)) this.#change((comments) => comments.filter(isWritten));
  }

  /** In every project, because the user may open another one while a message is on its way. */
  #change(change: (comments: LineComment[]) => LineComment[]): void {
    const changed = Object.entries(this.#options.read()).map(
      ([root, comments]) => [root, change(comments)] as const,
    );
    this.#options.save(Object.fromEntries(changed.filter(([, comments]) => comments.length > 0)));
  }
}

const KEYS = ["promptId", "file", "changeId", "isOld", "first", "last"] as const;

/** The ones that a message would take along. */
export const commentsOf = (
  comments: readonly LineComment[],
  promptId: string | null,
): LineComment[] =>
  comments.filter((comment) => comment.promptId === promptId && isWritten(comment));
