import React from 'react';
import {
  GitFork,
  History,
  ImageOff,
  RotateCcw,
  Split,
  X,
} from 'lucide-react';
import { isSafeHttpUrl, type ArtistSeriesGroup } from '../types/api';
import type { UnmergeMode } from '../modules/pipeline/CurationWorkflowEngine';

interface SeriesUnmergeDialogProps {
  series: ArtistSeriesGroup | null;
  hasMatchingSnapshot: boolean;
  snapshotLabel?: string;
  onUnmerge: (series: ArtistSeriesGroup, mode: UnmergeMode) => void;
  onClose: () => void;
}

export const SeriesUnmergeDialog: React.FC<SeriesUnmergeDialogProps> = ({
  series,
  hasMatchingSnapshot,
  snapshotLabel,
  onUnmerge,
  onClose,
}) => {
  if (!series) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Unmerge ${series.baseTitle}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E] shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-[#242938]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <GitFork className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
                Unmerge “{series.baseTitle}”
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Choose how to reverse this manually merged group ({series.chapters.length} member
              works).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close unmerge dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#1A1F2E] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Member list with covers */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Members in this series ({series.chapters.length})
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
              {series.chapters.map((ch) => {
                const cover = ch.entry.coverUrl && isSafeHttpUrl(ch.entry.coverUrl)
                  ? ch.entry.coverUrl
                  : null;
                return (
                  <div
                    key={ch.entryId}
                    className="flex items-center gap-2.5 p-2 rounded-lg border border-slate-200 dark:border-[#242938] bg-slate-50/70 dark:bg-[#0D1017]"
                  >
                    <div className="w-9 h-12 rounded overflow-hidden bg-slate-200 dark:bg-[#181C27] shrink-0 flex items-center justify-center">
                      {cover ? (
                        <img
                          src={cover}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageOff className="w-3.5 h-3.5 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                        {ch.entry.displayTitle}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                        {ch.chapterLabel}
                        {ch.entry.pageCount ? ` · ${ch.entry.pageCount}p` : ''}
                        {ch.entry.languages.length > 0 ? ` · ${ch.entry.languages.join('/')}` : ''}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Three Unmerge Choices */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Unmerge Action
            </p>

            <button
              type="button"
              disabled={!hasMatchingSnapshot}
              onClick={() => onUnmerge(series, 'restore-snapshot')}
              className="w-full text-left p-3 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/60 dark:bg-blue-950/25 hover:bg-blue-100/70 dark:hover:bg-blue-950/40 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer flex items-start gap-3"
            >
              <History className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                  1. Restore previous grouping (from snapshot)
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  {hasMatchingSnapshot
                    ? `Exact rollback to before “${snapshotLabel || 'last merge'}”, restoring prior manual groups and migrated chapter splits.`
                    : 'No prior merge snapshot found in this artist’s history.'}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUnmerge(series, 'return-auto')}
              className="w-full text-left p-3 rounded-lg border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#151924] hover:border-slate-300 dark:hover:border-[#343C52] hover:bg-slate-50 dark:hover:bg-[#1A1F2E] transition-colors cursor-pointer flex items-start gap-3"
            >
              <RotateCcw className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                  2. Return to automatic grouping
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  Drops the forced manual merge group and lets the catalog compiler group these
                  works automatically.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUnmerge(series, 'separate-all')}
              className="w-full text-left p-3 rounded-lg border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#151924] hover:border-amber-300 dark:hover:border-amber-800/70 hover:bg-amber-50/40 dark:hover:bg-amber-950/20 transition-colors cursor-pointer flex items-start gap-3"
            >
              <Split className="w-4 h-4 text-[#D97706] dark:text-[#FBBF24] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                  3. Separate into individual works
                </p>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  Splits all {series.chapters.length} members out as standalone single-chapter
                  works (adds each to forced splits).
                </p>
              </div>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 dark:border-[#242938] bg-slate-50/80 dark:bg-[#0E1119] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3.5 rounded-md text-xs font-medium border border-slate-300 dark:border-[#2A3042] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] cursor-pointer"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
