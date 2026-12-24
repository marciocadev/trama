/** The only file that calls Tauri. */
import { getVersion } from "@tauri-apps/api/app";
import { Channel, type InvokeArgs, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { z } from "zod";
import {
  type Backend,
  BackendError,
  type EngineOutput,
  type NewVersion,
  type Platform,
} from "./backend.ts";
import { followDrops } from "./drops.ts";

const CommandError = z.object({ code: z.string(), message: z.string() });

async function call<T>(command: string, args?: InvokeArgs): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    const known = CommandError.safeParse(error);
    throw known.success
      ? new BackendError(known.data.code, known.data.message)
      : new BackendError("internal", String(error));
  }
}

export { isTauri } from "@tauri-apps/api/core";

export function createTauriBackend(): Backend {
  const appWindow = getCurrentWindow();
  const platform = currentPlatform();
  if (platform === "linux") {
    const onDrop = followDrops((index) => call<ArrayBuffer>("drop_read", { index }));
    const dropped = new Channel<string[]>((names) => void onDrop(names));
    call<void>("drops_follow", { dropped }).catch(console.error);
  }
  let coloured: Promise<unknown> = Promise.resolve();
  return {
    platform,
    pickFolder: () => call<string | null>("pick_folder"),
    startEngine: (root, onOutput) =>
      call<void>("engine_start", { root, output: new Channel<EngineOutput>(onOutput) }),
    stopEngine: (root) => call<boolean>("engine_stop", { root }),
    send: (root, request) => call<void>("engine_send", { root, request }),
    findPrograms: (groups) => call<(string | null)[]>("find_programs", { groups }),
    checkFile: (root, file) => call<void>("file_check", { root, file }),
    openFile: (root, file, line, { program, args }) =>
      call<void>("file_open", { root, file, line, program, args }),
    readLicenses: () => call<string>("licenses"),
    readVersion: getVersion,
    findUpdate: () => call<NewVersion | null>("update_find"),
    downloadUpdate: (onProgress) =>
      call<void>("update_download", { progress: new Channel<number>(onProgress) }),
    installUpdate: () => call<void>("update_install"),
    openReleasePage: () => call<void>("update_page"),
    notify: (title, body) => {
      if (document.hasFocus()) return;
      // A system without notifications is not a problem: the app shows the same on screen.
      call<void>("notify", { title, body }).catch(console.error);
    },
    minimize: () => void appWindow.minimize(),
    toggleMaximize: () => void appWindow.toggleMaximize(),
    followMaximized: (listener) => {
      // The system also maximizes the window without the button, and always changes its size.
      const read = () => void appWindow.isMaximized().then(listener, console.error);
      window.addEventListener("resize", read);
      read();
    },
    close: () => void appWindow.close(),
    setBackground: (colour) => {
      if (!/^#[\da-f]{6}$/i.test(colour)) return;
      const hex = colour as `#${string}`;
      // Not every system has both. What is missing only shows for a moment.
      coloured = Promise.allSettled([
        appWindow.setBackgroundColor(hex),
        getCurrentWebview().setBackgroundColor(hex),
      ]);
    },
    show: () => void coloured.then(() => appWindow.show()).catch(console.error),
  };
}

function currentPlatform(): Platform {
  if (navigator.userAgent.includes("Windows")) return "windows";
  return navigator.userAgent.includes("Mac OS") ? "macos" : "linux";
}
