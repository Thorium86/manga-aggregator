import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Flag,
  GitFork,
  GitMerge,
  ImageOff,
  Loader2,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  ArtistSeriesGroup,
  CatalogBatchItemState,
  SeriesCurationState,
} from '../types/api';
import type { MissingInfoReport } from '../modules/pipeline/MissingInfoAuditor';
import type { LoadAllItemStatus } from '../modules/pipeline/CatalogLoadAll';

export interface SeriesCardUploadBadge {
  state: 'uploaded' | 'existing' | 'new' | 'unchecked' | 'none';
  mangaId?: string | number;
}

export interface CatalogSeriesCardProps {
  series: ArtistSeriesGroup;
  displayTitle: string;
  displayCover: string | null | undefined;
  dateLabel: string | null | undefined;
  coverage: { sourced: number; total: number; ready: boolean };
  chapterCount: number;
  uniqueLanguages: string[];
  hasCompilation00: boolean;
  isProbableCompleteEdition?: boolean;
  curationState?: SeriesCurationState;
  isDoneStale?: boolean;
  curationNote?: string;
  isEdited: boolean;
  loadStatus?: LoadAllItemStatus;
  missingReport?: MissingInfoReport;
  badge: SeriesCardUploadBadge;
  batchItem?: CatalogBatchItemState;
  isExcluded: boolean;
  isMergeSelected: boolean;
  isBatchSelected: boolean;
  isActive: boolean;
  mergeSelectMode: boolean;
  batchSelectMode: boolean;
  onSelect: (series: ArtistSeriesGroup) => void;
  onCoverMergeClick: (series: ArtistSeriesGroup) => void;
  onToggleExclude: (series: ArtistSeriesGroup) => void;
  onEnterViewport?: (series: ArtistSeriesGroup) => void;
  onSelectSimilar?: (series: ArtistSeriesGroup) => void;
  onSelectSameBaseTitle?: (series: ArtistSeriesGroup) => void;
  onRequestUnmerge?: (series: ArtistSeriesGroup) => void;
  onDragMergeDrop?: (sourceSeriesId: string, targetSeriesId: string) => void;
}

function CardBatchBadge({ item }: { item: CatalogBatchItemState }) {
  if (item.stage === 'completed') return null;
  if (item.stage === 'queued') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-900/90 text-slate-100 rounded tabular-nums whitespace-nowrap">
        Queued
      </span>
    );
  }
  if (
    item.stage === 'resolving' ||
    item.stage === 'creating-entry' ||
    item.stage === 'uploading-chapters'
  ) {
    const label =
      item.stage === 'resolving'
        ? 'Hydrating...'
        : item.stage === 'creating-entry'
          ? 'Creating...'
          : `Uploading ${item.chaptersUploaded}/${item.chaptersTotal}`;
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#2563EB]/95 text-white rounded tabular-nums whitespace-nowrap">
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        <span>{label}</span>
      </span>
    );
  }
  if (item.stage === 'failed') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-[#DC2626]/95 text-white rounded whitespace-nowrap">
        Upload Failed
      </span>
    );
  }
  if (item.stage === 'partial') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-600/95 text-white rounded tabular-nums whitespace-nowrap">
        Partial {item.chaptersUploaded}/{item.chaptersTotal}
      </span>
    );
  }
  return null;
}

