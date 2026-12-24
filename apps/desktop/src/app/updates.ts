import type { Backend, NewVersion } from "../lib/backend.ts";
import { Store } from "../lib/store.ts";
import { problemOf } from "./project.ts";

/** The prompts of a project that are not finished, by their number. */
export type Unfinished = { name: string; prompts: readonly number[] };

export type UpdateState = {
  /** The version of this app. */
  installed: string | null;
  found: NewVersion | null;
  stage: "idle" | "looking" | "downloading" | "ready" | "installing";
  /** How much of the download is here, in percent. */
  progress: number;
  /** Whether the last look had an answer. */
  isKnown: boolean;
  /** Whether the dialog is on screen. */
  open: boolean;
  /** What the update would stop. The user is asked first. */
  stopping: readonly Unfinished[];
  problem: string | null;
};

const HOUR = 60 * 60 * 1_000;

type Options = {
  /** Whether the user lets the app look by itself. */
  isWanted: () => boolean;
  /** The prompts that end with the engines. */
  unfinished: () => Unfinished[];
  /** Called when the engines may be gone and this app goes on. */
  onFailure: () => void;
};

/** Finds a newer version of the app and installs it when the user says so. */
export class Updates {
  readonly store = new Store<UpdateState>({
    installed: null,
    found: null,
    stage: "idle",
    progress: 0,
    isKnown: false,
    open: false,
    stopping: [],
    problem: null,
  });
  readonly #backend: Backend;
  readonly #options: Options;
  #lookedAt = 0;

  constructor(backend: Backend, options: Options) {
    this.#backend = backend;
    this.#options = options;
    backend.readVersion().then((installed) => this.store.update({ installed }), console.error);
    const lookOnceADay = () => {
      if (options.isWanted() && Date.now() - this.#lookedAt >= 24 * HOUR) void this.#look();
    };
    lookOnceADay();
    // Not one timer of a day: the clock of a timer may stop while the computer sleeps.
    setInterval(lookOnceADay, HOUR);
  }

  readonly show = (): void => {
    this.store.update({ open: true });
    // What was found is shown at once, and does not change until it is installed.
    if (!this.store.get().found) void this.#look();
  };

  readonly hide = (): void => {
    if (this.store.get().stage !== "installing") this.store.update({ open: false, stopping: [] });
  };

  async #look(): Promise<void> {
    if (this.store.get().stage !== "idle") return;
    this.#lookedAt = Date.now();
    this.store.update({ stage: "looking", problem: null });
    try {
      const found = await this.#backend.findUpdate();
      this.store.update({ stage: "idle", found, isKnown: true });
    } catch (error) {
      // Only the dialog says so. What an earlier look found is still there to install.
      const problem = this.store.get().found ? null : problemOf(error).message;
      this.store.update({ stage: "idle", isKnown: false, problem });
    }
  }

  /** Downloads the new version, and installs it if the user is still waiting for it. */
  readonly download = async (): Promise<void> => {
    const { stage, found } = this.store.get();
    if (stage !== "idle" || !found?.canInstall) return;
    this.store.update({ stage: "downloading", progress: 0, problem: null });
    try {
      await this.#backend.downloadUpdate((progress) => this.store.update({ progress }));
    } catch (error) {
      this.store.update({ stage: "idle", problem: problemOf(error).message });
      return;
    }
    this.store.update({ stage: "ready" });
    // Someone who closed the dialog is doing something else. The title bar says that it is ready.
    if (this.store.get().open) await this.install();
  };

  /** Asks before it stops a prompt, unless `stopPrompts` says that the user already agreed. */
  readonly install = async (stopPrompts = false): Promise<void> => {
    if (this.store.get().stage !== "ready") return;
    const stopping = this.#options.unfinished();
    if (stopping.length > 0 && !stopPrompts) {
      this.store.update({ stopping });
      return;
    }
    this.store.update({ stage: "installing", stopping: [], problem: null });
    try {
      await this.#backend.installUpdate();
    } catch (error) {
      this.store.update({ stage: "ready", problem: problemOf(error).message });
      this.#options.onFailure();
    }
  };

  /** For whoever has to install it by hand. */
  readonly openPage = async (): Promise<void> => {
    try {
      await this.#backend.openReleasePage();
    } catch {
      const problem = "The browser did not open. Go to github.com/marciocadev/trama/releases";
      this.store.update({ problem });
    }
  };
}

/** Whether a version such as "0.9.0" comes before another. */
export const isOlder = (version: string, other: string): boolean =>
  version.localeCompare(other, "en", { numeric: true }) < 0;
