import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderTree,
  Image as ImageIcon,
  Layers,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type {
  AcquisitionSourceType,
  InspectSplitResponse,
  PipelineChapterDraft,
  SplitPageThumbnailItem,
  SplitProposalItem,
  SplitProposalMethod,
  SplitThumbnailsResponse,
} from '../types/api';
import {
  buildNextSplitProposal,
  suggestNextSplitChapterNumber,
  validateSplitProposals,
} from '../modules/pipeline/ChapterSplitManager';
import { Button, Input, Modal } from '../ui';

export interface CompilationSplitTarget {
  label: string;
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
  initialProposals?: SplitProposalItem[];
  isEditingExistingSplit?: boolean;
  existingStandaloneChapters?: PipelineChapterDraft[];
}

export interface SplitDedupChoiceMap {
  [chapterNumber: string]: 'split' | 'standalone';
}

interface CompilationSplitModalProps {
  target: CompilationSplitTarget | null;
  onClose: () => void;
  onApproveSplit: (
    proposals: SplitProposalItem[],
    inspection: InspectSplitResponse,
    dedupChoices?: SplitDedupChoiceMap
  ) => void;
  onMarkIntentionalCompilation?: () => void;
}

const METHOD_META: Record<SplitProposalMethod, { label: string; icon: React.ReactNode }> = {
  'archive-folders': {
    label: 'ArchiveInspector Folders',
    icon: <FolderTree className="w-3.5 h-3.5 text-ok" />,
  },
  'archive-filenames': {
    label: 'ArchiveInspector Filenames',
    icon: <FolderTree className="w-3.5 h-3.5 text-ok" />,
  },
  'compiler-offsets': {
    label: 'Compiler Page-Count Offsets',
    icon: <Layers className="w-3.5 h-3.5 text-accent" />,
  },
  manual: {
    label: 'Manual Start → End Ranges',
    icon: <SlidersHorizontal className="w-3.5 h-3.5 text-warn" />,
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
    notes: ['Define manual Start → End page ranges and assign each new chapter number below.'],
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
  onMarkIntentionalCompilation,
}) => {
  const [loading, setLoading] = useState(false);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [inspection, setInspection] = useState<InspectSplitResponse | null>(null);
  const [editableRows, setEditableRows] = useState<EditableSplitRow[]>([]);
  const [manualTotalPagesInput, setManualTotalPagesInput] = useState<string>('');
  const [splitDeniedReasons, setSplitDeniedReasons] = useState<string[] | null>(null);
  const [thumbsByPage, setThumbsByPage] = useState<Record<number, SplitPageThumbnailItem>>({});
  const [loadingThumbs, setLoadingThumbs] = useState(false);
  const [thumbError, setThumbError] = useState<string | null>(null);
  const [showDedupStep, setShowDedupStep] = useState(false);
  const [dedupChoices, setDedupChoices] = useState<SplitDedupChoiceMap>({});

  const setRowsFromProposals = (proposals: SplitProposalItem[]) => {
    setEditableRows(proposals.map(proposalToEditableRow));
    setSplitDeniedReasons(null);
  };

  useEffect(() => {
    if (!target) {
      setInspection((prev) => (prev === null ? prev : null));
      setEditableRows((prev) => (prev.length === 0 ? prev : []));
      setProbeNotice((prev) => (prev === null ? prev : null));
      setManualTotalPagesInput((prev) => (prev === '' ? prev : ''));
      setSplitDeniedReasons((prev) => (prev === null ? prev : null));
      setThumbsByPage((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      setThumbError((prev) => (prev === null ? prev : null));
      setShowDedupStep((prev) => (prev === false ? prev : false));
      setDedupChoices((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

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

  const validation = validateSplitProposals(parsedProposals, totalPages);
  const allErrors = validation.errors;
  const methodMeta = inspection ? METHOD_META[inspection.method] : null;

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

  const standaloneConflicts = (target.existingStandaloneChapters ?? [])
    .filter((ex) => {
      const exNum = (ex.chapterNumber || '').trim();
      return (
        exNum &&
        exNum !== '00' &&
        parsedProposals.some((p) => p.chapterNumber.trim() === exNum)
      );
    })
    .map((ex) => ({
      chapterNumber: ex.chapterNumber.trim(),
      existing: ex,
      split: parsedProposals.find((p) => p.chapterNumber.trim() === ex.chapterNumber.trim())!,
    }));

  const nudgeBoundary = (rowIdx: number, delta: number) => {
    if (rowIdx < 0 || rowIdx >= editableRows.length - 1) return;
    setSplitDeniedReasons(null);
    setEditableRows((prev) => {
      const curr = editableRowToProposal(prev[rowIdx]);
      const next = editableRowToProposal(prev[rowIdx + 1]);
      if (!Number.isInteger(curr.endPage) || !Number.isInteger(next.startPage)) return prev;
      const newEnd = curr.endPage + delta;
      if (newEnd < curr.startPage || newEnd >= next.endPage) return prev;
      return prev.map((row, idx) => {
        if (idx === rowIdx) return { ...row, endPageInput: String(newEnd) };
        if (idx === rowIdx + 1) return { ...row, startPageInput: String(newEnd + 1) };
        return row;
      });
    });
  };

  const fetchCutPointThumbnails = async () => {
    if (!target.cbzToken && !target.sourceUrl) return;
    const pagesToFetch: number[] = [];
    for (let i = 0; i < parsedProposals.length - 1; i += 1) {
      const endP = parsedProposals[i].endPage;
      const nextStartP = parsedProposals[i + 1].startPage;
      if (Number.isInteger(endP) && endP >= 1 && !thumbsByPage[endP]) pagesToFetch.push(endP);
      if (Number.isInteger(nextStartP) && nextStartP >= 1 && !thumbsByPage[nextStartP]) {
        pagesToFetch.push(nextStartP);
      }
    }
    const uniquePages = Array.from(new Set(pagesToFetch)).slice(0, 12);
    if (uniquePages.length === 0) return;

    setLoadingThumbs(true);
    setThumbError(null);
    try {
      const res = await fetch('/api/pipeline/split-thumbnails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cbzToken: target.cbzToken,
          sourceUrl: target.sourceUrl,
          pageNumbers: uniquePages,
        }),
      });
      const data = (await res.json()) as SplitThumbnailsResponse;
      if (!res.ok || !data.ok) {
        setThumbError(data.error || 'Unable to load cut-point page thumbnails.');
      } else {
        setThumbsByPage((prev) => {
          const next = { ...prev };
          for (const item of data.thumbnails) next[item.pageNumber] = item;
          return next;
        });
      }
    } catch (err) {
      setThumbError(err instanceof Error ? err.message : 'Unable to fetch page thumbnails.');
    } finally {
      setLoadingThumbs(false);
    }
  };

  const handleAttemptApprove = () => {
    if (loading || !inspection) return;
    if (allErrors.length > 0) {
      setSplitDeniedReasons(allErrors);
      return;
    }
    setSplitDeniedReasons(null);
    if (standaloneConflicts.length > 0 && !showDedupStep) {
      const initialChoices: SplitDedupChoiceMap = {};
      for (const c of standaloneConflicts) initialChoices[c.chapterNumber] = 'split';
      setDedupChoices(initialChoices);
      setShowDedupStep(true);
      return;
    }
    onApproveSplit(
      parsedProposals,
      { ...inspection, totalPages },
      standaloneConflicts.length > 0 ? dedupChoices : undefined
    );
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      size="lg"
      title={
        <span className="inline-flex items-center gap-2">
          <Scissors className="w-4 h-4 text-accent shrink-0" />
          <span>
            {target.isEditingExistingSplit ? 'Edit Chapter Split' : 'Split Chapter by Page Range'}
          </span>
        </span>
      }
      subtitle={`${target.label}${
        target.baseChapterNumber ? ` · Original Ch. ${target.baseChapterNumber}` : ''
      }`}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              Cancel
            </Button>
            {onMarkIntentionalCompilation && (
              <Button variant="secondary" size="sm" onClick={onMarkIntentionalCompilation}>
                Keep Unsplit (Intentional)
              </Button>
            )}
          </div>

          <Button
            variant="primary"
            size="sm"
            disabled={loading || !inspection}
            onClick={handleAttemptApprove}
          >
            {allErrors.length > 0 ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>
              {showDedupStep
                ? 'Apply Split & Dedup Choices'
                : target.isEditingExistingSplit
                  ? `Update Split (${editableRows.length} Chapter${editableRows.length === 1 ? '' : 's'})`
                  : `Create ${editableRows.length} Split Chapter${editableRows.length === 1 ? '' : 's'}`}
            </span>
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {loading && (
          <div className="flex items-center justify-center gap-2.5 py-12 text-[13px] text-fg-muted">
            <Loader2 className="w-4 h-4 animate-spin text-accent" />
            <span>Inspecting source pages and chapter boundaries…</span>
          </div>
        )}

        {!loading && inspection && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-line text-[12px]">
              <div className="flex flex-wrap items-center gap-2 text-fg-muted">
                {methodMeta && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                    {methodMeta.icon}
                    <span>{methodMeta.label}</span>
                  </span>
                )}
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {totalPages > 0 ? `${totalPages} total pages` : 'Manual page bounds'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{inspection.sourceType}</span>
              </div>

              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-fg-muted">
                  <span>Total pages</span>
                  <Input
                    inputMode="numeric"
                    value={manualTotalPagesInput}
                    placeholder={inspection.totalPages > 0 ? String(inspection.totalPages) : 'Auto'}
                    onChange={(e) => {
                      setSplitDeniedReasons(null);
                      setManualTotalPagesInput(e.target.value.replace(/[^\d]/g, ''));
                    }}
                    className="w-16 font-mono tabular-nums"
                  />
                </label>
                <Button variant="secondary" size="xs" onClick={resetToProposals}>
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Ranges</span>
                </Button>
              </div>
            </div>

            {probeNotice && (
              <div className="rounded-md border border-warn/40 bg-warn-bg px-3 py-2 text-[12px] text-warn flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{probeNotice}</span>
              </div>
            )}

            {splitDeniedReasons && splitDeniedReasons.length > 0 && (
              <div
                role="alert"
                className="rounded-md border-2 border-danger bg-danger-bg px-4 py-3 text-[12px] text-danger space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>Chapter Split Denied — Fix Input Limits &amp; Remaining Pages</span>
                  </div>
                  {validation.missingPageRanges.length > 0 && (
                    <Button variant="danger" size="xs" onClick={fillRemainingSplits}>
                      Add Missing Split{validation.missingPageRanges.length > 1 ? 's' : ''}
                    </Button>
                  )}
                </div>
                <ul className="list-disc pl-5 space-y-1 text-[11px]">
                  {splitDeniedReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="rounded-md border border-line bg-inset px-3 py-2 text-[12px] text-fg-muted flex items-start gap-2">
              <Archive className="w-4 h-4 text-accent shrink-0 mt-0.5" />
              <span>
                Type any Start → End page numbers freely. All pages
                {totalPages > 0 ? ` (1–${totalPages})` : ''} must be assigned with no leftover pages
                or limit violations before the split is accepted. Originals stay archived in{' '}
                <strong className="text-fg">Chapter Splits &amp; Backups</strong>.
              </span>
            </div>

            <div className="rounded-md border border-line overflow-hidden">
              <table className="w-full text-left text-[12px]">
                <thead className="bg-raised text-[11px] font-medium text-fg-muted border-b border-line">
                  <tr>
                    <th className="px-3 py-2 w-28">New Ch. #</th>
                    <th className="px-3 py-2">Chapter Title</th>
                    <th className="px-3 py-2 w-24">Start Page</th>
                    <th className="px-3 py-2 w-24">End Page</th>
                    <th className="px-3 py-2 w-16 text-right">Pages</th>
                    <th className="px-2 py-2 w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line bg-panel">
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
                      <tr key={idx} className="hover:bg-hover transition-colors">
                        <td className="px-3 py-1.5">
                          <Input
                            aria-label={`New chapter number for split ${idx + 1}`}
                            placeholder="e.g. 1 or 1.5"
                            value={row.chapterNumber}
                            invalid={!row.chapterNumber.trim()}
                            onChange={(e) => updateRow(idx, { chapterNumber: e.target.value })}
                            className="font-mono tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <Input
                            aria-label={`Title for split ${idx + 1}`}
                            placeholder="Chapter title"
                            value={row.title}
                            onChange={(e) => updateRow(idx, { title: e.target.value })}
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <Input
                            inputMode="numeric"
                            aria-label={`Start page for split ${idx + 1}`}
                            placeholder="1"
                            value={row.startPageInput}
                            invalid={startInvalid}
                            onChange={(e) =>
                              updateRow(idx, {
                                startPageInput: e.target.value.replace(/[^0-9-]/g, ''),
                              })
                            }
                            className="font-mono tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <Input
                            inputMode="numeric"
                            aria-label={`End page for split ${idx + 1}`}
                            placeholder={totalPages > 0 ? String(totalPages) : '20'}
                            value={row.endPageInput}
                            invalid={endInvalid}
                            onChange={(e) =>
                              updateRow(idx, {
                                endPageInput: e.target.value.replace(/[^0-9-]/g, ''),
                              })
                            }
                            className="font-mono tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums text-fg-muted">
                          {parsed.pageCount > 0 ? `${parsed.pageCount}p` : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          <button
                            type="button"
                            onClick={() => removeRow(idx)}
                            className="p-1.5 rounded text-fg-faint hover:text-danger hover:bg-danger-bg transition-colors cursor-pointer"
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
                <Button variant="secondary" size="sm" onClick={addNextRange}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Split Range</span>
                </Button>
                {validation.missingPageRanges.length > 0 && (
                  <Button variant="secondary" size="sm" onClick={fillRemainingSplits}>
                    <Plus className="w-3.5 h-3.5 text-warn" />
                    <span>Fill Remaining ({validation.leftoverPageCount}p)</span>
                  </Button>
                )}
              </div>
              <span className="text-[12px] font-mono tabular-nums text-fg-muted">
                {validation.coveredPages}
                {totalPages > 0 ? ` / ${totalPages}` : ''} pages across {editableRows.length} new
                chapter{editableRows.length === 1 ? '' : 's'}
              </span>
            </div>

            {editableRows.length >= 2 && (target.cbzToken || target.sourceUrl) && (
              <div className="rounded-md border border-line bg-inset p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-fg">
                    <ImageIcon className="w-3.5 h-3.5 text-accent" />
                    <span>Cut-Point Visual Previews &amp; ±Page Nudges</span>
                  </div>
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={loadingThumbs}
                    onClick={() => void fetchCutPointThumbnails()}
                  >
                    {loadingThumbs ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <ImageIcon className="w-3 h-3" />
                    )}
                    <span>
                      {loadingThumbs
                        ? 'Loading boundary pages…'
                        : target.cbzToken
                          ? 'Load Local CBZ Cut Previews'
                          : 'Load Cut-Point Thumbnails'}
                    </span>
                  </Button>
                </div>

                {thumbError && <p className="text-[11px] text-danger">{thumbError}</p>}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {parsedProposals.slice(0, -1).map((prop, idx) => {
                    const nextProp = parsedProposals[idx + 1];
                    const leftThumb = thumbsByPage[prop.endPage];
                    const rightThumb = thumbsByPage[nextProp.startPage];
                    return (
                      <div
                        key={`cut-${idx}`}
                        className="rounded border border-line bg-panel p-2.5 space-y-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-fg tabular-nums">
                            Ch.{prop.chapterNumber} end p.{prop.endPage} | Ch.
                            {nextProp.chapterNumber} start p.{nextProp.startPage}
                          </span>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => nudgeBoundary(idx, -5)}
                              className="h-5 px-1.5 rounded border border-line hover:bg-hover font-mono text-[10px] cursor-pointer"
                            >
                              -5
                            </button>
                            <button
                              type="button"
                              onClick={() => nudgeBoundary(idx, -1)}
                              className="h-5 w-5 inline-flex items-center justify-center rounded border border-line hover:bg-hover cursor-pointer"
                              title="Nudge cut -1 page"
                            >
                              <Minus className="w-2.5 h-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => nudgeBoundary(idx, 1)}
                              className="h-5 w-5 inline-flex items-center justify-center rounded border border-line hover:bg-hover cursor-pointer"
                              title="Nudge cut +1 page"
                            >
                              <Plus className="w-2.5 h-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => nudgeBoundary(idx, 5)}
                              className="h-5 px-1.5 rounded border border-line hover:bg-hover font-mono text-[10px] cursor-pointer"
                            >
                              +5
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          {[
                            { label: `End p.${prop.endPage}`, thumb: leftThumb },
                            { label: `Start p.${nextProp.startPage}`, thumb: rightThumb },
                          ].map((slot) => (
                            <div
                              key={slot.label}
                              className="rounded border border-line bg-inset overflow-hidden"
                            >
                              <div className="aspect-[3/4] flex items-center justify-center overflow-hidden">
                                {slot.thumb?.dataUrl ? (
                                  <img
                                    src={slot.thumb.dataUrl}
                                    alt={slot.label}
                                    className="w-full h-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[10px] text-fg-faint px-2 text-center">
                                    {slot.thumb?.error || 'Click Load Previews'}
                                  </span>
                                )}
                              </div>
                              <div className="px-1.5 py-0.5 text-[10px] font-mono text-center bg-raised text-fg-muted tabular-nums">
                                {slot.label}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {showDedupStep && standaloneConflicts.length > 0 && (
              <div className="rounded-md border-2 border-accent bg-accent-soft p-3.5 space-y-2.5 text-[12px]">
                <div>
                  <p className="font-semibold text-fg">
                    Choose Between Split Pieces &amp; Existing Standalone Chapters
                  </p>
                  <p className="text-[11px] text-fg-muted mt-0.5">
                    {standaloneConflicts.length} split chapter number
                    {standaloneConflicts.length === 1 ? '' : 's'} already exist as standalone
                    chapters in this series. Pick which copy to keep for each:
                  </p>
                </div>
                <div className="space-y-1.5">
                  {standaloneConflicts.map((c) => {
                    const picked = dedupChoices[c.chapterNumber] ?? 'split';
                    return (
                      <div
                        key={c.chapterNumber}
                        className="px-2.5 py-2 rounded border border-line bg-panel flex flex-wrap items-center justify-between gap-2"
                      >
                        <span className="font-mono font-semibold text-fg tabular-nums">
                          Ch. {c.chapterNumber}
                        </span>
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant={picked === 'split' ? 'primary' : 'secondary'}
                            size="xs"
                            onClick={() =>
                              setDedupChoices((prev) => ({
                                ...prev,
                                [c.chapterNumber]: 'split',
                              }))
                            }
                          >
                            Keep Split Piece ({c.split.pageCount}p)
                          </Button>
                          <Button
                            variant={picked === 'standalone' ? 'primary' : 'secondary'}
                            size="xs"
                            onClick={() =>
                              setDedupChoices((prev) => ({
                                ...prev,
                                [c.chapterNumber]: 'standalone',
                              }))
                            }
                          >
                            Keep Existing Standalone
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {allErrors.length > 0 && !splitDeniedReasons && (
              <div
                role="alert"
                className="rounded-md border border-warn/40 bg-warn-bg px-3 py-2 text-[12px] text-warn space-y-1"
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
              <div className="rounded-md border border-warn/40 bg-warn-bg px-3 py-2 text-[12px] text-warn space-y-1">
                {validation.warnings.map((msg, i) => (
                  <p key={i}>{msg}</p>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};
