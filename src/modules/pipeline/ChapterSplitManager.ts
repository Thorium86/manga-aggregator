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

export interface MissingPageRange {
  startPage: number;
  endPage: number;
}

export interface SplitValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  coveredPages: number;
  missingPageRanges: MissingPageRange[];
  leftoverPageCount: number;
}

export const MIN_SPLIT_CHAPTERS = 2;
export const MAX_SPLIT_CHAPTERS = 100;
export const MAX_PAGES_PER_SPLIT_CHAPTER = 400;

function computeMissingPageRanges(
  coveredPageSet: Set<number>,
  totalPages: number
): MissingPageRange[] {
  if (totalPages <= 0) return [];
  const ranges: MissingPageRange[] = [];
  let rangeStart: number | null = null;
  for (let p = 1; p <= totalPages; p += 1) {
    if (!coveredPageSet.has(p)) {
      if (rangeStart === null) rangeStart = p;
    } else if (rangeStart !== null) {
      ranges.push({ startPage: rangeStart, endPage: p - 1 });
      rangeStart = null;
    }
  }
  if (rangeStart !== null) {
    ranges.push({ startPage: rangeStart, endPage: totalPages });
  }
  return ranges;
}

function formatMissingRanges(ranges: MissingPageRange[]): string {
  return ranges
    .map((r) => (r.startPage === r.endPage ? `p. ${r.startPage}` : `pp. ${r.startPage}–${r.endPage}`))
    .join(', ');
}

/**
 * Validates manual Start→End page ranges and chapter numbers before creating split chapters.
 * Strictly blocks splits that have missing remaining splits / leftover pages, overlapping pages,
 * or chapter/page counts over or under the allowed limits.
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
      errors: ['Add at least 2 chapter split ranges before splitting.'],
      warnings: [],
      coveredPages: 0,
      missingPageRanges: totalPages > 0 ? [{ startPage: 1, endPage: totalPages }] : [],
      leftoverPageCount: totalPages > 0 ? totalPages : 0,
    };
  }

  if (totalPages >= 2 && rows.length < MIN_SPLIT_CHAPTERS) {
    errors.push(
      `Under chapter split limit: at least ${MIN_SPLIT_CHAPTERS} split chapters are required (currently ${rows.length}).`
    );
  }

  const maxAllowedSplits =
    totalPages > 0 ? Math.min(MAX_SPLIT_CHAPTERS, totalPages) : MAX_SPLIT_CHAPTERS;
  if (rows.length > maxAllowedSplits) {
    errors.push(
      `Over chapter split limit: ${rows.length} split chapters exceeds the maximum limit of ${maxAllowedSplits}.`
    );
  }

  const seenChapterNumbers = new Set<string>();
  const coveredPageSet = new Set<number>();
  const overlappingPages = new Set<number>();

  rows.forEach((row, idx) => {
    const label = `Row ${idx + 1}`;
    const num = row.chapterNumber.trim();
    if (!num) {
      errors.push(`${label}: New chapter number is required.`);
    } else if (seenChapterNumbers.has(num.toLowerCase())) {
      warnings.push(
        `${label}: Duplicate chapter number "${num}" (verify if multi-part numbering is intended).`
      );
    } else {
      seenChapterNumbers.add(num.toLowerCase());
    }

    if (
      !Number.isFinite(row.startPage) ||
      !Number.isFinite(row.endPage) ||
      !Number.isInteger(row.startPage) ||
      !Number.isInteger(row.endPage)
    ) {
      errors.push(`${label}: Start and end pages must be valid whole numbers.`);
      return;
    }

    if (row.startPage < 1 || row.endPage < 1) {
      errors.push(`${label}: Page numbers must be at least 1 (under minimum page limit).`);
    }
    if (row.endPage < row.startPage) {
      errors.push(
        `${label}: End page (${row.endPage}) cannot be before start page (${row.startPage}).`
      );
    }
    if (totalPages > 0 && row.startPage > totalPages) {
      errors.push(
        `${label}: Start page (${row.startPage}) exceeds total source pages (${totalPages}) (over page limit).`
      );
    }
    if (totalPages > 0 && row.endPage > totalPages) {
      errors.push(
        `${label}: End page (${row.endPage}) exceeds total source pages (${totalPages}) (over page limit).`
      );
    }

    const rowSpan = row.endPage - row.startPage + 1;
    if (rowSpan > MAX_PAGES_PER_SPLIT_CHAPTER) {
      errors.push(
        `${label}: Range spans ${rowSpan} pages, exceeding the ${MAX_PAGES_PER_SPLIT_CHAPTER}-page single-chapter limit.`
      );
    }

    if (row.startPage >= 1 && row.endPage >= row.startPage && rowSpan <= 5000) {
      const upper = totalPages > 0 ? Math.min(row.endPage, totalPages) : row.endPage;
      for (let p = row.startPage; p <= upper; p += 1) {
        if (coveredPageSet.has(p)) {
          overlappingPages.add(p);
        }
        coveredPageSet.add(p);
      }
    }
  });

  if (overlappingPages.size > 0) {
    errors.push(
      `Overlapping page ranges detected (${overlappingPages.size} page${overlappingPages.size === 1 ? '' : 's'} assigned to multiple splits). Adjust ranges so each page belongs to one chapter.`
    );
  }

  const missingPageRanges = computeMissingPageRanges(coveredPageSet, totalPages);
  const leftoverPageCount = missingPageRanges.reduce(
    (sum, r) => sum + (r.endPage - r.startPage + 1),
    0
  );

  if (totalPages > 0 && leftoverPageCount > 0) {
    errors.push(
      `Missing remaining split / leftover pages: ${formatMissingRanges(missingPageRanges)} (${leftoverPageCount} of ${totalPages} page${totalPages === 1 ? '' : 's'} uncovered). Assign all remaining pages before splitting.`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    coveredPages: coveredPageSet.size,
    missingPageRanges,
    leftoverPageCount,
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

export interface SeriesSplitSourceSnapshot {
  seriesId: string;
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
}

function getChapterSegmentSignature(ch: PipelineChapterDraft): string | null {
  const seg = ch.segments[0];
  if (!seg) return null;
  const lang = (ch.language || seg.language || '').trim().toLowerCase();
  return `${seg.sourceType}:${seg.sourceId.toLowerCase()}:${lang}`;
}

function backupMatchesEntrySet(
  backup: ChapterSplitBackup,
  includedEntryIds: Set<string>,
  baseChapterSignatures: Set<string>,
  baseChapterIds: Set<string>
): boolean {
  const orig = backup.originalChapter;
  if (baseChapterIds.has(orig.id)) return true;

  for (const entryId of includedEntryIds) {
    if (orig.id === `ch-${entryId}` || orig.id.startsWith(`ch-${entryId}-`)) {
      return true;
    }
  }

  const sig = getChapterSegmentSignature(orig);
  if (sig && baseChapterSignatures.has(sig)) return true;

  // Also check if any primary segment id references an included entryId
  const segId = orig.segments[0]?.id || '';
  for (const entryId of includedEntryIds) {
    if (segId.startsWith(`seg-${entryId}-`)) return true;
  }

  return false;
}

/**
 * Persists page splits (`splitBackups` and their split child chapters with `pageRange`) when
 * chapters/series are merged or reorganized into a new series group.
 * Replaces matching unsplit originals in `baseMergedChapters` with the preserved split child rows.
 */
