import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistSeriesGroup,
  BorderlineLinkCandidate,
  ChapterKind,
  ResolvedChapterItem,
  SeriesBundleItem,
  SeriesPlaceholderChapter,
} from '../../core/types.ts';
import { cleanSingleDisplayTitle } from '../normalizers/TitleNormalizer.ts';
import type { Bundle, CompiledCatalog, Edition, Series, SpanKind, Work } from './types.ts';

function editionToListing(ed: Edition): ArtistCatalogListing {
  if (ed.rawListing) return ed.rawListing;
  return {
    source: ed.source,
    sourceId: ed.sourceId,
    title: ed.title,
    titleNative: ed.titleNative,
    titleEnglish: ed.titleEnglish,
    url: ed.url,
    coverUrl: ed.coverUrl,
    releaseDate: ed.releaseDate,
    language: ed.language,
    category: ed.category,
    pageCount: ed.pageCount,
    authors: ed.authors,
    circle: ed.circle,
    parodies: ed.parodies,
    tags: ed.tags,
    namespacedTags: ed.namespacedTags,
    seriesId: ed.seriesId,
    seriesName: ed.seriesName,
    parentGid: ed.parentGid,
    firstGid: ed.firstGid,
    currentGid: ed.currentGid,
    expunged: ed.expunged,
    uploader: ed.uploader,
    identifiers: ed.identifiers,
  };
}

function buildResolveInput(work: Work, queryCreator?: string): string {
  const primaryArtist = work.creators.artists[0] || queryCreator?.trim() || '';
  const cleanForSearch = cleanSingleDisplayTitle(work.englishTitle || work.displayTitle);
  const idTokens: string[] = [];
  if (work.identifiers.dlsiteId) idTokens.push(`[${work.identifiers.dlsiteId}]`);
  const ehEd = work.editions.find((e) => e.source === 'e-hentai');
  const muEd = work.editions.find((e) => e.source === 'mangaupdates');
  const mdEd = work.editions.find((e) => e.source === 'mangadex');
  if (ehEd?.url) idTokens.push(ehEd.url);
  if (muEd?.url) idTokens.push(muEd.url);
  if (work.identifiers.nhentaiId) idTokens.push(`nh:${work.identifiers.nhentaiId}`);
  if (mdEd?.url) idTokens.push(mdEd.url);

  const prefix = primaryArtist ? `[${primaryArtist}] ` : '';
  return `${prefix}${cleanForSearch}${idTokens.length > 0 ? ' ' + idTokens.join(' ') : ''}`.slice(
    0,
    480
  );
}

export function workToCatalogEntry(work: Work, queryCreator?: string): ArtistCatalogEntry {
  const coreKey =
    work.span.normalizedBaseKey
      ? `core:${work.span.normalizedBaseKey}`
      : work.primaryEdition.editionKey;

  return {
    id: work.id,
    coreTitleKey: coreKey,
    displayTitle: work.displayTitle,
    nativeTitle: work.nativeTitle,
    englishTitle: work.englishTitle,
    coverUrl: work.coverUrl,
    releaseDate: work.releaseDate,
    sources: work.sources,
    languages: work.languages,
    identifiers: { ...work.identifiers },
    creators: {
      circle: work.creators.circle,
      artists: [...work.creators.artists],
    },
    category: work.category,
    pageCount: work.pageCount,
    previewTags: [...work.tags],
    previewNamespacedTags: {
      male: [...work.namespacedTags.male],
      female: [...work.namespacedTags.female],
      mixed: [...work.namespacedTags.mixed],
      other: [...work.namespacedTags.other],
    },
    editions: work.editions.map(editionToListing),
    resolveInput: buildResolveInput(work, queryCreator),
  };
}

function mapSpanKindToChapterKind(kind: SpanKind): ChapterKind {
  switch (kind) {
    case 'compilation':
    case 'range':
      return 'compilation';
    case 'prologue':
      return 'prologue';
    case 'epilogue':
      return 'epilogue';
    case 'extra':
      return 'extra';
    case 'omake':
      return 'omake';
    default:
      return 'main';
  }
}

