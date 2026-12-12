import React, { useState } from 'react';
import {
  AlertTriangle,
  Database,
  History,
  ImageOff,
  Layers,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
  ClassificationRule,
  CurationBackupSummary,
  CurationHistoryEntry,
  SeriesBundleItem,
  SeriesCurationState,
} from '../../core/types';
import type { MangaDotCreateDraft } from '../../modules/publishers/MangaDotTagMapper';
import type {
  ResolvedSeriesStatus,
  SeriesPreflightReport,
} from '../../modules/pipeline/CurationWorkflowEngine';
import {
  createDefaultSelectiveSourceConfig,
  type SelectiveSourceConfig,
} from '../../modules/pipeline/SelectiveRegenerator';
import {
  isSafeHttpUrl,
  type PipelineChapterDraft,
  type PipelineJobState,
} from '../../types/api';
import { ChapterTableAndLanesPanel } from '../../components/ChapterTableAndLanesPanel';
import { CurationHistoryPanel } from '../../components/CurationHistoryPanel';
import { FindRelatedSeriesPanel } from '../../components/FindRelatedSeriesPanel';
import {
  MangaDotUploadWorkbench,
  type WorkbenchEditSnapshot,
} from '../../components/MangaDotUploadWorkbench';
import { MetadataSourcesPanel } from '../../components/MetadataSourcesPanel';
import {
  SelectiveSourceRegenPanel,
  type SelectiveRegenResultPayload,
} from '../../components/SelectiveSourceRegenPanel';
import { SeriesBundleStrip } from '../../components/SeriesBundleStrip';
import { SeriesPreflightPanel } from '../../components/SeriesPreflightPanel';
import { Badge, Button, Tabs } from '../../ui';

export type DetailsTabId = 'upload' | 'chapters' | 'sources' | 'history';

export interface CatalogDetailsContentProps {
  activeTab: DetailsTabId;
  onTabChange: (tab: DetailsTabId) => void;
  contextKey: string;
  series: ArtistSeriesGroup | null;
  entry: ArtistCatalogEntry | null;
  allSeries: ArtistSeriesGroup[];
  artistKey: string;
  artistLabel: string;
  metadata: CanonicalMetadata;
  initialDraft: MangaDotCreateDraft;
  initialChapters: PipelineChapterDraft[];
  initialExistingMatch: { id: string | number; title: string; url: string } | null;
  snapshot: WorkbenchEditSnapshot | null;
  snapshotRevision: number;
  isHydrating: boolean;
  resolveError?: string;
  uploadToken: string;
  preferLocalStorage: boolean;
  seriesIndex: number;
  totalSeriesCount: number;
  statusInfo?: ResolvedSeriesStatus;
  preflight?: SeriesPreflightReport;
  hasNextUndone: boolean;
  classificationRules: ClassificationRule[];
  history: CurationHistoryEntry[];
  backups: CurationBackupSummary[];
  restoringBackup: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  onSetState: (
    nextState: SeriesCurationState,
    options?: { note?: string; acknowledgedChecks?: string[] }
  ) => void;
  onDoneAndNext: (acknowledgedChecks?: string[]) => void;
  onMarkAllCompleteEditionsIntentional?: () => void;
  onPullSeriesIntoCurrent: (candidateSeries: ArtistSeriesGroup) => void;
  onSnapshotChange: (contextKey: string, snapshot: WorkbenchEditSnapshot) => void;
  onJobUpdate: (job: PipelineJobState) => void;
  onChangeChapters: (nextChapters: PipelineChapterDraft[], actionLabel: string) => void;
  onSelectTitle: (nextTitle: string) => void;
  onSelectCover: (nextCoverUrl: string) => void;
  onSaveRules: (nextRules: ClassificationRule[]) => void;
  onRefreshMetadata: () => void;
  onApplySelectiveRegen: (payload: SelectiveRegenResultPayload) => void;
  onOpenBundleSplit?: (bundle: SeriesBundleItem) => void;
  onRestoreHistoryBefore: (entryId: string) => void;
  onRestoreDiskBackup: (filename: string) => void;
  onOpenInCompose?: () => void;
}

