import type {
  ArtistSeriesGroup,
  ChapterGroupingOverrides,
  ResolvedChapterItem,
  SeriesCustomizationOverride,
} from '../../core/types.ts';

export type MergeSeriesDisposition = 'keep' | 'delete';
export type MergeSortMode = 'chronological-asc' | 'chronological-desc' | 'chapter-number';

export interface MergeCoverOption {
  url: string;
  label: string;
  sourceSeriesId: string;
}

export interface MergeChapterItem {
  entryId: string;
  chapterNumber: string;
  originalChapterNumber: string;
  title: string;
  chapterLabel: string;
  languages: string[];
  releaseDate: string | null;
  pageCount?: number;
  coverUrl: string | null;
  isCompilation: boolean;
  originSeriesId: string;
  originSeriesTitle: string;
}

export interface MergeSeriesLane {
  id: string;
  baseTitle: string;
  customTitle: string;
  disposition: MergeSeriesDisposition;
  selectedCoverUrl: string | null;
  releaseDate: string | null;
  latestReleaseDate: string | null;
  chapters: MergeChapterItem[];
}

export interface MergePlanImpactSummary {
  keptSeriesCount: number;
  keptWithChaptersCount: number;
  deletedSeriesCount: number;
  movedChapterCount: number;
  discardedChapterCount: number;
  canApply: boolean;
  validationMessage?: string;
}

function getChapterDisplayNumber(ch: ResolvedChapterItem): string {
  if (ch.chapterKind === 'compilation' && ch.selectedForCh00) return '00';
  if (ch.chapterNumberText && ch.chapterNumberText.trim()) return ch.chapterNumberText.trim();
  if (typeof ch.chapterNumber === 'number' && Number.isFinite(ch.chapterNumber)) {
    return String(ch.chapterNumber);
  }
  return '1';
}

/**
 * Builds the initial interactive lane state for the Series Merge Window from the selected series.
 * Default posture: first selected series is marked 'keep'; remaining series start as 'keep' too
 * when multiple series are selected, OR if the user wants to merge & delete they can toggle any
 * lane to 'delete' in one click. To make the most common merge-into-one workflow effortless while
 * supporting multi-series reorganization, we default the first series to 'keep' and additional
 * series to 'keep' as well unless toggled to 'delete'.
 */
