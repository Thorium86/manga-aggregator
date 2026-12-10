import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ImageOff,
  Loader2,
  RotateCcw,
  Square,
  Upload,
  X,
} from 'lucide-react';
import {
  isSafeHttpUrl,
  type CatalogBatchItemState,
  type CatalogBatchState,
} from '../types/api';

interface CatalogBatchUploadPanelProps {
  batch: CatalogBatchState;
  onCancelAll: () => void;
  onCancelItem: (itemId: string) => void;
  onRetryFailed: () => void;
  onDismiss: () => void;
  onInspectItem?: (itemId: string) => void;
}

const STAGE_SORT_PRIORITY: Record<CatalogBatchItemState['stage'], number> = {
  'uploading-chapters': 0,
  'creating-entry': 1,
  resolving: 2,
  failed: 3,
  partial: 4,
  queued: 5,
  cancelled: 6,
  completed: 7,
};

function formatItemStageLabel(item: CatalogBatchItemState): string {
  switch (item.stage) {
    case 'queued':
      return 'Queued';
    case 'resolving':
      return 'Hydrating metadata';
    case 'creating-entry':
      return 'Creating entry';
    case 'uploading-chapters': {
      const chText = `${item.chaptersUploaded}/${item.chaptersTotal} ch`;
      if (item.totalPages > 0) {
        return `Uploading (${chText} · ${item.pagesAcquired}/${item.totalPages}p)`;
      }
      return `Uploading (${chText})`;
    }
    case 'completed':
      return `Uploaded (${item.chaptersUploaded}/${item.chaptersTotal} ch)`;
    case 'partial':
      return `Partial (${item.chaptersUploaded}/${item.chaptersTotal} ch)`;
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}

function getStageBadgeClass(stage: CatalogBatchItemState['stage']): string {
  switch (stage) {
    case 'resolving':
    case 'creating-entry':
    case 'uploading-chapters':
      return 'bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-[#93C5FD] border-blue-200 dark:border-blue-900/60';
    case 'completed':
      return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60';
    case 'partial':
      return 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/60';
    case 'failed':
      return 'bg-red-50 dark:bg-red-950/50 text-[#DC2626] dark:text-[#FCA5A5] border-red-200 dark:border-red-900/60';
    case 'cancelled':
      return 'bg-slate-100 dark:bg-[#1A1F2D] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-[#2A3042]';
    case 'queued':
      return 'bg-slate-50 dark:bg-[#141824] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#242938]';
  }
}

export function CatalogBatchUploadPanel({
  batch,
  onCancelAll,
  onCancelItem,
  onRetryFailed,
  onDismiss,
  onInspectItem,
}: CatalogBatchUploadPanelProps) {
  const [expanded, setExpanded] = useState(true);

  const totalItems = batch.items.length;
  const finishedCount =
    batch.completedCount + batch.partialCount + batch.failedCount + batch.cancelledCount;
  const progressPct = totalItems > 0 ? Math.round((finishedCount / totalItems) * 100) : 0;
  const hasRetryable =
    batch.status !== 'running' &&
    (batch.failedCount > 0 || batch.partialCount > 0 || batch.cancelledCount > 0);

  const sortedItems = useMemo(() => {
    return [...batch.items].sort(
      (a, b) => STAGE_SORT_PRIORITY[a.stage] - STAGE_SORT_PRIORITY[b.stage]
    );
  }, [batch.items]);

  return (
    <section
      aria-label="Concurrent MangaDot batch upload queue"
      className="bg-white dark:bg-[#12151E] border border-[#2563EB]/35 dark:border-[#3B82F6]/35 rounded-lg overflow-hidden shadow-xs"
    >
      {/* Top Status Bar */}
      <div className="px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 bg-slate-50/80 dark:bg-[#151926] border-b border-slate-200 dark:border-[#242938]">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
            {batch.status === 'running' ? (
              <Loader2 className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] animate-spin shrink-0" />
            ) : batch.status === 'completed' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span>Concurrent MangaDot Upload</span>
          </div>

          <span className="px-2 py-0.5 text-[11px] font-medium rounded border bg-white dark:bg-[#12151E] border-slate-200 dark:border-[#262C3D] text-slate-700 dark:text-slate-300 tabular-nums">
            {batch.status === 'running'
              ? `${batch.activeCount}/${batch.concurrency} active slots`
              : `${batch.concurrency}x concurrency`}
          </span>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
            <span>
              <strong className="text-slate-900 dark:text-slate-100">{finishedCount}</strong>/
              {totalItems} done ({progressPct}%)
            </span>
            {batch.completedCount > 0 && (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                {batch.completedCount} uploaded
              </span>
            )}
            {batch.queuedCount > 0 && <span>{batch.queuedCount} queued</span>}
            {batch.partialCount > 0 && (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                {batch.partialCount} partial
              </span>
            )}
            {batch.failedCount > 0 && (
              <span className="text-[#DC2626] dark:text-[#FCA5A5] font-medium">
                {batch.failedCount} failed
              </span>
            )}
            {batch.cancelledCount > 0 && <span>{batch.cancelledCount} cancelled</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {batch.status === 'running' && (
            <button
              type="button"
              onClick={onCancelAll}
              className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-[#DC2626] dark:text-[#FCA5A5] hover:bg-red-100 dark:hover:bg-red-950/70 transition-colors cursor-pointer"
            >
              <Square className="w-3 h-3" />
              <span>Cancel All</span>
            </button>
          )}

          {hasRetryable && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>
                Retry Failed ({batch.failedCount + batch.partialCount + batch.cancelledCount})
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse batch upload queue' : 'Expand batch upload queue'}
            className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#262C3D] rounded hover:bg-slate-100 dark:hover:bg-[#1D2230] transition-colors cursor-pointer"
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{expanded ? 'Hide' : 'Queue'}</span>
          </button>

          {batch.status !== 'running' && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss completed batch queue"
              className="h-7 w-7 inline-flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#12151E] hover:bg-slate-100 dark:hover:bg-[#1D2230] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="h-1 bg-slate-100 dark:bg-[#0D1017] overflow-hidden">
        <div
          className={`h-full transition-all duration-300 ${
            batch.status === 'failed'
              ? 'bg-[#DC2626]'
              : batch.status === 'partial'
                ? 'bg-amber-500'
                : batch.status === 'completed'
                  ? 'bg-emerald-500'
                  : 'bg-[#2563EB]'
          }`}
          style={{ width: `${Math.max(batch.status === 'running' ? 4 : 0, progressPct)}%` }}
        />
      </div>

      {/* Per-Work Live Rows */}
      {expanded && (
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2330]">
          {sortedItems.map((item) => {
            const isActive =
              item.stage === 'resolving' ||
              item.stage === 'creating-entry' ||
              item.stage === 'uploading-chapters';
            const canCancel = isActive || item.stage === 'queued';
            const safeMangaUrl =
              item.mangaUrl && isSafeHttpUrl(item.mangaUrl) ? item.mangaUrl : undefined;

            return (
              <div
                key={item.itemId}
                className="px-3.5 py-2 flex items-center gap-3 text-xs hover:bg-slate-50/70 dark:hover:bg-[#161A26]/70 transition-colors"
              >
                <div className="w-7 h-9 rounded overflow-hidden bg-slate-100 dark:bg-[#0D1017] shrink-0">
                  {item.coverUrl && isSafeHttpUrl(item.coverUrl) ? (
                    <img
                      src={item.coverUrl}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-400">
                      <ImageOff className="w-3 h-3" />
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    {onInspectItem ? (
                      <button
                        type="button"
                        onClick={() => onInspectItem(item.itemId)}
                        className="font-medium text-slate-900 dark:text-[#F1F5F9] hover:text-[#2563EB] dark:hover:text-[#60A5FA] truncate text-left cursor-pointer"
                      >
                        {item.title}
                      </button>
                    ) : (
                      <span className="font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                        {item.title}
                      </span>
                    )}

                    {item.mangaId !== undefined && (
                      <a
                        href={safeMangaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline shrink-0 tabular-nums"
                      >
                        <span>#{item.mangaId}</span>
                        {safeMangaUrl && <ExternalLink className="w-2.5 h-2.5" />}
                      </a>
                    )}
                  </div>

                  {item.error ? (
                    <p className="text-[11px] text-[#DC2626] dark:text-[#FCA5A5] truncate mt-0.5">
                      {item.error}
                    </p>
                  ) : item.currentChapterLabel && isActive ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {item.currentChapterLabel}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border tabular-nums whitespace-nowrap ${getStageBadgeClass(
                      item.stage
                    )}`}
                  >
                    {isActive && <Loader2 className="w-3 h-3 animate-spin" />}
                    {item.stage === 'completed' && <Upload className="w-3 h-3" />}
                    <span>{formatItemStageLabel(item)}</span>
                  </span>

                  {canCancel && (
                    <button
                      type="button"
                      onClick={() => onCancelItem(item.itemId)}
                      title="Cancel this work"
                      aria-label={`Cancel upload for ${item.title}`}
                      className="h-6 w-6 inline-flex items-center justify-center rounded border border-slate-200 dark:border-[#262C3D] text-slate-400 hover:text-[#DC2626] dark:hover:text-[#FCA5A5] hover:border-red-300 dark:hover:border-red-900/60 transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