function bundleToSeriesBundleItem(
  bundle: Bundle,
  entryByWorkId: Map<string, ArtistCatalogEntry>
): SeriesBundleItem {
  const entry = entryByWorkId.get(bundle.id) ?? workToCatalogEntry(bundle.work);
  return {
    entryId: bundle.id,
    entry,
    bundleKind: bundle.bundleKind,
    ch00Eligible: bundle.ch00Eligible,
    selectedForCh00: bundle.selectedForCh00,
    languages: [...bundle.languages],
    selectedCh00Languages: [...bundle.selectedCh00Languages],
    ...(bundle.span.start !== undefined ? { rangeStart: bundle.span.start } : {}),
    ...(bundle.span.end !== undefined ? { rangeEnd: bundle.span.end } : {}),
    ongoing: bundle.span.ongoing,
    coveredChapterNumbers: [...bundle.coveredChapterNumbers],
    label: bundle.label,
    spanSummary: bundle.spanSummary,
  };
}

/**
 * Projects a compiled Work-Graph (`CompiledCatalog`) into the backward-compatible
 * `ArtistCatalogEntry[]` and `ArtistSeriesGroup[]` payloads consumed by the Artist Catalog UI.
 *
 * Key invariant:
 * - Only official compilations with `selectedForCh00 === true` are projected into `series.chapters[]`
 *   as `Ch. 00 — COMPLETE EDITION` (and restricted to their winning `selectedCh00Languages` so
 *   MangaDot never receives duplicate `Ch. 00` uploads for the same series & language).
 * - All bundles (including alternate official compilations and ongoing/partial range galleries)
 *   remain visible on `series.bundles[]`.
 */
