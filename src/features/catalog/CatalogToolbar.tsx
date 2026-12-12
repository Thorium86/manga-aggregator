import React from 'react';
import {
  ChevronDown,
  DownloadCloud,
  HardDrive,
  History,
  Loader2,
  Redo2,
  RefreshCw,
  ScanSearch,
  Search,
  Sparkles,
  Undo2,
} from 'lucide-react';
import type { ArtistSearchScope } from '../../core/types';
import type { LocalStorageStatusResponse } from '../../types/api';
import { Button, Input, Popover, SegmentedControl, Switch, Toolbar } from '../../ui';
import { ARTIST_PRESETS } from './catalogUtils';

export interface CatalogToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  scope: ArtistSearchScope;
  onScopeChange: (scope: ArtistSearchScope) => void;
  searching: boolean;
  onSearch: (overrideQuery?: string, overrideScope?: ArtistSearchScope, forceRefresh?: boolean) => void;
  hasCatalog: boolean;
  savedAt?: string | null;
  autoLoadOnSearch: boolean;
  onToggleAutoLoad: (checked: boolean) => void;
  storeLocallyForUpload: boolean;
  onToggleStoreLocally: (checked: boolean) => void;
  localStorageStatus: LocalStorageStatusResponse | null;
  onStartLocalDownload: () => void;
  startingLocalDownload: boolean;
  onClearLocalStorage: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
  onUndo: () => void;
  onRedo: () => void;
  historyCount: number;
  showHistory: boolean;
  onToggleHistory: () => void;
  pendingBorderlineCount: number;
  showBorderline: boolean;
  onToggleBorderline: () => void;
  scanningPresence: boolean;
  onScanPresence: () => void;
  doneStats: { total: number; done: number; flagged: number; stale: number };
}

