import type {
  AcquisitionSegmentDraft,
  ChapterSplitBackup,
  PipelineChapterDraft,
  SplitProposalItem,
} from './types.ts';

function cloneChapterDraft(ch: PipelineChapterDraft): PipelineChapterDraft {
  return {
    ...ch,
    scanlatorCandidates: ch.scanlatorCandidates ? [...ch.scanlatorCandidates] : undefined,
    segments: ch.segments.map((s) => ({
      ...s,
      pageRange: s.pageRange ? { ...s.pageRange } : undefined,
      scanlatorCandidates: s.scanlatorCandidates ? [...s.scanlatorCandidates] : undefined,
    })),
  };
}

/**
 * Computes the next suggested chapter number when appending a new manual split range.
 * Preserves decimal patterns (e.g., "3.1" -> "3.2") or increments integers ("1" -> "2").
 */
export function suggestNextSplitChapterNumber(existingRows: SplitProposalItem[], baseChapterNumber?: string): string {
  if (existingRows.length === 0) {
    const cleanBase = (baseChapterNumber || '').trim();
    if (cleanBase && cleanBase !== '00' && cleanBase !== '0') {
      return cleanBase;
    }
    return '1';
  }

  const last = existingRows[existingRows.length - 1].chapterNumber.trim();
  const decimalMatch = last.match(/^(\d+)\.(\d+)$/);
  if (decimalMatch) {
    return `${decimalMatch[1]}.${Number(decimalMatch[2]) + 1}`;
  }
  const intMatch = last.match(/^(\d+)$/);
  if (intMatch) {
    return String(Number(intMatch[1]) + 1);
  }
  return String(existingRows.length + 1);
}

/**
 * Builds the next contiguous manual split row starting at `prevEnd + 1`.
 */
export function buildNextSplitProposal(
  existingRows: SplitProposalItem[],
  totalPages: number,
  baseChapterNumber?: string
): SplitProposalItem {
  const prevEnd = existingRows.length > 0 ? existingRows[existingRows.length - 1].endPage : 0;
  const maxPage = totalPages > 0 ? totalPages : Math.max(prevEnd + 20, 20);
  const startPage = Math.min(prevEnd + 1, maxPage);
  const endPage = maxPage;
  const nextChNum = suggestNextSplitChapterNumber(existingRows, baseChapterNumber);

  return {
    chapterNumber: nextChNum,
    title: `Chapter ${nextChNum}`,
    startPage,
    endPage,
    pageCount: Math.max(1, endPage - startPage + 1),
  };
}

export interface SplitValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  coveredPages: number;
}

/**
 * Validates manual Start→End page ranges and chapter numbers before creating split chapters.
 */
export function validateSplitProposals(
  rows: SplitProposalItem[],
  totalPages: number
): SplitValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (rows.length === 0) {
    return {
      valid: false,
      errors: ['Add at least one chapter split range.'],
      warnings: [],
      coveredPages: 0,
    };
  }

  const seenChapterNumbers = new Set<string>();
  const coveredPageSet = new Set<number>();
  let hasOverlap = false;

  rows.forEach((row, idx) => {
    const label = `Row ${idx + 1}`;
    const num = row.chapterNumber.trim();
    if (!num) {
      errors.push(`${label}: New chapter number is required.`);
    } else if (seenChapterNumbers.has(num.toLowerCase())) {
      warnings.push(`${label}: Duplicate chapter number "${num}" (allowed for multi-part, verify if intended).`);
    } else {
      seenChapterNumbers.add(num.toLowerCase());
    }

    if (!Number.isInteger(row.startPage) || !Number.isInteger(row.endPage)) {
      errors.push(`${label}: Start and end pages must be whole numbers.`);
      return;
    }

    if (row.startPage < 1) {
      errors.push(`${label}: Start page must be at least 1.`);
    }
    if (row.endPage < row.startPage) {
      errors.push(`${label}: End page (${row.endPage}) cannot be before start page (${row.startPage}).`);
    }
    if (totalPages > 0 && row.endPage > totalPages) {
      errors.push(`${label}: End page (${row.endPage}) exceeds total source pages (${totalPages}).`);
    }

    if (row.startPage >= 1 && row.endPage >= row.startPage && row.endPage - row.startPage <= 5000) {
      for (let p = row.startPage; p <= row.endPage; p += 1) {
        if (coveredPageSet.has(p)) {
          hasOverlap = true;
        }
        coveredPageSet.add(p);
      }
    }
  });

  if (hasOverlap) {
    warnings.push('Some page ranges overlap. Verify overlap is intentional.');
  }
  if (totalPages > 0 && coveredPageSet.size > 0 && coveredPageSet.size < totalPages) {
    warnings.push(
      `Ranges cover ${coveredPageSet.size} of ${totalPages} pages (${totalPages - coveredPageSet.size} pages excluded).`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    coveredPages: coveredPageSet.size,
  };
}

/**
 * Applies a universal chapter split to ANY chapter (or re-edits an existing split backup):
 * - Replaces the source chapter (or previous split children) in the active upload list with the new
 *   page-ranged split chapters carrying the user's chosen new chapter numbers.
 * - Archives the untouched original chapter inside `splitBackups` so it can be inspected, re-edited,
 *   or reverted with one click.
 */
