import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
  CatalogSourceName,
  ChapterGroupingOverrides,
  ChapterKind,
  ExternalChapter,
  NamespacedTags,
  ParsedChapterDescriptor,
  ResolvedChapterItem,
} from '../../core/types.ts';
import {
  cleanSingleDisplayTitle,
  isJapaneseOrCjk,
  normalizeSeriesTitleKey,
  splitCompoundTitle,
} from '../normalizers/TitleNormalizer.ts';
import { buildFormattedDescription } from '../publishers/MangaDotTagMapper.ts';
import { parseChapterSpan } from '../compiler/parseChapterSpan.ts';
import { DisjointSet } from '../compiler/linker.ts';
import { resolveSeriesCustomization } from '../pipeline/SeriesMergePlanner.ts';
import type { BundleKind, SeriesBundleItem, SeriesPlaceholderChapter } from '../../core/types.ts';

const SOURCE_PRIORITY_ORDER: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

const DEFAULT_HENTAI_TAGS = ['Adult', 'Hentai', 'Doujinshi'] as const;

/**
 * Extracts a series base title and chapter/volume/part/epilogue/compilation/range descriptor
 * via the unified Work-Graph `parseChapterSpan` parser.
 */
export function parseChapterDescriptor(rawTitle: string): ParsedChapterDescriptor {
  const span = parseChapterSpan(rawTitle);

  let chapterKind: ChapterKind = 'main';
  if (span.kind === 'compilation' || span.kind === 'range') {
    chapterKind = 'compilation';
  } else if (
    span.kind === 'prologue' ||
    span.kind === 'epilogue' ||
    span.kind === 'extra' ||
    span.kind === 'omake'
  ) {
    chapterKind = span.kind;
  }

  const isOfficialCh00 = span.kind === 'compilation' && span.ch00Eligible;

  return {
    baseTitle: span.baseTitle,
    normalizedBaseKey: span.normalizedBaseKey || normalizeSeriesTitleKey(cleanSingleDisplayTitle(rawTitle) || rawTitle),
    chapterKind,
    chapterNumber: isOfficialCh00 ? 0 : span.start,
    ...(isOfficialCh00 ? { chapterNumberText: '00', chapterTitle: 'COMPLETE EDITION' } : {}),
    chapterLabel: span.label,
    sortOrder: span.sortOrder,
    hasExplicitMarker: span.hasExplicitMarker,
    ...(span.kind === 'range' || span.kind === 'compilation'
      ? {
          ...(span.start !== undefined ? { rangeStart: span.start } : {}),
          ...(span.end !== undefined ? { rangeEnd: span.end } : {}),
        }
      : {}),
    ongoing: span.ongoing,
    ...(span.bundleKind ? { bundleKind: span.bundleKind } : {}),
    ch00Eligible: span.ch00Eligible,
    confidence: span.confidence,
  };
}

function getEntryDescriptors(entry: ArtistCatalogEntry): {
  primary: ParsedChapterDescriptor;
  displayDesc: ParsedChapterDescriptor;
  nativeDesc?: ParsedChapterDescriptor;
  englishDesc?: ParsedChapterDescriptor;
  baseKeys: string[];
} {
  const displayDesc = parseChapterDescriptor(entry.displayTitle);
  const nativeDesc = entry.nativeTitle ? parseChapterDescriptor(entry.nativeTitle) : undefined;
  const englishDesc = entry.englishTitle ? parseChapterDescriptor(entry.englishTitle) : undefined;

  const editionDescriptors: ParsedChapterDescriptor[] = [];
  const ingestRaw = (raw?: string) => {
    if (!raw || !raw.trim()) return;
    editionDescriptors.push(parseChapterDescriptor(raw));
    for (const variant of splitCompoundTitle(raw)) {
      editionDescriptors.push(parseChapterDescriptor(variant.text));
    }
  };

  ingestRaw(entry.displayTitle);
  ingestRaw(entry.nativeTitle);
  ingestRaw(entry.englishTitle);
  for (const ed of entry.editions) {
    ingestRaw(ed.title);
    ingestRaw(ed.titleNative);
    ingestRaw(ed.titleEnglish);
  }

  const explicitCompilation = [displayDesc, nativeDesc, englishDesc, ...editionDescriptors].find(
    (d): d is ParsedChapterDescriptor => Boolean(d && d.hasExplicitMarker && d.chapterKind === 'compilation')
  );
  const explicitFromEdition = editionDescriptors.find((d) => d.hasExplicitMarker);

  // Prefer compilation marker if present on any edition/title, then explicit chapter/epilogue marker
  const primary =
    explicitCompilation ||
    (displayDesc.hasExplicitMarker && displayDesc) ||
    (nativeDesc?.hasExplicitMarker && nativeDesc) ||
    (englishDesc?.hasExplicitMarker && englishDesc) ||
    explicitFromEdition ||
    displayDesc;

  const keySet = new Set<string>();
  for (const desc of [displayDesc, nativeDesc, englishDesc, ...editionDescriptors]) {
    if (desc && desc.normalizedBaseKey.length >= 3) {
      keySet.add(desc.normalizedBaseKey);
    }
  }
  if (keySet.size === 0) {
    keySet.add(`entry:${entry.id}`);
  }

  return {
    primary,
    displayDesc,
    nativeDesc,
    englishDesc,
    baseKeys: Array.from(keySet),
  };
}

