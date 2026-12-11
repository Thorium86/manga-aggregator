import type {
  ArtistSeriesGroup,
  BorderlineLinkCandidate,
  ChapterGroupingOverrides,
  ChapterTypeKind,
  ClassificationRule,
  CurationHistoryEntry,
  SeriesCurationState,
  SeriesStatusRecord,
} from '../../core/types.ts';
import {
  inferLanguageCodeFromTitle,
  normalizeLanguageCode,
} from '../normalizers/LanguageCatalog.ts';
import { inferScanlator } from '../parsers/ScanlatorInferrer.ts';
import type { MissingInfoReport } from './MissingInfoAuditor.ts';
import { buildMemberSetKey } from './SeriesMergePlanner.ts';
import type { ChapterSplitBackup, PipelineChapterDraft } from './types.ts';

export type PreflightCheckId =
  | 'languages'
  | 'chapter-numbers'
  | 'scanlators'
  | 'borderline'
  | 'missing-info'
  | 'cover-title'
  | 'complete-editions';

export interface PreflightCheckItem {
  id: PreflightCheckId;
  label: string;
  passed: boolean;
  detail: string;
}

export interface SeriesPreflightReport {
  passed: boolean;
  checks: PreflightCheckItem[];
  failingChecks: PreflightCheckItem[];
}

export interface ResolvedSeriesStatus {
  memberKey: string;
  state: SeriesCurationState;
  /** True when status === 'done' but current series fingerprint no longer matches verifiedFingerprint */
  isStale: boolean;
  record?: SeriesStatusRecord;
}

export interface ProbableCompleteEditionInfo {
  entryId: string;
  chapterId?: string;
  title: string;
  pageCount: number;
  siblingSumPages: number;
  reason: string;
  isSplit: boolean;
  isMarkedIntentional: boolean;
}

export type UnmergeMode = 'restore-snapshot' | 'return-auto' | 'separate-all';

export interface UnmergeComputationResult {
  nextOverrides: ChapterGroupingOverrides;
  restoredSessionEdits?: Record<string, unknown>;
  usedSnapshotLabel?: string;
}

export interface RelatedSeriesCandidate {
  series: ArtistSeriesGroup;
  score: number;
  reasons: string[];
  sharedTags: string[];
}

export interface TitleDiffToken {
  text: string;
  status: 'shared' | 'unique';
}

export interface LanguageLaneRow {
  chapterKey: string;
  chapterSortValue: number;
  cells: Record<string, PipelineChapterDraft[]>;
  hasDuplicateInLane: boolean;
  missingLanguages: string[];
}

export interface LanguageLaneMatrix {
  languages: string[];
  rows: LanguageLaneRow[];
  duplicateIssues: string[];
  gapNumbers: number[];
}

export interface SplitStandaloneConflict {
  chapterNumber: string;
  splitChapter: PipelineChapterDraft;
  existingChapter: PipelineChapterDraft;
}

const COMPLETE_EDITION_TITLE_RE =
  /(?:総集編|全集|まとめ|合本|complete\s+edition|complete\s+collection|omnibus|compilation|anthology|full\s+collection|\bch\.?\s*00\b)/i;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic verification fingerprint for a series covering:
 * - Sorted member entry IDs
 * - Resolved chapter numbers, normalized languages, scanlators & chapter types
 * - Active page-split boundaries (startPage..endPage)
 */
export function computeSeriesVerificationFingerprint(
  series: ArtistSeriesGroup,
  chapters: PipelineChapterDraft[],
  splitBackups: ChapterSplitBackup[] = []
): string {
  const memberIds = Array.from(new Set(series.chapters.map((c) => c.entryId))).sort((a, b) =>
    a.localeCompare(b)
  );
  const chapterTokens = chapters
    .map((ch) => {
      const segRanges = ch.segments
        .map((s) =>
          s.pageRange ? `${s.pageRange.startPage}-${s.pageRange.endPage}` : String(s.pageCount ?? 0)
        )
        .sort()
        .join(',');
      return [
        (ch.chapterNumber || '').trim(),
        normalizeLanguageCode(ch.language, ''),
        (ch.scanlationGroup || '').trim().toLowerCase(),
        ch.chapterType ?? '',
        segRanges,
      ].join(':');
    })
    .sort((a, b) => a.localeCompare(b));

  const splitTokens = splitBackups
    .map((b) =>
      b.proposals.map((p) => `${p.chapterNumber}@${p.startPage}-${p.endPage}`).join(',')
    )
    .sort((a, b) => a.localeCompare(b));

  const canonicalPayload = JSON.stringify({
    m: memberIds,
    c: chapterTokens,
    s: splitTokens,
  });
  return `fp:${memberIds.length}:${chapters.length}:${fnv1aHex(canonicalPayload)}`;
}

