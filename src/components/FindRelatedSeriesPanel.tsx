import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, GitMerge, ImageOff, Search, Sparkles } from 'lucide-react';
import { isSafeHttpUrl, type ArtistSeriesGroup } from '../types/api';
import { findSimilarSeries } from '../modules/pipeline/CurationWorkflowEngine';

interface FindRelatedSeriesPanelProps {
  currentSeries: ArtistSeriesGroup;
  allSeries: ArtistSeriesGroup[];
  onPullSeriesIntoCurrent: (candidateSeries: ArtistSeriesGroup) => void;
}

export const FindRelatedSeriesPanel: React.FC<FindRelatedSeriesPanelProps> = ({
  currentSeries,
  allSeries,
  onPullSeriesIntoCurrent,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');

  const ranked = useMemo(() => {
    const base = findSimilarSeries(currentSeries, allSeries, 15);
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return base;
    // Allow searching any other series in the catalog as well
    const fromBase = base.filter((c) => c.series.baseTitle.toLowerCase().includes(trimmed));
    if (fromBase.length >= 6) return fromBase;
    const seen = new Set(fromBase.map((c) => c.series.id));
    const extras = allSeries
      .filter(
        (s) =>
          s.id !== currentSeries.id &&
          !seen.has(s.id) &&
          s.baseTitle.toLowerCase().includes(trimmed)
      )
      .slice(0, 8)
      .map((s) => ({
        series: s,
        score: 0.4,
        reasons: ['title search match'],
        sharedTags: [],
      }));
    return [...fromBase, ...extras];
  }, [currentSeries, allSeries, query]);

  return (
    <section
      aria-label="Find related series to pull into this series"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-[#161A26] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <span className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
            Find Related Series
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            ({ranked.length} candidate{ranked.length === 1 ? '' : 's'})
          </span>
        </div>
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-3.5 pb-3 pt-1 border-t border-slate-100 dark:border-[#1E2330] space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter candidates or search any series in this catalog…"
              className="w-full h-7 pl-8 pr-2.5 rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#0B0D12] text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          {ranked.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-2 text-center">
              No similar series found in this artist catalog.
            </p>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2330] rounded border border-slate-200/80 dark:border-[#242938]">
              {ranked.map((cand) => {
                const cover =
                  cand.series.coverUrl && isSafeHttpUrl(cand.series.coverUrl)
                    ? cand.series.coverUrl
                    : null;
                return (
                  <div
                    key={cand.series.id}
                    className="px-2.5 py-2 flex items-center gap-2.5 text-xs hover:bg-slate-50/70 dark:hover:bg-[#171B26]/70"
                  >
                    <div className="w-8 h-11 rounded overflow-hidden bg-slate-100 dark:bg-[#0D1017] shrink-0 flex items-center justify-center">
                      {cover ? (
                        <img
                          src={cover}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageOff className="w-3 h-3 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] font-bold text-[#2563EB] dark:text-[#60A5FA] tabular-nums shrink-0">
                          {Math.round(cand.score * 100)}%
                        </span>
                        <p className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                          {cand.series.baseTitle}
                        </p>
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate font-mono tabular-nums">
                        {cand.series.chapters.length} ch
                        {cand.series.totalPages ? ` · ${cand.series.totalPages}p` : ''}
                        {cand.reasons.length > 0 ? ` · ${cand.reasons.join(', ')}` : ''}
                      </p>
                      {cand.sharedTags.length > 0 && (
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          Shared: {cand.sharedTags.join(', ')}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onPullSeriesIntoCurrent(cand.series)}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <GitMerge className="w-3 h-3" />
                      <span>Pull in</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