export function migrateSplitsAcrossMerge(params: {
  baseMergedChapters: PipelineChapterDraft[];
  sourceSnapshots: SeriesSplitSourceSnapshot[];
  includedEntryIds: Set<string>;
}): {
  chapters: PipelineChapterDraft[];
  splitBackups: ChapterSplitBackup[];
  migratedBackupCount: number;
} {
  const { baseMergedChapters, sourceSnapshots, includedEntryIds } = params;
  const nextChapters = baseMergedChapters.map(cloneChapterDraft);
  const migratedBackups: ChapterSplitBackup[] = [];
  const seenBackupIds = new Set<string>();

  const baseChapterIds = new Set(nextChapters.map((c) => c.id));
  const baseChapterSignatures = new Set<string>();
  for (const ch of nextChapters) {
    const sig = getChapterSegmentSignature(ch);
    if (sig) baseChapterSignatures.add(sig);
  }

  for (const snap of sourceSnapshots) {
    if (!snap.splitBackups || snap.splitBackups.length === 0) continue;

    for (const backup of snap.splitBackups) {
      if (seenBackupIds.has(backup.id)) continue;
      if (
        !backupMatchesEntrySet(backup, includedEntryIds, baseChapterSignatures, baseChapterIds)
      ) {
        continue;
      }

      seenBackupIds.add(backup.id);

      // Pull the user's exact split child rows from the source snapshot (preserving any edits)
      const childIdSet = new Set(backup.splitChapterIds);
      let splitChildren = snap.chapters
        .filter((c) => childIdSet.has(c.id))
        .map(cloneChapterDraft);

      // Fallback: reconstruct from proposals if child rows were missing
      if (splitChildren.length === 0 && backup.proposals.length > 0) {
        const rebuilt = applyUniversalChapterSplit({
          chapters: [cloneChapterDraft(backup.originalChapter)],
          splitBackups: [],
          sourceChapter: cloneChapterDraft(backup.originalChapter),
          proposals: backup.proposals,
          sourceLabel: backup.sourceLabel,
        });
        splitChildren = rebuilt.createdChapters;
      }

      if (splitChildren.length === 0) continue;

      const origId = backup.originalChapter.id;
      const origSig = getChapterSegmentSignature(backup.originalChapter);

      // Locate matching unsplit chapter(s) in nextChapters to replace cleanly
      const matchIndex = nextChapters.findIndex((c) => {
        if (c.id === origId) return true;
        const cSig = getChapterSegmentSignature(c);
        return Boolean(origSig && cSig && cSig === origSig && !c.segments[0]?.pageRange);
      });

      if (matchIndex >= 0) {
        nextChapters.splice(matchIndex, 1, ...splitChildren);
      } else {
        // Avoid duplicating if children already exist
        const alreadyPresent = splitChildren.every((sc) =>
          nextChapters.some((existing) => existing.id === sc.id)
        );
        if (!alreadyPresent) {
          nextChapters.push(...splitChildren);
        }
      }

      migratedBackups.push({
        ...backup,
        originalChapter: cloneChapterDraft(backup.originalChapter),
        splitChapterIds: splitChildren.map((c) => c.id),
        proposals: backup.proposals.map((p) => ({ ...p })),
      });
    }
  }

  return {
    chapters: nextChapters,
    splitBackups: migratedBackups,
    migratedBackupCount: migratedBackups.length,
  };
}