/**
 * Resolves a series's stored status record (matching by exact member-set key first, then
 * best member overlap like seriesCustomizations) and evaluates whether a 'done' badge has gone stale.
 */
export function resolveSeriesStatusRecord(
  series: ArtistSeriesGroup,
  seriesStatuses: Record<string, SeriesStatusRecord> | undefined,
  currentFingerprint: string,
  isExcludedFlag = false
): ResolvedSeriesStatus {
  const memberIds = series.chapters.map((c) => c.entryId);
  const memberKey = buildMemberSetKey(memberIds);

  if (isExcludedFlag) {
    return {
      memberKey,
      state: 'excluded',
      isStale: false,
      record: seriesStatuses?.[memberKey],
    };
  }

  if (!seriesStatuses) {
    return { memberKey, state: 'todo', isStale: false };
  }

  let matched: SeriesStatusRecord | undefined = seriesStatuses[memberKey];
  if (!matched && memberIds.length > 0) {
    const memberSet = new Set(memberIds);
    let bestOverlap = 0;
    let bestUpdated = '';
    for (const rec of Object.values(seriesStatuses)) {
      if (!rec?.memberIds?.length) continue;
      let overlap = 0;
      for (const id of rec.memberIds) {
        if (memberSet.has(id)) overlap += 1;
      }
      if (overlap === 0) continue;
      if (overlap > bestOverlap || (overlap === bestOverlap && rec.updatedAt > bestUpdated)) {
        bestOverlap = overlap;
        bestUpdated = rec.updatedAt;
        matched = rec;
      }
    }
  }

  if (!matched) {
    return { memberKey, state: 'todo', isStale: false };
  }

  const isStale =
    matched.status === 'done' &&
    Boolean(matched.verifiedFingerprint) &&
    matched.verifiedFingerprint !== currentFingerprint;

  return {
    memberKey,
    state: matched.status,
    isStale,
    record: matched,
  };
}

/**
 * Detects probable complete editions / compilations inside a series using:
 * 1. Explicit compilation metadata (`chapterKind === 'compilation'`, `ch. 00`, or title markers like 総集編)
 * 2. Page-count ratio vs. sum of known standalone sibling chapters (>= 85% of sum when >= 2 siblings exist)
 */
