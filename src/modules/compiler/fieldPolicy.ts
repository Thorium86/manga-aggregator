import type {
  ArtistCatalogListing,
  CanonicalMetadata,
  CatalogSourceName,
  ExternalChapter,
  FieldConflict,
  InternalChapter,
  NamespacedTags,
  ParsedQuery,
  RelatedWork,
  SourcerExecutionRecord,
  SourcerResult,
} from '../../core/types.ts';
import { TagNormalizer } from '../normalizers/TagNormalizer.ts';
import {
  isJapaneseOrCjk,
  selectCanonicalTitles,
} from '../normalizers/TitleNormalizer.ts';
import { buildFormattedDescription } from '../publishers/MangaDotTagMapper.ts';
import type { Bundle, Edition, PlaceholderChapter, Series, Work } from './types.ts';

export const SOURCE_PRIORITY_ORDER: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

export const DEFAULT_HENTAI_TAGS = ['Adult', 'Hentai', 'Doujinshi'] as const;

export function getSourcePriorityRank(source: string): number {
  const idx = SOURCE_PRIORITY_ORDER.indexOf(source as CatalogSourceName);
  return idx === -1 ? 99 : idx;
}

/**
 * Selects the cleanest representative E-Hentai gallery per language (preferring non-expunged,
 * current_gid / newest version, highest page count, earliest post date) while preserving all languages.
 */
export function selectPreferredEditionsBySource(editions: Edition[]): Edition[] {
  const sorted = [...editions].sort((a, b) => {
    const rankDiff = getSourcePriorityRank(a.source) - getSourcePriorityRank(b.source);
    if (rankDiff !== 0) return rankDiff;
    // Prefer English then Japanese within the same provider for primary display metadata
    const langRank = (l: string) => (l === 'en' ? 0 : l === 'ja' ? 1 : 2);
    const lDiff = langRank(a.languageCode) - langRank(b.languageCode);
    if (lDiff !== 0) return lDiff;
    const curA = a.currentGid && a.currentGid === a.identifiers.ehGalleryId ? 1 : 0;
    const curB = b.currentGid && b.currentGid === b.identifiers.ehGalleryId ? 1 : 0;
    if (curB !== curA) return curB - curA;
    const pDiff = (b.pageCount ?? 0) - (a.pageCount ?? 0);
    if (pDiff !== 0) return pDiff;
    return (a.releaseDate || '9999-99-99').localeCompare(b.releaseDate || '9999-99-99');
  });
  return sorted;
}

