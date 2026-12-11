import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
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
import {
  buildNextSplitProposal,
  suggestNextSplitChapterNumber,
  validateSplitProposals,
} from '../modules/pipeline/ChapterSplitManager';

export interface CompilationSplitTarget {
  label: string;
  /** Original chapter number (used to seed sensible new chapter numbers on creation) */
  baseChapterNumber?: string;
  cbzToken?: string;
  sourceUrl?: string;
  totalPagesHint?: number;
  sourceTypeHint?: AcquisitionSourceType;
  seriesChapterPageCounts?: Array<{
    chapterNumber: string;
    title?: string;
    pageCount: number;
  }>;
  /** Pre-loaded ranges when re-editing an existing split from Chapter Splits & Backups */
  initialProposals?: SplitProposalItem[];
  isEditingExistingSplit?: boolean;
}

interface CompilationSplitModalProps {
  target: CompilationSplitTarget | null;
  onClose: () => void;
  onApproveSplit: (proposals: SplitProposalItem[], inspection: InspectSplitResponse) => void;
}

const METHOD_META: Record<
  SplitProposalMethod,
  { label: string; icon: React.ReactNode }
> = {
  'archive-folders': {
    label: 'ArchiveInspector Folders',
    icon: <FolderTree className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />,
  },
  'archive-filenames': {
    label: 'ArchiveInspector Filenames',
    icon: <FolderTree className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />,
  },
  'compiler-offsets': {
    label: 'Compiler Page-Count Offsets',
    icon: <Layers className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />,
  },
  manual: {
    label: 'Manual Start → End Ranges',
    icon: <SlidersHorizontal className="w-3.5 h-3.5 text-[#D97706] dark:text-[#F59E0B]" />,
  },
};

function buildManualFallbackInspection(target: CompilationSplitTarget): InspectSplitResponse {
  const totalPages = target.totalPagesHint && target.totalPagesHint > 0 ? target.totalPagesHint : 0;
  const firstNum = suggestNextSplitChapterNumber([], target.baseChapterNumber);
  const proposals: SplitProposalItem[] =
    target.initialProposals && target.initialProposals.length > 0
      ? target.initialProposals.map((p) => ({ ...p }))
      : totalPages >= 2
        ? (() => {
            const mid = Math.floor(totalPages / 2);
            const secondNum = suggestNextSplitChapterNumber(
              [{ chapterNumber: firstNum, title: '', startPage: 1, endPage: mid, pageCount: mid }],
              target.baseChapterNumber
            );
            return [
              {
                chapterNumber: firstNum,
                title: `Chapter ${firstNum}`,
                startPage: 1,
                endPage: mid,
                pageCount: mid,
              },
              {
                chapterNumber: secondNum,
                title: `Chapter ${secondNum}`,
                startPage: mid + 1,
                endPage: totalPages,
                pageCount: totalPages - mid,
              },
            ];
          })()
        : [
            {
              chapterNumber: firstNum,
              title: `Chapter ${firstNum}`,
              startPage: 1,
              endPage: totalPages > 0 ? totalPages : 20,
              pageCount: totalPages > 0 ? totalPages : 20,
            },
          ];

  return {
    ok: true,
    method: 'manual',
    totalPages,
    sourceType: target.sourceTypeHint ?? 'e-hentai',
    sourceLabel: target.label,
    proposals,
    notes: [
      'Define manual Start → End page ranges and assign each new chapter number below.',
    ],
    exceedsStandardCap: totalPages > 400,
  };
}

interface EditableSplitRow {
  chapterNumber: string;
  title: string;
  startPageInput: string;
  endPageInput: string;
  cbzChapterIndex?: number;
}

function proposalToEditableRow(p: SplitProposalItem): EditableSplitRow {
  return {
    chapterNumber: p.chapterNumber,
    title: p.title,
    startPageInput: Number.isFinite(p.startPage) ? String(p.startPage) : '',
    endPageInput: Number.isFinite(p.endPage) ? String(p.endPage) : '',
    cbzChapterIndex: p.cbzChapterIndex,
  };
}