export function detectProbableCompleteEditions(
  series: ArtistSeriesGroup,
  chapters: PipelineChapterDraft[],
  splitBackups: ChapterSplitBackup[] = [],
  intentionalIds: string[] = []
): ProbableCompleteEditionInfo[] {
  const intentionalSet = new Set(intentionalIds);
  const splitOriginIds = new Set<string>();
  for (const b of splitBackups) {
    splitOriginIds.add(b.originalChapter.id);
    for (const seg of b.originalChapter.segments) {
      if (seg.sourceId) splitOriginIds.add(seg.sourceId);
    }
  }

  // Sum pages of non-compilation standalone chapters
  const standalonePages: Array<{ entryId: string; pages: number }> = [];
  for (const ch of series.chapters) {
    const pages = ch.entry.pageCount ?? 0;
    const isMarkedComp =
      ch.chapterKind === 'compilation' ||
      COMPLETE_EDITION_TITLE_RE.test(ch.entry.displayTitle) ||
      COMPLETE_EDITION_TITLE_RE.test(ch.chapterTitle || '');
    if (!isMarkedComp && pages > 0) {
      standalonePages.push({ entryId: ch.entryId, pages });
    }
  }
  const siblingSumPages = standalonePages.reduce((sum, item) => sum + item.pages, 0);

  const detected: ProbableCompleteEditionInfo[] = [];
  const seen = new Set<string>();

  for (const ch of series.chapters) {
    const pages = ch.entry.pageCount ?? 0;
    const title = ch.entry.displayTitle || ch.chapterTitle || '';
    const titleHit = COMPLETE_EDITION_TITLE_RE.test(title) || ch.chapterKind === 'compilation';
    const matchingDraft = chapters.find(
      (d) =>
        d.id === `ch-${ch.entryId}` ||
        d.id.startsWith(`ch-${ch.entryId}-`) ||
        d.chapterType === 'complete'
    );
    const ch00Hit =
      matchingDraft?.chapterNumber.trim() === '00' || matchingDraft?.chapterType === 'complete';

    const otherSiblings = standalonePages.filter((s) => s.entryId !== ch.entryId);
    const otherSum = otherSiblings.reduce((sum, item) => sum + item.pages, 0);
    const pageCountHit =
      otherSiblings.length >= 2 && otherSum >= 30 && pages >= Math.round(otherSum * 0.85);

    if (!titleHit && !ch00Hit && !pageCountHit) continue;
    if (seen.has(ch.entryId)) continue;
    seen.add(ch.entryId);

    const reasons: string[] = [];
    if (titleHit) reasons.push('compilation title marker');
    if (ch00Hit) reasons.push('Ch. 00 / Complete type');
    if (pageCountHit) reasons.push(`${pages}p matches sum of ${otherSiblings.length} chapters (${otherSum}p)`);

    const isSplit =
      splitOriginIds.has(`ch-${ch.entryId}`) ||
      splitOriginIds.has(`bundle-origin-${ch.entryId}`) ||
      ch.entry.editions.some((e) => splitOriginIds.has(e.sourceId)) ||
      splitBackups.some(
        (b) =>
          b.originalChapter.id === `ch-${ch.entryId}` ||
          b.originalChapter.id.startsWith(`ch-${ch.entryId}-`) ||
          b.originalChapter.id === `bundle-origin-${ch.entryId}`
      );

    detected.push({
      entryId: ch.entryId,
      chapterId: matchingDraft?.id,
      title,
      pageCount: pages,
      siblingSumPages: otherSum || siblingSumPages,
      reason: reasons.join(' · '),
      isSplit,
      isMarkedIntentional:
        intentionalSet.has(ch.entryId) ||
        Boolean(matchingDraft && intentionalSet.has(matchingDraft.id)),
    });
  }

  // Also inspect explicit series bundles if not already included
  for (const bundle of series.bundles ?? []) {
    if (seen.has(bundle.entryId)) continue;
    seen.add(bundle.entryId);
    const isSplit = splitBackups.some(
      (b) =>
        b.originalChapter.id === `bundle-origin-${bundle.entryId}` ||
        b.originalChapter.id === `ch-${bundle.entryId}`
    );
    detected.push({
      entryId: bundle.entryId,
      title: bundle.entry.displayTitle,
      pageCount: bundle.entry.pageCount ?? 0,
      siblingSumPages,
      reason: `${bundle.label} (${bundle.spanSummary})`,
      isSplit,
      isMarkedIntentional: intentionalSet.has(bundle.entryId),
    });
  }

  return detected;
}

/**
 * Parses chapter numbers and detects duplicates within the same language lane + integer gaps.
 */
export function detectChapterDuplicatesAndGaps(chapters: PipelineChapterDraft[]): {
  unresolvedNumbers: string[];
  duplicateIssues: string[];
  gapNumbers: number[];
} {
  const unresolvedNumbers: string[] = [];
  const seenPerLang = new Map<string, number>();
  const duplicateSet = new Set<string>();
  const integerNumbers = new Set<number>();

  for (const ch of chapters) {
    const raw = (ch.chapterNumber || '').trim();
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) {
      unresolvedNumbers.push(ch.title || ch.id);
      continue;
    }
    const lang = normalizeLanguageCode(ch.language, 'unknown');
    const scanlator = (ch.scanlationGroup || '').trim().toLowerCase();
    // Different scanlators for the same chapter + language are permitted (multi-scanlator support),
    // while identical chapter + language + same/empty scanlator is flagged as a duplicate.
    const dupKey = `${raw}::${lang}::${scanlator}`;
    const prev = seenPerLang.get(dupKey) ?? 0;
    if (prev >= 1) {
      duplicateSet.add(`Ch. ${raw} (${lang.toUpperCase()})`);
    }
    seenPerLang.set(dupKey, prev + 1);

    const parsed = Number.parseFloat(raw);
    if (Number.isInteger(parsed) && parsed >= 1) {
      integerNumbers.add(parsed);
    }
  }

  const gapNumbers: number[] = [];
  if (integerNumbers.size >= 2) {
    const sorted = Array.from(integerNumbers).sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    // Cap gap scan so an outlier like Ch. 999 doesn't blow up the list
    if (max - min <= 100) {
      for (let n = min; n <= max; n += 1) {
        if (!integerNumbers.has(n)) {
          gapNumbers.push(n);
        }
      }
    }
  }

  return {
    unresolvedNumbers,
    duplicateIssues: Array.from(duplicateSet),
    gapNumbers,
  };
}

/**
 * Automatic 7-point Preflight Checklist evaluated on every series.
 */