function mergeTagsWithConsensus(
  sources: Array<{
    sourceName: string;
    tags: string[];
    namespacedTags?: NamespacedTags;
  }>,
  isNonHentai: boolean
): {
  flatTags: string[];
  namespacedTags: NamespacedTags;
  nativeTags: string[];
} {
  const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
    male: new Set(),
    female: new Set(),
    mixed: new Set(),
    other: new Set(),
  };
  const tagSupportCount = new Map<string, Set<string>>();
  const trustedAuthoritativeTags = new Set<string>();
  const nativeTagsSet = new Set<string>();
  const assignedNamespace = new Set<string>();
  const unnamespacedEnglish: string[] = [];

  const distinctTagSources = new Set<string>();

  const recordSupport = (tag: string, sourceName: string, isAuthoritative: boolean) => {
    const clean = tag.trim().toLowerCase();
    if (!clean) return;
    const set = tagSupportCount.get(clean) ?? new Set<string>();
    set.add(sourceName);
    tagSupportCount.set(clean, set);
    if (isAuthoritative) {
      trustedAuthoritativeTags.add(clean);
    }
  };

  for (const src of sources) {
    const hasAny =
      src.tags.length > 0 ||
      Boolean(
        src.namespacedTags &&
          (src.namespacedTags.male.length > 0 ||
            src.namespacedTags.female.length > 0 ||
            src.namespacedTags.mixed.length > 0 ||
            src.namespacedTags.other.length > 0)
      );
    if (hasAny) distinctTagSources.add(src.sourceName);

    const isHighTrust =
      src.sourceName === 'dlsite' ||
      src.sourceName === 'e-hentai' ||
      src.sourceName === 'mangaupdates';

    if (src.namespacedTags) {
      (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
        for (const t of src.namespacedTags![ns]) {
          const clean = t.trim().toLowerCase();
          if (!clean) continue;
          nsBuckets[ns].add(clean);
          assignedNamespace.add(clean);
          recordSupport(clean, src.sourceName, isHighTrust);
        }
      });
      for (const t of src.tags) {
        const clean = t.trim().toLowerCase();
        if (!clean) continue;
        recordSupport(clean, src.sourceName, isHighTrust);
        unnamespacedEnglish.push(clean);
      }
    } else if (src.tags.length > 0) {
      const normalized = TagNormalizer.normalize(src.tags);
      for (const t of normalized.englishTags) {
        const clean = t.trim().toLowerCase();
        if (!clean) continue;
        recordSupport(clean, src.sourceName, isHighTrust);
        unnamespacedEnglish.push(clean);
      }
      for (const nt of normalized.nativeTags) {
        nativeTagsSet.add(nt);
      }
    }
  }

  for (const tag of unnamespacedEnglish) {
    if (!assignedNamespace.has(tag)) {
      nsBuckets[TagNormalizer.inferNamespace(tag)].add(tag);
      assignedNamespace.add(tag);
    }
  }

  // With 3+ distinct sources contributing tags, drop single-source noise from low-priority sources
  // while always preserving tags confirmed by >= 2 sources or from authoritative DLsite/E-Hentai.
  const useConsensusFilter = distinctTagSources.size >= 3;
  const keepTag = (tag: string): boolean => {
    if (!useConsensusFilter) return true;
    const support = tagSupportCount.get(tag)?.size ?? 0;
    return support >= 2 || trustedAuthoritativeTags.has(tag);
  };

  const keptFlat = Array.from(tagSupportCount.keys()).filter(keepTag);
  const keptSet = new Set(keptFlat);
  const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));

  const finalFlatTags = isNonHentai
    ? keptFlat
    : [
        ...DEFAULT_HENTAI_TAGS,
        ...keptFlat.filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
      ];

  return {
    flatTags: finalFlatTags,
    namespacedTags: {
      male: Array.from(nsBuckets.male).filter((t) => keptSet.has(t)),
      female: Array.from(nsBuckets.female).filter((t) => keptSet.has(t)),
      mixed: Array.from(nsBuckets.mixed).filter((t) => keptSet.has(t)),
      other: Array.from(nsBuckets.other).filter((t) => keptSet.has(t)),
    },
    nativeTags: Array.from(nativeTagsSet),
  };
}

/**
 * Detects meaningful disagreements across matched sources on key metadata fields.
 */
export function detectFieldConflicts(
  entries: Array<{
    source: string;
    ageRating?: string;
    pageCount?: number;
    circle?: string;
  }>
): FieldConflict[] {
  const conflicts: FieldConflict[] = [];

  // 1. Age rating conflict (All Ages vs R18)
  const ratingByBucket = new Map<string, { source: string; value: string }>();
  for (const e of entries) {
    if (!e.ageRating?.trim()) continue;
    const isAllAges = /^(all ages|general|safe|non-h)$/i.test(e.ageRating.trim());
    const bucket = isAllAges ? 'All Ages' : 'R18';
    if (!ratingByBucket.has(bucket)) {
      ratingByBucket.set(bucket, { source: e.source, value: e.ageRating.trim() });
    }
  }
  if (ratingByBucket.size > 1) {
    conflicts.push({
      field: 'ageRating',
      values: Array.from(ratingByBucket.values()),
      reason: 'Sources disagree between All Ages and R18 rating',
    });
  }

  // 2. Significant page count divergence (>30% spread on same work)
  const pageSamples = entries.filter(
    (e): e is { source: string; pageCount: number } =>
      typeof e.pageCount === 'number' && e.pageCount > 0
  );
  if (pageSamples.length >= 2) {
    const sorted = [...pageSamples].sort((a, b) => a.pageCount - b.pageCount);
    const minSample = sorted[0];
    const maxSample = sorted[sorted.length - 1];
    if (maxSample.pageCount - minSample.pageCount >= 8 && maxSample.pageCount / minSample.pageCount >= 1.35) {
      conflicts.push({
        field: 'pageCount',
        values: [
          { source: minSample.source, value: `${minSample.pageCount} pages` },
          { source: maxSample.source, value: `${maxSample.pageCount} pages` },
        ],
        reason: 'Page counts differ by more than 35% across linked editions',
      });
    }
  }

  return conflicts;
}