export function applyUniversalChapterSplit(params: {
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
  sourceChapter: PipelineChapterDraft;
  proposals: SplitProposalItem[];
  sourceLabel?: string;
  existingBackupId?: string;
  now?: number;
}): {
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
  backup: ChapterSplitBackup;
  createdChapters: PipelineChapterDraft[];
} {
  const { chapters, splitBackups, sourceChapter, proposals, existingBackupId } = params;
  const now = params.now ?? Date.now();

  const existingBackup = existingBackupId
    ? splitBackups.find((b) => b.id === existingBackupId)
    : undefined;

  // Always preserve the true original unsplit chapter when re-editing a split
  const trueOriginal = existingBackup
    ? cloneChapterDraft(existingBackup.originalChapter)
    : cloneChapterDraft(sourceChapter);

  const primarySeg: AcquisitionSegmentDraft | undefined = trueOriginal.segments[0];

  const createdChapters: PipelineChapterDraft[] = proposals.map((p, idx) => {
    const cleanNum = p.chapterNumber.trim() || String(idx + 1);
    const cleanTitle = p.title.trim() || `Chapter ${cleanNum}`;
    const pageCount = Math.max(1, p.endPage - p.startPage + 1);

    const splitSegments: AcquisitionSegmentDraft[] = primarySeg
      ? [
          {
            ...primarySeg,
            id: `seg-split-${trueOriginal.id}-${idx + 1}-${now}`,
            cbzChapterIndex: p.cbzChapterIndex ?? primarySeg.cbzChapterIndex,
            pageRange: { startPage: p.startPage, endPage: p.endPage },
            pageCount,
            probeStatus: 'ready',
          },
        ]
      : [];

    return {
      id: `ch-split-${trueOriginal.id}-${idx + 1}-${now}`,
      chapterNumber: cleanNum,
      volume: trueOriginal.volume,
      title: cleanTitle,
      language: trueOriginal.language,
      scanlationGroup: trueOriginal.scanlationGroup,
      scanlatorSource: trueOriginal.scanlatorSource,
      scanlatorCandidates: trueOriginal.scanlatorCandidates
        ? [...trueOriginal.scanlatorCandidates]
        : undefined,
      segments: splitSegments,
    };
  });

  // Determine which IDs to remove from active chapters and where to insert the new split rows
  const idsToReplace = new Set<string>(
    existingBackup ? existingBackup.splitChapterIds : [sourceChapter.id]
  );

  let insertIndex = chapters.findIndex((c) => idsToReplace.has(c.id));
  if (insertIndex < 0) insertIndex = chapters.length;

  const remainingChapters = chapters.filter((c) => !idsToReplace.has(c.id));
  const clampedInsertIndex = Math.min(insertIndex, remainingChapters.length);
  const nextChapters = [
    ...remainingChapters.slice(0, clampedInsertIndex),
    ...createdChapters,
    ...remainingChapters.slice(clampedInsertIndex),
  ];

  const backupRecord: ChapterSplitBackup = {
    id: existingBackup ? existingBackup.id : `split-backup-${trueOriginal.id}-${now}`,
    createdAt: existingBackup ? existingBackup.createdAt : new Date(now).toISOString(),
    sourceLabel:
      params.sourceLabel ||
      primarySeg?.title ||
      trueOriginal.title ||
      `Chapter ${trueOriginal.chapterNumber}`,
    originalChapter: trueOriginal,
    splitChapterIds: createdChapters.map((c) => c.id),
    proposals: proposals.map((p) => ({
      ...p,
      pageCount: Math.max(1, p.endPage - p.startPage + 1),
    })),
  };

  const nextBackups = existingBackup
    ? splitBackups.map((b) => (b.id === existingBackup.id ? backupRecord : b))
    : [...splitBackups, backupRecord];

  return {
    chapters: nextChapters,
    splitBackups: nextBackups,
    backup: backupRecord,
    createdChapters,
  };
}

/**
 * Reverts a previously split chapter: removes its active split child rows and restores
 * the exact original unsplit backup chapter back at its position in the chapter list.
 */
export function revertUniversalChapterSplit(params: {
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
  backupId: string;
}): {
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
  restoredChapter: PipelineChapterDraft | null;
} {
  const { chapters, splitBackups, backupId } = params;
  const backup = splitBackups.find((b) => b.id === backupId);
  if (!backup) {
    return { chapters, splitBackups, restoredChapter: null };
  }

  const childIdSet = new Set(backup.splitChapterIds);
  let insertIndex = chapters.findIndex((c) => childIdSet.has(c.id));
  if (insertIndex < 0) insertIndex = chapters.length;

  const remainingChapters = chapters.filter((c) => !childIdSet.has(c.id));
  const clampedInsertIndex = Math.min(insertIndex, remainingChapters.length);
  const restored = cloneChapterDraft(backup.originalChapter);

  const nextChapters = [
    ...remainingChapters.slice(0, clampedInsertIndex),
    restored,
    ...remainingChapters.slice(clampedInsertIndex),
  ];

  const nextBackups = splitBackups.filter((b) => b.id !== backupId);
  return {
    chapters: nextChapters,
    splitBackups: nextBackups,
    restoredChapter: restored,
  };
}