export function evaluateSeriesPreflight(params: {
  series: ArtistSeriesGroup;
  chapters: PipelineChapterDraft[];
  effectiveTitle: string;
  effectiveCoverUrl: string | null | undefined;
  hasLocalCover?: boolean;
  missingReport?: MissingInfoReport;
  borderlineLinks?: BorderlineLinkCandidate[];
  splitBackups?: ChapterSplitBackup[];
  intentionalCompleteEditionIds?: string[];
}): SeriesPreflightReport {
  const {
    series,
    chapters,
    effectiveTitle,
    effectiveCoverUrl,
    hasLocalCover = false,
    missingReport,
    borderlineLinks = [],
    splitBackups = [],
    intentionalCompleteEditionIds = [],
  } = params;

  const memberSet = new Set(series.chapters.map((c) => c.entryId));

  // 1. Every chapter has a language
  const missingLangCount = chapters.filter(
    (ch) => !ch.language || !ch.language.trim() || ch.language.toLowerCase() === 'unknown'
  ).length;
  const langPassed = chapters.length > 0 && missingLangCount === 0;

  // 2. Chapter numbers resolve, with no duplicates or gaps
  const { unresolvedNumbers, duplicateIssues, gapNumbers } = detectChapterDuplicatesAndGaps(chapters);
  const numbersPassed =
    chapters.length > 0 &&
    unresolvedNumbers.length === 0 &&
    duplicateIssues.length === 0 &&
    gapNumbers.length === 0;
  const numberDetails: string[] = [];
  if (chapters.length === 0) numberDetails.push('No chapters present');
  if (unresolvedNumbers.length > 0) numberDetails.push(`${unresolvedNumbers.length} unresolved`);
  if (duplicateIssues.length > 0) numberDetails.push(`Duplicates: ${duplicateIssues.slice(0, 3).join(', ')}`);
  if (gapNumbers.length > 0) numberDetails.push(`Missing Ch. ${gapNumbers.slice(0, 5).join(', ')}`);

  // 3. Scanlator is set or inferred (Japanese raws exempt per MissingInfoAuditor rules)
  const missingScanlatorCount = chapters.filter((ch) => {
    if (normalizeLanguageCode(ch.language, '') === 'ja') return false;
    return !ch.scanlationGroup?.trim();
  }).length;
  const scanlatorPassed = missingScanlatorCount === 0;

  // 4. No pending borderline links touching this series
  const pendingBorderlineForSeries = borderlineLinks.filter(
    (c) =>
      c.status === 'pending' &&
      (memberSet.has(c.leftEntryId) || memberSet.has(c.rightEntryId))
  );
  const borderlinePassed = pendingBorderlineForSeries.length === 0;

  // 5. MissingInfoAuditor reports nothing
  const missingInfoPassed = !missingReport || !missingReport.hasMissing;

  // 6. Cover and title are chosen
  const hasTitle = Boolean(effectiveTitle && effectiveTitle.trim());
  const hasCover = Boolean(hasLocalCover || (effectiveCoverUrl && effectiveCoverUrl.trim()));
  const coverTitlePassed = hasTitle && hasCover;

  // 7. Complete editions are either split or marked intentional
  const completeEditions = detectProbableCompleteEditions(
    series,
    chapters,
    splitBackups,
    intentionalCompleteEditionIds
  );
  const unaddressedCompilations = completeEditions.filter(
    (ce) => !ce.isSplit && !ce.isMarkedIntentional
  );
  const completeEditionPassed = unaddressedCompilations.length === 0;

  const checks: PreflightCheckItem[] = [
    {
      id: 'languages',
      label: 'Every chapter has a language',
      passed: langPassed,
      detail: langPassed
        ? `All ${chapters.length} chapter${chapters.length === 1 ? '' : 's'} tagged`
        : chapters.length === 0
          ? 'No chapters in series'
          : `${missingLangCount} chapter${missingLangCount === 1 ? '' : 's'} missing language`,
    },
    {
      id: 'chapter-numbers',
      label: 'Chapter numbers clean (no duplicates or gaps)',
      passed: numbersPassed,
      detail: numbersPassed ? 'Sequential with no conflicts' : numberDetails.join(' · '),
    },
    {
      id: 'scanlators',
      label: 'Scanlator set or inferred',
      passed: scanlatorPassed,
      detail: scanlatorPassed
        ? 'All translated chapters credited'
        : `${missingScanlatorCount} non-Japanese chapter${missingScanlatorCount === 1 ? '' : 's'} missing scanlator`,
    },
    {
      id: 'borderline',
      label: 'No pending borderline links',
      passed: borderlinePassed,
      detail: borderlinePassed
        ? 'No unresolved link suggestions'
        : `${pendingBorderlineForSeries.length} pending link suggestion${pendingBorderlineForSeries.length === 1 ? '' : 's'}`,
    },
    {
      id: 'missing-info',
      label: 'MissingInfoAuditor reports nothing',
      passed: missingInfoPassed,
      detail: missingInfoPassed
        ? 'All audited metadata fields present'
        : `Missing: ${missingReport?.items.map((i) => i.label).join(', ')}`,
    },
    {
      id: 'cover-title',
      label: 'Cover and title chosen',
      passed: coverTitlePassed,
      detail: coverTitlePassed
        ? 'Cover artwork & title ready'
        : !hasTitle && !hasCover
          ? 'Missing title and cover'
          : !hasTitle
            ? 'Missing series title'
            : 'Missing cover artwork',
    },
    {
      id: 'complete-editions',
      label: 'Complete editions split or marked intentional',
      passed: completeEditionPassed,
      detail: completeEditionPassed
        ? completeEditions.length > 0
          ? `${completeEditions.length} complete edition${completeEditions.length === 1 ? '' : 's'} resolved`
          : 'No unsplit compilations detected'
        : `${unaddressedCompilations.length} probable complete edition${unaddressedCompilations.length === 1 ? '' : 's'} unsplit`,
    },
  ];

  const failingChecks = checks.filter((c) => !c.passed);
  return {
    passed: failingChecks.length === 0,
    checks,
    failingChecks,
  };
}

