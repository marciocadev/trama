import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.tsx";
import { Controller, ControllerProvider } from "./app/controller.ts";
import { createTauriBackend, isTauri } from "./lib/tauri.ts";
import "./styles/index.css";

async function createController(): Promise<Controller> {
  if (isTauri()) return new Controller(createTauriBackend(), localStorage);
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