export function buildInitialMergeLanes(
  selectedSeries: ArtistSeriesGroup[],
  resolvedCovers?: Record<string, string | null | undefined>
): {
  lanes: MergeSeriesLane[];
  allCoverOptions: MergeCoverOption[];
} {
  const seenCoverUrls = new Set<string>();
  const allCoverOptions: MergeCoverOption[] = [];

  const pushCover = (url: string | null | undefined, label: string, sourceSeriesId: string) => {
    const clean = url?.trim();
    if (!clean || !/^https?:\/\//i.test(clean) || seenCoverUrls.has(clean)) return;
    seenCoverUrls.add(clean);
    allCoverOptions.push({ url: clean, label, sourceSeriesId });
  };

  const lanes: MergeSeriesLane[] = selectedSeries.map((series) => {
    const seriesCover =
      series.coverUrl || resolvedCovers?.[series.primaryChapterId] || null;
    pushCover(seriesCover, `${series.baseTitle} (Series Cover)`, series.id);

    const chapters: MergeChapterItem[] = series.chapters.map((ch) => {
      const chNum = getChapterDisplayNumber(ch);
      const chCover = ch.entry.coverUrl || resolvedCovers?.[ch.entryId] || null;
      pushCover(chCover, `${ch.chapterLabel} · ${ch.entry.displayTitle}`, series.id);
      for (const ed of ch.entry.editions) {
        if (ed.coverUrl) {
          pushCover(ed.coverUrl, `${ch.chapterLabel} (${ed.source})`, series.id);
        }
      }

      return {
        entryId: ch.entryId,
        chapterNumber: chNum,
        originalChapterNumber: chNum,
        title: ch.chapterTitle || ch.entry.displayTitle,
        chapterLabel: ch.chapterLabel,
        languages: ch.entry.languages.length > 0 ? [...ch.entry.languages] : ['Unknown'],
        releaseDate: ch.entry.releaseDate ?? null,
        pageCount: ch.entry.pageCount,
        coverUrl: chCover,
        isCompilation: ch.chapterKind === 'compilation' || chNum === '00',
        originSeriesId: series.id,
        originSeriesTitle: series.baseTitle,
      };
    });

    return {
      id: series.id,
      baseTitle: series.baseTitle,
      customTitle: series.baseTitle,
      disposition: 'keep',
      selectedCoverUrl: seriesCover,
      releaseDate: series.releaseDate,
      latestReleaseDate: series.latestReleaseDate,
      chapters,
    };
  });

  return { lanes, allCoverOptions };
}

/**
 * Dynamically moves a single chapter from one series lane to another, preserving its chapter number.
 */
export function moveChapterBetweenLanes(
  lanes: MergeSeriesLane[],
  entryId: string,
  fromLaneId: string,
  toLaneId: string
): MergeSeriesLane[] {
  if (fromLaneId === toLaneId) return lanes;
  let movedChapter: MergeChapterItem | null = null;

  const stripped = lanes.map((lane) => {
    if (lane.id !== fromLaneId) return lane;
    const found = lane.chapters.find((ch) => ch.entryId === entryId);
    if (!found) return lane;
    movedChapter = found;
    return {
      ...lane,
      chapters: lane.chapters.filter((ch) => ch.entryId !== entryId),
    };
  });

  if (!movedChapter) return lanes;
  const chapterToInsert: MergeChapterItem = movedChapter;

  return stripped.map((lane) => {
    if (lane.id !== toLaneId) return lane;
    return {
      ...lane,
      chapters: [...lane.chapters, chapterToInsert],
    };
  });
}

/**
 * Moves every chapter from a source lane into a destination lane in one click.
 */
export function moveAllChaptersToLane(
  lanes: MergeSeriesLane[],
  fromLaneId: string,
  toLaneId: string
): MergeSeriesLane[] {
  if (fromLaneId === toLaneId) return lanes;
  const source = lanes.find((l) => l.id === fromLaneId);
  if (!source || source.chapters.length === 0) return lanes;

  const moving = [...source.chapters];
  return lanes.map((lane) => {
    if (lane.id === fromLaneId) {
      return { ...lane, chapters: [] };
    }
    if (lane.id === toLaneId) {
      return { ...lane, chapters: [...lane.chapters, ...moving] };
    }
    return lane;
  });
}

/**
 * Moves a chapter up or down inside its series lane without mutating its chapter number.
 */
export function reorderLaneChapter(
  lanes: MergeSeriesLane[],
  laneId: string,
  entryId: string,
  delta: -1 | 1
): MergeSeriesLane[] {
  return lanes.map((lane) => {
    if (lane.id !== laneId) return lane;
    const idx = lane.chapters.findIndex((c) => c.entryId === entryId);
    if (idx < 0) return lane;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= lane.chapters.length) return lane;
    const nextChapters = [...lane.chapters];
    const [item] = nextChapters.splice(idx, 1);
    nextChapters.splice(targetIdx, 0, item);
    return { ...lane, chapters: nextChapters };
  });
}

function parseSortableChapterNum(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === '00' || trimmed === '0') return -1;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/**
 * Sorts a lane's chapters chronologically (oldest->newest or newest->oldest) or by chapter number.
 * Keeps all existing chapter numbers untouched (auto-renumber is an explicit one-click action).
 */
export function sortLaneChapters(
  lanes: MergeSeriesLane[],
  laneId: string,
  mode: MergeSortMode
): MergeSeriesLane[] {
  return lanes.map((lane) => {
    if (lane.id !== laneId) return lane;
    const sorted = [...lane.chapters].sort((a, b) => {
      // Keep 00 Complete Edition compilations cleanly pinned at the top in chapter-number mode
      if (mode === 'chapter-number') {
        const na = parseSortableChapterNum(a.chapterNumber);
        const nb = parseSortableChapterNum(b.chapterNumber);
        if (na !== nb) return na - nb;
        const da = a.releaseDate || '9999-99-99';
        const db = b.releaseDate || '9999-99-99';
        if (da !== db) return da.localeCompare(db);
        return a.title.localeCompare(b.title);
      }

      if (mode === 'chronological-asc') {
        const da = a.releaseDate || '9999-99-99';
        const db = b.releaseDate || '9999-99-99';
        if (da !== db) return da.localeCompare(db);
        return parseSortableChapterNum(a.chapterNumber) - parseSortableChapterNum(b.chapterNumber);
      }

      // chronological-desc (newest first, missing dates at the end)
      const da = a.releaseDate || '';
      const db = b.releaseDate || '';
      if (da && !db) return -1;
      if (!da && db) return 1;
      if (da !== db) return db.localeCompare(da);
      return parseSortableChapterNum(a.chapterNumber) - parseSortableChapterNum(b.chapterNumber);
    });

    return { ...lane, chapters: sorted };
  });
}

