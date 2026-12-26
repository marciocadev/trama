import "./lib/no-eval.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { Controller, ControllerProvider } from "./app/controller.ts";
import { inIndexedDb } from "./lib/image-storage.ts";
import { protectPrototype } from "./lib/prototype.ts";
import { createTauriBackend, isTauri } from "./lib/tauri.ts";
import "./styles/index.css";

// `freezePrototype` of Tauri would do it before the libraries load, and without the way out that the
// code editor needs. Neither the graph nor the editor could start.
protectPrototype();

async function createController(): Promise<Controller> {
  if (isTauri()) return new Controller(createTauriBackend(), localStorage, inIndexedDb());
  // A normal browser has no engine. `?demo=` chooses what to show; see src/demo/backend.ts.
  const { createDemo } = await import("./demo/backend.ts");
  const { backend, storage } = createDemo(new URLSearchParams(location.search).get("demo"));
  return new Controller(backend, storage);
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
const controller = await createController();
createRoot(root).render(
  <StrictMode>
    <ControllerProvider value={controller}>
      <App />
    </ControllerProvider>
  </StrictMode>,
);