/**
 * Shared Field Policy Engine for synthesizing a Work node from its linked Editions.
 */
export function synthesizeWorkFields(editions: Edition[], queryCreator?: string): Work {
  const ordered = selectPreferredEditionsBySource(editions);
  const primaryEdition = ordered[0];

  const sourcesPresent = new Set<CatalogSourceName>(ordered.map((e) => e.source));
  const sources = SOURCE_PRIORITY_ORDER.filter((s) => sourcesPresent.has(s));

  const languages = Array.from(new Set(ordered.map((e) => e.language).filter(Boolean)));

  const artistSet = new Set<string>();
  let circle: string | undefined;
  for (const ed of ordered) {
    if (!circle && ed.circle) circle = ed.circle;
    for (const a of ed.authors) {
      if (a.trim()) artistSet.add(a.trim());
    }
  }
  if (artistSet.size === 0 && queryCreator?.trim()) {
    artistSet.add(queryCreator.trim());
  }

  const selectedTitles = selectCanonicalTitles(
    ordered.map((ed) => ({
      source: ed.source,
      title: ed.title,
      titleNative: ed.titleNative,
      titleEnglish: ed.titleEnglish,
    })),
    primaryEdition.title
  );

  const coverUrl = ordered.find((e) => Boolean(e.coverUrl))?.coverUrl ?? null;

  const dates = ordered
    .map((e) => e.releaseDate)
    .filter((d): d is string => Boolean(d))
    .sort();
  const releaseDate = dates[0] ?? null;

  const pageCount = ordered
    .map((e) => e.pageCount)
    .filter((n): n is number => typeof n === 'number' && n > 0)
    .sort((a, b) => b - a)[0];

  const category = ordered.find((e) => Boolean(e.category))?.category;
  const isNonHentai = Boolean(category && /^non-h$/i.test(category.trim()));

  const tagSynthesis = mergeTagsWithConsensus(
    ordered.map((ed) => ({
      sourceName: ed.source,
      tags: ed.tags,
      namespacedTags: ed.namespacedTags,
    })),
    isNonHentai
  );

  const identifiers: ArtistCatalogListing['identifiers'] = {};
  for (const ed of ordered) {
    if (!identifiers.dlsiteId && ed.identifiers.dlsiteId) {
      identifiers.dlsiteId = ed.identifiers.dlsiteId;
    }
    if (!identifiers.ehGalleryId && ed.identifiers.ehGalleryId) {
      identifiers.ehGalleryId = ed.identifiers.ehGalleryId;
      identifiers.ehGalleryToken = ed.identifiers.ehGalleryToken;
    }
    if (!identifiers.mangaUpdatesId && ed.identifiers.mangaUpdatesId) {
      identifiers.mangaUpdatesId = ed.identifiers.mangaUpdatesId;
    }
    if (!identifiers.nhentaiId && ed.identifiers.nhentaiId) {
      identifiers.nhentaiId = ed.identifiers.nhentaiId;
    }
    if (!identifiers.mangaDexId && ed.identifiers.mangaDexId) {
      identifiers.mangaDexId = ed.identifiers.mangaDexId;
    }
    if (!identifiers.anilistId && ed.identifiers.anilistId) {
      identifiers.anilistId = ed.identifiers.anilistId;
    }
  }
  if (!identifiers.dlsiteId) {
    const embedded = ordered.find((e) => e.embeddedDlsiteIds.length > 0)?.embeddedDlsiteIds[0];
    if (embedded) identifiers.dlsiteId = embedded;
  }

  // Pick the highest-confidence explicit span across linked editions
  const bestSpan =
    [...ordered]
      .map((e) => e.span)
      .sort((a, b) => {
        if (a.ch00Eligible !== b.ch00Eligible) return a.ch00Eligible ? -1 : 1;
        if (a.hasExplicitMarker !== b.hasExplicitMarker) return a.hasExplicitMarker ? -1 : 1;
        return b.confidence - a.confidence;
      })[0] ?? primaryEdition.span;

  const stableId =
    identifiers.dlsiteId ||
    (identifiers.ehGalleryId ? `EH-${identifiers.ehGalleryId}` : undefined) ||
    (identifiers.mangaUpdatesId ? `MU-${identifiers.mangaUpdatesId}` : undefined) ||
    (identifiers.nhentaiId ? `NH-${identifiers.nhentaiId}` : undefined) ||
    (identifiers.mangaDexId ? `MD-${identifiers.mangaDexId}` : undefined) ||
    primaryEdition.editionKey;

  const conflicts = detectFieldConflicts(
    ordered.map((e) => ({
      source: e.source,
      ageRating: e.category,
      pageCount: e.pageCount,
      circle: e.circle,
    }))
  );

  return {
    id: stableId,
    editions: ordered,
    span: bestSpan,
    primaryEdition,
    languages,
    sources,
    displayTitle: selectedTitles.display,
    nativeTitle:
      selectedTitles.native && selectedTitles.native !== selectedTitles.display
        ? selectedTitles.native
        : undefined,
    englishTitle: selectedTitles.english,
    coverUrl,
    releaseDate,
    pageCount,
    creators: {
      circle,
      artists: Array.from(artistSet),
    },
    category,
    identifiers,
    tags: tagSynthesis.flatTags,
    namespacedTags: tagSynthesis.namespacedTags,
    conflicts,
  };
}