/**
 * One-click Auto-Renumber: assigns sequential numbers (1, 2, 3...) matching the lane's
 * current display order while keeping 00 Complete Edition compilations at '00'.
 */
export function autoRenumberLaneChapters(
  lanes: MergeSeriesLane[],
  laneId: string
): MergeSeriesLane[] {
  return lanes.map((lane) => {
    if (lane.id !== laneId) return lane;
    let nextNum = 1;
    const renumbered = lane.chapters.map((ch) => {
      if (ch.isCompilation || ch.chapterNumber.trim() === '00') {
        return { ...ch, chapterNumber: '00' };
      }
      const assigned = String(nextNum);
      nextNum += 1;
      return { ...ch, chapterNumber: assigned };
    });
    return { ...lane, chapters: renumbered };
  });
}

/**
 * Computes the live pre-apply impact summary and validation state for the Merge Window footer.
 */
export function computeMergeImpactSummary(lanes: MergeSeriesLane[]): MergePlanImpactSummary {
  const keptLanes = lanes.filter((l) => l.disposition === 'keep');
  const deletedLanes = lanes.filter((l) => l.disposition === 'delete');
  const keptWithChapters = keptLanes.filter((l) => l.chapters.length > 0);

  let movedChapterCount = 0;
  for (const lane of keptLanes) {
    for (const ch of lane.chapters) {
      if (ch.originSeriesId !== lane.id) movedChapterCount += 1;
    }
  }

  let discardedChapterCount = 0;
  for (const lane of deletedLanes) {
    discardedChapterCount += lane.chapters.length;
  }

  if (keptLanes.length === 0) {
    return {
      keptSeriesCount: 0,
      keptWithChaptersCount: 0,
      deletedSeriesCount: deletedLanes.length,
      movedChapterCount,
      discardedChapterCount,
      canApply: false,
      validationMessage: 'At least one series must be marked Keep.',
    };
  }

  if (keptWithChapters.length === 0) {
    return {
      keptSeriesCount: keptLanes.length,
      keptWithChaptersCount: 0,
      deletedSeriesCount: deletedLanes.length,
      movedChapterCount,
      discardedChapterCount,
      canApply: false,
      validationMessage: 'Move at least one chapter into a kept series before applying.',
    };
  }

  return {
    keptSeriesCount: keptLanes.length,
    keptWithChaptersCount: keptWithChapters.length,
    deletedSeriesCount: deletedLanes.length,
    movedChapterCount,
    discardedChapterCount,
    canApply: true,
  };
}

/**
 * Compiles confirmed Merge Window lanes into updated disk-persistable ChapterGroupingOverrides:
 * - Kept lanes with >= 2 chapters become explicit forcedMerges; kept 1-chapter lanes become forcedSplits
 *   so they don't accidentally re-merge with sibling lanes on the next pass.
 * - Remaining chapters inside 'delete' lanes are added to `discardedEntryIds`.
 * - Each kept lane's chosen cover, chapter order, custom title, and chapter numbers are saved in
 *   `seriesCustomizations` keyed by its first (anchor) chapter entryId.
 */