/**
 * Classifies flat ArtistCatalogEntry records into unified ArtistSeriesGroup entries,
 * honoring optional user manual merge and split overrides deterministically.
 */
export function groupEntriesIntoSeries(
  entries: ArtistCatalogEntry[],
  overrides?: ChapterGroupingOverrides
): ArtistSeriesGroup[] {
  if (entries.length === 0) return [];

  const discardedSet = new Set(overrides?.discardedEntryIds ?? []);
  const activeEntries =
    discardedSet.size > 0 ? entries.filter((e) => !discardedSet.has(e.id)) : entries;
  if (activeEntries.length === 0) return [];

  const entryById = new Map<string, ArtistCatalogEntry>(activeEntries.map((e) => [e.id, e]));
  const descById = new Map(activeEntries.map((e) => [e.id, getEntryDescriptors(e)]));

  const forcedSplitSet = new Set(overrides?.forcedSplits ?? []);
  const assignedIds = new Set<string>();

  interface RawGroup {
    entryIds: string[];
    isManualGroup: boolean;
  }

  const rawGroups: RawGroup[] = [];

  // 1. Honor explicit user manual merge groups first
  for (const mergeIds of overrides?.forcedMerges ?? []) {
    const validIds = Array.from(
      new Set(mergeIds.filter((id) => entryById.has(id) && !assignedIds.has(id)))
    );
    if (validIds.length === 0) continue;
    validIds.forEach((id) => assignedIds.add(id));
    rawGroups.push({ entryIds: validIds, isManualGroup: true });
  }

  // 2. Isolate entries the user explicitly split out (unless placed into a manual merge above)
  for (const entry of activeEntries) {
    if (assignedIds.has(entry.id)) continue;
    if (forcedSplitSet.has(entry.id)) {
      assignedIds.add(entry.id);
      rawGroups.push({ entryIds: [entry.id], isManualGroup: true });
    }
  }

  // 3. Automatic transitive union-find dual-script base-title grouping for remaining entries
  const remainingEntries = activeEntries.filter((e) => !assignedIds.has(e.id));
  if (remainingEntries.length > 0) {
    const dsu = new DisjointSet(remainingEntries.length);
    const keyToFirstIdx = new Map<string, number>();

    for (let i = 0; i < remainingEntries.length; i += 1) {
      const entry = remainingEntries[i];
      const { baseKeys } = descById.get(entry.id)!;
      for (const k of baseKeys) {
        const prevIdx = keyToFirstIdx.get(k);
        if (prevIdx !== undefined) {
          dsu.union(prevIdx, i);
        } else {
          keyToFirstIdx.set(k, i);
        }
      }
    }

    const clusters = new Map<number, string[]>();
    for (let i = 0; i < remainingEntries.length; i += 1) {
      const root = dsu.find(i);
      const list = clusters.get(root) ?? [];
      list.push(remainingEntries[i].id);
      clusters.set(root, list);
      assignedIds.add(remainingEntries[i].id);
    }

    for (const ids of clusters.values()) {
      rawGroups.push({ entryIds: ids, isManualGroup: false });
    }
  }

  // 4. Synthesize ordered chapters, typed bundles, placeholders & unified metadata for each group
  const seriesGroups = rawGroups.map((group) =>
    synthesizeSeriesGroup(
      group.entryIds,
      group.isManualGroup,
      entryById,
      descById,
      overrides?.seriesCustomizations
    )
  );

  // Sort: multi-chapter & multi-source works with newest release dates first
  seriesGroups.sort((a, b) => {
    const multiSourceDiff = b.sources.length - a.sources.length;
    if (multiSourceDiff !== 0) return multiSourceDiff;
    const dateA = a.latestReleaseDate || a.releaseDate || '';
    const dateB = b.latestReleaseDate || b.releaseDate || '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return a.baseTitle.localeCompare(b.baseTitle);
  });

  return seriesGroups;
}