/**
 * Shared Field Policy Engine for synthesizing a Series node from ordered Works and Bundles.
 */
export function synthesizeSeriesFields(params: {
  works: Work[];
  bundles: Bundle[];
  placeholders: PlaceholderChapter[];
  isManualGroup: boolean;
}): Series {
  const { works, bundles, placeholders, isManualGroup } = params;
  const allWorkNodes: Work[] = [...works, ...bundles.map((b) => b.work)];
  const primaryWork =
    works.find((w) => w.span.kind === 'single' || w.span.kind === 'unknown') ??
    works[0] ??
    bundles[0].work;

  const isMultiChapter = works.length > 1 || bundles.length > 0;

  // Prefer clean English base title over Japanese native base title
  const englishBaseCandidates = allWorkNodes
    .flatMap((w) => [w.span.baseTitle, w.englishTitle, w.displayTitle])
    .filter((t): t is string => Boolean(t && t.trim() && !isJapaneseOrCjk(t)));
  const englishBase = englishBaseCandidates[0];

  const baseTitle = isMultiChapter
    ? englishBase || primaryWork.span.baseTitle || primaryWork.displayTitle
    : englishBase || primaryWork.displayTitle;

  const nativeBaseCandidate =
    allWorkNodes
      .flatMap((w) => [
        isJapaneseOrCjk(w.span.baseTitle) ? w.span.baseTitle : undefined,
        w.nativeTitle,
      ])
      .find((t): t is string => Boolean(t && t.trim() && isJapaneseOrCjk(t))) ??
    primaryWork.nativeTitle;

  const nativeBaseTitle =
    nativeBaseCandidate && nativeBaseCandidate !== baseTitle ? nativeBaseCandidate : undefined;

  const seriesId = allWorkNodes
    .flatMap((w) => w.editions)
    .find((e) => Boolean(e.seriesId))?.seriesId;

  const coverUrl =
    primaryWork.coverUrl ||
    allWorkNodes.find((w) => Boolean(w.coverUrl))?.coverUrl ||
    null;

  const dates = allWorkNodes
    .map((w) => w.releaseDate)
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
  const conflictMap = new Map<string, FieldConflict>();

  for (const w of allWorkNodes) {
    w.sources.forEach((s) => sourcesSet.add(s));
    w.languages.forEach((l) => languageSet.add(l));
    w.creators.artists.forEach((a) => artistSet.add(a));
    if (!circle && w.creators.circle) circle = w.creators.circle;
    for (const c of w.conflicts) {
      if (!conflictMap.has(c.field)) conflictMap.set(c.field, c);
    }
  }

  // Sum pages from individual works if present; otherwise fall back to largest bundle page count
  const pageNodes = works.length > 0 ? works : bundles.map((b) => b.work);
  for (const w of pageNodes) {
    if (typeof w.pageCount === 'number' && w.pageCount > 0) {
      totalPagesSum += w.pageCount;
      hasAnyPages = true;
    }
  }

  const category = primaryWork.category || allWorkNodes.find((w) => Boolean(w.category))?.category;
  const isNonHentai = Boolean(category && /^non-h$/i.test(category.trim()));

  const tagSynthesis = mergeTagsWithConsensus(
    allWorkNodes.flatMap((w) =>
      w.editions.map((ed) => ({
        sourceName: ed.source,
        tags: ed.tags,
        namespacedTags: ed.namespacedTags,
      }))
    ),
    isNonHentai
  );

  const orderedSources = SOURCE_PRIORITY_ORDER.filter((s) => sourcesSet.has(s));
  const stableId = isMultiChapter ? `series:${primaryWork.id}` : primaryWork.id;

  return {
    id: stableId,
    baseTitle,
    nativeBaseTitle,
    seriesId,
    works,
    bundles,
    placeholders,
    primaryWorkId: primaryWork.id,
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
    mergedTags: tagSynthesis.flatTags,
    mergedNamespacedTags: tagSynthesis.namespacedTags,
    conflicts: Array.from(conflictMap.values()),
    isMultiChapter,
    isManualGroup,
  };
}