function parseStrictPositiveInt(raw: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
}

function editableRowToProposal(row: EditableSplitRow): SplitProposalItem {
  const startPage = parseStrictPositiveInt(row.startPageInput);
  const endPage = parseStrictPositiveInt(row.endPageInput);
  const pageCount =
    Number.isInteger(startPage) && Number.isInteger(endPage) && endPage >= startPage
      ? endPage - startPage + 1
      : 0;
  return {
    chapterNumber: row.chapterNumber,
    title: row.title,
    startPage,
    endPage,
    pageCount,
    cbzChapterIndex: row.cbzChapterIndex,
  };
}

export const CompilationSplitModal: React.FC<CompilationSplitModalProps> = ({
  target,
  onClose,
  onApproveSplit,
}) => {
  const [loading, setLoading] = useState(false);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [inspection, setInspection] = useState<InspectSplitResponse | null>(null);
  const [editableRows, setEditableRows] = useState<EditableSplitRow[]>([]);
  const [manualTotalPagesInput, setManualTotalPagesInput] = useState<string>('');
  const [splitDeniedReasons, setSplitDeniedReasons] = useState<string[] | null>(null);

  const setRowsFromProposals = (proposals: SplitProposalItem[]) => {
    setEditableRows(proposals.map(proposalToEditableRow));
    setSplitDeniedReasons(null);
  };

  useEffect(() => {
    if (!target) {
      setInspection(null);
      setEditableRows([]);
      setProbeNotice(null);
      setManualTotalPagesInput('');
      setSplitDeniedReasons(null);
      return;
    }

    // If there is no probeable URL or CBZ token, open directly in manual range mode
    if (!target.cbzToken && !target.sourceUrl) {
      const fallback = buildManualFallbackInspection(target);
      setInspection(fallback);
      setManualTotalPagesInput(fallback.totalPages > 0 ? String(fallback.totalPages) : '');
      setRowsFromProposals(fallback.proposals);
      setProbeNotice(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setProbeNotice(null);
    setSplitDeniedReasons(null);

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
          const fallback = buildManualFallbackInspection(target);
          setInspection(fallback);
          setManualTotalPagesInput(fallback.totalPages > 0 ? String(fallback.totalPages) : '');
          setRowsFromProposals(fallback.proposals);
          setProbeNotice(
            data.error ||
              'Automatic page inspection unavailable — using manual Start → End page ranges.'
          );
        } else {
          setInspection(data);
          setManualTotalPagesInput(data.totalPages > 0 ? String(data.totalPages) : '');
          if (target.initialProposals && target.initialProposals.length > 0) {
            setRowsFromProposals(target.initialProposals);
          } else if (data.proposals.length > 0) {
            // Seed chapter numbers based on target.baseChapterNumber when method is manual
            if (data.method === 'manual' && target.baseChapterNumber && data.proposals.length === 1) {
              const fallback = buildManualFallbackInspection({
                ...target,
                totalPagesHint: data.totalPages,
              });
              setRowsFromProposals(fallback.proposals);
            } else {
              setRowsFromProposals(data.proposals);
            }
          } else {
            const fallback = buildManualFallbackInspection({
              ...target,
              totalPagesHint: data.totalPages,
            });
            setRowsFromProposals(fallback.proposals);
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const fallback = buildManualFallbackInspection(target);
        setInspection(fallback);
        setManualTotalPagesInput(fallback.totalPages > 0 ? String(fallback.totalPages) : '');
        setRowsFromProposals(fallback.proposals);
        setProbeNotice(
          err instanceof Error
            ? `Inspection skipped (${err.message}) — manual page ranges ready.`
            : 'Inspection skipped — manual page ranges ready.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  if (!target) return null;

  const parsedManualTotal = parseStrictPositiveInt(manualTotalPagesInput);
  const totalPages =
    Number.isInteger(parsedManualTotal) && parsedManualTotal > 0
      ? parsedManualTotal
      : inspection?.totalPages || target.totalPagesHint || 0;

  const parsedProposals: SplitProposalItem[] = editableRows.map(editableRowToProposal);

  const updateRow = (idx: number, patch: Partial<EditableSplitRow>) => {
    setSplitDeniedReasons(null);
    setEditableRows((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addNextRange = () => {
    setSplitDeniedReasons(null);
    const validPrev = parsedProposals.filter(
      (p) => Number.isInteger(p.startPage) && Number.isInteger(p.endPage) && p.endPage >= p.startPage
    );
    const nextProposal = buildNextSplitProposal(validPrev, totalPages, target.baseChapterNumber);
    setEditableRows((prev) => [...prev, proposalToEditableRow(nextProposal)]);
  };

  const fillRemainingSplits = () => {
    if (validation.missingPageRanges.length === 0) return;
    setSplitDeniedReasons(null);
    setEditableRows((prev) => {
      const running: SplitProposalItem[] = prev.map(editableRowToProposal);
      const additions: EditableSplitRow[] = [];
      for (const gap of validation.missingPageRanges) {
        const nextNum = suggestNextSplitChapterNumber(running, target.baseChapterNumber);
        const item: SplitProposalItem = {
          chapterNumber: nextNum,
          title: `Chapter ${nextNum}`,
          startPage: gap.startPage,
          endPage: gap.endPage,
          pageCount: gap.endPage - gap.startPage + 1,
        };
        running.push(item);
        additions.push(proposalToEditableRow(item));
      }
      return [...prev, ...additions];
    });
  };

  const removeRow = (idx: number) => {
    setSplitDeniedReasons(null);
    setEditableRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const resetToProposals = () => {
    setSplitDeniedReasons(null);
    if (inspection && inspection.proposals.length > 0) {
      setRowsFromProposals(inspection.proposals);
    } else {
      const fallback = buildManualFallbackInspection({
        ...target,
        totalPagesHint: totalPages,
        initialProposals: undefined,
      });
      setRowsFromProposals(fallback.proposals);
    }
  };

  const validation = validateSplitProposals(parsedProposals, totalPages);
  const allErrors = validation.errors;
  const methodMeta = inspection ? METHOD_META[inspection.method] : null;

  const handleAttemptApprove = () => {
    if (loading || !inspection) return;
    if (allErrors.length > 0) {
      setSplitDeniedReasons(allErrors);
      return;
    }
    setSplitDeniedReasons(null);
    onApproveSplit(parsedProposals, {
      ...inspection,
      totalPages,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Universal Chapter Split"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-[#242938] bg-white dark:bg-[#12151E] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-[#242938]">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Scissors className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
                {target.isEditingExistingSplit ? 'Edit Chapter Split' : 'Split Chapter by Page Range'}
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {target.label}
              {target.baseChapterNumber ? ` · Original Ch. ${target.baseChapterNumber}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#1A1F2E] transition-colors cursor-pointer"
            aria-label="Close split modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading && (
            <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB] dark:text-[#60A5FA]" />
              <span>Inspecting source pages and chapter boundaries…</span>
            </div>
          )}

          {!loading && inspection && (
            <>
              {/* Source metadata strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242938] text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                  {methodMeta && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-900 dark:text-[#F1F5F9]">
                      {methodMeta.icon}
                      <span>{methodMeta.label}</span>
                    </span>
                  )}
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span className="font-mono tabular-nums">
                    {totalPages > 0 ? `${totalPages} total pages` : 'Manual page bounds'}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {inspection.sourceType}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>Total pages</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={manualTotalPagesInput}
                      placeholder={inspection.totalPages > 0 ? String(inspection.totalPages) : 'Auto'}
                      onChange={(e) => {
                        setSplitDeniedReasons(null);
                        setManualTotalPagesInput(e.target.value.replace(/[^\d]/g, ''));
                      }}
                      className="w-16 h-7 px-1.5 rounded border border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] font-mono text-xs text-slate-900 dark:text-slate-100 tabular-nums"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={resetToProposals}
                    className="h-7 px-2.5 inline-flex items-center gap-1 text-[11px] font-medium rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Ranges</span>
                  </button>
                </div>
              </div>

              {probeNotice && (
                <div className="rounded-lg border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{probeNotice}</span>
                </div>
              )}

              {/* Split Denied Warning Prompt (shown prominently when user attempts an incomplete/invalid split) */}
              {splitDeniedReasons && splitDeniedReasons.length > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border-2 border-[#DC2626] dark:border-red-500 bg-red-50 dark:bg-red-950/45 px-4 py-3 text-xs text-red-900 dark:text-red-100 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-[#B91C1C] dark:text-[#FCA5A5]">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Chapter Split Denied — Fix Input Limits &amp; Remaining Pages</span>
                    </div>
                    {validation.missingPageRanges.length > 0 && (
                      <button
                        type="button"
                        onClick={fillRemainingSplits}
                        className="h-6 px-2.5 rounded text-[11px] font-semibold bg-[#DC2626] hover:bg-[#B91C1C] text-white transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Add Missing Split{validation.missingPageRanges.length > 1 ? 's' : ''}
                      </button>
                    )}
                  </div>
                  <ul className="list-disc pl-5 space-y-1 text-[11px]">
                    {splitDeniedReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Backup Guarantee Notice */}
              <div className="rounded-lg border border-slate-200 dark:border-[#242938] bg-slate-50/80 dark:bg-[#0E1119] px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2">
                <Archive className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0 mt-0.5" />
                <span>
                  Type any Start → End page numbers freely. All pages
                  {totalPages > 0 ? ` (1–${totalPages})` : ''} must be assigned with no leftover
                  pages or limit violations before the split is accepted. Originals stay archived in{' '}
                  <strong className="text-slate-900 dark:text-[#F1F5F9]">
                    Chapter Splits &amp; Backups
                  </strong>
                  .
                </span>
              </div>

              {/* Editable Start→End & New Chapter Number Table */}
              <div className="rounded-lg border border-slate-200 dark:border-[#242938] overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-[#0E1119] text-[11px] font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#242938]">
                    <tr>
                      <th className="px-3 py-2.5 w-28">New Ch. #</th>
                      <th className="px-3 py-2.5">Chapter Title</th>
                      <th className="px-3 py-2.5 w-24">Start Page</th>
                      <th className="px-3 py-2.5 w-24">End Page</th>
                      <th className="px-3 py-2.5 w-16 text-right">Pages</th>
                      <th className="px-2 py-2.5 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#242938] bg-white dark:bg-[#12151E]">
                    {editableRows.map((row, idx) => {
                      const parsed = parsedProposals[idx];
                      const startInvalid =
                        !Number.isInteger(parsed.startPage) ||
                        parsed.startPage < 1 ||
                        (totalPages > 0 && parsed.startPage > totalPages);
                      const endInvalid =
                        !Number.isInteger(parsed.endPage) ||
                        parsed.endPage < 1 ||
                        (Number.isInteger(parsed.startPage) && parsed.endPage < parsed.startPage) ||
                        (totalPages > 0 && parsed.endPage > totalPages);
                      return (
                        <tr
                          key={idx}
                          className="hover:bg-slate-50/70 dark:hover:bg-[#171B26] transition-colors"
                        >
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              aria-label={`New chapter number for split ${idx + 1}`}
                              placeholder="e.g. 1 or 1.5"
                              value={row.chapterNumber}
                              onChange={(e) => updateRow(idx, { chapterNumber: e.target.value })}
                              className={`w-full h-8 px-2 rounded border font-mono text-xs tabular-nums focus:outline-none focus:border-[#2563EB] ${
                                !row.chapterNumber.trim()
                                  ? 'border-red-400 dark:border-red-700 bg-red-50/40 dark:bg-red-950/20 text-slate-900 dark:text-slate-100'
                                  : 'border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-slate-900 dark:text-slate-100'
                              }`}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              aria-label={`Title for split ${idx + 1}`}
                              placeholder="Chapter title"
                              value={row.title}
                              onChange={(e) => updateRow(idx, { title: e.target.value })}
                              className="w-full h-8 px-2 rounded border border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:border-[#2563EB]"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`Start page for split ${idx + 1}`}
                              placeholder="1"
                              value={row.startPageInput}
                              onChange={(e) =>
                                updateRow(idx, {
                                  startPageInput: e.target.value.replace(/[^0-9-]/g, ''),
                                })
                              }
                              className={`w-full h-8 px-2 rounded border font-mono text-xs tabular-nums focus:outline-none focus:border-[#2563EB] ${
                                startInvalid
                                  ? 'border-red-400 dark:border-red-700 bg-red-50/40 dark:bg-red-950/20 text-red-900 dark:text-red-200'
                                  : 'border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-slate-900 dark:text-slate-100'
                              }`}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`End page for split ${idx + 1}`}
                              placeholder={totalPages > 0 ? String(totalPages) : '20'}
                              value={row.endPageInput}
                              onChange={(e) =>
                                updateRow(idx, {
                                  endPageInput: e.target.value.replace(/[^0-9-]/g, ''),
                                })
                              }
                              className={`w-full h-8 px-2 rounded border font-mono text-xs tabular-nums focus:outline-none focus:border-[#2563EB] ${
                                endInvalid
                                  ? 'border-red-400 dark:border-red-700 bg-red-50/40 dark:bg-red-950/20 text-red-900 dark:text-red-200'
                                  : 'border-slate-300 dark:border-[#2A3042] bg-slate-50 dark:bg-[#0B0D12] text-slate-900 dark:text-slate-100'
                              }`}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {parsed.pageCount > 0 ? `${parsed.pageCount}p` : '—'}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => removeRow(idx)}
                              className="p-1.5 rounded text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171] hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
                              title="Remove split range"
                              aria-label={`Remove split row ${idx + 1}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={addNextRange}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium border border-slate-300 dark:border-[#2A3042] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B202E] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Split Range</span>
                  </button>
                  {validation.missingPageRanges.length > 0 && (
                    <button
                      type="button"
                      onClick={fillRemainingSplits}
                      className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>
                        Fill Remaining ({validation.leftoverPageCount}p)
                      </span>
                    </button>
                  )}
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {validation.coveredPages}
                  {totalPages > 0 ? ` / ${totalPages}` : ''} pages across {editableRows.length} new
                  chapter{editableRows.length === 1 ? '' : 's'}
                </span>
              </div>

              {allErrors.length > 0 && !splitDeniedReasons && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 space-y-1"
                >
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Split validation warnings (must be resolved before splitting):</span>
                  </p>
                  {allErrors.map((msg, i) => (
                    <p key={i} className="pl-5">
                      • {msg}
                    </p>
                  ))}
                </div>
              )}

              {allErrors.length === 0 && validation.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                  {validation.warnings.map((msg, i) => (
                    <p key={i}>{msg}</p>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-[#242938] bg-slate-50/80 dark:bg-[#0E1119]">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-3.5 rounded-md text-xs font-medium border border-slate-300 dark:border-[#2A3042] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] transition-colors cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={loading || !inspection}
            onClick={handleAttemptApprove}
            className={`h-9 px-4 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
              allErrors.length > 0
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
            }`}
          >
            {allErrors.length > 0 ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>
              {target.isEditingExistingSplit
                ? `Update Split (${editableRows.length} Chapter${editableRows.length === 1 ? '' : 's'})`
                : `Create ${editableRows.length} Split Chapter${editableRows.length === 1 ? '' : 's'}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