export function applyMergeWindowPlan(
  currentOverrides: ChapterGroupingOverrides,
  lanes: MergeSeriesLane[]
): {
  nextOverrides: ChapterGroupingOverrides;
  primaryAnchorEntryId: string | null;
  discardedCount: number;
} {
  const impact = computeMergeImpactSummary(lanes);
  if (!impact.canApply) {
    throw new Error(impact.validationMessage || 'Merge plan is not valid to apply.');
  }

  const participatingEntryIds = new Set<string>();
  for (const lane of lanes) {
    for (const ch of lane.chapters) {
      participatingEntryIds.add(ch.entryId);
    }
  }

  // Strip participating entries from any older forcedMerges, forcedSplits, and seriesCustomizations
  const remainingForcedMerges: string[][] = [];
  for (const group of currentOverrides.forcedMerges) {
    const filtered = group.filter((id) => !participatingEntryIds.has(id));
    if (filtered.length >= 2) {
      remainingForcedMerges.push(filtered);
    }
  }

  const nextForcedSplits = new Set<string>(
    currentOverrides.forcedSplits.filter((id) => !participatingEntryIds.has(id))
  );

  const nextDiscarded = new Set<string>(
    (currentOverrides.discardedEntryIds ?? []).filter((id) => !participatingEntryIds.has(id))
  );

  const nextCustomizations: Record<string, SeriesCustomizationOverride> = {};
  for (const [key, val] of Object.entries(currentOverrides.seriesCustomizations ?? {})) {
    if (!participatingEntryIds.has(key)) {
      nextCustomizations[key] = val;
    }
  }

  let primaryAnchorEntryId: string | null = null;
  let discardedCount = 0;

  for (const lane of lanes) {
    if (lane.disposition === 'delete') {
      for (const ch of lane.chapters) {
        nextDiscarded.add(ch.entryId);
        discardedCount += 1;
      }
      continue;
    }

    // Kept lane
    const laneEntryIds = lane.chapters.map((c) => c.entryId);
    if (laneEntryIds.length === 0) continue;

    if (!primaryAnchorEntryId) {
      primaryAnchorEntryId = laneEntryIds[0];
    }

    if (laneEntryIds.length >= 2) {
      remainingForcedMerges.push(laneEntryIds);
    } else if (laneEntryIds.length === 1) {
      // Isolate single-chapter kept lane so automatic grouping doesn't re-absorb it
      nextForcedSplits.add(laneEntryIds[0]);
    }

    const chapterNumbers: Record<string, string> = {};
    for (const ch of lane.chapters) {
      const cleanNum = ch.chapterNumber.trim();
      if (cleanNum) {
        chapterNumbers[ch.entryId] = cleanNum;
      }
    }

    const custom: SeriesCustomizationOverride = {
      chapterOrder: laneEntryIds,
      ...(Object.keys(chapterNumbers).length > 0 ? { chapterNumbers } : {}),
      ...(lane.selectedCoverUrl !== undefined ? { coverUrl: lane.selectedCoverUrl } : {}),
      ...(lane.customTitle.trim() && lane.customTitle.trim() !== lane.baseTitle
        ? { title: lane.customTitle.trim() }
        : {}),
    };

    nextCustomizations[laneEntryIds[0]] = custom;
  }

  const nextOverrides: ChapterGroupingOverrides = {
    forcedMerges: remainingForcedMerges,
    forcedSplits: Array.from(nextForcedSplits),
    ...(nextDiscarded.size > 0 ? { discardedEntryIds: Array.from(nextDiscarded) } : {}),
    ...(Object.keys(nextCustomizations).length > 0
      ? { seriesCustomizations: nextCustomizations }
      : {}),
  };

  return {
    nextOverrides,
    primaryAnchorEntryId,
    discardedCount,
  };
}

/**
 * Restores all discarded entries (or a specific subset) back into the active catalog.
 */
export function restoreDiscardedEntries(
  currentOverrides: ChapterGroupingOverrides,
  entryIdsToRestore?: string[]
): ChapterGroupingOverrides {
  const existing = currentOverrides.discardedEntryIds ?? [];
  if (existing.length === 0) return currentOverrides;

  const nextDiscarded = entryIdsToRestore
    ? existing.filter((id) => !entryIdsToRestore.includes(id))
    : [];

  return {
    forcedMerges: currentOverrides.forcedMerges,
    forcedSplits: currentOverrides.forcedSplits,
    ...(nextDiscarded.length > 0 ? { discardedEntryIds: nextDiscarded } : {}),
    ...(currentOverrides.seriesCustomizations &&
    Object.keys(currentOverrides.seriesCustomizations).length > 0
      ? { seriesCustomizations: currentOverrides.seriesCustomizations }
      : {}),
  };
}
