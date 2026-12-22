import { GraphTab } from "../features/graph/GraphTab.tsx";
import { PromptTab } from "../features/prompt/PromptTab.tsx";
import { useApp } from "./controller.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryPanel } from "./HistoryPanel.tsx";
import { NavigationBar } from "./NavigationBar.tsx";
import { RecentPrompts } from "./RecentPrompts.tsx";
import { useShortcuts } from "./shortcuts.ts";
import { TitleBar } from "./TitleBar.tsx";
import { TrustDialog } from "./TrustDialog.tsx";

export function App() {
  const { tab, settings } = useApp();
  useShortcuts();
  return (
    <div className="flex h-full flex-col bg-linear-to-b from-frame-a to-frame-b px-[9px] pb-[9px]">
      <TitleBar />
      <div className="flex min-h-0 flex-1 flex-col bg-linear-to-b from-page-a to-page-b">
        <NavigationBar />
        <RecentPrompts />
        <div className="flex min-h-0 flex-1">
          {settings.historyOpen && <HistoryPanel />}
          <main
            id="tab-panel"
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className="relative min-w-0 flex-1"
          >
            {tab === "prompt" ? <PromptTab /> : <GraphTab />}
          </main>
        </div>
      </div>
      <ErrorMessage />
      <TrustDialog />
    </div>
  );
}
