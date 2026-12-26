import type { ReactNode } from "react";
import { ChecksDialog } from "../features/checks/ChecksDialog.tsx";
import { CodeTab } from "../features/code/CodeTab.tsx";
import { UndoDialog } from "../features/detail/UndoDialog.tsx";
import { GraphTab } from "../features/graph/GraphTab.tsx";
import { ImageDialog } from "../features/images/ImageDialog.tsx";
import { useStrayDrops } from "../features/images/useStrayDrops.ts";
import { PromptTab } from "../features/prompt/PromptTab.tsx";
import { ThemePanel } from "../features/theme/ThemePanel.tsx";
import { UpdateDialog } from "../features/update/UpdateDialog.tsx";
import { UsageDialog } from "../features/usage/UsageDialog.tsx";
import { CloseDialog } from "./CloseDialog.tsx";
import { type Tab, useApp } from "./controller.ts";
import { EditorDialog } from "./EditorDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryPanel } from "./HistoryPanel.tsx";
import { LicensesDialog } from "./LicensesDialog.tsx";
import { NavigationBar } from "./NavigationBar.tsx";
import { RecentPrompts } from "./RecentPrompts.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useShortcuts } from "./shortcuts.ts";
import { TitleBar } from "./TitleBar.tsx";
import { TrustDialog } from "./TrustDialog.tsx";
import { useTheme } from "./theme.ts";

const TABS: Record<Tab, () => ReactNode> = { prompt: PromptTab, graph: GraphTab, code: CodeTab };

export function App() {
  const { tab, settings } = useApp();
  useShortcuts();
  useTheme();
  useStrayDrops();
  const Shown = TABS[tab];
  return (
    <div className="flex h-full flex-col bg-(image:--frame-fill) px-[9px] pb-[9px]">
      <TitleBar />
      <div className="flex min-h-0 flex-1 flex-col bg-(image:--page-fill)">
        <NavigationBar />
        {/* They open the graph, and the code needs the room. */}
        {tab !== "code" && <RecentPrompts />}
        <div className="flex min-h-0 flex-1">
          {settings.historyOpen && <HistoryPanel />}
          <main
            id="tab-panel"
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className="relative min-w-0 flex-1"
          >
            <Shown />
          </main>
        </div>
      </div>
      <ErrorMessage />
      <ThemePanel />
      <LicensesDialog />
      <ShortcutsDialog />
      <UsageDialog />
      <ChecksDialog />
      <UpdateDialog />
      <EditorDialog />
      <UndoDialog />
      <ImageDialog />
      <CloseDialog />
      <TrustDialog />
    </div>
  );
}