function synthesizeSeriesGroup(
  entryIds: string[],
  isManualGroup: boolean,
  entryById: Map<string, ArtistCatalogEntry>,
  descById: Map<string, ReturnType<typeof getEntryDescriptors>>,
  seriesCustomizations?: ChapterGroupingOverrides['seriesCustomizations']
): ArtistSeriesGroup {
  const groupEntries = entryIds
    .map((id) => entryById.get(id))
    .filter((e): e is ArtistCatalogEntry => Boolean(e));

  const individualEntries: ArtistCatalogEntry[] = [];
  const bundleEntries: Array<{ entry: ArtistCatalogEntry; desc: ParsedChapterDescriptor }> = [];

  for (const entry of groupEntries) {
    const desc = descById.get(entry.id)!.primary;
    if (desc.chapterKind === 'compilation') {
      bundleEntries.push({ entry, desc });
    } else {
      individualEntries.push(entry);
    }
  }

  const individualChapters: ResolvedChapterItem[] = individualEntries.map((entry) => {
    const desc = descById.get(entry.id)!.primary;
    return {
      entryId: entry.id,
      entry,
      chapterKind: desc.chapterKind,
      chapterNumber: desc.chapterNumber,
      ...(desc.chapterNumberText !== undefined ? { chapterNumberText: desc.chapterNumberText } : {}),
      ...(desc.chapterTitle !== undefined ? { chapterTitle: desc.chapterTitle } : {}),
      chapterLabel: desc.chapterLabel,
      sortOrder: desc.sortOrder,
      isPrimary: false,
    };
  });

  individualChapters.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const dateA = a.entry.releaseDate || '9999-99-99';
    const dateB = b.entry.releaseDate || '9999-99-99';
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return a.entry.displayTitle.localeCompare(b.entry.displayTitle);
  });

  // Normalize 前編 / 後編 without 中編 so 後編 cleanly labels as Ch. 2 instead of Ch. 3
  const hasZenpen = individualChapters.some((c) => c.chapterLabel.includes('前編'));
  const hasChuhen = individualChapters.some((c) => c.chapterLabel.includes('中編'));
  if (hasZenpen && !hasChuhen) {
    for (const ch of individualChapters) {
      if (ch.chapterLabel.includes('後編')) {
        ch.chapterNumber = 2;
        ch.sortOrder = 2;
        ch.chapterLabel = 'Ch. 2 (後編)';
      }
    }
  }

  // Strictly restrict sequential Ch. 1, Ch. 2 renumbering to explicit user manual merges ONLY
  if (isManualGroup && individualChapters.length > 1) {
    const mainChapters = individualChapters.filter((c) => c.chapterKind === 'main');
    const allDefaultOne = mainChapters.every(
      (c) => !descById.get(c.entryId)?.primary.hasExplicitMarker
    );
    if (allDefaultOne && mainChapters.length > 1) {
      mainChapters.forEach((ch, idx) => {
        ch.chapterNumber = idx + 1;
        ch.sortOrder = idx + 1;
        ch.chapterLabel = `Ch. ${idx + 1}`;
      });
    }
  }

  // Build typed SeriesBundleItem list and enforce AT MOST ONE uploadable Ch. 00 per series per language
  const bundles: SeriesBundleItem[] = bundleEntries.map(({ entry, desc }) => {
    const bundleKind: BundleKind =
      desc.bundleKind ??
      (desc.ch00Eligible
        ? 'official-compilation'
        : desc.ongoing
          ? 'ongoing-range'
          : 'partial-range');
    const ch00Eligible = Boolean(desc.ch00Eligible && bundleKind === 'official-compilation');
    const covered: number[] = [];
    if (
      desc.rangeStart !== undefined &&
      desc.rangeEnd !== undefined &&
      desc.rangeEnd >= desc.rangeStart &&
      desc.rangeEnd - desc.rangeStart <= 50
    ) {
      for (let n = Math.floor(desc.rangeStart); n <= Math.floor(desc.rangeEnd); n += 1) {
        covered.push(n);
      }
    }
    const spanSummary =
      bundleKind === 'official-compilation'
        ? desc.rangeStart !== undefined && desc.rangeEnd !== undefined
          ? `Complete Edition (Ch. ${desc.rangeStart}–${desc.rangeEnd})`
          : 'Complete Edition'
        : bundleKind === 'ongoing-range'
          ? desc.rangeStart !== undefined && desc.rangeEnd !== undefined
            ? `Ch. ${desc.rangeStart}–${desc.rangeEnd} [Ongoing]`
            : 'Ongoing Range'
          : desc.rangeStart !== undefined && desc.rangeEnd !== undefined
            ? `Ch. ${desc.rangeStart}–${desc.rangeEnd} Range`
            : desc.chapterLabel;

    return {
      entryId: entry.id,
      entry,
      bundleKind,
      ch00Eligible,
      selectedForCh00: false,
      languages: entry.languages.length > 0 ? [...entry.languages] : ['Unknown'],
      selectedCh00Languages: [],
      ...(desc.rangeStart !== undefined ? { rangeStart: desc.rangeStart } : {}),
      ...(desc.rangeEnd !== undefined ? { rangeEnd: desc.rangeEnd } : {}),
      ongoing: Boolean(desc.ongoing),
      coveredChapterNumbers: covered,
      label: ch00Eligible ? 'Ch. 00 — COMPLETE EDITION' : spanSummary,
      spanSummary,
    };
  });

  // Sort bundles: official compilations first, then widest span, newest release date, highest page count
  const bundleRank = (b: SeriesBundleItem): [number, number, string, number] => {
    const officialScore = b.ch00Eligible ? 1 : 0;
    const spanWidth =
      b.rangeStart !== undefined && b.rangeEnd !== undefined
        ? b.rangeEnd - b.rangeStart + 1
        : b.bundleKind === 'official-compilation'
          ? 1000
          : 0;
    const date = b.entry.releaseDate ?? '';
    const pages = b.entry.pageCount ?? 0;
    return [officialScore, spanWidth, date, pages];
  };

  bundles.sort((a, b) => {
    const ra = bundleRank(a);
    const rb = bundleRank(b);
    if (rb[0] !== ra[0]) return rb[0] - ra[0];
    if (rb[1] !== ra[1]) return rb[1] - ra[1];
    if (rb[2] !== ra[2]) return rb[2].localeCompare(ra[2]);
    return rb[3] - ra[3];
  });

  const claimedCh00Langs = new Set<string>();
  const ch00Chapters: ResolvedChapterItem[] = [];

  for (const bundle of bundles) {
    if (!bundle.ch00Eligible) continue;
    const winningLangs: string[] = [];
    for (const lang of bundle.languages) {
      if (!claimedCh00Langs.has(lang)) {
        claimedCh00Langs.add(lang);
        winningLangs.push(lang);
      }
    }
    if (winningLangs.length > 0) {
      bundle.selectedForCh00 = true;
      bundle.selectedCh00Languages = winningLangs;
      const winSet = new Set(winningLangs);
      const scopedEditions = bundle.entry.editions.filter((ed) => winSet.has(ed.language));
      const ch00Entry: ArtistCatalogEntry = {
        ...bundle.entry,
        languages: winningLangs,
        editions: scopedEditions.length > 0 ? scopedEditions : bundle.entry.editions,
      };
      ch00Chapters.push({
        entryId: bundle.entryId,
        entry: ch00Entry,
        chapterKind: 'compilation',
        chapterNumber: 0,
        chapterNumberText: '00',
        chapterTitle: 'COMPLETE EDITION',
        chapterLabel: 'Ch. 00 — COMPLETE EDITION',
        sortOrder: -1,
        isPrimary: false,
        ...(bundle.rangeStart !== undefined ? { rangeStart: bundle.rangeStart } : {}),
        ...(bundle.rangeEnd !== undefined ? { rangeEnd: bundle.rangeEnd } : {}),
        ongoing: bundle.ongoing,
        bundleKind: bundle.bundleKind,
        ch00Eligible: true,
        selectedForCh00: true,
      });
    }
  }

  const rawChapters: ResolvedChapterItem[] = [...ch00Chapters, ...individualChapters];

  // Fallback if series contains ONLY ongoing/partial range galleries
  if (rawChapters.length === 0 && bundles.length > 0) {
    const fallbackBundle = bundles[0];
    rawChapters.push({
      entryId: fallbackBundle.entryId,
      entry: fallbackBundle.entry,
      chapterKind: 'compilation',
      chapterNumber: fallbackBundle.rangeStart ?? 1,
      chapterLabel: fallbackBundle.label,
      sortOrder: fallbackBundle.rangeStart ?? 1,
      isPrimary: true,
      ...(fallbackBundle.rangeStart !== undefined ? { rangeStart: fallbackBundle.rangeStart } : {}),
      ...(fallbackBundle.rangeEnd !== undefined ? { rangeEnd: fallbackBundle.rangeEnd } : {}),
      ongoing: fallbackBundle.ongoing,
      bundleKind: fallbackBundle.bundleKind,
      ch00Eligible: false,
      selectedForCh00: false,
    });
  }

  // Infer missing chapter placeholders covered by bundles or gaps in numbering
  const presentNumbers = new Set<number>();
  let maxNumber = 0;
  for (const ch of individualChapters) {
    if (ch.chapterKind === 'main' && typeof ch.chapterNumber === 'number' && ch.chapterNumber >= 1) {
      const intNum = Math.floor(ch.chapterNumber);
      presentNumbers.add(intNum);
      if (intNum > maxNumber) maxNumber = intNum;
    }
  }
  const bundleCoverage = new Map<number, string[]>();
  for (const b of bundles) {
    for (const num of b.coveredChapterNumbers) {
      if (num > maxNumber) maxNumber = num;
      const list = bundleCoverage.get(num) ?? [];
      list.push(b.entryId);
      bundleCoverage.set(num, list);
    }
  }
  const placeholders: SeriesPlaceholderChapter[] = [];
  if (maxNumber >= 2 && maxNumber <= 50) {
    for (let n = 1; n <= maxNumber; n += 1) {
      if (presentNumbers.has(n)) continue;
      const coveredBy = bundleCoverage.get(n) ?? [];
      if (coveredBy.length > 0 || presentNumbers.size >= 2) {
        placeholders.push({
          chapterNumber: n,
          chapterLabel: `Ch. ${n}`,
          coveredByBundleIds: coveredBy,
        });
      }
    }
  }

  // Apply persisted Merge Window customizations via deterministic member-set overlap resolution
  const matchedCustomization = resolveSeriesCustomization(
    groupEntries.map((e) => e.id),
    seriesCustomizations
  );

  if (matchedCustomization?.chapterOrder && matchedCustomization.chapterOrder.length > 0) {
    const orderIndex = new Map<string, number>();
    matchedCustomization.chapterOrder.forEach((id, idx) => {
      if (!orderIndex.has(id)) orderIndex.set(id, idx);
    });
    rawChapters.sort((a, b) => {
      const ia = orderIndex.get(a.entryId);
      const ib = orderIndex.get(b.entryId);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return a.sortOrder - b.sortOrder;
    });
    rawChapters.forEach((ch, idx) => {
      ch.sortOrder = idx + 1;
    });
  }

  if (matchedCustomization?.chapterNumbers) {
    for (const ch of rawChapters) {
      const customNum = matchedCustomization.chapterNumbers[ch.entryId]?.trim();
      if (!customNum) continue;
      ch.chapterNumberText = customNum;
      const parsedNum = Number.parseFloat(customNum);
      if (Number.isFinite(parsedNum)) {
        ch.chapterNumber = parsedNum;
      }
      if (customNum === '00' || customNum === '0') {
        ch.chapterKind = 'compilation';
        ch.chapterTitle = ch.chapterTitle || 'COMPLETE EDITION';
        ch.chapterLabel = 'Ch. 00 — COMPLETE EDITION';
      } else {
        ch.chapterLabel = `Ch. ${customNum}`;
      }
    }
  }

  // Pick Chapter 1 (earliest main chapter) as the primary anchor for cover and description fallback
  const primaryChapter =
    rawChapters.find((c) => c.chapterKind === 'main') ?? rawChapters[0];
  primaryChapter.isPrimary = true;

  const isMultiChapter =
    rawChapters.length > 1 ||
    bundles.length > 0 ||
    rawChapters.some((c) => c.chapterKind === 'compilation');
  const primaryDesc = descById.get(primaryChapter.entryId)!;

  // Base title: prioritize clean English / non-CJK base title over Japanese native markers
  const pickNonCjkBase = (desc: ReturnType<typeof getEntryDescriptors>): string | undefined => {
    const candidates = [
      desc.englishDesc?.baseTitle,
      desc.displayDesc.baseTitle,
      desc.primary.baseTitle,
    ];
    return candidates.find((c): c is string => Boolean(c && c.trim() && !isJapaneseOrCjk(c)));
  };

  const englishBaseCandidate = isMultiChapter
    ? pickNonCjkBase(primaryDesc) ||
      groupEntries
        .map((e) => pickNonCjkBase(descById.get(e.id)!))
        .find((t): t is string => Boolean(t))
    : [primaryChapter.entry.englishTitle, primaryChapter.entry.displayTitle].find(
        (t): t is string => Boolean(t && t.trim() && !isJapaneseOrCjk(t))
      );

  const baseTitle =
    matchedCustomization?.title?.trim() ||
    (isMultiChapter
      ? englishBaseCandidate || primaryDesc.primary.baseTitle || primaryChapter.entry.displayTitle
      : englishBaseCandidate || primaryChapter.entry.displayTitle);

  const nativeCandidate = isMultiChapter
    ? primaryDesc.nativeDesc?.baseTitle ||
      groupEntries
        .map((e) => descById.get(e.id)?.nativeDesc?.baseTitle)
        .find((t): t is string => Boolean(t))
    : primaryChapter.entry.nativeTitle;

  const nativeBaseTitle =
    nativeCandidate && nativeCandidate !== baseTitle ? nativeCandidate : undefined;

  const explicitCoverUrl =
    typeof matchedCustomization?.coverUrl === 'string' && matchedCustomization.coverUrl.trim()
      ? matchedCustomization.coverUrl.trim()
      : null;

  const coverUrl =
    explicitCoverUrl ||
    primaryChapter.entry.coverUrl ||
    groupEntries.map((e) => e.coverUrl).find((u): u is string => Boolean(u)) ||
    null;

  const dates = groupEntries
    .map((e) => e.releaseDate)
    .filter((d): d is string => Boolean(d))
    .sort();
  const releaseDate = dates[0] ?? null;
  const latestReleaseDate = dates[dates.length - 1] ?? null;

  const sourcesSet = new Set<CatalogSourceName>();
  const languageSet = new Set<string>();
  const artistSet = new Set<string>();
  let circle: string | undefined;
  let totalPagesSum = 0;
  let hasAnyPages = false;

  const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
    male: new Set(),
    female: new Set(),
    mixed: new Set(),
    other: new Set(),
  };
  const flatSet = new Set<string>();
  const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));

  for (const e of groupEntries) {
    e.sources.forEach((s) => sourcesSet.add(s));
    e.languages.forEach((l) => languageSet.add(l));
    e.creators.artists.forEach((a) => artistSet.add(a));
    if (!circle && e.creators.circle) circle = e.creators.circle;
    if (typeof e.pageCount === 'number' && e.pageCount > 0) {
      totalPagesSum += e.pageCount;
      hasAnyPages = true;
    }

    (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
      for (const tag of e.previewNamespacedTags[ns]) {
        const clean = tag.trim().toLowerCase();
        if (clean) {
          nsBuckets[ns].add(clean);
          flatSet.add(clean);
        }
      }
    });

    for (const tag of e.previewTags) {
      const clean = tag.trim();
      if (!clean) continue;
      if (!defaultPrefixLower.has(clean.toLowerCase())) {
        flatSet.add(clean.toLowerCase());
      }
    }
  }

  const category = primaryChapter.entry.category || groupEntries.find((e) => e.category)?.category;
  const isNonHentai = Boolean(category && /^non-h$/i.test(category.trim()));
  const mergedTags = isNonHentai
    ? Array.from(flatSet)
    : [
        ...DEFAULT_HENTAI_TAGS,
        ...Array.from(flatSet).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
      ];

  const orderedSources: CatalogSourceName[] = SOURCE_PRIORITY_ORDER.filter((s) =>
    sourcesSet.has(s)
  );

  const stableId = isMultiChapter
    ? `series:${primaryChapter.entryId}`
    : primaryChapter.entryId;

  return {
    id: stableId,
    baseTitle,
    nativeBaseTitle,
    titleTranslated: Boolean(
      primaryChapter.entry.titleTranslated || groupEntries.some((e) => e.titleTranslated)
    ),
    coverUrl,
    releaseDate,
    latestReleaseDate,
    sources: orderedSources,
    languages: Array.from(languageSet),
    creators: {
      circle,
      artists: Array.from(artistSet),
    },
    category,
    totalPages: hasAnyPages ? totalPagesSum : undefined,
    mergedTags,
    mergedNamespacedTags: {
      male: Array.from(nsBuckets.male),
      female: Array.from(nsBuckets.female),
      mixed: Array.from(nsBuckets.mixed),
      other: Array.from(nsBuckets.other),
    },
    chapters: rawChapters,
    bundles,
    placeholders,
    primaryChapterId: primaryChapter.entryId,
    isMultiChapter,
    isManualGroup,
  };
}