/**
 * Computes the overrides & optional session edits restoration for the 3 Unmerge actions:
 * - 'restore-snapshot': restores the most recent history snapshot touching this series's members
 * - 'return-auto': drops forced merge groups touching these members so automatic grouping resumes
 * - 'separate-all': drops forced merge groups and adds all members to forcedSplits
 */
export function computeUnmergeAction(
  currentOverrides: ChapterGroupingOverrides,
  series: ArtistSeriesGroup,
  mode: UnmergeMode,
  artistHistory: CurationHistoryEntry[] = []
): UnmergeComputationResult {
  const memberIds = series.chapters.map((c) => c.entryId);
  const memberSet = new Set(memberIds);

  if (mode === 'restore-snapshot') {
    for (let i = artistHistory.length - 1; i >= 0; i -= 1) {
      const entry = artistHistory[i];
      const touches =
        entry.affectedMemberIds?.some((id) => memberSet.has(id)) ||
        entry.overridesBefore.forcedMerges.some((g) => g.some((id) => memberSet.has(id)));
      if (touches) {
        return {
          nextOverrides: entry.overridesBefore,
          restoredSessionEdits: entry.sessionEditsBefore,
          usedSnapshotLabel: entry.label,
        };
      }
    }
    // Fallback if no matching snapshot exists: return to automatic grouping
    return computeUnmergeAction(currentOverrides, series, 'return-auto', []);
  }

  const nextForcedMerges = currentOverrides.forcedMerges
    .map((group) => group.filter((id) => !memberSet.has(id)))
    .filter((group) => group.length >= 2);

  const nextCustomizations = { ...(currentOverrides.seriesCustomizations ?? {}) };
  const exactKey = buildMemberSetKey(memberIds);
  delete nextCustomizations[exactKey];

  if (mode === 'return-auto') {
    const nextForcedSplits = currentOverrides.forcedSplits.filter((id) => !memberSet.has(id));
    return {
      nextOverrides: {
        ...currentOverrides,
        forcedMerges: nextForcedMerges,
        forcedSplits: nextForcedSplits,
        ...(Object.keys(nextCustomizations).length > 0
          ? { seriesCustomizations: nextCustomizations }
          : { seriesCustomizations: undefined }),
      },
    };
  }

  // 'separate-all'
  const nextForcedSplits = Array.from(
    new Set([...currentOverrides.forcedSplits, ...memberIds])
  );
  return {
    nextOverrides: {
      ...currentOverrides,
      forcedMerges: nextForcedMerges,
      forcedSplits: nextForcedSplits,
      ...(Object.keys(nextCustomizations).length > 0
        ? { seriesCustomizations: nextCustomizations }
        : { seriesCustomizations: undefined }),
    },
  };
}

function tokenizeTitleForMatch(title: string): string[] {
  return (title || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^(?:vol|ch|chapter|part|ep|episode|the|and|for|with|\d+)$/.test(t));
}

