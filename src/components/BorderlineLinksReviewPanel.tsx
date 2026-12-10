import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  GitMerge,
  Image as ImageIcon,
  Split,
  X,
} from 'lucide-react';
import type {
  BorderlineLinkCandidate,
  BorderlineLinkDecision,
} from '../types/api';

interface BorderlineLinksReviewPanelProps {
  candidates: BorderlineLinkCandidate[];
  onDecide: (candidate: BorderlineLinkCandidate, decision: BorderlineLinkDecision) => void;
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

export const BorderlineLinksReviewPanel: React.FC<BorderlineLinksReviewPanelProps> = ({
  candidates,
  onDecide,
  onOpenInMergeWindow,
  canOpenInMergeWindow,
  onClose,
}) => {
  const [filterMode, setFilterMode] = useState<'pending' | 'all'>('pending');

  const pendingCount = useMemo(
    () => candidates.filter((c) => c.status === 'pending').length,
    [candidates]
  );

  const visibleCandidates = useMemo(() => {
    if (filterMode === 'all') return candidates;
    const pending = candidates.filter((c) => c.status === 'pending');
    return pending.length > 0 ? pending : candidates;
  }, [candidates, filterMode]);

  if (candidates.length === 0) return null;

  return (
    <section
      aria-label="Borderline links review queue"
      className="bg-white dark:bg-[#11141D] border border-amber-300/80 dark:border-amber-800/60 rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-amber-50/70 dark:bg-amber-950/25 border-b border-amber-200/80 dark:border-amber-900/40 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle className="w-4 h-4 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                Borderline Links Review Queue
              </h3>
              <span className="font-mono text-[11px] font-semibold text-[#B45309] dark:text-[#FBBF24] tabular-nums">
                {pendingCount} pending · {candidates.length} total
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Confirm uncertain automatic links or keep near-matches separate. Decisions persist across artist and circle queries.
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
            aria-label="Close borderline links review queue"
            className="h-7 w-7 inline-flex items-center justify-center rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Candidate List */}
      <div className="divide-y divide-slate-100 dark:divide-[#1E2330] max-h-[420px] overflow-y-auto">
        {visibleCandidates.map((cand) => {
          const scorePct = Math.round(cand.score * 100);
          const allowMergeWindow =
            Boolean(onOpenInMergeWindow) &&
            (canOpenInMergeWindow ? canOpenInMergeWindow(cand) : false);

          return (
            <div
              key={cand.id}
              className="p-3 flex flex-col lg:flex-row lg:items-center gap-3 hover:bg-slate-50/70 dark:hover:bg-[#151924]/70 transition-colors"
            >
              {/* Side-by-side comparison */}
              <div className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-2.5 items-center">
                {/* Left item */}
                <div className="flex items-start gap-2.5 min-w-0 p-2 rounded border border-slate-200 dark:border-[#1E2330] bg-slate-50/50 dark:bg-[#0B0D12]">
                  <div className="w-10 h-14 rounded overflow-hidden bg-slate-200 dark:bg-[#181C27] shrink-0 flex items-center justify-center">
                    {cand.leftCoverUrl ? (
                      <img
                        src={cand.leftCoverUrl}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-4 h-4 text-slate-400 dark:text-slate-600" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-[#F1F5F9] line-clamp-2">
                      {cand.leftTitle}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                      <span className="truncate max-w-[130px]" title={cand.leftEntryId}>
                        {cand.leftEntryId}
                      </span>
                      {cand.leftSources.map((src) => (
                        <span
                          key={src}
                          className="text-slate-600 dark:text-slate-300 font-sans font-medium"
                        >
                          · {SOURCE_LABELS[src] ?? src}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Middle evidence & score */}
                <div className="flex flex-col items-center justify-center text-center px-1.5 shrink-0">
                  <div className="font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-[#F1F5F9]">
                    {scorePct}%
                  </div>
                  <div
                    className={`mt-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      cand.actionTaken === 'auto-merged'
                        ? 'text-[#B45309] dark:text-[#FBBF24]'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {cand.actionTaken === 'auto-merged' ? 'Auto-Merged' : 'Kept Separate'}
                  </div>
                  <div className="text-[10px] text-slate-400 dark:text-slate-500">
                    {cand.kind === 'same-work' ? 'Same Work' : 'Same Series'}
                  </div>
                </div>

                {/* Right item */}
                <div className="flex items-start gap-2.5 min-w-0 p-2 rounded border border-slate-200 dark:border-[#1E2330] bg-slate-50/50 dark:bg-[#0B0D12]">
                  <div className="w-10 h-14 rounded overflow-hidden bg-slate-200 dark:bg-[#181C27] shrink-0 flex items-center justify-center">
                    {cand.rightCoverUrl ? (
                      <img
                        src={cand.rightCoverUrl}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-4 h-4 text-slate-400 dark:text-slate-600" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-900 dark:text-[#F1F5F9] line-clamp-2">
                      {cand.rightTitle}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                      <span className="truncate max-w-[130px]" title={cand.rightEntryId}>
                        {cand.rightEntryId}
                      </span>
                      {cand.rightSources.map((src) => (
                        <span
                          key={src}
                          className="text-slate-600 dark:text-slate-300 font-sans font-medium"
                        >
                          · {SOURCE_LABELS[src] ?? src}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Reasons & Decision Controls */}
              <div className="lg:w-[270px] shrink-0 flex flex-col gap-2">
                {cand.reasons.length > 0 && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                    {cand.reasons.join(' · ')}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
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
                      title="Open both series in the Merge Window"
                      className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330] cursor-pointer"
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
