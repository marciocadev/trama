import type { Request } from "@trama/core/protocol";

export type EngineOutput =
  | { type: "line"; line: string }
  /** The engine ended. `stderr` is the last part of its log, and `problem` a known reason. */
  | { type: "exited"; stderr: string; problem: { code: string; message: string } | null };

export type Platform = "windows" | "macos" | "linux";

/** What the page needs from outside. Tauri provides it, and `src/demo` in a normal browser. */
export type Backend = {
  platform: Platform;
  /** Asks the user for a folder. Null when they cancel. */
  pickFolder: () => Promise<string | null>;
  /** Starts the engine of a project, or takes over the one that is already running. */
  startEngine: (root: string, onOutput: (output: EngineOutput) => void) => Promise<void>;
  /** Asks the engine to end, and says whether there was one. `exited` comes when it is gone. */
  stopEngine: (root: string) => Promise<boolean>;
  send: (root: string, request: Request) => Promise<void>;
  /** The first program that exists in each group of places, or null. See `editors.ts`. */
  findPrograms: (groups: readonly (readonly string[])[]) => Promise<(string | null)[]>;
  /** Fails when `openFile` would not open the file, and says why. */
  checkFile: (root: string, file: string) => Promise<void>;
  /** Opens a file of the project, whose name is relative to `root`. */
  openFile: (
    root: string,
    file: string,
    line: number,
    editor: { program: string; args: readonly string[] },
  ) => Promise<void>;
  /** The licenses of the software inside the app, as one text. */
  readLicenses: () => Promise<string>;
  /** Shows a system notification, unless the user is looking at the app. */
  notify: (title: string, body: string) => void;
  minimize: () => void;
  toggleMaximize: () => void;
  /** Says whether the window is maximized: now, and each time it changes. */
  followMaximized: (listener: (maximized: boolean) => void) => void;
  close: () => void;
  /** What shows before the page is drawn, and at the edges while the window grows. */
  setBackground: (colour: string) => void;
  /** The window starts hidden, until the page has the colours of the user. */
  show: () => void;
};

export class BackendError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
