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
      className="bg-panel border border-line rounded-lg overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-hover transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="text-xs font-semibold text-fg">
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
        <div className="px-3.5 pb-3 pt-1 border-t border-line space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter candidates or search any series in this catalog…"
              className="w-full h-7 pl-8 pr-2.5 rounded border border-line bg-inset text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-accent"
            />
          </div>

          {ranked.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-2 text-center">
              No similar series found in this artist catalog.
            </p>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-line rounded border border-line">
              {ranked.map((cand) => {
                const cover =
                  cand.series.coverUrl && isSafeHttpUrl(cand.series.coverUrl)
                    ? cand.series.coverUrl
                    : null;
                return (
                  <div
                    key={cand.series.id}
                    className="px-2.5 py-2 flex items-center gap-2.5 text-xs hover:bg-hover/70"
                  >
                    <div className="w-8 h-11 rounded overflow-hidden bg-inset shrink-0 flex items-center justify-center">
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
                        <span className="font-mono text-[10px] font-bold text-accent tabular-nums shrink-0">
                          {Math.round(cand.score * 100)}%
                        </span>
                        <p className="font-medium text-fg truncate">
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
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-accent hover:bg-accent-hover text-white text-[11px] font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap"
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