export function adaptCompiledCatalog(
  compiled: CompiledCatalog,
  queryCreator?: string
): {
  entries: ArtistCatalogEntry[];
  seriesGroups: ArtistSeriesGroup[];
  borderlineLinks: BorderlineLinkCandidate[];
} {
  const entryByWorkId = new Map<string, ArtistCatalogEntry>();
  for (const w of compiled.works) {
    entryByWorkId.set(w.id, workToCatalogEntry(w, queryCreator));
  }

  const entries = Array.from(entryByWorkId.values()).sort((a, b) => {
    const multiDiff = b.sources.length - a.sources.length;
    if (multiDiff !== 0) return multiDiff;
    if (a.releaseDate && b.releaseDate && a.releaseDate !== b.releaseDate) {
      return b.releaseDate.localeCompare(a.releaseDate);
    }
    if (a.releaseDate && !b.releaseDate) return -1;
    if (!a.releaseDate && b.releaseDate) return 1;
    return a.displayTitle.localeCompare(b.displayTitle);
  });

  const seriesGroups: ArtistSeriesGroup[] = compiled.series.map((s: Series) => {
    const bundles: SeriesBundleItem[] = s.bundles.map((b) =>
      bundleToSeriesBundleItem(b, entryByWorkId)
    );
    const placeholders: SeriesPlaceholderChapter[] = s.placeholders.map((p) => ({
      chapterNumber: p.chapterNumber,
      chapterLabel: p.chapterLabel,
      coveredByBundleIds: [...p.coveredByBundleIds],
    }));

    const chapters: ResolvedChapterItem[] = [];

    // 1. Project ONLY selected official Ch. 00 compilations into chapters[] (at most 1 per language)
    for (const bundle of s.bundles) {
      if (!bundle.selectedForCh00 || bundle.selectedCh00Languages.length === 0) continue;
      const baseEntry = entryByWorkId.get(bundle.id) ?? workToCatalogEntry(bundle.work, queryCreator);
      const winningLangSet = new Set(bundle.selectedCh00Languages);
      const scopedEditions = baseEntry.editions.filter((ed) => winningLangSet.has(ed.language));
      const ch00Entry: ArtistCatalogEntry = {
        ...baseEntry,
        languages: [...bundle.selectedCh00Languages],
        editions: scopedEditions.length > 0 ? scopedEditions : baseEntry.editions,
      };

      chapters.push({
        entryId: bundle.id,
        entry: ch00Entry,
        chapterKind: 'compilation',
        chapterNumber: 0,
        chapterNumberText: '00',
        chapterTitle: 'COMPLETE EDITION',
        chapterLabel: 'Ch. 00 — COMPLETE EDITION',
        sortOrder: -1,
        isPrimary: false,
        ...(bundle.span.start !== undefined ? { rangeStart: bundle.span.start } : {}),
        ...(bundle.span.end !== undefined ? { rangeEnd: bundle.span.end } : {}),
        ongoing: bundle.span.ongoing,
        bundleKind: bundle.bundleKind,
        ch00Eligible: true,
        selectedForCh00: true,
      });
    }

    // 2. Project individual chapter works in strict sorted order
    for (const w of s.works) {
      const entry = entryByWorkId.get(w.id) ?? workToCatalogEntry(w, queryCreator);
      const chKind = mapSpanKindToChapterKind(w.span.kind);
      chapters.push({
        entryId: w.id,
        entry,
        chapterKind: chKind,
        chapterNumber: w.span.start,
        chapterLabel: w.span.label,
        sortOrder: w.span.sortOrder,
        isPrimary: w.id === s.primaryWorkId,
      });
    }

    // 3. Fallback: if a series ONLY has ongoing/partial ranges (no individual works and no official Ch. 00),
    // expose the widest range entry in chapters[] with ch00Eligible: false so the card still opens cleanly
    if (chapters.length === 0 && s.bundles.length > 0) {
      const primaryBundle = s.bundles[0];
      const entry =
        entryByWorkId.get(primaryBundle.id) ?? workToCatalogEntry(primaryBundle.work, queryCreator);
      chapters.push({
        entryId: primaryBundle.id,
        entry,
        chapterKind: 'compilation',
        chapterNumber: primaryBundle.span.start ?? 1,
        chapterLabel: primaryBundle.label,
        sortOrder: primaryBundle.span.sortOrder,
        isPrimary: true,
        ...(primaryBundle.span.start !== undefined ? { rangeStart: primaryBundle.span.start } : {}),
        ...(primaryBundle.span.end !== undefined ? { rangeEnd: primaryBundle.span.end } : {}),
        ongoing: primaryBundle.span.ongoing,
        bundleKind: primaryBundle.bundleKind,
        ch00Eligible: false,
        selectedForCh00: false,
      });
    }

    // Ensure exactly one chapter is marked primary
    if (!chapters.some((c) => c.isPrimary) && chapters.length > 0) {
      const mainFirst = chapters.find((c) => c.chapterKind === 'main') ?? chapters[0];
      mainFirst.isPrimary = true;
    }

    const primaryChapter = chapters.find((c) => c.isPrimary) ?? chapters[0];

    return {
      id: s.id,
      baseTitle: s.baseTitle,
      nativeBaseTitle: s.nativeBaseTitle,
      coverUrl: s.coverUrl,
      releaseDate: s.releaseDate,
      latestReleaseDate: s.latestReleaseDate,
      sources: s.sources,
      languages: s.languages,
      creators: s.creators,
      category: s.category,
      totalPages: s.totalPages,
      mergedTags: s.mergedTags,
      mergedNamespacedTags: s.mergedNamespacedTags,
      chapters,
      bundles,
      placeholders,
      conflicts: s.conflicts,
      primaryChapterId: primaryChapter?.entryId ?? s.primaryWorkId,
      isMultiChapter: s.isMultiChapter,
      isManualGroup: s.isManualGroup,
    };
  });

  return {
    entries,
    seriesGroups,
    borderlineLinks: compiled.borderlineLinks ?? [],
  };
}
