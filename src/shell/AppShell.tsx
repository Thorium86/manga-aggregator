import React from 'react';
import { useDetailsSlot, useWorkbench } from '../state/WorkbenchContext';
import { ResizeHandle, ToastViewport } from '../ui';
import { ActivityRail } from './ActivityRail';
import { BottomDock } from './BottomDock';
import { DetailsPanel } from './DetailsPanel';
import { SettingsDialog } from './SettingsDialog';
import { SidePanel } from './SidePanel';
import { StatusBar } from './StatusBar';
import { WorkspaceTabs } from './WorkspaceTabs';

export interface AppShellProps {
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const { layout, updateLayout, toasts, dismissToast, activeTabId } = useWorkbench();
  const detailsSlot = useDetailsSlot();

  const isDetailsExpanded =
    Boolean(detailsSlot) &&
    detailsSlot!.ownerTabId === activeTabId &&
    layout.detailsPanelOpen &&
    layout.detailsPanelExpanded;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-app text-fg">
      {/* Middle Workbench Row: Rail + SidePanel + Workspace + DetailsPanel */}
      <div className="flex-1 min-h-0 flex overflow-hidden pb-13 md:pb-0">
        <ActivityRail />

        <SidePanel />

        {layout.sidePanelOpen && (
          <ResizeHandle
            orientation="vertical"
            ariaLabel="Resize side panel"
            onDelta={(delta) =>
              updateLayout({
                sidePanelWidth: Math.max(200, Math.min(400, layout.sidePanelWidth + delta)),
              })
            }
            className="hidden md:block"
          />
        )}

        {/* Right Workspace Column: WorkspaceTabs + Split(Main, Details) + BottomDock */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <WorkspaceTabs />

          <div className="flex-1 min-h-0 flex overflow-hidden">
            <main
              aria-label="Workspace content"
              className={`flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col bg-app ${
                isDetailsExpanded ? 'hidden' : ''
              }`}
            >
              {children}
            </main>

            <DetailsPanel />
          </div>

          <BottomDock />
        </div>
      </div>

      <StatusBar />
      <SettingsDialog />
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};