export const CatalogDetailsContent: React.FC<CatalogDetailsContentProps> = ({
  activeTab,
  onTabChange,
  contextKey,
  series,
  entry,
  allSeries,
  artistKey,
  artistLabel,
  metadata,
  initialDraft,
  initialChapters,
  initialExistingMatch,
  snapshot,
  snapshotRevision,
  isHydrating,
  resolveError,
  uploadToken,
  preferLocalStorage,
  seriesIndex,
  totalSeriesCount,
  statusInfo,
  preflight,
  hasNextUndone,
  classificationRules,
  history,
  backups,
  restoringBackup,
  onStepPrev,
  onStepNext,
  onSetState,
  onDoneAndNext,
  onMarkAllCompleteEditionsIntentional,
  onPullSeriesIntoCurrent,
  onSnapshotChange,
  onJobUpdate,
  onChangeChapters,
  onSelectTitle,
  onSelectCover,
  onSaveRules,
  onRefreshMetadata,
  onApplySelectiveRegen,
  onOpenBundleSplit,
  onRestoreHistoryBefore,
  onRestoreDiskBackup,
  onOpenInCompose,
}) => {
  const [showSelectiveRegen, setShowSelectiveRegen] = useState(false);
  const [regenConfig, setRegenConfig] = useState<SelectiveSourceConfig>(() =>
    createDefaultSelectiveSourceConfig()
  );

  const effectiveChapters = snapshot?.chapters ?? initialChapters;
  const effectiveTitle =
    snapshot?.draft.title || initialDraft.title || series?.baseTitle || entry?.displayTitle || '';
  const effectiveCover =
    snapshot?.draft.coverUrl ||
    initialDraft.coverUrl ||
    series?.coverUrl ||
    entry?.coverUrl ||
    '';

  const chapterCoverCards = series
    ? series.chapters
        .map((ch) => ({
          id: ch.entryId,
          label: ch.chapterLabel,
          title: ch.entry.displayTitle,
          coverUrl: ch.entry.coverUrl && isSafeHttpUrl(ch.entry.coverUrl) ? ch.entry.coverUrl : null,
        }))
        .slice(0, 12)
    : [];

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-3 py-1.5 border-b border-line bg-raised flex items-center justify-between gap-2 shrink-0">
        <Tabs<DetailsTabId>
          ariaLabel="Work detail tabs"
          activeId={activeTab}
          onChange={onTabChange}
          items={[
            { id: 'upload', label: 'Draft & Upload', icon: <Upload className="w-3.5 h-3.5" /> },
            {
              id: 'chapters',
              label: 'Chapters',
              count: effectiveChapters.length,
              icon: <Layers className="w-3.5 h-3.5" />,
            },
            {
              id: 'sources',
              label: 'Sources',
              count: metadata.sourcerResponses.length,
              icon: <Database className="w-3.5 h-3.5" />,
            },
            {
              id: 'history',
              label: 'History',
              count: history.length,
              icon: <History className="w-3.5 h-3.5" />,
            },
          ]}
        />

        <div className="flex items-center gap-1 shrink-0">
          {onOpenInCompose && (
            <Button variant="secondary" size="xs" onClick={onOpenInCompose}>
              Open in Compose
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={onRefreshMetadata}
            disabled={isHydrating}
            title="Re-fetch metadata from all sourcers"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isHydrating ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* PRIMARY INSPECTOR FLOW: 1. Chapters -> 2. Related Series -> 3. Flightcheck -> 4. Upload to MangaDot */}
        {activeTab === 'upload' && (
          <>
            {/* 1. CHAPTERS (at the top) */}
            {series && (
              <ChapterTableAndLanesPanel
                series={series}
                artistKey={artistKey}
                chapters={effectiveChapters}
                currentTitle={effectiveTitle}
                currentCoverUrl={effectiveCover}
                rules={classificationRules}
                onChangeChapters={onChangeChapters}
                onSelectTitle={onSelectTitle}
                onSelectCover={onSelectCover}
                onSaveRules={onSaveRules}
              />
            )}

            {series &&
              ((series.bundles && series.bundles.length > 0) ||
                (series.placeholders && series.placeholders.length > 0) ||
                (series.conflicts && series.conflicts.length > 0)) && (
                <SeriesBundleStrip
                  bundles={series.bundles}
                  placeholders={series.placeholders}
                  conflicts={series.conflicts}
                  onInspectSplit={onOpenBundleSplit}
                />
              )}

            {series && chapterCoverCards.length > 1 && (
              <div className="rounded-md border border-line bg-inset p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-fg-muted">
                  <span className="font-medium text-fg">
                    Chapter Covers ({chapterCoverCards.length})
                  </span>
                  <span>Click any cover to set as series cover</span>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {chapterCoverCards.map((c) => {
                    const isCurrent = c.coverUrl && c.coverUrl === effectiveCover;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        disabled={!c.coverUrl}
                        onClick={() => c.coverUrl && onSelectCover(c.coverUrl)}
                        title={c.title}
                        className={`w-14 shrink-0 rounded border overflow-hidden text-left cursor-pointer disabled:cursor-default ${
                          isCurrent
                            ? 'border-accent ring-1 ring-accent'
                            : 'border-line hover:border-line-strong'
                        }`}
                      >
                        <div className="w-14 h-20 bg-raised flex items-center justify-center">
                          {c.coverUrl ? (
                            <img
                              src={c.coverUrl}
                              alt={c.label}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ImageOff className="w-3.5 h-3.5 text-fg-faint" />
                          )}
                        </div>
                        <div className="px-1 py-0.5 text-[10px] font-mono truncate bg-panel text-fg-muted">
                          {c.label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2. RELATED SERIES */}
            {series && allSeries.length > 1 && (
              <FindRelatedSeriesPanel
                currentSeries={series}
                allSeries={allSeries}
                onPullSeriesIntoCurrent={onPullSeriesIntoCurrent}
              />
            )}

            {/* 3. FLIGHTCHECK (PREFLIGHT) */}
            {series && statusInfo && preflight && (
              <SeriesPreflightPanel
                seriesIndex={seriesIndex}
                totalSeriesCount={totalSeriesCount}
                statusInfo={statusInfo}
                preflight={preflight}
                hasNextUndone={hasNextUndone}
                onStepPrev={onStepPrev}
                onStepNext={onStepNext}
                onSetState={onSetState}
                onDoneAndNext={onDoneAndNext}
                onMarkAllCompleteEditionsIntentional={onMarkAllCompleteEditionsIntentional}
              />
            )}

            {/* 4. UPLOAD TO MANGADOT */}
            {showSelectiveRegen && (
              <SelectiveSourceRegenPanel
                entryTitle={effectiveTitle}
                artistHint={metadata.creators.artists[0] ?? artistLabel}
                circleHint={metadata.creators.circle ?? undefined}
                metadata={metadata}
                isDirty={Boolean(snapshot?.isDirty)}
                config={regenConfig}
                onConfigChange={setRegenConfig}
                onApplyRegenerated={onApplySelectiveRegen}
                onClose={() => setShowSelectiveRegen(false)}
              />
            )}

            {resolveError && (
              <div className="rounded-md border border-warn/40 bg-warn-bg px-3 py-2 text-[12px] text-warn flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{resolveError}</span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <Badge tone="neutral">
                {preferLocalStorage ? 'Local CBZ storage enabled' : 'Direct stream upload'}
              </Badge>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => setShowSelectiveRegen((prev) => !prev)}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>Selective Regen</span>
              </Button>
            </div>

            <MangaDotUploadWorkbench
              variant="drawer"
              contextKey={contextKey}
              initialMetadata={metadata}
              initialDraft={initialDraft}
              initialChapters={initialChapters}
              initialExistingMatch={initialExistingMatch}
              initialSnapshot={snapshot}
              snapshotRevision={snapshotRevision}
              onSnapshotChange={onSnapshotChange}
              uploadToken={uploadToken}
              onJobUpdate={onJobUpdate}
              preferLocalStorage={preferLocalStorage}
            />
          </>
        )}

        {/* CHAPTERS TAB: Full unobstructed height for Chapter Table & Language Lanes */}
        {activeTab === 'chapters' && series && (
          <ChapterTableAndLanesPanel
            series={series}
            artistKey={artistKey}
            chapters={effectiveChapters}
            currentTitle={effectiveTitle}
            currentCoverUrl={effectiveCover}
            rules={classificationRules}
            onChangeChapters={onChangeChapters}
            onSelectTitle={onSelectTitle}
            onSelectCover={onSelectCover}
            onSaveRules={onSaveRules}
          />
        )}

        {activeTab === 'chapters' && !series && (
          <div className="p-4 text-[12px] text-fg-muted">
            Switch to Group by series mode to use multi-chapter language lanes and bulk chapter
            classification rules.
          </div>
        )}

        {/* SOURCES TAB: Full unobstructed height for Metadata Sources */}
        {activeTab === 'sources' && (
          <MetadataSourcesPanel
            metadata={metadata}
            series={series}
            primaryEntry={
              series
                ? (series.chapters.find((c) => c.entryId === series.primaryChapterId) ??
                    series.chapters[0])?.entry ?? entry
                : entry
            }
            chapters={effectiveChapters}
            isHydrating={isHydrating}
            resolveError={resolveError}
            onRefreshMetadata={onRefreshMetadata}
            onOpenSelectiveRegen={() => {
              onTabChange('upload');
              setShowSelectiveRegen(true);
            }}
          />
        )}

        {/* HISTORY TAB */}
        {activeTab === 'history' && (
          <CurationHistoryPanel
            artistLabel={artistLabel}
            history={history}
            backups={backups}
            restoringBackup={restoringBackup}
            onRestoreBefore={onRestoreHistoryBefore}
            onRestoreBackup={onRestoreDiskBackup}
            onClose={() => onTabChange('upload')}
          />
        )}
      </div>
    </div>
  );
};
