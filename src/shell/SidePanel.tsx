import React from 'react';
import {
  Activity,
  CheckSquare,
  Clock,
  FileEdit,
  FilePlus2,
  FolderArchive,
  GitBranch,
  Layers,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Tag,
  Trash2,
  User,
} from 'lucide-react';
import { useWorkbench } from '../state/WorkbenchContext';
import { Badge, Button, IconButton } from '../ui';

export const SidePanel: React.FC = () => {
  const {
    activeSection,
    layout,
    toggleSidePanel,
    tabs,
    activeTabId,
    setActiveTab,
    openCatalogTab,
    openComposeTab,
    openResolveTab,
    openArchiveTab,
    openJobsTab,
    openSystemTab,
    setSettingsDialogOpen,
    artistHistory,
    clearArtistHistory,
    lookupHistory,
    clearLookupHistory,
    draftsIndex,
    removeDraftDescriptor,
    jobs,
    activeJobCount,
    failedJobCount,
    dismissFinishedJobs,
  } = useWorkbench();

  if (!layout.sidePanelOpen) return null;

  const sectionTitles: Record<typeof activeSection, string> = {
    catalog: 'Catalog',
    compose: 'Compose Drafts',
    resolve: 'Resolve & History',
    archives: 'Archives & Tags',
    jobs: 'Background Jobs',
    system: 'System & Settings',
  };

  return (
    <aside
      aria-label={`${sectionTitles[activeSection]} side panel`}
      style={{ width: `${layout.sidePanelWidth}px` }}
      className="hidden md:flex flex-col h-full shrink-0 bg-panel border-r border-line overflow-hidden"
    >
      <div className="h-9 px-3 border-b border-line bg-raised flex items-center justify-between gap-2 shrink-0">
        <span className="text-[12px] font-semibold text-fg truncate">
          {sectionTitles[activeSection]}
        </span>
        <IconButton
          label="Collapse side panel"
          size="sm"
          onClick={toggleSidePanel}
        >
          <PanelLeftClose className="w-3.5 h-3.5" />
        </IconButton>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
        {/* CATALOG SIDE PANEL */}
        {activeSection === 'catalog' && (
          <>
            <div className="space-y-1.5">
              <Button
                variant="primary"
                size="sm"
                className="w-full justify-start"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => openCatalogTab('', 'artist')}
              >
                New Artist Search Tab
              </Button>
            </div>

            {/* Open Catalog Tabs */}
            <div className="space-y-1">
              <div className="flex items-center justify-between px-1">
                <span className="text-[12px] font-semibold text-fg-muted">Open Artist Tabs</span>
                <span className="text-[11px] font-mono tabular-nums text-fg-faint">
                  {tabs.filter((t) => t.kind === 'catalog').length}
                </span>
              </div>
              <div className="space-y-0.5">
                {tabs
                  .filter((t) => t.kind === 'catalog')
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTab(t.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-[12px] text-left cursor-pointer transition-colors ${
                        t.id === activeTabId
                          ? 'bg-selected text-fg font-medium'
                          : 'text-fg-muted hover:bg-hover hover:text-fg'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <User className="w-3.5 h-3.5 shrink-0 text-fg-faint" />
                        <span className="truncate">{t.title}</span>
                      </span>
                      {t.dirty && (
                        <span
                          title="Unsaved changes"
                          className="w-2 h-2 rounded-full bg-accent shrink-0"
                        />
                      )}
                    </button>
                  ))}
              </div>
            </div>

            {/* Recent Artists */}
            <div className="space-y-1 pt-2 border-t border-line">
              <div className="flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-fg-muted">
                  <Clock className="w-3 h-3" />
                  Recent Artists
                </span>
                {artistHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={clearArtistHistory}
                    className="text-[11px] text-fg-faint hover:text-danger cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              {artistHistory.length === 0 ? (
                <p className="text-[12px] text-fg-faint px-1 py-2">
                  No recent searches yet. Search an artist or circle to start curating.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {artistHistory.map((item) => (
                    <button
                      key={`${item.scope}:${item.query}`}
                      type="button"
                      onClick={() => openCatalogTab(item.query, item.scope)}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-[12px] text-fg-muted hover:bg-hover hover:text-fg text-left cursor-pointer transition-colors"
                    >
                      <span className="truncate">{item.query}</span>
                      <span className="text-[11px] font-mono tabular-nums text-fg-faint shrink-0">
                        {item.totalEntries}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* COMPOSE SIDE PANEL */}
        {activeSection === 'compose' && (
          <>
            <div className="space-y-1.5">
              <Button
                variant="primary"
                size="sm"
                className="w-full justify-start"
                icon={<FilePlus2 className="w-3.5 h-3.5" />}
                onClick={() => openComposeTab({ metadataOnly: false })}
              >
                New Upload Draft
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="w-full justify-start"
                icon={<FileEdit className="w-3.5 h-3.5" />}
                onClick={() => openComposeTab({ metadataOnly: true })}
              >
                New Metadata-Only Entry
              </Button>
            </div>

            <div className="space-y-1 pt-2 border-t border-line">
              <div className="flex items-center justify-between px-1">
                <span className="text-[12px] font-semibold text-fg-muted">Saved Drafts</span>
                <span className="text-[11px] font-mono tabular-nums text-fg-faint">
                  {draftsIndex.length}
                </span>
              </div>
              {draftsIndex.length === 0 ? (
                <p className="text-[12px] text-fg-faint px-1 py-2">
                  Drafts you edit automatically appear here so you can resume anytime.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {draftsIndex.map((d) => (
                    <div
                      key={d.draftKey}
                      className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded hover:bg-hover"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          openComposeTab({
                            draftKey: d.draftKey,
                            title: d.title,
                            metadataOnly: d.metadataOnly,
                          })
                        }
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div className="text-[12px] font-medium text-fg truncate">{d.title}</div>
                        <div className="text-[11px] text-fg-faint tabular-nums">
                          {d.metadataOnly ? 'Metadata only' : `${d.chapterCount} ch`}
                        </div>
                      </button>
                      <IconButton
                        label={`Remove draft ${d.title}`}
                        size="sm"
                        onClick={() => removeDraftDescriptor(d.draftKey)}
                        className="opacity-0 group-hover:opacity-100"
                      >
                        <Trash2 className="w-3 h-3" />
                      </IconButton>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {lookupHistory.length > 0 && (
              <div className="space-y-1 pt-2 border-t border-line">
                <span className="text-[12px] font-semibold text-fg-muted px-1 block">
                  Import from Resolve
                </span>
                <div className="space-y-0.5">
                  {lookupHistory.slice(0, 6).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        openComposeTab({
                          title: item.displayTitle,
                          initialMetadata: item.metadata,
                        })
                      }
                      className="w-full px-2 py-1.5 rounded text-left hover:bg-hover cursor-pointer"
                    >
                      <div className="text-[12px] text-fg truncate">{item.displayTitle}</div>
                      {item.workCode && (
                        <div className="text-[11px] font-mono text-fg-faint">{item.workCode}</div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* RESOLVE SIDE PANEL */}
        {activeSection === 'resolve' && (
          <>
            <div className="space-y-1.5">
              <Button
                variant="primary"
                size="sm"
                className="w-full justify-start"
                icon={<Search className="w-3.5 h-3.5" />}
                onClick={() => openResolveTab('', 'single')}
              >
                New Single Resolve
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="w-full justify-start"
                icon={<Layers className="w-3.5 h-3.5" />}
                onClick={() => openResolveTab('', 'bulk')}
              >
                New Bulk Resolve
              </Button>
            </div>

            <div className="space-y-1 pt-2 border-t border-line">
              <div className="flex items-center justify-between px-1">
                <span className="text-[12px] font-semibold text-fg-muted">Lookup History</span>
                {lookupHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={clearLookupHistory}
                    className="text-[11px] text-fg-faint hover:text-danger cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              {lookupHistory.length === 0 ? (
                <p className="text-[12px] text-fg-faint px-1 py-2">
                  Resolved titles and URLs are saved here for instant recall.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {lookupHistory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openResolveTab(item.rawInput, 'single')}
                      className="w-full px-2 py-1.5 rounded text-left hover:bg-hover cursor-pointer"
                    >
                      <div className="text-[12px] text-fg truncate">{item.displayTitle}</div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-fg-faint font-mono tabular-nums">
                        <span className="truncate">{item.workCode || 'Parsed'}</span>
                        <span>{item.durationMs}ms</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* ARCHIVES SIDE PANEL */}
        {activeSection === 'archives' && (
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => openArchiveTab('archive')}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <FolderArchive className="w-4 h-4 text-fg-muted" />
              <span>Archive Segmentation</span>
            </button>
            <button
              type="button"
              onClick={() => openArchiveTab('tags')}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <Tag className="w-4 h-4 text-fg-muted" />
              <span>Tag Normalizer</span>
            </button>
          </div>
        )}

        {/* JOBS SIDE PANEL */}
        {activeSection === 'jobs' && (
          <div className="space-y-3">
            <div className="space-y-1.5 text-[12px]">
              <div className="flex items-center justify-between px-2 py-1.5 rounded bg-inset border border-line">
                <span className="text-fg-muted">Active</span>
                <Badge tone={activeJobCount > 0 ? 'run' : 'neutral'}>{activeJobCount}</Badge>
              </div>
              <div className="flex items-center justify-between px-2 py-1.5 rounded bg-inset border border-line">
                <span className="text-fg-muted">Failed / Partial</span>
                <Badge tone={failedJobCount > 0 ? 'danger' : 'neutral'}>{failedJobCount}</Badge>
              </div>
              <div className="flex items-center justify-between px-2 py-1.5 rounded bg-inset border border-line">
                <span className="text-fg-muted">Total tracked</span>
                <Badge tone="neutral">{jobs.length}</Badge>
              </div>
            </div>
            <div className="space-y-1.5">
              <Button
                variant="secondary"
                size="sm"
                className="w-full justify-start"
                icon={<Activity className="w-3.5 h-3.5" />}
                onClick={() => openJobsTab()}
              >
                Open Jobs Workspace
              </Button>
              {jobs.some((j) => j.status !== 'running' && j.status !== 'queued') && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={dismissFinishedJobs}
                >
                  Dismiss Completed Jobs
                </Button>
              )}
            </div>
          </div>
        )}

        {/* SYSTEM SIDE PANEL */}
        {activeSection === 'system' && (
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => openSystemTab('quality')}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <Activity className="w-4 h-4 text-fg-muted" />
              <span>Quality &amp; Source Health</span>
            </button>
            <button
              type="button"
              onClick={() => openSystemTab('architecture')}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <GitBranch className="w-4 h-4 text-fg-muted" />
              <span>Architecture &amp; Registry</span>
            </button>
            <button
              type="button"
              onClick={() => openSystemTab('tests')}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <CheckSquare className="w-4 h-4 text-fg-muted" />
              <span>Unit Tests</span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsDialogOpen(true)}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded text-[12px] text-fg hover:bg-hover cursor-pointer"
            >
              <Settings className="w-4 h-4 text-fg-muted" />
              <span>Workbench Settings</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
