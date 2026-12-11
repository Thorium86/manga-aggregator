import React from 'react';
import { ArchitectureView } from './components/ArchitectureView';
import { ArchiveAndTagsView } from './components/ArchiveAndTagsView';
import { TestRunnerView } from './components/TestRunnerView';
import { CatalogTab } from './features/catalog/CatalogTab';
import { ComposeTab } from './features/compose/ComposeTab';
import { JobsTab } from './features/jobs/JobsTab';
import { ResolveTab } from './features/resolve/ResolveTab';
import { AppShell } from './shell/AppShell';
import { useWorkbench, WorkbenchProvider } from './state/WorkbenchContext';

const WorkspaceDocuments: React.FC = () => {
  const { tabs, activeTabId, serverInfo, setSettingsDialogOpen, openComposeTab } = useWorkbench();

  return (
    <>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        return (
          <div
            key={tab.id}
            role="tabpanel"
            aria-hidden={!isActive}
            className={isActive ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}
          >
            {tab.kind === 'catalog' && (
              <CatalogTab
                tabId={tab.id}
                initialQuery={tab.params?.artistQuery}
                initialScope={tab.params?.artistScope}
                isActiveTab={isActive}
              />
            )}

            {tab.kind === 'compose' && (
              <ComposeTab
                tabId={tab.id}
                draftKey={tab.params?.draftKey || `mmh:compose:draft:${tab.id}`}
                initialMetadata={tab.params?.initialMetadata}
                initialMetadataOnly={tab.params?.metadataOnly}
              />
            )}

            {tab.kind === 'resolve' && (
              <ResolveTab
                tabId={tab.id}
                initialInput={tab.params?.rawInput}
                initialMode={tab.params?.resolveMode}
              />
            )}

            {tab.kind === 'archives' && (
              <div className="flex-1 min-h-0 overflow-y-auto p-4">
                <ArchiveAndTagsView
                  onOpenMetadataInInspector={(filename, metadata) =>
                    openComposeTab({ title: metadata.title.english || filename, initialMetadata: metadata })
                  }
                />
              </div>
            )}

            {tab.kind === 'jobs' && <JobsTab />}

            {tab.kind === 'system' && (
              <div className="flex-1 min-h-0 overflow-y-auto p-4">
                {tab.params?.systemPage === 'tests' ? (
                  <TestRunnerView />
                ) : tab.params?.systemPage === 'settings' ? (
                  <div className="max-w-xl mx-auto p-6 rounded-md border border-line bg-panel text-center space-y-3">
                    <p className="text-[14px] font-semibold text-fg">Workbench Settings</p>
                    <p className="text-[12px] text-fg-muted">
                      Configure theme, density, MangaDot upload token, batch defaults, and curation
                      backups.
                    </p>
                    <button
                      type="button"
                      onClick={() => setSettingsDialogOpen(true)}
                      className="h-8 px-4 rounded bg-accent text-accent-fg text-[12px] font-medium hover:bg-accent-hover cursor-pointer"
                    >
                      Open Settings Dialog
                    </button>
                  </div>
                ) : (
                  <ArchitectureView info={serverInfo} />
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};

export function App() {
  return (
    <WorkbenchProvider>
      <AppShell>
        <WorkspaceDocuments />
      </AppShell>
    </WorkbenchProvider>
  );
}

export default App;
