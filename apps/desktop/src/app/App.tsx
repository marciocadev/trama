import { UndoDialog } from "../features/detail/UndoDialog.tsx";
import { GraphTab } from "../features/graph/GraphTab.tsx";
import { PromptTab } from "../features/prompt/PromptTab.tsx";
import { ThemePanel } from "../features/theme/ThemePanel.tsx";
import { CloseDialog } from "./CloseDialog.tsx";
import { useApp } from "./controller.ts";
import { EditorDialog } from "./EditorDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryPanel } from "./HistoryPanel.tsx";
import { LicensesDialog } from "./LicensesDialog.tsx";
import { NavigationBar } from "./NavigationBar.tsx";
import { RecentPrompts } from "./RecentPrompts.tsx";
import { useShortcuts } from "./shortcuts.ts";
import { TitleBar } from "./TitleBar.tsx";
import { TrustDialog } from "./TrustDialog.tsx";
import { useTheme } from "./theme.ts";

export function App() {
  const { tab, settings } = useApp();
  useShortcuts();
  useTheme();
  return (
    <div className="flex h-full flex-col bg-(image:--frame-fill) px-[9px] pb-[9px]">
      <TitleBar />
      <div className="flex min-h-0 flex-1 flex-col bg-(image:--page-fill)">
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
      <ThemePanel />
      <LicensesDialog />
      <EditorDialog />
      <UndoDialog />
      <CloseDialog />
      <TrustDialog />
    </div>
  );
}
