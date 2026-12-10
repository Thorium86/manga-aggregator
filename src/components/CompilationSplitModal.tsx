import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderTree,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AcquisitionSourceType,
  InspectSplitResponse,
  SplitProposalItem,
  SplitProposalMethod,
} from '../types/api';

export interface CompilationSplitTarget {
  label: string;
  cbzToken?: string;
  sourceUrl?: string;
  totalPagesHint?: number;
  sourceTypeHint?: AcquisitionSourceType;
  seriesChapterPageCounts?: Array<{
    chapterNumber: string;
    title?: string;
    pageCount: number;
  }>;
}

interface CompilationSplitModalProps {
  target: CompilationSplitTarget | null;
  onClose: () => void;
  onApproveSplit: (proposals: SplitProposalItem[], inspection: InspectSplitResponse) => void;
}

const METHOD_META: Record<
  SplitProposalMethod,
  { label: string; tone: string; icon: React.ReactNode }
> = {
  'archive-folders': {
    label: 'Tier 1 · ArchiveInspector Folders',
    tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    icon: <FolderTree className="w-3.5 h-3.5" />,
  },
  'archive-filenames': {
    label: 'Tier 1 · ArchiveInspector Filenames',
    tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    icon: <FolderTree className="w-3.5 h-3.5" />,
  },
  'compiler-offsets': {
    label: 'Tier 2 · Compiler Page-Count Offsets',
    tone: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
    icon: <Layers className="w-3.5 h-3.5" />,
  },
  manual: {
    label: 'Tier 3 · Manual Page Ranges',
    tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
  },
};

