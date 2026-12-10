import React from 'react';
import {
  AlertTriangle,
  BookOpen,
  ExternalLink,
  Layers,
  Scissors,
  Sparkles,
} from 'lucide-react';
import {
  isSafeHttpUrl,
  type FieldConflict,
  type SeriesBundleItem,
  type SeriesPlaceholderChapter,
} from '../types/api';

interface SeriesBundleStripProps {
  bundles?: SeriesBundleItem[];
  placeholders?: SeriesPlaceholderChapter[];
  conflicts?: FieldConflict[];
  onInspectSplit?: (bundle: SeriesBundleItem) => void;
}

export const SeriesBundleStrip: React.FC<SeriesBundleStripProps> = ({
  bundles = [],
  placeholders = [],
  conflicts = [],
  onInspectSplit,
}) => {
  if (bundles.length === 0 && placeholders.length === 0 && conflicts.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3.5">
      {/* Bundles Strip */}
      {bundles.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
              <Layers className="w-3.5 h-3.5 text-amber-500" />
              <span>Series Compilations &amp; Range Bundles ({bundles.length})</span>
            </div>
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Max 1 official Ch. 00 queued per language
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2">
            {bundles.map((bundle) => {
              const acquirableEdition = bundle.entry.editions.find(
                (ed) => ed.source === 'e-hentai' || ed.source === 'nhentai'
              );
              const primaryUrl = acquirableEdition?.url || bundle.entry.editions[0]?.url;

              let statusBadgeClass =
                'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700';
              let statusLabel = 'Bundle';

              if (bundle.selectedForCh00) {
                statusBadgeClass =
                  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                statusLabel = `Ch. 00 Queued (${bundle.selectedCh00Languages.join(', ')})`;
              } else if (bundle.bundleKind === 'official-compilation') {
                statusBadgeClass =
                  'bg-zinc-200/70 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700';
                statusLabel = 'Alternate Bundle (Not Queued)';
              } else if (bundle.bundleKind === 'ongoing-range') {
                statusBadgeClass =
                  'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
                statusLabel = 'Ongoing Range · Source Only (Not Ch. 00)';
              } else {
                statusBadgeClass =
                  'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30';
                statusLabel = 'Partial Range · Source Only (Not Ch. 00)';
              }

              return (
                <div
                  key={bundle.entryId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-950/70 px-3 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border ${statusBadgeClass}`}
                      >
                        {bundle.selectedForCh00 && <Sparkles className="w-2.5 h-2.5" />}
                        {statusLabel}
                      </span>
                      <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {bundle.entry.displayTitle}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span>{bundle.spanSummary}</span>
                      {bundle.languages.length > 0 && (
                        <span>· {bundle.languages.join(', ')}</span>
                      )}
                      {bundle.entry.pageCount ? (
                        <span>· {bundle.entry.pageCount}p</span>
                      ) : null}
                      {bundle.entry.releaseDate && <span>· {bundle.entry.releaseDate}</span>}
                      <span>· {bundle.entry.sources.join(', ')}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {onInspectSplit && (acquirableEdition || bundle.entry.pageCount) && (
                      <button
                        type="button"
                        onClick={() => onInspectSplit(bundle)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors cursor-pointer"
                        title="Inspect page boundaries and split this bundle into individual chapters"
                      >
                        <Scissors className="w-3 h-3" />
                        <span>Inspect &amp; Split</span>
                      </button>
                    )}
                    {isSafeHttpUrl(primaryUrl) && (
                      <a
                        href={primaryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 transition-colors"
                        title="Open source gallery"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Missing Chapter Placeholders */}
      {placeholders.length > 0 && (
        <div className="space-y-1.5 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            <BookOpen className="w-3.5 h-3.5 text-zinc-400" />
            <span>Unpublished / Bundle-Only Chapters ({placeholders.length})</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {placeholders.map((ph) => (
              <span
                key={ph.chapterNumber}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-dashed border-zinc-300 dark:border-zinc-700 bg-white/60 dark:bg-zinc-950/50 text-[11px] text-zinc-600 dark:text-zinc-400"
                title={
                  ph.coveredByBundleIds.length > 0
                    ? `No standalone edition indexed; included inside ${ph.coveredByBundleIds.length} bundle(s)`
                    : 'No standalone edition indexed in current discovery set'
                }
              >
                <span className="font-mono font-semibold">{ph.chapterLabel}</span>
                {ph.coveredByBundleIds.length > 0 && (
                  <span className="text-[10px] text-amber-600 dark:text-amber-400">
                    in bundle
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Field Policy Conflicts */}
      {conflicts.length > 0 && (
        <div className="space-y-1.5 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Source Disagreements · Needs Review ({conflicts.length})</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {conflicts.map((c, idx) => (
              <div
                key={`${c.field}-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-amber-300/70 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200"
              >
                <span className="font-semibold capitalize">{c.field}:</span>
                <span>{c.reason}</span>
                {c.values.length > 0 && (
                  <span className="font-mono text-[10px] opacity-80">
                    ({c.values.map((v) => `${v.source}=${v.value}`).join(' vs ')})
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
