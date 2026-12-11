import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderDown,
  HardDrive,
  Loader2,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { LocalDownloadJobState, LocalStorageStatusResponse } from '../types/api';

interface CatalogLocalDownloadBarProps {
  job: LocalDownloadJobState | null;
  storageStatus: LocalStorageStatusResponse | null;
  storeLocallyForUpload: boolean;
  onCancel: () => void;
  onRetryFailed: () => void;
  onClearStorage: () => void;
  onDismiss: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec < 1024 * 1024) return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatClock(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

export const CatalogLocalDownloadBar: React.FC<CatalogLocalDownloadBarProps> = ({
  job,
  storageStatus,
  storeLocallyForUpload,
  onCancel,
  onRetryFailed,
  onClearStorage,
  onDismiss,
}) => {
  const [showLogs, setShowLogs] = useState(true);
  const [showWorks, setShowWorks] = useState(false);

  if (!job && (!storageStatus || storageStatus.chapterCount === 0)) {
    return null;
  }

  // Compact stored-chapters indicator strip when no active/recent download job is displayed
  if (!job && storageStatus && storageStatus.chapterCount > 0) {
    return (
      <section
        aria-label="Local chapter storage summary"
        className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <HardDrive className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span className="font-medium text-slate-800 dark:text-slate-100">
            Local Chapter Storage:
          </span>
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {storageStatus.chapterCount} chapter{storageStatus.chapterCount === 1 ? '' : 's'} (
            {formatBytes(storageStatus.totalBytes)})
          </span>
          {storeLocallyForUpload && (
            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              · Uploads will reuse stored local CBZs
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClearStorage}
          className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:text-[#DC2626] dark:hover:text-[#F87171] hover:border-red-300 dark:hover:border-red-900/60 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Clear Local Cache</span>
        </button>
      </section>
    );
  }

  if (!job) return null;

  const isRunning = job.status === 'running';
  const finishedChapters = job.completedChapters + job.failedChapters + job.cancelledChapters;
  const pct =
    job.totalChapters > 0 ? Math.min(100, Math.round((finishedChapters / job.totalChapters) * 100)) : 0;

  return (
    <section
      aria-label="Verbose local chapter download progress"
      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden"
    >
      {/* Top Progress Header */}
      <div className="px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {isRunning ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
            ) : job.status === 'completed' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#D97706] dark:text-[#FBBF24] shrink-0" />
            )}
            <span className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
              {isRunning
                ? 'Downloading Chapters to Local Storage'
                : job.status === 'completed'
                  ? 'Local Chapter Download Complete'
                  : job.status === 'partial'
                    ? 'Local Chapter Download Partial'
                    : job.status === 'cancelled'
                      ? 'Local Chapter Download Cancelled'
                      : 'Local Chapter Download Failed'}
            </span>
            <span className="font-mono text-xs font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
              {pct}%
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              · {job.completedChapters}/{job.totalChapters} ch stored
              {job.cachedChapters > 0 ? ` (${job.cachedChapters} cached)` : ''}
              {job.failedChapters > 0 ? ` · ${job.failedChapters} failed` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {isRunning ? (
              <button
                type="button"
                onClick={onCancel}
                className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-red-300 dark:border-red-800/70 bg-red-50 dark:bg-red-950/30 text-[#DC2626] dark:text-[#FCA5A5] hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>Stop</span>
              </button>
            ) : (
              <>
                {job.failedChapters > 0 && (
                  <button
                    type="button"
                    onClick={onRetryFailed}
                    className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/50 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry Failed</span>
                  </button>
                )}
                {storageStatus && storageStatus.chapterCount > 0 && (
                  <button
                    type="button"
                    onClick={onClearStorage}
                    className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:text-[#DC2626] dark:hover:text-[#F87171] transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Clear Cache</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label="Dismiss local download bar"
                  className="h-7 w-7 inline-flex items-center justify-center rounded border border-slate-200 dark:border-[#262C3D] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Main Progress Track */}
        <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-[#1B202E] overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              job.status === 'failed'
                ? 'bg-[#DC2626]'
                : job.status === 'partial' || job.status === 'cancelled'
                  ? 'bg-[#D97706]'
                  : job.status === 'completed'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-[#2563EB] dark:bg-[#3B82F6]'
            }`}
            style={{ width: `${Math.max(isRunning ? 3 : 0, pct)}%` }}
          />
        </div>

        {/* Verbose Metrics Strip */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Works: {job.completedWorks}/{job.totalWorks}
            </span>
            <span>
              Pages: {job.totalPagesDownloaded}
              {job.totalPagesExpected > 0 ? `/${job.totalPagesExpected}` : ''}
            </span>
            <span>Downloaded: {formatBytes(job.totalBytesDownloaded)}</span>
            {isRunning && <span>Speed: {formatSpeed(job.bytesPerSecond)}</span>}
            <span>Workers: {job.concurrency}x</span>
            {storageStatus && (
              <span>
                Total on disk: {storageStatus.chapterCount} ch ({formatBytes(storageStatus.totalBytes)})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 font-sans">
            <button
              type="button"
              onClick={() => setShowWorks((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              <FolderDown className="w-3 h-3" />
              <span>Works ({job.works.length})</span>
              {showWorks ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => setShowLogs((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              <Terminal className="w-3 h-3" />
              <span>Verbose Log ({job.logs.length})</span>
              {showLogs ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          </div>
        </div>

        {/* Active Workers Live Status Rows */}
        {job.activeWorkers.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
            {job.activeWorkers.map((worker) => {
              const wPct =
                worker.pagesTotal > 0
                  ? Math.min(100, Math.round((worker.pagesDone / worker.pagesTotal) * 100))
                  : 0;
              return (
                <div
                  key={worker.workerId}
                  className="rounded border border-slate-200 dark:border-[#242938] bg-slate-50/70 dark:bg-[#0D1017] px-2.5 py-1.5 space-y-1 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {worker.workTitle} · {worker.chapterLabel}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-wide text-[#2563EB] dark:text-[#60A5FA] shrink-0">
                      {worker.stage}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    <span className="truncate">{worker.sourceLabel}</span>
                    <span className="shrink-0">
                      {worker.pagesTotal > 0
                        ? `p. ${worker.pagesDone}/${worker.pagesTotal} (${wPct}%)`
                        : worker.pagesDone > 0
                          ? `${worker.pagesDone}p`
                          : 'starting...'}
                    </span>
                  </div>
                  <div className="h-1 w-full rounded-full bg-slate-200 dark:bg-[#1E2330] overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-200"
                      style={{ width: `${Math.max(6, wPct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Expandable Per-Work Summary */}
      {showWorks && (
        <div className="border-t border-slate-200 dark:border-[#242938] bg-slate-50/50 dark:bg-[#0D1017] px-4 py-2.5 max-h-44 overflow-y-auto divide-y divide-slate-200/60 dark:divide-[#1E2330]">
          {job.works.map((w) => (
            <div
              key={w.itemId}
              className="py-1.5 flex items-center justify-between gap-3 text-[11px]"
            >
              <div className="min-w-0 flex items-center gap-2">
                <span
                  className={`font-mono text-[10px] uppercase font-semibold shrink-0 ${
                    w.status === 'completed'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : w.status === 'failed'
                        ? 'text-[#DC2626] dark:text-[#F87171]'
                        : w.status === 'downloading'
                          ? 'text-[#2563EB] dark:text-[#60A5FA]'
                          : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  [{w.status}]
                </span>
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                  {w.workTitle}
                </span>
                {w.error && (
                  <span className="text-[#DC2626] dark:text-[#FCA5A5] truncate">— {w.error}</span>
                )}
              </div>
              <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                {w.chaptersDone}/{w.chaptersTotal} ch
                {w.chaptersCached > 0 ? ` (${w.chaptersCached} cached)` : ''}
                {w.sizeBytes > 0 ? ` · ${formatBytes(w.sizeBytes)}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Verbose Log Console */}
      {showLogs && job.logs.length > 0 && (
        <div className="border-t border-slate-200 dark:border-[#242938] bg-[#0B0D12] text-slate-200 px-3.5 py-2.5 max-h-48 overflow-y-auto font-mono text-[11px] space-y-1">
          <div className="text-[10px] text-slate-500 pb-1 border-b border-slate-800 flex items-center justify-between gap-2">
            <span>Storage path: {job.storageDir}</span>
            <span>Latest {job.logs.length} events</span>
          </div>
          {job.logs.map((entry, idx) => (
            <div key={idx} className="flex items-start gap-2 leading-snug">
              <span className="text-slate-500 shrink-0 tabular-nums">
                [{formatClock(entry.at)}]
              </span>
              <span
                className={`shrink-0 uppercase text-[10px] font-semibold w-10 ${
                  entry.level === 'success'
                    ? 'text-emerald-400'
                    : entry.level === 'error'
                      ? 'text-rose-400'
                      : entry.level === 'warn'
                        ? 'text-amber-400'
                        : 'text-sky-400'
                }`}
              >
                {entry.level === 'success'
                  ? 'OK'
                  : entry.level === 'error'
                    ? 'ERR'
                    : entry.level === 'warn'
                      ? 'WARN'
                      : 'INFO'}
              </span>
              <span className="text-slate-200 break-words">{entry.message}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