export const CompilationSplitModal: React.FC<CompilationSplitModalProps> = ({
  target,
  onClose,
  onApproveSplit,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<InspectSplitResponse | null>(null);
  const [rows, setRows] = useState<SplitProposalItem[]>([]);

  useEffect(() => {
    if (!target) {
      setInspection(null);
      setRows([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch('/api/pipeline/inspect-split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cbzToken: target.cbzToken,
        sourceUrl: target.sourceUrl,
        totalPagesHint: target.totalPagesHint,
        sourceTypeHint: target.sourceTypeHint,
        sourceLabelHint: target.label,
        seriesChapterPageCounts: target.seriesChapterPageCounts,
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as InspectSplitResponse;
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setError(data.error || 'Could not inspect compilation split boundaries.');
          setInspection(null);
          setRows([]);
        } else {
          setInspection(data);
          setRows(data.proposals.map((p) => ({ ...p })));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Network error inspecting compilation.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  if (!target) return null;

  const totalPages = inspection?.totalPages ?? target.totalPagesHint ?? 0;

  const updateRow = (idx: number, patch: Partial<SplitProposalItem>) => {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        const start = Math.max(1, Math.min(totalPages || 1200, Math.floor(next.startPage || 1)));
        const end = Math.max(start, Math.min(totalPages || 1200, Math.floor(next.endPage || start)));
        return {
          ...next,
          startPage: start,
          endPage: end,
          pageCount: end - start + 1,
        };
      })
    );
  };

  const addRow = () => {
    setRows((prev) => {
      const lastEnd = prev.length > 0 ? prev[prev.length - 1].endPage : 0;
      const startPage = Math.min(totalPages || 1, lastEnd + 1);
      const endPage = Math.max(startPage, totalPages || startPage);
      const nextNum = String(prev.length + 1);
      return [
        ...prev,
        {
          chapterNumber: nextNum,
          title: `Chapter ${nextNum}`,
          startPage,
          endPage,
          pageCount: endPage - startPage + 1,
        },
      ];
    });
  };

  const removeRow = (idx: number) => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const resetRows = () => {
    if (inspection) {
      setRows(inspection.proposals.map((p) => ({ ...p })));
    }
  };

  const validationError = (() => {
    if (rows.length === 0) return 'Add at least one chapter range to approve split.';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.chapterNumber.trim()) return `Row #${i + 1} needs a chapter number.`;
      if (r.startPage < 1 || r.endPage < r.startPage) {
        return `Row #${i + 1} has an invalid page range (${r.startPage}–${r.endPage}).`;
      }
      if (totalPages > 0 && r.endPage > totalPages) {
        return `Row #${i + 1} end page (${r.endPage}) exceeds total pages (${totalPages}).`;
      }
      if (r.pageCount > 400) {
        return `Row #${i + 1} (${r.pageCount}p) exceeds the 400-page cap for individual chapters.`;
      }
    }
    return null;
  })();

  const coveredPages = rows.reduce((sum, r) => sum + r.pageCount, 0);
  const methodMeta = inspection ? METHOD_META[inspection.method] : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Scissors className="w-4 h-4 text-indigo-500 shrink-0" />
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Inspect &amp; Split Compilation
              </h3>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{target.label}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading && (
            <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-zinc-500 dark:text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
              <span>Inspecting archive structure &amp; series chapter page counts…</span>
            </div>
          )}

          {!loading && error && (
            <div className="rounded-xl border border-rose-300/70 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!loading && inspection && (
            <>
              {/* Detection tier summary & notes */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {methodMeta && (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold border ${methodMeta.tone}`}
                    >
                      {methodMeta.icon}
                      {methodMeta.label}
                    </span>
                  )}
                  <span className="text-xs font-mono text-zinc-600 dark:text-zinc-300">
                    {inspection.totalPages} total pages · {inspection.sourceType}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetRows}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset Proposed
                </button>
              </div>

              {inspection.notes.length > 0 && (
                <div className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {inspection.notes.map((note, idx) => (
                    <p key={idx} className="leading-relaxed">
                      • {note}
                    </p>
                  ))}
                </div>
              )}

              {inspection.exceedsStandardCap && (
                <div className="rounded-lg border border-amber-300/70 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    This compilation has <strong>{inspection.totalPages} pages</strong> (above the
                    400-page standard chapter cap). Keeping it as a single{' '}
                    <strong>Ch. 00 — COMPLETE EDITION</strong> uses the raised compilation cap (up
                    to 1,200 pages / 500 MB), or you can approve the chapter split below.
                  </span>
                </div>
              )}

              {/* Editable Chapter Cut Table */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-100/80 dark:bg-zinc-900 text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    <tr>
                      <th className="px-3 py-2 w-24">Ch. #</th>
                      <th className="px-3 py-2">Chapter Title</th>
                      <th className="px-3 py-2 w-24">Start Pg</th>
                      <th className="px-3 py-2 w-24">End Pg</th>
                      <th className="px-3 py-2 w-16 text-right">Pages</th>
                      <th className="px-2 py-2 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 bg-white dark:bg-zinc-950">
                    {rows.map((row, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            value={row.chapterNumber}
                            onChange={(e) => updateRow(idx, { chapterNumber: e.target.value })}
                            className="w-full px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            value={row.title}
                            onChange={(e) => updateRow(idx, { title: e.target.value })}
                            className="w-full px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-xs"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min={1}
                            max={totalPages || 1200}
                            value={row.startPage}
                            onChange={(e) =>
                              updateRow(idx, { startPage: parseInt(e.target.value, 10) || 1 })
                            }
                            className="w-full px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min={row.startPage}
                            max={totalPages || 1200}
                            value={row.endPage}
                            onChange={(e) =>
                              updateRow(idx, {
                                endPage: parseInt(e.target.value, 10) || row.startPage,
                              })
                            }
                            className="w-full px-2 py-1 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-zinc-600 dark:text-zinc-300">
                          {row.pageCount}p
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeRow(idx)}
                            className="p-1 rounded text-zinc-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                            title="Remove split row"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={addRow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Split Chapter
                </button>
                <span className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                  Selected: {coveredPages} / {totalPages} pages across {rows.length} chapter
                  {rows.length === 1 ? '' : 's'}
                </span>
              </div>

              {validationError && (
                <div className="rounded-lg border border-rose-300/70 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {validationError}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            Keep Single Ch. 00
          </button>

          <button
            type="button"
            disabled={loading || !inspection || Boolean(validationError)}
            onClick={() => {
              if (inspection && !validationError) {
                onApproveSplit(rows, inspection);
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              Approve Split ({rows.length} Chapter{rows.length === 1 ? '' : 's'})
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
