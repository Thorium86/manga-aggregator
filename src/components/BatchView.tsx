import { useState } from 'react';
import { AlertCircle, Download, Loader2, Play, X } from 'lucide-react';
import type { BatchParseItem, BatchResolveItem, BatchResponse } from '../types/api';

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
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const maxAllowed = mode === 'resolve' ? 10 : 25;

  const runBatch = async () => {
    if (lines.length === 0) return;
    setRunning(true);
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
      setResponse(data as BatchResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch processing failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleDownloadJson = () => {
    if (!response) return;
    const blob = new Blob([JSON.stringify(response, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manga-metadata-batch-${response.mode}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isResolveItem = (
    item: BatchParseItem | BatchResolveItem
  ): item is BatchResolveItem => 'metadata' in item;

  const selectedItem =
    response && selectedIndex !== null ? response.items[selectedIndex] ?? null : null;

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
              sequentially through{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">MasterClient</code> with
              rate limiting.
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
            <button
              type="button"
              onClick={runBatch}
              disabled={running || lines.length === 0 || lines.length > maxAllowed}
              className="h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Processing</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>{mode === 'parse' ? 'Run Batch Parse' : 'Run Live Batch'}</span>
                </>
              )}
            </button>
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

      {response && (
        <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242938]">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Batch Results
              </h2>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                <span>{response.items.length} processed</span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>Mode: {response.mode}</span>
                <span aria-hidden="true" className="mx-2 text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span>{response.durationMs} ms total</span>
              </div>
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
                {response.items.map((item, idx) => {
                  const parsed = isResolveItem(item) ? item.metadata.parseContext : item.parsed;
                  const title = isResolveItem(item)
                    ? item.metadata.title.display
                    : item.parsed.cleanTitle;
                  const creator = isResolveItem(item)
                    ? [item.metadata.creators.circle, ...item.metadata.creators.artists]
                        .filter(Boolean)
                        .join(' · ')
                    : [parsed.circle, parsed.artist].filter(Boolean).join(' · ');
                  const context = [parsed.event, parsed.parodyHint].filter(Boolean).join(' · ');
                  const status = isResolveItem(item) ? item.metadata.status : 'parsed';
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
                        {parsed.workCode || '—'}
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