/**
 * Builds a unified CanonicalMetadata payload for a grouped series entry (used when handing off
 * a multi-chapter series to Create on MangaDot or Live Inspector).
 */
export function buildSeriesCanonicalMetadata(
  series: ArtistSeriesGroup,
  resolvedByEntryId: Record<string, { metadata: CanonicalMetadata; durationMs: number }>
): CanonicalMetadata {
  const primaryCh =
    series.chapters.find((c) => c.entryId === series.primaryChapterId) ?? series.chapters[0];
  const primaryResolved = resolvedByEntryId[primaryCh.entryId]?.metadata;

  // Union tags from any deep-resolved chapters plus indexed series preview tags
  const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
    male: new Set(series.mergedNamespacedTags.male),
    female: new Set(series.mergedNamespacedTags.female),
    mixed: new Set(series.mergedNamespacedTags.mixed),
    other: new Set(series.mergedNamespacedTags.other),
  };
  const flatSet = new Set<string>();
  const nativeTagSet = new Set<string>();
  const parodySet = new Set<string>();
  const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));

  for (const tag of series.mergedTags) {
    if (!defaultPrefixLower.has(tag.toLowerCase())) {
      flatSet.add(tag);
    }
  }

  for (const ch of series.chapters) {
    const res = resolvedByEntryId[ch.entryId]?.metadata;
    if (!res) continue;
    res.taxonomies.parodies.forEach((p) => parodySet.add(p));
    res.taxonomies.nativeTags.forEach((nt) => nativeTagSet.add(nt));
    (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
      res.taxonomies.namespacedTags[ns].forEach((t) => {
        nsBuckets[ns].add(t);
        if (!defaultPrefixLower.has(t.toLowerCase())) flatSet.add(t);
      });
    });
    res.taxonomies.tags.forEach((t) => {
      if (!defaultPrefixLower.has(t.toLowerCase())) flatSet.add(t);
    });
  }

  const ageRating =
    primaryResolved?.ageRating ||
    (series.category && /^non-h$/i.test(series.category) ? 'All Ages' : 'R18');
  const isNonHentai = Boolean(ageRating && /^(all ages|r15|general)$/i.test(ageRating.trim()));
  const finalTags = isNonHentai
    ? Array.from(flatSet)
    : [
        ...DEFAULT_HENTAI_TAGS,
        ...Array.from(flatSet).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
      ];

  const sourceUrls: Array<{ source: string; url: string }> = [];
  const seenUrls = new Set<string>();
  if (primaryResolved) {
    for (const s of primaryResolved.sourceUrls) {
      if (!seenUrls.has(s.url)) {
        seenUrls.add(s.url);
        sourceUrls.push(s);
      }
    }
  }
  for (const ch of series.chapters) {
    for (const ed of ch.entry.editions) {
      if (!seenUrls.has(ed.url)) {
        seenUrls.add(ed.url);
        sourceUrls.push({ source: ed.source, url: ed.url });
      }
    }
  }

  const altTitleSet = new Set<string>();
  const externalChapterMap = new Map<string, ExternalChapter>();
  for (const ch of series.chapters) {
    const res = resolvedByEntryId[ch.entryId]?.metadata;
    if (!res) continue;
    res.title.altTitles?.forEach((t) => {
      if (t.trim()) altTitleSet.add(t.trim());
    });
    res.series.externalChapters?.forEach((ec) => {
      const k = `${ec.volume ?? ''}:${ec.chapterNumber ?? ec.id}`;
      if (!externalChapterMap.has(k)) externalChapterMap.set(k, ec);
    });
  }

  const mergedIdentifiers: Record<string, string | number> = {
    ...(primaryCh.entry.identifiers.dlsiteId
      ? { dlsiteId: primaryCh.entry.identifiers.dlsiteId }
      : {}),
    ...(primaryCh.entry.identifiers.ehGalleryId
      ? { ehGalleryId: primaryCh.entry.identifiers.ehGalleryId }
      : {}),
    ...(primaryCh.entry.identifiers.mangaUpdatesId
      ? { mangaUpdatesId: primaryCh.entry.identifiers.mangaUpdatesId }
      : {}),
    ...(primaryCh.entry.identifiers.nhentaiId
      ? { nhentaiId: primaryCh.entry.identifiers.nhentaiId }
      : {}),
    ...(primaryCh.entry.identifiers.mangaDexId
      ? { mangaDexId: primaryCh.entry.identifiers.mangaDexId }
      : {}),
    ...(primaryCh.entry.identifiers.anilistId
      ? { anilistId: primaryCh.entry.identifiers.anilistId }
      : {}),
    ...(primaryResolved?.identifiers ?? {}),
  };

  const primaryEnglishBase = primaryResolved?.title.english
    ? parseChapterDescriptor(primaryResolved.title.english).baseTitle
    : undefined;

  const hasDescriptionText = (meta?: CanonicalMetadata): boolean =>
    Boolean(meta?.description.english?.trim() || meta?.description.native?.trim());

  const isMangaDexOnlyDescription = (meta?: CanonicalMetadata): boolean => {
    if (!meta) return false;
    if (meta.description.sourceName === 'mangadex') return true;
    if (
      !meta.description.sourceName &&
      Array.isArray(meta.sourcerResponses) &&
      meta.sourcerResponses.length > 0
    ) {
      const descSourcers = meta.sourcerResponses.filter(
        (r) =>
          r.status === 'matched' &&
          Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
      );
      if (descSourcers.length > 0 && descSourcers.every((r) => r.sourceName === 'mangadex')) {
        return true;
      }
    }
    return false;
  };

  const hasEligibleDescription = (meta?: CanonicalMetadata): boolean =>
    hasDescriptionText(meta) && !isMangaDexOnlyDescription(meta);

  const hasDlsiteDescription = (meta?: CanonicalMetadata): boolean => {
    if (!meta || !hasEligibleDescription(meta)) return false;
    if (meta.description.sourceName === 'dlsite') return true;
    if (Array.isArray(meta.sourcerResponses) && meta.sourcerResponses.length > 0) {
      return meta.sourcerResponses.some(
        (r) =>
          r.sourceName === 'dlsite' &&
          r.status === 'matched' &&
          Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
      );
    }
    return Boolean(
      meta.identifiers.dlsiteId || meta.sourceUrls.some((s) => s.source === 'dlsite')
    );
  };

  // Series description always prioritizes DLsite (primary chapter first, then earliest DLsite chapter),
  // falling back to Chapter 1 or the earliest chapter with an eligible non-MangaDex description.
  // If no non-MangaDex source has a description, leave summary blank.
  const orderedResolvedMetas = [
    ...(primaryResolved ? [primaryResolved] : []),
    ...series.chapters
      .filter((ch) => ch.entryId !== primaryCh.entryId)
      .map((ch) => resolvedByEntryId[ch.entryId]?.metadata)
      .filter((m): m is CanonicalMetadata => Boolean(m)),
  ];
  const dlsiteDescriptionMeta = orderedResolvedMetas.find((m) => hasDlsiteDescription(m));
  const fallbackDescriptionMeta = orderedResolvedMetas.find((m) => hasEligibleDescription(m));
  const selectedDescription = dlsiteDescriptionMeta?.description ??
    fallbackDescriptionMeta?.description ?? { native: '' };

  const resolvedDisplay =
    primaryResolved?.title.english?.trim() || primaryResolved?.title.display?.trim();
  const seriesDisplayTitle = series.isMultiChapter
    ? !isJapaneseOrCjk(series.baseTitle)
      ? series.baseTitle
      : primaryEnglishBase || series.baseTitle
    : resolvedDisplay || series.baseTitle;

  const seriesEnglishTitle = series.isMultiChapter
    ? primaryEnglishBase || (!isJapaneseOrCjk(series.baseTitle) ? series.baseTitle : undefined)
    : primaryResolved?.title.english ||
      primaryCh.entry.englishTitle ||
      (!isJapaneseOrCjk(seriesDisplayTitle) ? seriesDisplayTitle : undefined);

  const synthesized: CanonicalMetadata = {
    identifiers: mergedIdentifiers,
    title: {
      display: seriesDisplayTitle,
      native:
        series.nativeBaseTitle ||
        primaryResolved?.title.native ||
        primaryCh.entry.nativeTitle ||
        series.baseTitle,
      english: seriesEnglishTitle,
      altTitles: Array.from(altTitleSet),
      sourceName: primaryResolved?.title.sourceName,
      translatedFromNative:
        primaryResolved?.title.translatedFromNative ?? series.titleTranslated ?? undefined,
    },
    creators: {
      circle: primaryResolved?.creators.circle || series.creators.circle,
      artists:
        primaryResolved && primaryResolved.creators.artists.length > 0
          ? Array.from(new Set([...primaryResolved.creators.artists, ...series.creators.artists]))
          : series.creators.artists,
    },
    description: {
      native: selectedDescription.native,
      english: selectedDescription.english,
      sourceName: selectedDescription.sourceName,
      translatedFromNative: selectedDescription.translatedFromNative,
    },
    releaseDate: series.releaseDate,
    ageRating,
    publicationStatus: primaryResolved?.publicationStatus,
    originalLanguage: primaryResolved?.originalLanguage,
    coverUrl: primaryResolved?.coverUrl || series.coverUrl,
    taxonomies: {
      parodies: Array.from(parodySet),
      tags: finalTags,
      namespacedTags: {
        male: Array.from(nsBuckets.male),
        female: Array.from(nsBuckets.female),
        mixed: Array.from(nsBuckets.mixed),
        other: Array.from(nsBuckets.other),
      },
      nativeTags: Array.from(nativeTagSet),
    },
    series: {
      seriesName: series.isMultiChapter ? series.baseTitle : primaryResolved?.series.seriesName,
      totalInSeries: series.isMultiChapter
        ? series.chapters.length
        : primaryResolved?.series.totalInSeries,
      chapters: primaryResolved?.series.chapters ?? [],
      externalChapters: Array.from(externalChapterMap.values()),
      relatedWorks: series.chapters.map((ch, idx) => ({
        relationship: 'series_entry',
        workCode:
          ch.entry.identifiers.dlsiteId ||
          ch.entry.identifiers.ehGalleryId ||
          ch.entry.identifiers.nhentaiId ||
          ch.entry.identifiers.mangaUpdatesId ||
          ch.entry.identifiers.mangaDexId,
        title: `${ch.chapterLabel} — ${ch.entry.displayTitle}`,
        order: idx + 1,
        sourceUrl: ch.entry.editions[0]?.url,
      })),
    },
    sourceUrls,
    sourcerResponses: primaryResolved?.sourcerResponses ?? [],
    parseContext: primaryResolved?.parseContext ?? {
      rawInput: primaryCh.entry.resolveInput,
      cleanTitle: series.baseTitle,
      artist: series.creators.artists[0],
      circle: series.creators.circle,
      workCode: primaryCh.entry.identifiers.dlsiteId,
      ehGalleryId: primaryCh.entry.identifiers.ehGalleryId,
      ehGalleryToken: primaryCh.entry.identifiers.ehGalleryToken,
      mangaUpdatesId: primaryCh.entry.identifiers.mangaUpdatesId,
      nhentaiId: primaryCh.entry.identifiers.nhentaiId,
      mangaDexId: primaryCh.entry.identifiers.mangaDexId,
      flags: [],
    },
    status: primaryResolved?.status ?? 'matched',
    errors: primaryResolved?.errors ?? [],
  };

  synthesized.description.formatted = buildFormattedDescription(synthesized);
  return synthesized;
}
