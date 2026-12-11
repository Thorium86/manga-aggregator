import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  GitMerge,
  Image as ImageIcon,
  Layers,
  Split,
  X,
} from 'lucide-react';
import {
  isSafeHttpUrl,
  type ArtistCatalogEntry,
  type ArtistSeriesGroup,
  type BorderlineLinkCandidate,
  type BorderlineLinkDecision,
} from '../types/api';

import {
  computeTitleDiffTokens,
} from '../modules/pipeline/CurationWorkflowEngine';

interface BorderlineLinksReviewPanelProps {
  candidates: BorderlineLinkCandidate[];
  seriesGroups: ArtistSeriesGroup[];
  entriesById: Map<string, ArtistCatalogEntry>;
  onDecide: (candidate: BorderlineLinkCandidate, decision: BorderlineLinkDecision) => void;
  onBulkAcceptAbove?: (minScore: number) => void;
  onBulkReject?: (candidatesToReject: BorderlineLinkCandidate[]) => void;
  onMoveChapterToSeries?: (entryId: string, sourceSeriesId: string, targetSeriesId: string) => void;
  onMergeWholeSeries?: (
    leftSeriesId: string,
    rightSeriesId: string,
    candidate: BorderlineLinkCandidate
  ) => void;
  onOpenInMergeWindow?: (candidate: BorderlineLinkCandidate) => void;
  canOpenInMergeWindow?: (candidate: BorderlineLinkCandidate) => boolean;
  onClose: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  dlsite: 'DLsite',
  'e-hentai': 'E-Hentai',
  mangaupdates: 'MangaUpdates',
  nhentai: 'nhentai',
  mangadex: 'MangaDex',
};

interface ChapterSourceLink {
  source: string;
  label: string;
  url: string;
  sourceId: string;
}

function getChapterSourceLinks(entry: ArtistCatalogEntry): ChapterSourceLink[] {
  const seen = new Set<string>();
  const links: ChapterSourceLink[] = [];

  for (const ed of entry.editions || []) {
    if (!ed.url || !isSafeHttpUrl(ed.url)) continue;
    const key = ed.url.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({
      source: ed.source,
      label: SOURCE_LABELS[ed.source] ?? ed.source,
      url: key,
      sourceId: ed.sourceId,
    });
  }

  // Fallback synthetic links from canonical identifiers if editions lacked URLs
  if (links.length === 0) {
    if (entry.identifiers.dlsiteId) {
      links.push({
        source: 'dlsite',
        label: 'DLsite',
        url: `https://www.dlsite.com/maniax/work/=/product_id/${encodeURIComponent(entry.identifiers.dlsiteId)}.html`,
        sourceId: entry.identifiers.dlsiteId,
      });
    }
    if (entry.identifiers.nhentaiId) {
      links.push({
        source: 'nhentai',
        label: 'nhentai',
        url: `https://nhentai.net/g/${encodeURIComponent(entry.identifiers.nhentaiId)}/`,
        sourceId: entry.identifiers.nhentaiId,
      });
    }
    if (entry.identifiers.ehGalleryId && entry.identifiers.ehGalleryToken) {
      links.push({
        source: 'e-hentai',
        label: 'E-Hentai',
        url: `https://e-hentai.org/g/${encodeURIComponent(entry.identifiers.ehGalleryId)}/${encodeURIComponent(entry.identifiers.ehGalleryToken)}/`,
        sourceId: entry.identifiers.ehGalleryId,
      });
    }
  }

  return links;
}

interface SeriesColumnProps {
  side: 'left' | 'right';
  series: ArtistSeriesGroup | null;
  fallbackEntry?: ArtistCatalogEntry;
  fallbackTitle: string;
  fallbackEntryId: string;
  fallbackCoverUrl?: string | null;
  fallbackSources: string[];
  highlightEntryIds: Set<string>;
  oppositeSeries: ArtistSeriesGroup | null;
  onMoveChapter?: (entryId: string, sourceSeriesId: string, targetSeriesId: string) => void;
}