export const CatalogSeriesCard = React.memo(function CatalogSeriesCard({
  series,
  displayTitle,
  displayCover,
  dateLabel,
  coverage,
  chapterCount,
  uniqueLanguages,
  hasCompilation00,
  isProbableCompleteEdition = false,
  curationState = 'todo',
  isDoneStale = false,
  curationNote,
  isEdited,
  loadStatus,
  missingReport,
  badge,
  batchItem,
  isExcluded,
  isMergeSelected,
  isBatchSelected,
  isActive,
  mergeSelectMode,
  batchSelectMode,
  onSelect,
  onCoverMergeClick,
  onToggleExclude,
  onEnterViewport,
  onSelectSimilar,
  onSelectSameBaseTitle,
  onRequestUnmerge,
  onDragMergeDrop,
}: CatalogSeriesCardProps) {
  const [coverBroken, setCoverBroken] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const notifiedViewportRef = useRef(false);

  useEffect(() => {
    setCoverBroken(false);
  }, [displayCover]);

  useEffect(() => {
    notifiedViewportRef.current = false;
  }, [series.id]);

  // Tier 2 viewport hydration hook: enqueue high-priority hydration once this card enters viewport
  useEffect(() => {
    if (!onEnterViewport || loadStatus === 'loaded' || loadStatus === 'loading') return;
    const node = cardRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (notifiedViewportRef.current) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            notifiedViewportRef.current = true;
            onEnterViewport(series);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '240px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [onEnterViewport, series, loadStatus]);

  const canUnmerge = Boolean(onRequestUnmerge && (series.isManualGroup || series.chapters.length > 1));

  return (
    <article
      ref={cardRef}
      data-series-id={series.id}
      draggable={Boolean(onDragMergeDrop)}
      onDragStart={(e) => {
        if (!onDragMergeDrop) return;
        e.dataTransfer.setData('text/x-series-id', series.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        if (!onDragMergeDrop) return;
        if (e.dataTransfer.types.includes('text/x-series-id')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        if (!onDragMergeDrop) return;
        const sourceId = e.dataTransfer.getData('text/x-series-id');
        if (sourceId && sourceId !== series.id) {
          e.preventDefault();
          onDragMergeDrop(sourceId, series.id);
        }
      }}
      onClick={() => {
        if (menuOpen) {
          setMenuOpen(false);
          return;
        }
        onSelect(series);
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(series);
        }
      }}
      className={`group relative flex flex-col h-full bg-white dark:bg-[#12151E] border rounded-lg overflow-hidden transition-colors cursor-pointer ${
        dragOver
          ? 'border-[#2563EB] ring-2 ring-[#2563EB]/60 bg-blue-50/40 dark:bg-blue-950/30'
          : isMergeSelected || isBatchSelected || isActive
            ? 'border-[#2563EB] dark:border-[#3B82F6] ring-1 ring-[#2563EB]/40'
            : isExcluded
              ? 'border-rose-300/80 dark:border-rose-900/60 bg-slate-50/70 dark:bg-[#10131B]'
              : 'border-slate-200 dark:border-[#242938] hover:border-slate-300 dark:hover:border-[#343C52]'
      }`}
    >
      <div className="relative aspect-[3/4] bg-slate-100 dark:bg-[#0D1017] overflow-hidden">
        {displayCover && !coverBroken ? (
          <img
            src={displayCover}
            alt={displayTitle}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setCoverBroken(true)}
            className={`w-full h-full object-cover transition-all duration-200 ${
              isExcluded ? 'opacity-50 grayscale-[55%]' : 'group-hover:scale-[1.02]'
            }`}
          />
        ) : (
          <div
            className={`w-full h-full flex flex-col items-center justify-center gap-1.5 text-slate-400 dark:text-slate-600 p-4 text-center ${
              isExcluded ? 'opacity-50' : ''
            }`}
          >
            <ImageOff className="w-6 h-6" />
            <span className="text-[11px]">No cover preview</span>
          </div>
        )}

        {isExcluded && (
          <div aria-hidden="true" className="absolute inset-0 bg-slate-950/35 pointer-events-none" />
        )}

        {(mergeSelectMode || batchSelectMode) && (
          <div
            className={`absolute top-2 left-2 w-5 h-5 rounded flex items-center justify-center border ${
              isMergeSelected || isBatchSelected
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : isExcluded && batchSelectMode
                  ? 'bg-rose-950/75 border-rose-400/50 text-rose-300'
                  : 'bg-black/60 border-white/60 text-transparent'
            }`}
          >
            {isExcluded && batchSelectMode && !isBatchSelected ? (
              <Ban className="w-3 h-3" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
          </div>
        )}

        <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
          {batchItem && <CardBatchBadge item={batchItem} />}
          {curationState === 'done' && !isDoneStale && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#16A34A]/95 text-white rounded whitespace-nowrap">
              <ShieldCheck className="w-2.5 h-2.5" />
              <span>Done</span>
            </span>
          )}
          {curationState === 'done' && isDoneStale && (
            <span
              title="Changed since verified — open drawer to re-verify"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#D97706]/95 text-white rounded whitespace-nowrap"
            >
              <ShieldAlert className="w-2.5 h-2.5" />
              <span>Changed</span>
            </span>
          )}
          {curationState === 'needs_attention' && (
            <span
              title={curationNote || 'Flagged as Needs attention'}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#D97706]/95 text-white rounded whitespace-nowrap"
            >
              <Flag className="w-2.5 h-2.5" />
              <span>Flagged</span>
            </span>
          )}
          {badge.state === 'uploaded' && badge.mangaId !== undefined && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-600/95 text-white rounded tabular-nums">
              Uploaded #{badge.mangaId}
            </span>
          )}
          {badge.state === 'existing' && badge.mangaId !== undefined && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-[#2563EB]/95 text-white rounded tabular-nums">
              On MangaDot #{badge.mangaId}
            </span>
          )}
          {(chapterCount > 1 || uniqueLanguages.length > 1) && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-950/85 text-slate-100 rounded tabular-nums">
              {chapterCount} ch · {uniqueLanguages.join('/')}
            </span>
          )}
          {(hasCompilation00 || isProbableCompleteEdition) && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-purple-700/95 text-white rounded tabular-nums">
              {hasCompilation00 ? '00 · Complete' : 'Probable Complete'}
            </span>
          )}
        </div>

        {/* Top-left Quick Actions Menu (Select Similar, Same Base Title, Unmerge) */}
        {(onSelectSimilar || onSelectSameBaseTitle || canUnmerge) &&
          !mergeSelectMode &&
          !batchSelectMode && (
            <div className="absolute top-2 left-2 z-20">
              <button
                type="button"
                aria-label={`More actions for ${displayTitle}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((prev) => !prev);
                }}
                className="w-6 h-6 inline-flex items-center justify-center rounded bg-slate-950/75 hover:bg-slate-900 text-slate-100 border border-white/20 opacity-85 group-hover:opacity-100 cursor-pointer"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
              {menuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-1 w-44 rounded-lg border border-slate-200 dark:border-[#2A3042] bg-white dark:bg-[#151924] shadow-xl py-1 text-xs z-30"
                >
                  {onSelectSimilar && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectSimilar(series);
                      }}
                      className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                      <span>Select similar</span>
                    </button>
                  )}
                  {onSelectSameBaseTitle && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectSameBaseTitle(series);
                      }}
                      className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer"
                    >
                      <GitMerge className="w-3.5 h-3.5 text-[#2563EB]" />
                      <span>Select same base title</span>
                    </button>
                  )}
                  {canUnmerge && onRequestUnmerge && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onRequestUnmerge(series);
                      }}
                      className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-[#D97706] dark:text-[#FBBF24] hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer"
                    >
                      <GitFork className="w-3.5 h-3.5" />
                      <span>Unmerge series…</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

        {/* On-Cover Merge Icon Button */}
        <button
          type="button"
          aria-pressed={isMergeSelected}
          aria-label={
            isMergeSelected
              ? `Remove ${displayTitle} from merge selection`
              : `Select ${displayTitle} to merge with another series`
          }
          title={
            isMergeSelected
              ? 'Selected for merge — click to deselect'
              : 'Select series for Merge Window'
          }
          onClick={(e) => {
            e.stopPropagation();
            onCoverMergeClick(series);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
            }
          }}
          className={`absolute bottom-2 left-2 z-10 inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border backdrop-blur-[2px] transition-colors cursor-pointer ${
            isMergeSelected
              ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white border-blue-300/70 shadow-xs'
              : 'bg-slate-950/75 hover:bg-[#2563EB] text-slate-100 hover:text-white border-white/20 hover:border-blue-300/70 opacity-90 group-hover:opacity-100'
          }`}
        >
          <GitMerge className="w-3 h-3 shrink-0" />
          <span>{isMergeSelected ? 'Selected' : 'Merge'}</span>
        </button>

        <button
          type="button"
          aria-pressed={isExcluded}
          aria-label={
            isExcluded
              ? `Include ${displayTitle} in MangaDot upload`
              : `Exclude ${displayTitle} from MangaDot upload`
          }
          title={
            isExcluded
              ? 'Excluded from MangaDot upload — click to include again'
              : 'Exclude from MangaDot upload'
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleExclude(series);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
            }
          }}
          className={`absolute bottom-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border backdrop-blur-[2px] transition-colors cursor-pointer ${
            isExcluded
              ? 'bg-rose-600/95 hover:bg-rose-700 text-white border-rose-400/60 shadow-xs'
              : 'bg-slate-950/75 hover:bg-rose-600/95 text-slate-100 hover:text-white border-white/20 hover:border-rose-400/60 opacity-90 group-hover:opacity-100'
          }`}
        >
          <Ban className="w-3 h-3 shrink-0" />
          <span>{isExcluded ? 'Excluded' : 'Exclude'}</span>
        </button>
      </div>

      <div
        className={`p-2.5 flex-1 flex flex-col justify-between gap-2 ${
          isExcluded ? 'opacity-75' : ''
        }`}
      >
        <div className="space-y-1">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] line-clamp-2 leading-snug group-hover:text-[#2563EB] dark:group-hover:text-[#60A5FA] transition-colors">
            {displayTitle}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
            {coverage.ready ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>
                  {coverage.sourced}/{coverage.total} sourced
                </span>
              </span>
            ) : coverage.sourced > 0 ? (
              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>
                  {coverage.sourced}/{coverage.total} sourced
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <AlertTriangle className="w-3 h-3 shrink-0 text-amber-500" />
                <span>Needs source URL</span>
              </span>
            )}
            {uniqueLanguages.length > 0 && (
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                · {uniqueLanguages.join('/')}
              </span>
            )}
            {isEdited && (
              <span className="text-[10px] font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                · Edited
              </span>
            )}
            {loadStatus === 'loading' && (
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#2563EB] dark:text-[#60A5FA]">
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                <span>Loading</span>
              </span>
            )}
            {loadStatus === 'loaded' && (
              <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                · Loaded
              </span>
            )}
          </div>
          {missingReport?.hasMissing && (
            <div
              title={missingReport.items.map((i) => `${i.label}: ${i.detail}`).join('\n')}
              className="flex items-start gap-1 text-[11px] leading-snug text-[#B45309] dark:text-[#FBBF24]"
            >
              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
              <span className="line-clamp-2">
                Missing: {missingReport.items.map((i) => i.label).join(' · ')}
              </span>
            </div>
          )}
        </div>

        <div className="pt-1.5 border-t border-slate-100 dark:border-[#1E2330] flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-500 dark:text-slate-400 truncate tabular-nums">
            {dateLabel || series.languages[0] || 'Undated'}
          </span>
          {isExcluded ? (
            <span className="inline-flex items-center gap-1 font-medium text-rose-600 dark:text-rose-400 whitespace-nowrap shrink-0">
              <Ban className="w-3 h-3" />
              <span>Excluded</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-medium text-[#2563EB] dark:text-[#60A5FA] whitespace-nowrap shrink-0">
              <Upload className="w-3 h-3" />
              <span>{badge.mangaId !== undefined ? 'Add Ch.' : 'Upload'}</span>
            </span>
          )}
        </div>
      </div>
    </article>
  );
});