export function normalizeBaseTitleStem(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ')
    .replace(/(?:vol\.?|ch\.?|chapter|part|ep\.?|episode|#|第)\s*\d+(?:\.\d+)?/gi, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Finds all series sharing the same normalized base title stem ("Select all with this base title").
 */
export function findSeriesWithSameBaseTitle(
  target: ArtistSeriesGroup,
  allSeries: ArtistSeriesGroup[]
): ArtistSeriesGroup[] {
  const stem = normalizeBaseTitleStem(target.baseTitle);
  if (!stem) return [target];
  return allSeries.filter((s) => {
    if (s.id === target.id) return true;
    const otherStem = normalizeBaseTitleStem(s.baseTitle);
    if (!otherStem) return false;
    return otherStem === stem || (stem.length >= 5 && (otherStem.includes(stem) || stem.includes(otherStem)));
  });
}

/**
 * Ranks related / similar series for "Select similar" and the drawer's "Find related" panel.
 */
export function findSimilarSeries(
  target: ArtistSeriesGroup,
  allSeries: ArtistSeriesGroup[],
  limit = 10
): RelatedSeriesCandidate[] {
  const targetTokens = new Set(tokenizeTitleForMatch(target.baseTitle));
  const targetStem = normalizeBaseTitleStem(target.baseTitle);
  const targetTags = new Set(target.mergedTags.map((t) => t.toLowerCase()));
  const targetYear = target.releaseDate?.slice(0, 4);

  const ranked: RelatedSeriesCandidate[] = [];

  for (const cand of allSeries) {
    if (cand.id === target.id) continue;
    const candTokens = new Set(tokenizeTitleForMatch(cand.baseTitle));
    const candStem = normalizeBaseTitleStem(cand.baseTitle);

    let sharedTokenCount = 0;
    for (const tok of targetTokens) {
      if (candTokens.has(tok)) sharedTokenCount += 1;
    }
    const unionTokens = targetTokens.size + candTokens.size - sharedTokenCount;
    const titleJaccard = unionTokens > 0 ? sharedTokenCount / unionTokens : 0;

    const stemHit =
      Boolean(targetStem && candStem) &&
      (targetStem === candStem ||
        (targetStem.length >= 5 && candStem.includes(targetStem)) ||
        (candStem.length >= 5 && targetStem.includes(candStem)));

    const sharedTags = cand.mergedTags.filter((t) => targetTags.has(t.toLowerCase()));
    const tagScore =
      targetTags.size > 0 && cand.mergedTags.length > 0
        ? Math.min(1, sharedTags.length / Math.max(3, Math.min(targetTags.size, cand.mergedTags.length)))
        : 0;

    const candYear = cand.releaseDate?.slice(0, 4);
    const sameYear = Boolean(targetYear && candYear && targetYear === candYear);

    const score = Math.min(
      0.99,
      (stemHit ? 0.52 : 0) + titleJaccard * 0.45 + tagScore * 0.22 + (sameYear ? 0.06 : 0)
    );

    if (score < 0.22) continue;

    const reasons: string[] = [];
    if (stemHit) reasons.push('matching base title');
    else if (sharedTokenCount > 0) reasons.push(`${sharedTokenCount} shared title words`);
    if (sharedTags.length > 0) reasons.push(`${sharedTags.length} shared tags`);
    if (sameYear) reasons.push(`same year (${targetYear})`);

    ranked.push({
      series: cand,
      score,
      reasons,
      sharedTags: sharedTags.slice(0, 6),
    });
  }

  return ranked.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Produces word-level title diff tokens for side-by-side comparison in the Suggestions Inbox.
 */
export function computeTitleDiffTokens(
  leftTitle: string,
  rightTitle: string
): { left: TitleDiffToken[]; right: TitleDiffToken[] } {
  const splitWords = (s: string) => (s || '').trim().split(/\s+/).filter(Boolean);
  const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

  const leftWords = splitWords(leftTitle);
  const rightWords = splitWords(rightTitle);
  const leftNormSet = new Set(leftWords.map(norm).filter(Boolean));
  const rightNormSet = new Set(rightWords.map(norm).filter(Boolean));

  return {
    left: leftWords.map((text) => ({
      text,
      status: rightNormSet.has(norm(text)) ? 'shared' : 'unique',
    })),
    right: rightWords.map((text) => ({
      text,
      status: leftNormSet.has(norm(text)) ? 'shared' : 'unique',
    })),
  };
}

/**
 * Evaluates and applies enabled global + artist-scoped ClassificationRules to a list of chapters.
 */
export function applyClassificationRulesToChapters(
  chapters: PipelineChapterDraft[],
  rules: ClassificationRule[],
  artistKey?: string
): {
  chapters: PipelineChapterDraft[];
  appliedCount: number;
  matchedRuleIds: string[];
} {
  const applicable = rules.filter((r) => {
    if (!r.enabled) return false;
    if (r.scope === 'global') return true;
    if (!artistKey || !r.artistKey) return false;
    return r.artistKey.toLowerCase() === artistKey.toLowerCase();
  });

  if (applicable.length === 0) {
    return { chapters, appliedCount: 0, matchedRuleIds: [] };
  }

  let appliedCount = 0;
  const matchedRuleSet = new Set<string>();

  const nextChapters = chapters.map((ch) => {
    let updated = ch;
    let changed = false;

    const titleHaystack = [
      ch.title,
      ...ch.segments.map((s) => s.rawTitle || s.title || ''),
    ]
      .filter(Boolean)
      .join(' ');
    const sourceHaystack = ch.segments
      .map((s) => `${s.sourceType} ${s.sourceUrl || ''}`)
      .join(' ');
    const scanlatorHaystack = ch.scanlationGroup || '';

    for (const rule of applicable) {
      const targetText =
        rule.matchField === 'source'
          ? sourceHaystack
          : rule.matchField === 'scanlator'
            ? scanlatorHaystack
            : titleHaystack;
      if (!targetText) continue;

      let matched = false;
      if (rule.operator === 'contains') {
        matched = targetText.toLowerCase().includes(rule.pattern.toLowerCase());
      } else if (rule.operator === 'equals') {
        matched = targetText.trim().toLowerCase() === rule.pattern.trim().toLowerCase();
      } else if (rule.operator === 'regex') {
        try {
          matched = new RegExp(rule.pattern, 'i').test(targetText);
        } catch {
          matched = false;
        }
      }

      if (!matched) continue;
      matchedRuleSet.add(rule.id);

      const patch: Partial<PipelineChapterDraft> = {};
      if (rule.actions.language) {
        const nextLang = normalizeLanguageCode(rule.actions.language, updated.language);
        if (nextLang !== updated.language) patch.language = nextLang;
      }
      if (rule.actions.scanlator !== undefined && rule.actions.scanlator !== updated.scanlationGroup) {
        patch.scanlationGroup = rule.actions.scanlator;
      }
      if (rule.actions.chapterType && rule.actions.chapterType !== updated.chapterType) {
        patch.chapterType = rule.actions.chapterType;
      }

      if (Object.keys(patch).length > 0) {
        updated = { ...updated, ...patch };
        changed = true;
      }
    }

    if (changed) appliedCount += 1;
    return updated;
  });

  return {
    chapters: nextChapters,
    appliedCount,
    matchedRuleIds: Array.from(matchedRuleSet),
  };
}

/**
 * Infers language & scanlator suggestions with confidence for one-click "Accept all inferred".
 */
export function inferChapterClassifications(chapter: PipelineChapterDraft): {
  suggestedLanguage?: string;
  languageConfidence: number;
  suggestedScanlator?: string;
  scanlatorConfidence: number;
  suggestedType?: ChapterTypeKind;
} {
  const combinedTitle = [
    chapter.title,
    ...chapter.segments.map((s) => s.rawTitle || s.title || ''),
  ]
    .filter(Boolean)
    .join(' ');

  const inferredLang = inferLanguageCodeFromTitle(combinedTitle);
  const segLang = chapter.segments.find((s) => s.language)?.language;
  const suggestedLanguage =
    inferredLang || (segLang ? normalizeLanguageCode(segLang, '') : undefined) || undefined;
  const languageConfidence = inferredLang ? 0.92 : segLang ? 0.78 : 0;

  const confidenceToScore = (conf?: 'high' | 'medium' | 'low' | number): number => {
    if (typeof conf === 'number') return conf;
    if (conf === 'high') return 0.92;
    if (conf === 'medium') return 0.75;
    if (conf === 'low') return 0.45;
    return 0;
  };

  const existingCandidate =
    chapter.scanlatorCandidates?.[0] ||
    chapter.segments.find((s) => s.scanlatorCandidates?.length)?.scanlatorCandidates?.[0];
  let suggestedScanlator =
    existingCandidate?.name ||
    chapter.segments.find((s) => s.inferredScanlator)?.inferredScanlator;
  let scanlatorConfidence = existingCandidate
    ? confidenceToScore(existingCandidate.confidence)
    : suggestedScanlator
      ? 0.75
      : 0;

  if (!suggestedScanlator && combinedTitle) {
    const inferred = inferScanlator({
      rawTitle: combinedTitle,
      uploader: chapter.segments.find((s) => s.uploader)?.uploader,
      language: suggestedLanguage || chapter.language,
    });
    if (inferred.inferredName) {
      suggestedScanlator = inferred.inferredName;
      scanlatorConfidence = confidenceToScore(inferred.candidates[0]?.confidence ?? 'medium');
    }
  }

  let suggestedType: ChapterTypeKind | undefined;
  if (
    chapter.chapterNumber.trim() === '00' ||
    COMPLETE_EDITION_TITLE_RE.test(combinedTitle)
  ) {
    suggestedType = 'complete';
  } else if (/(?:extra|omake|bonus|epilogue|prologue|afterword|番外編|おまけ)/i.test(combinedTitle)) {
    suggestedType = 'extra';
  } else if (/(?:\bvol\.?\s*\d+|\bvolume\s*\d+|単行本)/i.test(combinedTitle)) {
    suggestedType = 'volume';
  } else {
    suggestedType = 'chapter';
  }

  return {
    suggestedLanguage,
    languageConfidence,
    suggestedScanlator,
    scanlatorConfidence,
    suggestedType,
  };
}

/**
 * Builds the Language-Lane Matrix (rows = chapter numbers, columns = languages)
 * so missing translations show up as visible gap cells and duplicates stand out immediately.
 */
export function buildLanguageLaneMatrix(chapters: PipelineChapterDraft[]): LanguageLaneMatrix {
  const langSet = new Set<string>();
  const byChapter = new Map<string, PipelineChapterDraft[]>();

  for (const ch of chapters) {
    const lang = normalizeLanguageCode(ch.language, 'unknown');
    langSet.add(lang);
    const key = (ch.chapterNumber || '').trim() || '?';
    const list = byChapter.get(key) ?? [];
    list.push(ch);
    byChapter.set(key, list);
  }

  const languages = Array.from(langSet).sort((a, b) => {
    if (a === 'en') return -1;
    if (b === 'en') return 1;
    if (a === 'ja') return -1;
    if (b === 'ja') return 1;
    return a.localeCompare(b);
  });

  const rows: LanguageLaneRow[] = Array.from(byChapter.entries())
    .map(([chapterKey, list]) => {
      const cells: Record<string, PipelineChapterDraft[]> = {};
      let hasDuplicateInLane = false;
      const missingLanguages: string[] = [];

      for (const lang of languages) {
        const items = list.filter((c) => normalizeLanguageCode(c.language, 'unknown') === lang);
        cells[lang] = items;
        if (items.length === 0) {
          missingLanguages.push(lang);
        } else if (items.length > 1) {
          // Flag duplicate only if same scanlator repeats
          const scanlators = items.map((i) => (i.scanlationGroup || '').trim().toLowerCase());
          if (new Set(scanlators).size < scanlators.length) {
            hasDuplicateInLane = true;
          }
        }
      }

      const sortVal =
        chapterKey === '00' || chapterKey === '0'
          ? -1
          : Number.isFinite(Number.parseFloat(chapterKey))
            ? Number.parseFloat(chapterKey)
            : Number.POSITIVE_INFINITY;

      return {
        chapterKey,
        chapterSortValue: sortVal,
        cells,
        hasDuplicateInLane,
        missingLanguages,
      };
    })
    .sort((a, b) => a.chapterSortValue - b.chapterSortValue || a.chapterKey.localeCompare(b.chapterKey));

  const { duplicateIssues, gapNumbers } = detectChapterDuplicatesAndGaps(chapters);

  return {
    languages,
    rows,
    duplicateIssues,
    gapNumbers,
  };
}

/**
 * Finds collisions between newly split compilation chapters and existing standalone chapters
 * so the user can choose which version to keep per chapter number without creating duplicates.
 */
export function findSplitStandaloneConflicts(
  splitChapters: PipelineChapterDraft[],
  existingChapters: PipelineChapterDraft[]
): SplitStandaloneConflict[] {
  const conflicts: SplitStandaloneConflict[] = [];
  for (const splitCh of splitChapters) {
    const splitNum = (splitCh.chapterNumber || '').trim();
    const splitLang = normalizeLanguageCode(splitCh.language, 'en');
    if (!splitNum) continue;
    const match = existingChapters.find((ex) => {
      if (ex.id === splitCh.id) return false;
      const exNum = (ex.chapterNumber || '').trim();
      const exLang = normalizeLanguageCode(ex.language, 'en');
      return exNum === splitNum && exLang === splitLang;
    });
    if (match) {
      conflicts.push({
        chapterNumber: splitNum,
        splitChapter: splitCh,
        existingChapter: match,
      });
    }
  }
  return conflicts;
}