/**
 * Shared Field Policy Engine for single-work `MasterClient` synthesis.
 * Strictly enforces:
 * - Source priority ordering (DLsite > E-Hentai > MangaUpdates > nhentai > MangaDex)
 * - MangaDex strictly excluded from description synthesis
 * - DLsite top priority for description
 * - Hentai default tag prefix `['Adult', 'Hentai', 'Doujinshi']`
 * - 3+-source consensus tag filtering
 * - Per-field provenance & conflict tracking
 */
export function synthesizeCanonicalMetadataFromResults(params: {
  query: ParsedQuery;
  results: SourcerResult[];
  priorityMap: Map<string, number>;
  internalChapters: InternalChapter[];
  errors: Array<{ source: string; message: string }>;
  sourcerResponses: SourcerExecutionRecord[];
}): CanonicalMetadata {
  const { query, results, priorityMap, internalChapters, errors, sourcerResponses } = params;
  const emptyNamespaced: NamespacedTags = { male: [], female: [], mixed: [], other: [] };

  if (results.length === 0) {
    const fallbackTitle =
      query.cleanTitle ||
      (query.ehGalleryId ? `E-Hentai Gallery #${query.ehGalleryId}` : '') ||
      (query.nhentaiId ? `nhentai Gallery #${query.nhentaiId}` : '') ||
      (query.mangaUpdatesId ? `MangaUpdates #${query.mangaUpdatesId}` : '') ||
      (query.mangaDexId ? `MangaDex ${query.mangaDexId}` : '') ||
      query.rawInput;
    const fallbackIds: Record<string, string | number> = {};
    if (query.workCode) fallbackIds.dlsiteId = query.workCode;
    if (query.ehGalleryId) fallbackIds.ehGalleryId = query.ehGalleryId;
    if (query.mangaUpdatesId) fallbackIds.mangaUpdatesId = query.mangaUpdatesId;
    if (query.nhentaiId) fallbackIds.nhentaiId = query.nhentaiId;
    if (query.mangaDexId) fallbackIds.mangaDexId = query.mangaDexId;

    const fallbackSelected = selectCanonicalTitles([{ title: fallbackTitle }], fallbackTitle);

    return {
      identifiers: fallbackIds,
      title: {
        display: fallbackSelected.display,
        native: fallbackSelected.native,
        english: fallbackSelected.english,
        altTitles: fallbackSelected.altTitles,
      },
      creators: {
        circle: query.circle,
        artists: query.artist ? [query.artist] : [],
      },
      description: { native: '' },
      releaseDate: null,
      ageRating: null,
      coverUrl: null,
      taxonomies: {
        parodies: query.parodyHint ? [query.parodyHint] : [],
        tags: [...DEFAULT_HENTAI_TAGS],
        namespacedTags: emptyNamespaced,
        nativeTags: [],
      },
      series: {
        chapters: internalChapters,
        externalChapters: [],
        relatedWorks: [],
      },
      sourceUrls: [],
      sourcerResponses,
      parseContext: query,
      status: errors.length > 0 ? 'partial' : 'unmatched',
      errors,
      conflicts: [],
      fieldProvenance: {},
    };
  }

  const ordered = [...results].sort((a, b) => {
    const prioDiff = (priorityMap.get(a.sourceName) ?? 99) - (priorityMap.get(b.sourceName) ?? 99);
    if (prioDiff !== 0) return prioDiff;
    return b.confidence - a.confidence;
  });

  const primary = ordered[0];
  const identifiers: Record<string, string | number> = {};
  const artistSet = new Set<string>(query.artist ? [query.artist] : []);
  const parodySet = new Set<string>(query.parodyHint ? [query.parodyHint] : []);
  const relatedWorkMap = new Map<string, RelatedWork>();
  const externalChapterMap = new Map<string, ExternalChapter>();

  for (const r of ordered) {
    for (const [k, v] of Object.entries(r.identifiers)) {
      if (v !== undefined && identifiers[k] === undefined) {
        identifiers[k] = v;
      }
    }
    r.artists.forEach((a) => {
      if (a.trim()) artistSet.add(a.trim());
    });
    r.parodies?.forEach((p) => {
      if (p.trim()) parodySet.add(p.trim());
    });
    r.series?.relatedWorks?.forEach((rw) => {
      const key = rw.workCode || `${rw.order ?? 'x'}:${rw.title}`;
      if (!relatedWorkMap.has(key)) relatedWorkMap.set(key, rw);
    });
    r.series?.externalChapters?.forEach((ch) => {
      const key = `${ch.volume ?? ''}:${ch.chapterNumber ?? ch.id}`;
      if (!externalChapterMap.has(key)) externalChapterMap.set(key, ch);
    });
  }

  const firstMatchFor = <K extends keyof SourcerResult>(key: K): SourcerResult | undefined =>
    ordered.find((r) => Boolean(r[key]));

  const primarySeries = ordered.find((r) => r.series)?.series;
  const relatedWorks = Array.from(relatedWorkMap.values()).sort(
    (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
  );
  const externalChapters = Array.from(externalChapterMap.values());

  const selectedTitles = selectCanonicalTitles(
    ordered.map((r) => ({
      source: r.sourceName,
      titleNative: r.titleNative,
      titleEnglish: r.titleEnglish,
      altTitles: r.altTitles,
    })),
    query.cleanTitle || primary.titleNative || query.rawInput
  );

  const ageRatingMatch = firstMatchFor('ageRating');
  const ageRating = ageRatingMatch?.ageRating || null;
  const publicationStatus = firstMatchFor('publicationStatus')?.publicationStatus;
  const originalLanguage = firstMatchFor('originalLanguage')?.originalLanguage;
  const coverMatch = firstMatchFor('coverUrl');
  const dateMatch = firstMatchFor('releaseDate');
  const circleMatch = firstMatchFor('circle');

  const isNonHentai = Boolean(
    ageRating && /^(all ages|r15|general|safe|suggestive)$/i.test(ageRating.trim())
  );

  const tagSynthesis = mergeTagsWithConsensus(
    ordered.map((r) => ({
      sourceName: r.sourceName,
      tags: r.tags,
      namespacedTags: r.namespacedTags,
    })),
    isNonHentai
  );

  // Description ALWAYS prioritizes DLsite and strictly excludes MangaDex
  const eligibleDescriptionResults = ordered.filter(
    (r) =>
      r.sourceName !== 'mangadex' &&
      Boolean(r.description?.trim() || r.descriptionEnglish?.trim())
  );
  const dlsiteDescResult = eligibleDescriptionResults.find((r) => r.sourceName === 'dlsite');
  const descriptionSource = dlsiteDescResult ?? eligibleDescriptionResults[0];
  const selectedDescriptionNative = descriptionSource?.description?.trim() || '';
  const selectedDescriptionEnglish = descriptionSource?.descriptionEnglish?.trim() || undefined;

  const conflicts = detectFieldConflicts(
    ordered.map((r) => ({
      source: r.sourceName,
      ageRating: r.ageRating,
      circle: r.circle,
    }))
  );

  const fieldProvenance: Record<string, string> = {};
  if (selectedTitles.winningSource) fieldProvenance.title = selectedTitles.winningSource;
  if (descriptionSource?.sourceName) fieldProvenance.description = descriptionSource.sourceName;
  if (coverMatch?.sourceName) fieldProvenance.coverUrl = coverMatch.sourceName;
  if (dateMatch?.sourceName) fieldProvenance.releaseDate = dateMatch.sourceName;
  if (circleMatch?.sourceName) fieldProvenance.creators = circleMatch.sourceName;
  if (ageRatingMatch?.sourceName) fieldProvenance.ageRating = ageRatingMatch.sourceName;

  const metadata: CanonicalMetadata = {
    identifiers,
    title: {
      display: selectedTitles.display,
      native: selectedTitles.native,
      english: selectedTitles.english,
      altTitles: selectedTitles.altTitles,
      sourceName: selectedTitles.winningSource,
    },
    creators: {
      circle: circleMatch?.circle || query.circle,
      artists: Array.from(artistSet),
    },
    description: {
      native: selectedDescriptionNative,
      english: selectedDescriptionEnglish,
      sourceName: descriptionSource?.sourceName,
    },
    releaseDate: dateMatch?.releaseDate || null,
    ageRating,
    publicationStatus,
    originalLanguage,
    coverUrl: coverMatch?.coverUrl || null,
    taxonomies: {
      parodies: Array.from(parodySet),
      tags: tagSynthesis.flatTags,
      namespacedTags: tagSynthesis.namespacedTags,
      nativeTags: tagSynthesis.nativeTags,
    },
    series: {
      seriesId: primarySeries?.seriesId,
      seriesName: primarySeries?.seriesName,
      currentOrder: primarySeries?.currentOrder,
      totalInSeries: primarySeries?.totalInSeries,
      chapters: internalChapters,
      externalChapters,
      relatedWorks,
    },
    sourceUrls: ordered.map((r) => ({ source: r.sourceName, url: r.sourceUrl })),
    sourcerResponses,
    parseContext: query,
    status: 'matched',
    errors,
    conflicts,
    fieldProvenance,
  };

  metadata.description.formatted = buildFormattedDescription(metadata);
  return metadata;
}
