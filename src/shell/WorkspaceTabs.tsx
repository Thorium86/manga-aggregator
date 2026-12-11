import React from 'react';
import {
  Activity,
  ChevronDown,
  Cpu,
  FileEdit,
  FilePlus2,
  FolderArchive,
  Layers,
  Library,
  PanelLeftOpen,
  Plus,
  SearchCode,
  X,
} from 'lucide-react';
import { useWorkbench } from '../state/WorkbenchContext';
import type { RailSection } from '../state/settings';
import { IconButton, Popover } from '../ui';

const KIND_ICON: Record<RailSection, React.ComponentType<{ className?: string }>> = {
  catalog: Library,
  compose: FileEdit,
  resolve: SearchCode,
  archives: FolderArchive,
  jobs: Activity,
  system: Cpu,
};

export const WorkspaceTabs: React.FC = () => {
  const {
    tabs,
    activeTabId,
    setActiveTab,
    closeTab,
    layout,
    toggleSidePanel,
    openCatalogTab,
    openComposeTab,
    openResolveTab,
    openArchiveTab,
  } = useWorkbench();

  return (
    <div className="h-9 bg-rail border-b border-line flex items-center justify-between gap-1 px-1.5 shrink-0 select-none">
      <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto">
        {!layout.sidePanelOpen && (
          <IconButton
            label="Expand side panel"
            size="sm"
            onClick={toggleSidePanel}
            className="hidden md:inline-flex mr-1"
          >
            <PanelLeftOpen className="w-3.5 h-3.5" />
          </IconButton>
        )}

        <div role="tablist" aria-label="Open workspace tabs" className="flex items-center gap-0.5 min-w-0">
          {tabs.map((tab) => {
            const Icon = KIND_ICON[tab.kind];
            const active = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                className={`group relative flex items-center gap-1.5 h-8 pl-2.5 pr-1.5 rounded-t border-x border-t text-[12px] max-w-[210px] shrink-0 transition-colors ${
                  active
                    ? 'bg-panel text-fg border-line font-medium'
                    : 'bg-transparent text-fg-muted border-transparent hover:bg-hover/70 hover:text-fg'
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 h-[2px] bg-accent rounded-t"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <Icon className="w-3.5 h-3.5 shrink-0 text-fg-faint" aria-hidden="true" />
                  <span className="truncate">{tab.title}</span>
                  {tab.dirty && (
                    <span
                      title="Unsaved changes"
                      className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className="p-0.5 rounded text-fg-faint hover:text-fg hover:bg-hover opacity-70 group-hover:opacity-100 cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* + New... Menu */}
        <Popover
          align="left"
          trigger={
            <IconButton label="Open new workspace tab" size="sm" className="ml-0.5">
              <Plus className="w-3.5 h-3.5" />
            </IconButton>
          }
        >
          {(close) => (
            <div className="space-y-0.5 min-w-[200px]">
              <div className="px-2 py-1 text-[11px] font-semibold text-fg-faint">New workspace tab</div>
              <button
                type="button"
                onClick={() => {
                  openCatalogTab('', 'artist');
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <Library className="w-3.5 h-3.5 text-fg-muted" />
                <span>Search artist / circle</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openComposeTab({ metadataOnly: false });
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5 text-fg-muted" />
                <span>Compose upload draft</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openComposeTab({ metadataOnly: true });
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <FileEdit className="w-3.5 h-3.5 text-fg-muted" />
                <span>Metadata-only entry</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openResolveTab('', 'single');
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <SearchCode className="w-3.5 h-3.5 text-fg-muted" />
                <span>Resolve single title / URL</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openResolveTab('', 'bulk');
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-fg-muted" />
                <span>Bulk resolve</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openArchiveTab('archive');
                  close();
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
              >
                <FolderArchive className="w-3.5 h-3.5 text-fg-muted" />
                <span>Inspect archive (.cbz / .zip)</span>
              </button>
            </div>
          )}
        </Popover>
      </div>

      {/* All Tabs Overflow Menu */}
      {tabs.length > 1 && (
        <Popover
          align="right"
          trigger={
            <IconButton label="List all open tabs" size="sm">
              <ChevronDown className="w-3.5 h-3.5" />
            </IconButton>
          }
        >
          {(close) => (
            <div className="space-y-0.5 min-w-[220px] max-h-72 overflow-y-auto">
              <div className="px-2 py-1 text-[11px] font-semibold text-fg-faint">
                Open tabs ({tabs.length})
              </div>
              {tabs.map((tab) => {
                const Icon = KIND_ICON[tab.kind];
                return (
                  <div
                    key={tab.id}
                    className={`flex items-center justify-between gap-1 px-2 py-1 rounded ${
                      tab.id === activeTabId ? 'bg-selected text-fg' : 'text-fg-muted hover:bg-hover'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab(tab.id);
                        close();
                      }}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left text-[12px] cursor-pointer"
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tab.title}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${tab.title}`}
                      onClick={() => closeTab(tab.id)}
                      className="p-0.5 rounded hover:bg-hover cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </Popover>
      )}
    </div>
  );
};
