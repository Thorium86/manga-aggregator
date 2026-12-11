import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Download, Loader2, Play, Square, X } from 'lucide-react';
import type {
  BatchParseItem,
  BatchResolveItem,
  BatchResolveJobItem,
  BatchResolveJobState,
  BatchResponse,
} from '../types/api';

const SAMPLE_BATCH = [
  '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
  '(C98) [Alice no Takarabako (Alice)] Fubinna Elf [English] [RJ298412].cbz',
  '（C102）【サークル名（作家名）】テストタイトル (オリジナル) 【DL版】.zip',
  '/downloads/manga/[ArtistOnly] Midnight Shrine [Decensored].cbz',
  '[Publisher Studio (Kuro)] Starlight Archive [BJ014829] [Digital] [Full Color].epub',
  '(例大祭20) [Gensou Tei (Haru)] Scarlet Tea Party (Touhou Project) [中国翻訳].rar',
].join('\n');

export function BatchView() {
  const [text, setText] = useState(SAMPLE_BATCH);
  const [mode, setMode] = useState<'parse' | 'resolve'>('parse');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<BatchResponse | null>(null);
  const [activeJob, setActiveJob] = useState<BatchResolveJobState | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  activeJobIdRef.current = activeJob?.status === 'running' ? activeJob.jobId : null;

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const maxAllowed = mode === 'resolve' ? 10 : 25;

  // Poll running live batch resolve job until it reaches a terminal status
  useEffect(() => {
    if (!activeJob || activeJob.status !== 'running') return;
    let disposed = false;

    const poll = async () => {
      try {
        const res = await fetch(
          `/api/batch/jobs/${encodeURIComponent(activeJob.jobId)}`
        );
        if (!res.ok || disposed) return;
        const data = (await res.json()) as { ok?: boolean; job?: BatchResolveJobState };
        if (data.job && !disposed) {
          setActiveJob(data.job);
          if (data.job.status !== 'running') {
            setRunning(false);
            setCancelling(false);
          }
        }
      } catch {
        // Ignore transient poll errors; next tick will retry
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 600);

    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeJob?.jobId, activeJob?.status]);

  // Cancel any in-flight live batch job if the user leaves the view
  useEffect(() => {
    return () => {
      const runningId = activeJobIdRef.current;
      if (runningId) {
        void fetch(`/api/batch/jobs/${encodeURIComponent(runningId)}/cancel`, {
          method: 'POST',
        }).catch(() => undefined);
      }
    };
  }, []);

  const runBatch = async () => {
    if (lines.length === 0) return;
    setRunning(true);
    setCancelling(false);
    setError(null);
    setSelectedIndex(null);

    try {
      const res = await fetch('/api/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs: lines, mode }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed with status ${res.status}`);
      }

      if (mode === 'resolve' && data.job) {
        setResponse(null);
        setActiveJob(data.job as BatchResolveJobState);
        if ((data.job as BatchResolveJobState).status !== 'running') {
          setRunning(false);
        }
        return;
      }

      setActiveJob(null);
      setResponse(data as BatchResponse);
      setRunning(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch processing failed.');
      setRunning(false);
    }
  };

  const handleCancelJob = async () => {
    if (!activeJob || activeJob.status !== 'running') return;
    setCancelling(true);
    try {
      const res = await fetch(
        `/api/batch/jobs/${encodeURIComponent(activeJob.jobId)}/cancel`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { ok?: boolean; job?: BatchResolveJobState };
      if (res.ok && data.job) {
        setActiveJob(data.job);
      }
    } catch {
      // Poll loop will reconcile
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const handleDownloadJson = () => {
    const payload = activeJob
      ? {
          mode: 'resolve' as const,
          jobId: activeJob.jobId,
          status: activeJob.status,
          durationMs: activeJob.durationMs,
          items: activeJob.items,
        }
      : response;
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manga-metadata-batch-${payload.mode}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isResolveItem = (
    item: BatchParseItem | BatchResolveItem
  ): item is BatchResolveItem => 'metadata' in item || 'error' in item;

  const displayedCount = activeJob ? activeJob.items.length : response?.items.length ?? 0;
  const processedCount = activeJob
    ? activeJob.completedItems + activeJob.failedItems + activeJob.cancelledItems
    : displayedCount;
  const progressPct =
    activeJob && activeJob.totalItems > 0
      ? Math.min(100, Math.round((processedCount / activeJob.totalItems) * 100))
      : 0;

  const selectedItem: BatchParseItem | BatchResolveItem | BatchResolveJobItem | null = activeJob
    ? selectedIndex !== null
      ? activeJob.items[selectedIndex] ?? null
      : null
    : response && selectedIndex !== null
      ? response.items[selectedIndex] ?? null
      : null;

  return (
    <div className="space-y-4">
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
          <div>
            <h1 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
              Batch Normalizer
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Process one filename per line offline through{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">TitleParser</code> or
              sequentially through a cancellable background{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">MasterClient</code> job
              with rate limiting.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Batch execution mode"
            className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md self-start sm:self-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'parse'}
              onClick={() => setMode('parse')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'parse'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Parse Offline
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'resolve'}
              onClick={() => setMode('resolve')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'resolve'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Resolve Live
            </button>
          </div>
        </div>

        <textarea
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Batch filenames, one per line"
          placeholder="Paste one filename or path per line..."
          className="w-full p-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6] transition-colors"
        />

        <div className="mt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span
              className={
                lines.length > maxAllowed
                  ? 'text-[#DC2626] dark:text-[#F87171] font-medium'
                  : undefined
              }
            >
              {lines.length} {lines.length === 1 ? 'line' : 'lines'} queued
            </span>
            <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
              ·
            </span>
            <span>
              Limit: {maxAllowed} items in {mode === 'parse' ? 'offline parse' : 'live resolve'} mode
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setText(SAMPLE_BATCH)}
              className="h-8 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Load Sample Batch
            </button>
            {activeJob?.status === 'running' ? (
              <button
                type="button"
                onClick={handleCancelJob}
                disabled={cancelling}
                className="h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{cancelling ? 'Cancelling...' : 'Cancel Job'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={runBatch}
                disabled={running || lines.length === 0 || lines.length > maxAllowed}
                className="h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                {running ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Starting...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>{mode === 'parse' ? 'Run Batch Parse' : 'Run Live Batch'}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {(activeJob || response) && (
        <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242938]">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Batch Results
                </h2>
                {activeJob && (
                  <span
                    className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${
                      activeJob.status === 'running'
                        ? 'bg-blue-50 dark:bg-blue-950/40 text-[#2563EB] dark:text-[#60A5FA]'
                        : activeJob.status === 'completed'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                          : activeJob.status === 'partial' || activeJob.status === 'cancelled'
                            ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                            : 'bg-red-50 dark:bg-red-950/40 text-[#DC2626] dark:text-[#F87171]'
                    }`}
                  >
                    {activeJob.status}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                <span>
                  {activeJob
                    ? `${processedCount}/${activeJob.totalItems} processed (${activeJob.completedItems} ok${activeJob.failedItems > 0 ? `, ${activeJob.failedItems} failed` : ''}${activeJob.cancelledItems > 0 ? `, ${activeJob.cancelledItems} cancelled` : ''})`
                    : `${response?.items.length ?? 0} processed`}
                </span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>Mode: {activeJob ? 'resolve' : response?.mode}</span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>{activeJob ? activeJob.durationMs : response?.durationMs ?? 0} ms total</span>
              </div>
              {activeJob && activeJob.status === 'running' && (
                <div className="mt-2 h-1.5 w-full max-w-md rounded-full bg-slate-100 dark:bg-[#1B202E] overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-300"
                    style={{ width: `${Math.max(5, progressPct)}%` }}
                  />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON</span>
            </button>
          </div>

          <div className="overflow-x-auto mt-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#242938] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 w-8 text-right">#</th>
                  <th className="py-2 pr-3">Clean / Display Title</th>
                  <th className="py-2 pr-3">Work Code</th>
                  <th className="py-2 pr-3">Circle / Artist</th>
                  <th className="py-2 pr-3">Event / Parody</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
                {activeJob
                  ? activeJob.items.map((item, idx) => {
                      const parsed = item.metadata?.parseContext;
                      const title = item.metadata?.title.display || item.input;
                      const creator = item.metadata
                        ? [item.metadata.creators.circle, ...item.metadata.creators.artists]
                            .filter(Boolean)
                            .join(' · ')
                        : '';
                      const context = parsed
                        ? [parsed.event, parsed.parodyHint].filter(Boolean).join(' · ')
                        : '';
                      const statusLabel =
                        item.status === 'completed' && item.metadata
                          ? item.metadata.status
                          : item.status;
                      const isSelected = selectedIndex === idx;

                      return (
                        <tr
                          key={`${item.input}-${idx}`}
                          onClick={() => setSelectedIndex(isSelected ? null : idx)}
                          className={`transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50/70 dark:bg-[#192338]'
                              : 'hover:bg-slate-50 dark:hover:bg-[#181C27]'
                          }`}
                        >
                          <td className="py-2 pr-3 text-right font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100 max-w-xs truncate">
                            <div>{title}</div>
                            {item.error && (
                              <div className="text-[11px] font-normal text-[#DC2626] dark:text-[#F87171] truncate">
                                {item.error}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3 font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                            {parsed?.workCode || '—'}
                          </td>
                          <td className="py-2 pr-3 text-slate-700 dark:text-slate-300 max-w-[200px] truncate">
                            {creator || '—'}
                          </td>
                          <td className="py-2 pr-3 text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                            {context || '—'}
                          </td>
                          <td className="py-2 text-right font-medium">
                            <span
                              className={
                                statusLabel === 'matched' || statusLabel === 'completed'
                                  ? 'text-[#16A34A] dark:text-[#22C55E]'
                                  : statusLabel === 'resolving'
                                    ? 'text-[#2563EB] dark:text-[#60A5FA]'
                                    : statusLabel === 'partial' ||
                                        statusLabel === 'queued' ||
                                        statusLabel === 'cancelled'
                                      ? 'text-[#D97706] dark:text-[#F59E0B]'
                                      : 'text-[#DC2626] dark:text-[#F87171]'
                              }
                            >
                              {statusLabel}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  : response?.items.map((item, idx) => {
                      const parsed = isResolveItem(item)
                        ? item.metadata?.parseContext
                        : item.parsed;
                      const title = isResolveItem(item)
                        ? item.metadata?.title.display || item.input
                        : item.parsed.cleanTitle;
                      const creator = isResolveItem(item)
                        ? item.metadata
                          ? [item.metadata.creators.circle, ...item.metadata.creators.artists]
                              .filter(Boolean)
                              .join(' · ')
                          : ''
                        : [parsed?.circle, parsed?.artist].filter(Boolean).join(' · ');
                      const context = [parsed?.event, parsed?.parodyHint]
                        .filter(Boolean)
                        .join(' · ');
                      const status = isResolveItem(item)
                        ? item.metadata?.status || 'failed'
                        : 'parsed';
                      const isSelected = selectedIndex === idx;

                      return (
                        <tr
                          key={`${item.input}-${idx}`}
                          onClick={() => setSelectedIndex(isSelected ? null : idx)}
                          className={`transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50/70 dark:bg-[#192338]'
                              : 'hover:bg-slate-50 dark:hover:bg-[#181C27]'
                          }`}
                        >
                          <td className="py-2 pr-3 text-right font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100 max-w-xs truncate">
                            {title}
                          </td>
                          <td className="py-2 pr-3 font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                            {parsed?.workCode || '—'}
                          </td>
                          <td className="py-2 pr-3 text-slate-700 dark:text-slate-300 max-w-[200px] truncate">
                            {creator || '—'}
                          </td>
                          <td className="py-2 pr-3 text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                            {context || '—'}
                          </td>
                          <td className="py-2 text-right font-medium">
                            <span
                              className={
                                status === 'matched' || status === 'parsed'
                                  ? 'text-[#16A34A] dark:text-[#22C55E]'
                                  : status === 'partial'
                                    ? 'text-[#D97706] dark:text-[#F59E0B]'
                                    : 'text-[#DC2626] dark:text-[#F87171]'
                              }
                            >
                              {status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>

          {selectedItem && (
            <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-[#242938]">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                  Selected Entry JSON — Row {(selectedIndex ?? 0) + 1}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIndex(null)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
              </div>
              <pre className="p-3.5 bg-slate-950 text-slate-100 rounded-md text-xs leading-relaxed overflow-x-auto max-h-80 border border-slate-800">
                {JSON.stringify(selectedItem, null, 2)}
              </pre>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