const SeriesColumn: React.FC<SeriesColumnProps> = ({
  side,
  series,
  fallbackEntry,
  fallbackTitle,
  fallbackEntryId,
  fallbackCoverUrl,
  fallbackSources,
  highlightEntryIds,
  oppositeSeries,
  onMoveChapter,
}) => {
  const title = series?.baseTitle || fallbackTitle;
  const coverUrl = series?.coverUrl || fallbackCoverUrl || fallbackEntry?.coverUrl || null;
  const sources = series?.sources?.length ? series.sources : fallbackSources;
  const chapters = series
    ? series.chapters
    : fallbackEntry
      ? [
          {
            entryId: fallbackEntry.id,
            entry: fallbackEntry,
            chapterLabel: 'Chapter 1',
            chapterTitle: fallbackEntry.displayTitle,
            chapterNumberText: '1',
          },
        ]
      : [];

  const canMoveToOpposite = Boolean(
    onMoveChapter && series && oppositeSeries && series.id !== oppositeSeries.id
  );

  return (
    <div className="min-w-0 rounded-lg border border-slate-200 dark:border-[#1E2330] bg-slate-50/60 dark:bg-[#0B0D12] overflow-hidden flex flex-col">
      {/* Series Header */}
      <div className="px-2.5 py-2 border-b border-slate-200/80 dark:border-[#1E2330] bg-white/80 dark:bg-[#10141F] flex items-start gap-2.5">
        <div className="w-9 h-12 rounded overflow-hidden bg-slate-200 dark:bg-[#181C27] shrink-0 flex items-center justify-center">
          {coverUrl ? (
            <img
              src={coverUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : (
            <ImageIcon className="w-4 h-4 text-slate-400 dark:text-slate-600" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Layers className="w-3 h-3 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
            <span className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
              {title}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>
              {chapters.length} chapter{chapters.length === 1 ? '' : 's'}
            </span>
            {sources.map((src) => (
              <span key={src} className="font-sans font-medium text-slate-600 dark:text-slate-300">
                · {SOURCE_LABELS[src] ?? src}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Chapters Under Series */}
      <div className="divide-y divide-slate-200/70 dark:divide-[#1E2330]/80 max-h-[220px] overflow-y-auto">
        {chapters.length === 0 ? (
          <div className="px-2.5 py-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            {fallbackEntryId}
          </div>
        ) : (
          chapters.map((ch, idx) => {
            const isMatched = highlightEntryIds.has(ch.entryId);
            const links = getChapterSourceLinks(ch.entry);
            const chLabel =
              ch.chapterNumberText ||
              ('chapterNumber' in ch && ch.chapterNumber !== undefined && ch.chapterNumber !== null
                ? String(ch.chapterNumber)
                : String(idx + 1));

            return (
              <div
                key={ch.entryId}
                className={`px-2.5 py-2 space-y-1.5 text-[11px] ${
                  isMatched
                    ? 'bg-amber-50/70 dark:bg-amber-950/20'
                    : 'bg-transparent'
                }`}
              >
                <div className="flex items-start gap-2">
                  {/* Chapter cover art / first page thumbnail */}
                  <div className="w-7 h-10 rounded overflow-hidden bg-slate-200 dark:bg-[#181C27] shrink-0 flex items-center justify-center border border-slate-200/80 dark:border-[#242938]">
                    {ch.entry.coverUrl ? (
                      <img
                        src={ch.entry.coverUrl}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-3 h-3 text-slate-400 dark:text-slate-600" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] font-semibold text-slate-600 dark:text-slate-300 shrink-0 tabular-nums">
                        Ch. {chLabel}
                      </span>
                      <span
                        className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate"
                        title={ch.entry.displayTitle}
                      >
                        {ch.entry.displayTitle}
                      </span>
                      {isMatched && (
                        <span className="text-[9px] font-semibold uppercase tracking-wide text-[#B45309] dark:text-[#FBBF24] shrink-0">
                          Match
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                      {ch.entry.languages.length > 0 && (
                        <span>{ch.entry.languages.slice(0, 3).join('/')}</span>
                      )}
                      {typeof ch.entry.pageCount === 'number' && ch.entry.pageCount > 0 && (
                        <span>· {ch.entry.pageCount}p</span>
                      )}
                    </div>
                  </div>

                  {/* Individual Chapter Move Button */}
                  {canMoveToOpposite && series && oppositeSeries && onMoveChapter && (
                    <button
                      type="button"
                      onClick={() => onMoveChapter(ch.entryId, series.id, oppositeSeries.id)}
                      title={`Move "${ch.entry.displayTitle}" to "${oppositeSeries.baseTitle}"`}
                      className="h-6 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#2A3042] bg-white dark:bg-[#151924] text-[10px] font-medium text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {side === 'left' ? (
                        <>
                          <span>Move</span>
                          <ArrowRight className="w-3 h-3" />
                        </>
                      ) : (
                        <>
                          <ArrowLeft className="w-3 h-3" />
                          <span>Move</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {/* Chapter Source Links directly underneath each chapter */}
                {links.length > 0 && (
                  <div className="pl-9 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    {links.map((lnk) => (
                      <a
                        key={`${lnk.source}-${lnk.url}`}
                        href={lnk.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={lnk.url}
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-[#2563EB] dark:text-[#60A5FA] hover:underline break-all max-w-full"
                      >
                        <span className="font-sans font-semibold text-slate-600 dark:text-slate-300">
                          {lnk.label}:
                        </span>
                        <span className="truncate max-w-[180px]">{lnk.url.replace(/^https?:\/\//i, '')}</span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export const BorderlineLinksReviewPanel: React.FC<BorderlineLinksReviewPanelProps> = ({
  candidates,
  seriesGroups,
  entriesById,
  onDecide,
  onBulkAcceptAbove,
  onBulkReject,
  onMoveChapterToSeries,
  onMergeWholeSeries,
  onOpenInMergeWindow,
  canOpenInMergeWindow,
  onClose,
}) => {
  const [filterMode, setFilterMode] = useState<'pending' | 'all'>('pending');
  const [bulkThresholdPct, setBulkThresholdPct] = useState<number>(80);

  const rankedCandidates = useMemo(
    () => [...candidates].sort((a, b) => b.score - a.score),
    [candidates]
  );

  const pendingCandidates = useMemo(
    () => rankedCandidates.filter((c) => c.status === 'pending'),
    [rankedCandidates]
  );
  const pendingCount = pendingCandidates.length;

  const eligibleForBulkAccept = useMemo(
    () => pendingCandidates.filter((c) => Math.round(c.score * 100) >= bulkThresholdPct),
    [pendingCandidates, bulkThresholdPct]
  );

  const visibleCandidates = useMemo(() => {
    if (filterMode === 'all') return rankedCandidates;
    return pendingCandidates.length > 0 ? pendingCandidates : rankedCandidates;
  }, [rankedCandidates, pendingCandidates, filterMode]);

  const seriesByEntryId = useMemo(() => {
    const map = new Map<string, ArtistSeriesGroup>();
    for (const s of seriesGroups) {
      for (const ch of s.chapters) {
        map.set(ch.entryId, s);
      }
    }
    return map;
  }, [seriesGroups]);

  if (candidates.length === 0) return null;

  return (
    <section
      aria-label="Ranked merge suggestions inbox"
      className="bg-white dark:bg-[#11141D] border border-amber-300/80 dark:border-amber-800/60 rounded-lg overflow-hidden"
    >
      {/* Header + Bulk Accept / Reject Controls */}
      <div className="px-3.5 py-2.5 bg-amber-50/70 dark:bg-amber-950/25 border-b border-amber-200/80 dark:border-amber-900/40 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                  Merge Suggestions Inbox
                </h3>
                <span className="font-mono text-[11px] font-semibold text-[#B45309] dark:text-[#FBBF24] tabular-nums">
                  {pendingCount} pending · {candidates.length} ranked
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Ranked side-by-side by score with title diffs, shared tags, page counts, chapter
                moves, and bulk accept/reject.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#0B0D12] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setFilterMode('pending')}
                className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer tabular-nums ${
                  filterMode === 'pending'
                    ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Pending ({pendingCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer tabular-nums ${
                  filterMode === 'all'
                    ? 'bg-slate-900 dark:bg-[#2563EB] text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                All ({candidates.length})
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close merge suggestions inbox"
              className="h-7 w-7 inline-flex items-center justify-center rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Threshold Bulk Accept & Bulk Reject Bar */}
        {pendingCount > 0 && (onBulkAcceptAbove || onBulkReject) && (
          <div className="pt-2 border-t border-amber-200/70 dark:border-amber-900/40 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 font-mono tabular-nums">
                <span>Threshold ≥ {bulkThresholdPct}%</span>
                <input
                  type="range"
                  min={50}
                  max={98}
                  step={2}
                  value={bulkThresholdPct}
                  onChange={(e) => setBulkThresholdPct(Number(e.target.value))}
                  className="w-24 accent-[#2563EB]"
                />
              </label>
              {onBulkAcceptAbove && (
                <button
                  type="button"
                  disabled={eligibleForBulkAccept.length === 0}
                  onClick={() => onBulkAcceptAbove(bulkThresholdPct / 100)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-40 text-white text-[11px] font-semibold cursor-pointer tabular-nums whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    Accept all ≥ {bulkThresholdPct}% ({eligibleForBulkAccept.length})
                  </span>
                </button>
              )}
            </div>

            {onBulkReject && (
              <button
                type="button"
                onClick={() => onBulkReject(pendingCandidates)}
                className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-slate-300 dark:border-[#2A3042] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E2330] text-[11px] font-medium cursor-pointer tabular-nums whitespace-nowrap"
              >
                <Split className="w-3 h-3" />
                <span>Reject all pending ({pendingCount})</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Candidate List */}
      <div className="divide-y divide-slate-200/80 dark:divide-[#1E2330] max-h-[580px] overflow-y-auto">
        {visibleCandidates.map((cand) => {
          const scorePct = Math.round(cand.score * 100);
          const leftSeries = seriesByEntryId.get(cand.leftEntryId) ?? null;
          const rightSeries = seriesByEntryId.get(cand.rightEntryId) ?? null;
          const leftEntry = entriesById.get(cand.leftEntryId);
          const rightEntry = entriesById.get(cand.rightEntryId);
          const isSameSeries = Boolean(leftSeries && rightSeries && leftSeries.id === rightSeries.id);
          const highlightIds = new Set([cand.leftEntryId, cand.rightEntryId]);
          const allowMergeWindow =
            Boolean(onOpenInMergeWindow) &&
            (canOpenInMergeWindow ? canOpenInMergeWindow(cand) : false);
          const canMergeWhole = Boolean(
            onMergeWholeSeries && leftSeries && rightSeries && leftSeries.id !== rightSeries.id
          );

          // Side-by-side title diff, shared tags & page counts
          const titleDiff = computeTitleDiffTokens(
            leftSeries?.baseTitle || cand.leftTitle,
            rightSeries?.baseTitle || cand.rightTitle
          );
          const leftTags = new Set(
            (leftSeries?.mergedTags ?? leftEntry?.previewTags ?? []).map((t) => t.toLowerCase())
          );
          const sharedTags = (rightSeries?.mergedTags ?? rightEntry?.previewTags ?? []).filter(
            (t) => leftTags.has(t.toLowerCase())
          );
          const leftPages = leftSeries?.totalPages ?? leftEntry?.pageCount;
          const rightPages = rightSeries?.totalPages ?? rightEntry?.pageCount;

          return (
            <div key={cand.id} className="p-3.5 space-y-2.5">
              {/* Top Evidence & Action Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-[#F1F5F9]">
                    {scorePct}% match
                  </span>
                  <span
                    className={`text-[10px] font-semibold uppercase tracking-wide ${
                      cand.actionTaken === 'auto-merged' || isSameSeries
                        ? 'text-[#B45309] dark:text-[#FBBF24]'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    · {isSameSeries ? 'Same Series' : cand.actionTaken === 'auto-merged' ? 'Auto-Merged' : 'Separate Series'}
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    · {leftPages ? `${leftPages}p` : '?p'} vs {rightPages ? `${rightPages}p` : '?p'}
                  </span>
                  {cand.reasons.length > 0 && (
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">
                      — {cand.reasons.join(' · ')}
                    </span>
                  )}
                </div>

                {/* Whole Series Merge & Review Controls */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {canMergeWhole && leftSeries && rightSeries && onMergeWholeSeries ? (
                    <button
                      type="button"
                      onClick={() => onMergeWholeSeries(leftSeries.id, rightSeries.id, cand)}
                      className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      <span>Merge Whole Series</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDecide(cand, 'confirmed')}
                      className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded border transition-colors cursor-pointer ${
                        cand.status === 'confirmed'
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{cand.status === 'confirmed' ? 'Confirmed' : 'Confirm Merge'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onDecide(cand, 'rejected')}
                    className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded border transition-colors cursor-pointer ${
                      cand.status === 'rejected'
                        ? 'bg-slate-800 dark:bg-slate-200 border-slate-800 dark:border-slate-200 text-white dark:text-slate-900'
                        : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330]'
                    }`}
                  >
                    <Split className="w-3.5 h-3.5" />
                    <span>{cand.status === 'rejected' ? 'Kept Separate' : 'Keep Separate'}</span>
                  </button>

                  {allowMergeWindow && onOpenInMergeWindow && (
                    <button
                      type="button"
                      onClick={() => onOpenInMergeWindow(cand)}
                      title="Open both series in the Docked Merge Studio"
                      className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer whitespace-nowrap"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      <span>Studio</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Title Diff & Shared Tags Strip */}
              <div className="px-2.5 py-1.5 rounded border border-slate-200/80 dark:border-[#1E2330] bg-slate-50/70 dark:bg-[#0D1017] space-y-1 text-[11px]">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                  <div className="min-w-0 leading-snug">
                    <span className="font-mono text-[10px] text-slate-400 mr-1.5">L:</span>
                    {titleDiff.left.map((tok, i) => (
                      <span
                        key={i}
                        className={
                          tok.status === 'shared'
                            ? 'text-slate-900 dark:text-slate-100 font-medium mr-1'
                            : 'text-[#B45309] dark:text-[#FBBF24] bg-amber-100/70 dark:bg-amber-950/50 px-0.5 rounded mr-1'
                        }
                      >
                        {tok.text}
                      </span>
                    ))}
                  </div>
                  <div className="min-w-0 leading-snug">
                    <span className="font-mono text-[10px] text-slate-400 mr-1.5">R:</span>
                    {titleDiff.right.map((tok, i) => (
                      <span
                        key={i}
                        className={
                          tok.status === 'shared'
                            ? 'text-slate-900 dark:text-slate-100 font-medium mr-1'
                            : 'text-[#1D4ED8] dark:text-[#93C5FD] bg-blue-100/70 dark:bg-blue-950/50 px-0.5 rounded mr-1'
                        }
                      >
                        {tok.text}
                      </span>
                    ))}
                  </div>
                </div>
                {sharedTags.length > 0 && (
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    Shared tags ({sharedTags.length}): {sharedTags.slice(0, 10).join(' · ')}
                  </p>
                )}
              </div>

              {/* Series & Chapters Comparison */}
              {isSameSeries && leftSeries ? (
                <SeriesColumn
                  side="left"
                  series={leftSeries}
                  fallbackEntry={leftEntry}
                  fallbackTitle={cand.leftTitle}
                  fallbackEntryId={cand.leftEntryId}
                  fallbackCoverUrl={cand.leftCoverUrl}
                  fallbackSources={cand.leftSources}
                  highlightEntryIds={highlightIds}
                  oppositeSeries={null}
                />
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
                  <SeriesColumn
                    side="left"
                    series={leftSeries}
                    fallbackEntry={leftEntry}
                    fallbackTitle={cand.leftTitle}
                    fallbackEntryId={cand.leftEntryId}
                    fallbackCoverUrl={cand.leftCoverUrl}
                    fallbackSources={cand.leftSources}
                    highlightEntryIds={highlightIds}
                    oppositeSeries={rightSeries}
                    onMoveChapter={onMoveChapterToSeries}
                  />
                  <SeriesColumn
                    side="right"
                    series={rightSeries}
                    fallbackEntry={rightEntry}
                    fallbackTitle={cand.rightTitle}
                    fallbackEntryId={cand.rightEntryId}
                    fallbackCoverUrl={cand.rightCoverUrl}
                    fallbackSources={cand.rightSources}
                    highlightEntryIds={highlightIds}
                    oppositeSeries={leftSeries}
                    onMoveChapter={onMoveChapterToSeries}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