export const CatalogToolbar: React.FC<CatalogToolbarProps> = ({
  query,
  onQueryChange,
  scope,
  onScopeChange,
  searching,
  onSearch,
  hasCatalog,
  savedAt,
  autoLoadOnSearch,
  onToggleAutoLoad,
  storeLocallyForUpload,
  onToggleStoreLocally,
  localStorageStatus,
  onStartLocalDownload,
  startingLocalDownload,
  onClearLocalStorage,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  historyCount,
  showHistory,
  onToggleHistory,
  pendingBorderlineCount,
  showBorderline,
  onToggleBorderline,
  scanningPresence,
  onScanPresence,
  doneStats,
}) => {
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) onSearch(query, scope, false);
  };

  const savedAgeLabel = (() => {
    if (!savedAt) return null;
    const ts = Date.parse(savedAt);
    if (!Number.isFinite(ts)) return null;
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Saved just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `Saved ${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `Saved ${diffHr}h ago`;
    return `Saved ${new Date(ts).toLocaleDateString()}`;
  })();

  return (
    <Toolbar className="justify-between bg-panel">
      {/* Left: Search Form + Presets */}
      <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[260px]">
        <div className="relative flex-1 min-w-[180px] max-w-[340px]">
          <Search className="w-3.5 h-3.5 text-fg-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search artist or circle name…"
            aria-label="Artist or circle query"
            className="pl-8"
          />
        </div>

        <SegmentedControl<ArtistSearchScope>
          ariaLabel="Search scope"
          value={scope}
          onChange={onScopeChange}
          options={[
            { value: 'artist', label: 'Artist' },
            { value: 'circle', label: 'Circle' },
          ]}
        />

        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={searching}
          disabled={!query.trim()}
        >
          <span>Search</span>
        </Button>

        <Popover
          align="left"
          trigger={
            <Button variant="secondary" size="sm">
              <span>Presets</span>
              <ChevronDown className="w-3 h-3" />
            </Button>
          }
        >
          {(close) => (
            <div className="space-y-0.5">
              <p className="px-2 py-1 text-[11px] font-medium text-fg-faint">Sample creators</p>
              {ARTIST_PRESETS.map((preset) => (
                <button
                  key={`${preset.scope}:${preset.query}`}
                  type="button"
                  onClick={() => {
                    onQueryChange(preset.query);
                    onScopeChange(preset.scope);
                    onSearch(preset.query, preset.scope, false);
                    close();
                  }}
                  className="w-full px-2 py-1.5 rounded text-left text-[12px] text-fg hover:bg-hover flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="font-medium">{preset.label}</span>
                  <span className="text-[11px] text-fg-faint capitalize">{preset.scope}</span>
                </button>
              ))}
            </div>
          )}
        </Popover>

        {hasCatalog && (
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={searching || !query.trim()}
              onClick={() => onSearch(query, scope, true)}
              title="Re-scrape live metadata sourcers for this artist/circle (preserves your edits & overrides)"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${searching ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </Button>
            {savedAgeLabel && !searching && (
              <span
                className="hidden 2xl:inline text-[11px] font-mono tabular-nums text-fg-faint whitespace-nowrap"
                title={`Last scraped & saved at ${savedAt}`}
              >
                {savedAgeLabel}
              </span>
            )}
          </div>
        )}
      </form>

      {/* Right: Curation Progress, Undo/Redo, Suggestions, Storage & Presence */}
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {hasCatalog && doneStats.total > 0 && (
          <div
            className="hidden xl:flex items-center gap-2 px-2 h-7 rounded bg-inset border border-line text-[11px] font-mono tabular-nums text-fg-muted"
            title={`${doneStats.done} verified done out of ${doneStats.total} series`}
          >
            <span className="text-ok font-semibold">
              {doneStats.done}/{doneStats.total} done
            </span>
            {doneStats.stale > 0 && <span className="text-warn">{doneStats.stale} stale</span>}
            {doneStats.flagged > 0 && <span className="text-danger">{doneStats.flagged} flag</span>}
          </div>
        )}

        {hasCatalog && (
          <>
            <div className="inline-flex items-center border border-line rounded overflow-hidden">
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                title={undoLabel ? `Undo: ${undoLabel}` : 'Nothing to undo'}
                aria-label="Undo last curation action"
                className="h-7 px-2 inline-flex items-center gap-1 text-[12px] bg-raised text-fg-muted hover:text-fg hover:bg-hover disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Undo</span>
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                title={redoLabel ? `Redo: ${redoLabel}` : 'Nothing to redo'}
                aria-label="Redo last undone action"
                className="h-7 px-2 inline-flex items-center gap-1 text-[12px] bg-raised text-fg-muted hover:text-fg hover:bg-hover border-l border-line disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Redo</span>
              </button>
              <button
                type="button"
                onClick={onToggleHistory}
                title="View curation action history & backups"
                aria-label="Toggle curation history panel"
                className={`h-7 px-2 inline-flex items-center gap-1 text-[12px] border-l border-line cursor-pointer ${
                  showHistory
                    ? 'bg-accent-soft text-accent'
                    : 'bg-raised text-fg-muted hover:text-fg hover:bg-hover'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span className="font-mono text-[11px] tabular-nums">{historyCount}</span>
              </button>
            </div>

            {pendingBorderlineCount > 0 && (
              <Button
                variant={showBorderline ? 'primary' : 'secondary'}
                size="sm"
                onClick={onToggleBorderline}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Suggestions ({pendingBorderlineCount})</span>
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              disabled={scanningPresence}
              onClick={onScanPresence}
              title="Check which catalog series already exist on MangaDot"
            >
              {scanningPresence ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ScanSearch className="w-3.5 h-3.5" />
              )}
              <span className="hidden lg:inline">Check MangaDot</span>
            </Button>

            <Popover
              align="right"
              className="w-72"
              trigger={
                <Button variant="secondary" size="sm">
                  <HardDrive className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">Storage &amp; Load</span>
                  <ChevronDown className="w-3 h-3" />
                </Button>
              }
            >
              {(close) => (
                <div className="space-y-3 p-1">
                  <div className="space-y-2">
                    <Switch
                      checked={autoLoadOnSearch}
                      onChange={onToggleAutoLoad}
                      label="Auto-load metadata after search"
                    />
                    <Switch
                      checked={storeLocallyForUpload}
                      onChange={onToggleStoreLocally}
                      label="Store chapters locally for upload"
                    />
                  </div>
                  <div className="pt-2 border-t border-line space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-fg-muted">
                      <span>Local CBZ cache</span>
                      <span className="font-mono tabular-nums text-fg">
                        {localStorageStatus
                          ? `${localStorageStatus.chapterCount} ch · ${(
                              localStorageStatus.totalBytes /
                              (1024 * 1024)
                            ).toFixed(1)} MB`
                          : '0 ch'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="primary"
                        size="xs"
                        loading={startingLocalDownload}
                        onClick={() => {
                          onStartLocalDownload();
                          close();
                        }}
                        className="flex-1"
                      >
                        <DownloadCloud className="w-3 h-3" />
                        <span>Download Locally</span>
                      </Button>
                      {localStorageStatus && localStorageStatus.chapterCount > 0 && (
                        <Button
                          variant="danger"
                          size="xs"
                          onClick={() => {
                            onClearLocalStorage();
                            close();
                          }}
                        >
                          Clear
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </Popover>
          </>
        )}
      </div>
    </Toolbar>
  );
};
