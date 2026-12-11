import React from 'react';
import { GitFork, History, ImageOff, RotateCcw, Split } from 'lucide-react';
import { isSafeHttpUrl, type ArtistSeriesGroup } from '../types/api';
import type { UnmergeMode } from '../modules/pipeline/CurationWorkflowEngine';
import { Button, Modal } from '../ui';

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
  return (
    <Modal
      open={Boolean(series)}
      onClose={onClose}
      size="lg"
      title={
        series ? (
          <span className="inline-flex items-center gap-2">
            <GitFork className="w-4 h-4 text-accent shrink-0" />
            <span className="truncate">Unmerge “{series.baseTitle}”</span>
          </span>
        ) : (
          'Unmerge Series'
        )
      }
      subtitle={
        series
          ? `Choose how to reverse this manually merged group (${series.chapters.length} member works).`
          : undefined
      }
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
      }
    >
      {series && (
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-[12px] font-medium text-fg-muted">
              Members in this series ({series.chapters.length})
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
              {series.chapters.map((ch) => {
                const cover =
                  ch.entry.coverUrl && isSafeHttpUrl(ch.entry.coverUrl)
                    ? ch.entry.coverUrl
                    : null;
                return (
                  <div
                    key={ch.entryId}
                    className="flex items-center gap-2.5 p-2 rounded-md border border-line bg-inset"
                  >
                    <div className="w-9 h-12 rounded overflow-hidden bg-raised border border-line shrink-0 flex items-center justify-center">
                      {cover ? (
                        <img
                          src={cover}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageOff className="w-3.5 h-3.5 text-fg-faint" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] font-medium text-fg truncate">
                        {ch.entry.displayTitle}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-fg-muted truncate">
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

          <div className="space-y-2">
            <p className="text-[12px] font-medium text-fg-muted">Unmerge action</p>

            <button
              type="button"
              disabled={!hasMatchingSnapshot}
              onClick={() => onUnmerge(series, 'restore-snapshot')}
              className="w-full text-left p-3 rounded-md border border-accent/35 bg-accent-soft hover:bg-selected disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer flex items-start gap-3"
            >
              <History className="w-4 h-4 text-accent shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-fg">
                  1. Restore previous grouping (from snapshot)
                </p>
                <p className="text-[12px] text-fg-muted mt-0.5">
                  {hasMatchingSnapshot
                    ? `Exact rollback to before “${snapshotLabel || 'last merge'}”, restoring prior manual groups and migrated chapter splits.`
                    : 'No prior merge snapshot found in this artist’s history.'}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUnmerge(series, 'return-auto')}
              className="w-full text-left p-3 rounded-md border border-line bg-raised hover:bg-hover transition-colors cursor-pointer flex items-start gap-3"
            >
              <RotateCcw className="w-4 h-4 text-fg-muted shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-fg">
                  2. Return to automatic grouping
                </p>
                <p className="text-[12px] text-fg-muted mt-0.5">
                  Drops the forced manual merge group and lets the catalog compiler group these
                  works automatically.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUnmerge(series, 'separate-all')}
              className="w-full text-left p-3 rounded-md border border-line bg-raised hover:border-warn/50 hover:bg-warn-bg transition-colors cursor-pointer flex items-start gap-3"
            >
              <Split className="w-4 h-4 text-warn shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-fg">
                  3. Separate into individual works
                </p>
                <p className="text-[12px] text-fg-muted mt-0.5">
                  Splits all {series.chapters.length} members out as standalone single-chapter works
                  (adds each to forced splits).
                </p>
              </div>
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
};
