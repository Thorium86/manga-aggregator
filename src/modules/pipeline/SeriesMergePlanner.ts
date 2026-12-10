import type {
  ArtistSeriesGroup,
  BorderlineLinkCandidate,
  BorderlineLinkDecision,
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
  /** Default cover URL present when the Merge Window opened */
  initialCoverUrl: string | null;
  selectedCoverUrl: string | null;
  /** True ONLY when the user explicitly picks a cover different from initialCoverUrl */
  coverModified: boolean;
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

/**
 * Computes a deterministic, order-independent key from a set of member entry IDs.
 * Short sets are human-readable (`set:a|b`); large sets are hashed with FNV-1a so keys stay compact.
 */
export function buildMemberSetKey(entryIds: string[]): string {
  const sorted = Array.from(
    new Set(entryIds.map((id) => id.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));
  if (sorted.length === 0) return 'set:empty';
  const joined = sorted.join('|');
  if (joined.length <= 160) {
    return `set:${joined}`;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `set:${sorted[0].slice(0, 60)}#${sorted.length}:${hex}`;
}

/**
 * Deterministic pair key for borderline link review candidates.
 */
export function buildBorderlinePairId(leftId: string, rightId: string): string {
  const [a, b] = [leftId.trim(), rightId.trim()].sort((x, y) => x.localeCompare(y));
  return `pair:${a}::${b}`;
}

/**
 * Deterministically resolves the best matching SeriesCustomizationOverride for a group of member IDs:
 * 1. Exact member-set match wins immediately.
 * 2. Otherwise, ranks candidates by highest overlap count, then highest Jaccard/coverage ratio,
 *    then newest `updatedAt`, then deterministic key sort.
 * Handles both modern `memberIds`-backed entries and legacy single-entryId keys, so reordering
 * or discarding an anchor chapter never orphans customizations and regrouped collisions are deterministic.
 */
export function resolveSeriesCustomization(
  groupEntryIds: string[],
  seriesCustomizations?: Record<string, SeriesCustomizationOverride>
): SeriesCustomizationOverride | undefined {
  if (!seriesCustomizations || groupEntryIds.length === 0) return undefined;
  const entries = Object.entries(seriesCustomizations);
  if (entries.length === 0) return undefined;

  const groupSet = new Set(groupEntryIds);
  const exactKey = buildMemberSetKey(groupEntryIds);
  if (seriesCustomizations[exactKey]) {
    return seriesCustomizations[exactKey];
  }

  let best: {
    key: string;
    custom: SeriesCustomizationOverride;
    overlapCount: number;
    jaccard: number;
    updatedAt: string;
  } | null = null;

  for (const [key, custom] of entries) {
    if (!custom) continue;
    const members =
      Array.isArray(custom.memberIds) && custom.memberIds.length > 0
        ? custom.memberIds
        : key.startsWith('set:')
          ? key.slice(4).split('|').filter(Boolean)
          : [key];

    let overlapCount = 0;
    for (const id of members) {
      if (groupSet.has(id)) overlapCount += 1;
    }
    if (overlapCount === 0) continue;

    const unionSize = groupSet.size + members.length - overlapCount;
    const jaccard = unionSize > 0 ? overlapCount / unionSize : 0;
    const updatedAt = custom.updatedAt ?? '';

    if (
      !best ||
      overlapCount > best.overlapCount ||
      (overlapCount === best.overlapCount && jaccard > best.jaccard) ||
      (overlapCount === best.overlapCount &&
        jaccard === best.jaccard &&
        updatedAt > best.updatedAt) ||
      (overlapCount === best.overlapCount &&
        jaccard === best.jaccard &&
        updatedAt === best.updatedAt &&
        key.localeCompare(best.key) < 0)
    ) {
      best = { key, custom, overlapCount, jaccard, updatedAt };
    }
  }

  return best?.custom;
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
      initialCoverUrl: seriesCover,
      selectedCoverUrl: seriesCover,
      coverModified: false,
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
 * Compiles confirmed Merge Window lanes into updated persistable ChapterGroupingOverrides:
 * - Only persists `coverUrl` when the user explicitly picked a concrete non-empty cover that differs
 *   from `initialCoverUrl` (never pins `coverUrl: null`, so newly discovered covers are never blocked).
 * - Keys each kept series customization by its stable member-set key (`buildMemberSetKey(laneEntryIds)`)
 *   and stores `memberIds` so reordering or discarding an anchor chapter never orphans customizations.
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

  // Strip participating entries from any older forcedMerges & forcedSplits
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

  // Prune participating entry IDs cleanly from older customizations; re-key surviving partial ones
  const nextCustomizations: Record<string, SeriesCustomizationOverride> = {};
  for (const [key, val] of Object.entries(currentOverrides.seriesCustomizations ?? {})) {
    if (!val) continue;
    const existingMembers =
      Array.isArray(val.memberIds) && val.memberIds.length > 0
        ? val.memberIds
        : key.startsWith('set:')
          ? key.slice(4).split('|').filter(Boolean)
          : [key];

    const survivingMembers = existingMembers.filter((id) => !participatingEntryIds.has(id));
    if (survivingMembers.length === 0) continue;

    if (survivingMembers.length === existingMembers.length) {
      nextCustomizations[key] = val;
    } else {
      const nextKey = buildMemberSetKey(survivingMembers);
      nextCustomizations[nextKey] = {
        ...val,
        memberIds: survivingMembers,
      };
    }
  }

  const nowIso = new Date().toISOString();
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

    const laneEntryIds = lane.chapters.map((c) => c.entryId);
    if (laneEntryIds.length === 0) continue;

    if (!primaryAnchorEntryId) {
      primaryAnchorEntryId = laneEntryIds[0];
    }

    if (laneEntryIds.length >= 2) {
      remainingForcedMerges.push(laneEntryIds);
    } else if (laneEntryIds.length === 1) {
      nextForcedSplits.add(laneEntryIds[0]);
    }

    const chapterNumbers: Record<string, string> = {};
    for (const ch of lane.chapters) {
      const cleanNum = ch.chapterNumber.trim();
      if (cleanNum) {
        chapterNumbers[ch.entryId] = cleanNum;
      }
    }

    // Bug fix #1: ONLY persist coverUrl if user explicitly chose a concrete cover differing from default
    const explicitCover =
      lane.coverModified &&
      typeof lane.selectedCoverUrl === 'string' &&
      lane.selectedCoverUrl.trim().length > 0 &&
      lane.selectedCoverUrl.trim() !== (lane.initialCoverUrl ?? '').trim()
        ? lane.selectedCoverUrl.trim()
        : undefined;

    const custom: SeriesCustomizationOverride = {
      memberIds: [...laneEntryIds],
      chapterOrder: [...laneEntryIds],
      ...(Object.keys(chapterNumbers).length > 0 ? { chapterNumbers } : {}),
      ...(explicitCover ? { coverUrl: explicitCover } : {}),
      ...(lane.customTitle.trim() && lane.customTitle.trim() !== lane.baseTitle
        ? { title: lane.customTitle.trim() }
        : {}),
      updatedAt: nowIso,
    };

    const stableKey = buildMemberSetKey(laneEntryIds);
    nextCustomizations[stableKey] = custom;
  }

  const nextOverrides: ChapterGroupingOverrides = {
    forcedMerges: remainingForcedMerges,
    forcedSplits: Array.from(nextForcedSplits),
    ...(nextDiscarded.size > 0 ? { discardedEntryIds: Array.from(nextDiscarded) } : {}),
    ...(Object.keys(nextCustomizations).length > 0
      ? { seriesCustomizations: nextCustomizations }
      : {}),
    ...(currentOverrides.borderlineDecisions &&
    Object.keys(currentOverrides.borderlineDecisions).length > 0
      ? { borderlineDecisions: { ...currentOverrides.borderlineDecisions } }
      : {}),
  };

  return {
    nextOverrides,
    primaryAnchorEntryId,
    discardedCount,
  };
}

/**
 * Applies a user review decision ('confirmed' or 'rejected') for a borderline link candidate:
 * - 'confirmed' merges left & right into forcedMerges and removes them from forcedSplits.
 * - 'rejected' ensures left & right are separated (removes any shared forcedMerge and adds rightEntryId to forcedSplits).
 * Always persists the decision in `borderlineDecisions` so the queue never re-prompts for it.
 */
export function applyBorderlineLinkDecision(
  currentOverrides: ChapterGroupingOverrides,
  candidate: Pick<BorderlineLinkCandidate, 'id' | 'leftEntryId' | 'rightEntryId'>,
  decision: BorderlineLinkDecision
): ChapterGroupingOverrides {
  const left = candidate.leftEntryId.trim();
  const right = candidate.rightEntryId.trim();

  const nextDecisions: Record<string, BorderlineLinkDecision> = {
    ...(currentOverrides.borderlineDecisions ?? {}),
    [candidate.id]: decision,
  };

  let nextForcedMerges = currentOverrides.forcedMerges.map((g) => [...g]);
  let nextForcedSplits = [...currentOverrides.forcedSplits];

  if (decision === 'confirmed') {
    const mergedBucket = new Set<string>([left, right]);
    const unaffected: string[][] = [];
    for (const grp of nextForcedMerges) {
      if (grp.includes(left) || grp.includes(right)) {
        grp.forEach((id) => mergedBucket.add(id));
      } else {
        unaffected.push(grp);
      }
    }
    nextForcedMerges = [...unaffected, Array.from(mergedBucket)];
    nextForcedSplits = nextForcedSplits.filter((id) => id !== left && id !== right);
  } else {
    // Rejected: split any forced merge containing both, and isolate rightEntryId in forcedSplits
    nextForcedMerges = nextForcedMerges
      .map((grp) => (grp.includes(left) && grp.includes(right) ? grp.filter((id) => id !== right) : grp))
      .filter((grp) => grp.length >= 2);
    if (!nextForcedSplits.includes(right)) {
      nextForcedSplits.push(right);
    }
  }

  return {
    forcedMerges: nextForcedMerges,
    forcedSplits: nextForcedSplits,
    ...(currentOverrides.discardedEntryIds?.length
      ? { discardedEntryIds: [...currentOverrides.discardedEntryIds] }
      : {}),
    ...(currentOverrides.seriesCustomizations &&
    Object.keys(currentOverrides.seriesCustomizations).length > 0
      ? { seriesCustomizations: { ...currentOverrides.seriesCustomizations } }
      : {}),
    borderlineDecisions: nextDecisions,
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
    ...(currentOverrides.borderlineDecisions &&
    Object.keys(currentOverrides.borderlineDecisions).length > 0
      ? { borderlineDecisions: { ...currentOverrides.borderlineDecisions } }
      : {}),
  };
}
