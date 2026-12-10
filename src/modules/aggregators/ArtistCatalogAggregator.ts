import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ArtistSourcerSummary,
  CatalogSourceName,
  ITranslatorModule,
  NamespacedTags,
} from '../../core/types.ts';
import { DLsiteSourcer } from '../sourcers/DLsiteSourcer.ts';
import { EHentaiSourcer } from '../sourcers/EHentaiSourcer.ts';
import { MangaUpdatesSourcer } from '../sourcers/MangaUpdatesSourcer.ts';
import { NHentaiSourcer } from '../sourcers/NHentaiSourcer.ts';
import { MangaDexSourcer } from '../sourcers/MangaDexSourcer.ts';
import { TagNormalizer } from '../normalizers/TagNormalizer.ts';
import {
  cleanSingleDisplayTitle,
  cleanTranslatedTitle,
  isJapaneseOrCjk,
  prepareJapaneseTitleForTranslation,
  selectCanonicalTitles,
  splitCompoundTitle,
} from '../normalizers/TitleNormalizer.ts';
import { groupEntriesIntoSeries, parseChapterDescriptor } from './ChapterResolver.ts';

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;
const DEFAULT_HENTAI_TAGS = ['Adult', 'Hentai', 'Doujinshi'] as const;

const SOURCE_PRIORITY_ORDER: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

function sourceRank(source: CatalogSourceName): number {
  const idx = SOURCE_PRIORITY_ORDER.indexOf(source);
  return idx === -1 ? 99 : idx;
}

export interface ArtistCatalogSearchOptions {
  scope?: ArtistSearchScope;
  isLoadMore?: boolean;
  dlsitePage?: number;
  ehNext?: string;
  nhPage?: number;
  mdOffset?: number;
  dlsiteCreatorId?: string;
  muAuthorId?: string;
  mdAuthorId?: string;
  aliases?: string[];
}

/**
 * Strips bracketed creator/event/language/edition tags and subtitles from a work title
 * to produce a normalized core title key suitable for cross-source deduplication.
 */
export function normalizeCoreTitle(rawTitle: string): string {
  if (!rawTitle) return '';

  let cleaned = rawTitle.split('|')[0] || rawTitle;

  cleaned = cleaned
    .replace(/×/g, 'x')
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[\s　\-_.,!?！？。、「」『』~〜:：;；・'"`+＋/／]+/g, '')
    .toLowerCase()
    .trim();

  return cleaned;
}

/**
 * Cleans a display title by splitting compound pipe/slash titles, removing noisy leading creator
 * brackets and trailing edition/scanlator brackets, and prioritizing the best English title.
 */
export function cleanDisplayTitle(rawTitle: string): string {
  return cleanSingleDisplayTitle(rawTitle);
}

const MAX_AUTO_TRANSLATE_CATALOG_TITLES = 40;

export class ArtistCatalogAggregator {
  private dlsite: DLsiteSourcer;
  private ehentai: EHentaiSourcer;
  private mangaUpdates?: MangaUpdatesSourcer;
  private nhentai?: NHentaiSourcer;
  private mangaDex?: MangaDexSourcer;
  private translator?: ITranslatorModule;

  constructor(
    dlsite: DLsiteSourcer,
    ehentai: EHentaiSourcer,
    mangaUpdates?: MangaUpdatesSourcer,
    nhentai?: NHentaiSourcer,
    mangaDex?: MangaDexSourcer,
    translator?: ITranslatorModule
  ) {
    this.dlsite = dlsite;
    this.ehentai = ehentai;
    this.mangaUpdates = mangaUpdates;
    this.nhentai = nhentai;
    this.mangaDex = mangaDex;
    this.translator = translator;
  }

  public setTranslator(translator: ITranslatorModule): void {
    this.translator = translator;
  }

  public async searchArtistWorks(
    query: string,
    options?: ArtistCatalogSearchOptions
  ): Promise<ArtistCatalogResponse> {
    const startedAt = performance.now();
    const trimmedQuery = query.trim();
    const scope: ArtistSearchScope = options?.scope === 'circle' ? 'circle' : 'artist';
    const isLoadMore = Boolean(options?.isLoadMore);
    const dlsitePage =
      options?.dlsitePage !== undefined
        ? Math.max(1, Math.min(20, Math.floor(options.dlsitePage)))
        : undefined;
    const nhPage =
      options?.nhPage !== undefined
        ? Math.max(1, Math.min(20, Math.floor(options.nhPage)))
        : undefined;
    const mdOffset =
      options?.mdOffset !== undefined
        ? Math.max(0, Math.min(1000, Math.floor(options.mdOffset)))
        : undefined;

    const ehNext =
      options?.ehNext && /^\d{1,12}$/.test(options.ehNext.trim())
        ? options.ehNext.trim()
        : undefined;
    const dlsiteCreatorId =
      options?.dlsiteCreatorId && /^(AJ|RG|BG)\d+$/i.test(options.dlsiteCreatorId.trim())
        ? options.dlsiteCreatorId.trim().toUpperCase()
        : undefined;
    const muAuthorId =
      options?.muAuthorId && /^\d{1,16}$/.test(options.muAuthorId.trim())
        ? options.muAuthorId.trim()
        : undefined;
    const mdAuthorId =
      options?.mdAuthorId &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        options.mdAuthorId.trim()
      )
        ? options.mdAuthorId.trim()
        : undefined;

    const seedAliases = (options?.aliases ?? [])
      .map((a) => a.trim())
      .filter((a) => a.length >= 2 && a.length <= 60);

    const hasCjkOrExistingBridge =
      CJK_REGEX.test(trimmedQuery) || Boolean(dlsiteCreatorId) || seedAliases.length > 0;

    let dlDiscovery: ArtistSourcerDiscovery | null = null;
    let ehDiscovery: ArtistSourcerDiscovery | null = null;
    let muDiscovery: ArtistSourcerDiscovery | null = null;
    let nhDiscovery: ArtistSourcerDiscovery | null = null;
    let mdDiscovery: ArtistSourcerDiscovery | null = null;

    // On Load More, ONLY query sourcers that explicitly have a next page/cursor
    const shouldRunDlsite = !isLoadMore || Boolean(dlsitePage && dlsitePage > 1);
    const shouldRunEhentai = !isLoadMore || Boolean(ehNext);
    const shouldRunMu = !isLoadMore;
    const shouldRunNh = !isLoadMore || Boolean(nhPage && nhPage > 1);
    const shouldRunMd = !isLoadMore || Boolean(mdOffset && mdOffset > 0);

    const runDlsite = (aliasesForDl: string[]): Promise<ArtistSourcerDiscovery | null> =>
      shouldRunDlsite
        ? this.dlsite.searchByCreator(trimmedQuery, {
            scope,
            aliases: aliasesForDl,
            page: dlsitePage ?? 1,
            creatorId: dlsiteCreatorId,
          })
        : Promise.resolve(null);

    const runEhentai = (): Promise<ArtistSourcerDiscovery | null> =>
      shouldRunEhentai
        ? this.ehentai.searchByCreator(trimmedQuery, {
            scope,
            nextCursor: ehNext,
          })
        : Promise.resolve(null);

    const runMu = (): Promise<ArtistSourcerDiscovery | null> =>
      this.mangaUpdates && shouldRunMu
        ? this.mangaUpdates.searchByCreator(trimmedQuery, {
            scope,
            authorId: muAuthorId,
            aliases: seedAliases,
          })
        : Promise.resolve(null);

    const runNh = (): Promise<ArtistSourcerDiscovery | null> =>
      this.nhentai && shouldRunNh
        ? this.nhentai.searchByCreator(trimmedQuery, { scope, page: nhPage ?? 1 })
        : Promise.resolve(null);

    const runMd = (): Promise<ArtistSourcerDiscovery | null> =>
      this.mangaDex && shouldRunMd
        ? this.mangaDex.searchByCreator(trimmedQuery, {
            scope,
            authorId: mdAuthorId,
            offset: mdOffset ?? 0,
            aliases: seedAliases,
          })
        : Promise.resolve(null);

    if (isLoadMore || hasCjkOrExistingBridge) {
      [dlDiscovery, ehDiscovery, muDiscovery, nhDiscovery, mdDiscovery] = await Promise.all([
        runDlsite(seedAliases),
        runEhentai(),
        runMu(),
        runNh(),
        runMd(),
      ]);
    } else {
      // Run non-DLsite sourcers concurrently first so detected Japanese creator aliases from E-Hentai & nhentai bridge into DLsite
      [ehDiscovery, muDiscovery, nhDiscovery, mdDiscovery] = await Promise.all([
        runEhentai(),
        runMu(),
        runNh(),
        runMd(),
      ]);
      const bridgedAliases = Array.from(
        new Set([
          ...seedAliases,
          ...(ehDiscovery?.detectedAliases ?? []),
          ...(nhDiscovery?.detectedAliases ?? []),
        ])
      );
      dlDiscovery = await runDlsite(bridgedAliases);
    }

    const detectedAliases = Array.from(
      new Set([
        ...seedAliases,
        ...(ehDiscovery?.detectedAliases ?? []),
        ...(nhDiscovery?.detectedAliases ?? []),
      ])
    ).filter((a) => a.toLowerCase() !== trimmedQuery.toLowerCase());

    const activeDiscoveries = [
      dlDiscovery,
      ehDiscovery,
      muDiscovery,
      nhDiscovery,
      mdDiscovery,
    ].filter((d): d is ArtistSourcerDiscovery => Boolean(d));

    const allListings: ArtistCatalogListing[] = activeDiscoveries.flatMap((d) => d.items);
    const entries = ArtistCatalogAggregator.mergeListings(allListings, trimmedQuery);
    await this.translateJapaneseOnlyEntries(entries);
    const seriesGroups = groupEntriesIntoSeries(entries);

    const sourcers: ArtistSourcerSummary[] = activeDiscoveries.map((d) => ({
      sourceName: d.sourceName,
      status: d.status,
      count: d.items.length,
      durationMs: d.durationMs,
      hasMore: d.hasMore,
      detectedCreatorId: d.detectedCreatorId,
      error: d.error,
    }));

    const nextCursors: ArtistCatalogResponse['nextCursors'] = {};
    if (dlDiscovery?.hasMore && dlDiscovery.nextPage) {
      nextCursors.dlsitePage = dlDiscovery.nextPage;
    }
    if (ehDiscovery?.hasMore && ehDiscovery.nextCursor) {
      nextCursors.ehNext = ehDiscovery.nextCursor;
    }
    if (nhDiscovery?.hasMore && nhDiscovery.nextPage) {
      nextCursors.nhPage = nhDiscovery.nextPage;
    }
    if (mdDiscovery?.hasMore && mdDiscovery.nextOffset !== undefined) {
      nextCursors.mdOffset = mdDiscovery.nextOffset;
    }

    return {
      query: trimmedQuery,
      scope,
      detectedAliases,
      entries,
      totalEntries: entries.length,
      seriesGroups,
      totalSeriesGroups: seriesGroups.length,
      sourcers,
      hasMore: Boolean(
        nextCursors.dlsitePage ||
          nextCursors.ehNext ||
          nextCursors.nhPage ||
          nextCursors.mdOffset !== undefined
      ),
      nextCursors,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  private async translateJapaneseOnlyEntries(entries: ArtistCatalogEntry[]): Promise<void> {
    if (!this.translator) return;

    let translatedCount = 0;
    for (const entry of entries) {
      if (translatedCount >= MAX_AUTO_TRANSLATE_CATALOG_TITLES) break;
      if (!isJapaneseOrCjk(entry.displayTitle)) continue;

      const originalJapanese = entry.nativeTitle || entry.displayTitle;
      const prepared = prepareJapaneseTitleForTranslation(originalJapanese);
      if (!prepared || !isJapaneseOrCjk(prepared)) continue;

      translatedCount += 1;
      try {
        const translatedRaw = await this.translator.translateToEnglish(prepared);
        const cleaned = translatedRaw ? cleanTranslatedTitle(translatedRaw) : '';
        if (cleaned && !isJapaneseOrCjk(cleaned)) {
          entry.nativeTitle = originalJapanese;
          entry.displayTitle = cleaned;
          entry.englishTitle = cleaned;
          entry.titleTranslated = true;
        }
      } catch {
        // Keep clean Japanese title if local ONNX translation fails for an entry
      }
    }
  }

  /**
   * Deduplicates overlapping works across DLsite, E-Hentai, MangaUpdates, nhentai, and MangaDex
   * into unified ArtistCatalogEntry records ordered by source priority.
   */
  public static mergeListings(
    listings: ArtistCatalogListing[],
    queryCreator: string
  ): ArtistCatalogEntry[] {
    const ordered = [...listings].sort((a, b) => sourceRank(a.source) - sourceRank(b.source));

    interface GroupBucket {
      keys: Set<string>;
      primaryKey: string;
      editions: ArtistCatalogListing[];
    }

    const groups: GroupBucket[] = [];
    const keyToGroup = new Map<string, GroupBucket>();

    for (const listing of ordered) {
      const candidateKeys = ArtistCatalogAggregator.extractMatchKeys(listing);
      let existingGroup: GroupBucket | undefined;

      for (const k of candidateKeys) {
        const hit = keyToGroup.get(k);
        if (hit) {
          existingGroup = hit;
          break;
        }
      }

      if (existingGroup) {
        const alreadyPresent = existingGroup.editions.some(
          (e) => e.source === listing.source && e.sourceId === listing.sourceId
        );
        if (!alreadyPresent) {
          existingGroup.editions.push(listing);
        }
        for (const k of candidateKeys) {
          existingGroup.keys.add(k);
          keyToGroup.set(k, existingGroup);
        }
      } else {
        const primaryKey = candidateKeys[0] || `${listing.source}:${listing.sourceId}`;
        const bucket: GroupBucket = {
          keys: new Set(candidateKeys),
          primaryKey,
          editions: [listing],
        };
        groups.push(bucket);
        for (const k of candidateKeys) {
          keyToGroup.set(k, bucket);
        }
      }
    }

    const entries = groups.map((group) =>
      ArtistCatalogAggregator.buildUnifiedEntry(group.primaryKey, group.editions, queryCreator)
    );

    entries.sort((a, b) => {
      const multiDiff = b.sources.length - a.sources.length;
      if (multiDiff !== 0) return multiDiff;
      if (a.releaseDate && b.releaseDate && a.releaseDate !== b.releaseDate) {
        return b.releaseDate.localeCompare(a.releaseDate);
      }
      if (a.releaseDate && !b.releaseDate) return -1;
      if (!a.releaseDate && b.releaseDate) return 1;
      return a.displayTitle.localeCompare(b.displayTitle);
    });

    return entries;
  }

  private static extractMatchKeys(listing: ArtistCatalogListing): string[] {
    const keys: string[] = [];
    if (listing.identifiers.dlsiteId) {
      keys.push(`dl:${listing.identifiers.dlsiteId.toUpperCase()}`);
    }
    if (listing.identifiers.mangaUpdatesId) {
      keys.push(`mu:${listing.identifiers.mangaUpdatesId.toLowerCase()}`);
    }
    if (listing.identifiers.nhentaiId) {
      keys.push(`nh:${listing.identifiers.nhentaiId}`);
    }
    if (listing.identifiers.mangaDexId) {
      keys.push(`md:${listing.identifiers.mangaDexId.toLowerCase()}`);
    }

    const pushCoreKeysForVariant = (text: string) => {
      const desc = parseChapterDescriptor(text);
      if (desc.hasExplicitMarker && desc.normalizedBaseKey.length >= 3) {
        const markerTag =
          desc.chapterKind === 'compilation'
            ? '#comp:00'
            : `#${desc.chapterKind}:${desc.chapterNumber ?? desc.sortOrder}`;
        const keyWithChapter = `core:${desc.normalizedBaseKey}${markerTag}`;
        if (!keys.includes(keyWithChapter)) {
          keys.push(keyWithChapter);
        }
        return;
      }
      const primaryCore = normalizeCoreTitle(text);
      if (primaryCore.length >= 3 && !keys.includes(`core:${primaryCore}`)) {
        keys.push(`core:${primaryCore}`);
      }
    };

    const pushCoreKeys = (raw?: string) => {
      if (!raw) return;
      const variants = splitCompoundTitle(raw);
      if (variants.length > 0) {
        for (const variant of variants) {
          pushCoreKeysForVariant(variant.text);
        }
      } else {
        pushCoreKeysForVariant(raw);
      }
    };

    pushCoreKeys(listing.titleNative);
    pushCoreKeys(listing.title);
    pushCoreKeys(listing.titleEnglish);

    if (keys.length === 0) {
      keys.push(`${listing.source}:${listing.sourceId}`);
    }
    return keys;
  }

  private static buildUnifiedEntry(
    coreTitleKey: string,
    editions: ArtistCatalogListing[],
    queryCreator: string
  ): ArtistCatalogEntry {
    // Editions are already sorted by SOURCE_PRIORITY_ORDER: dlsite > e-hentai > mangaupdates > nhentai > mangadex
    const dlsiteEdition = editions.find((e) => e.source === 'dlsite');
    const ehEditions = editions.filter((e) => e.source === 'e-hentai');
    const muEdition = editions.find((e) => e.source === 'mangaupdates');
    const nhEditions = editions.filter((e) => e.source === 'nhentai');
    const mdEdition = editions.find((e) => e.source === 'mangadex');

    const preferredEh =
      ehEditions.find((e) => e.language === 'English') ||
      ehEditions.find((e) => e.language === 'Japanese') ||
      ehEditions[0];
    const preferredNh =
      nhEditions.find((e) => e.language === 'English') ||
      nhEditions.find((e) => e.language === 'Japanese') ||
      nhEditions[0];

    const sourcesPresent = new Set<CatalogSourceName>(editions.map((e) => e.source));
    const sources: CatalogSourceName[] = SOURCE_PRIORITY_ORDER.filter((s) => sourcesPresent.has(s));

    const languageSet = new Set<string>();
    for (const ed of editions) {
      if (ed.language) languageSet.add(ed.language);
    }

    const artistSet = new Set<string>();
    let circle: string | undefined;
    for (const ed of editions) {
      if (!circle && ed.circle) circle = ed.circle;
      for (const a of ed.authors) {
        if (a.trim()) artistSet.add(a.trim());
      }
    }
    if (artistSet.size === 0 && queryCreator.trim()) {
      artistSet.add(queryCreator.trim());
    }

    // Prioritize English-language editions first within each sourcer when selecting canonical titles
    const prioritizedEditions: ArtistCatalogListing[] = [];
    const seenEditionKeys = new Set<string>();
    const addEdition = (ed?: ArtistCatalogListing) => {
      if (!ed) return;
      const k = `${ed.source}:${ed.sourceId}`;
      if (seenEditionKeys.has(k)) return;
      seenEditionKeys.add(k);
      prioritizedEditions.push(ed);
    };
    addEdition(dlsiteEdition);
    addEdition(preferredEh);
    addEdition(muEdition);
    addEdition(preferredNh);
    addEdition(mdEdition);
    for (const ed of editions) addEdition(ed);

    const selectedTitles = selectCanonicalTitles(
      prioritizedEditions.map((ed) => ({
        source: ed.source,
        title: ed.title,
        titleNative: ed.titleNative,
        titleEnglish: ed.titleEnglish,
      })),
      editions[0].title
    );

    const displayTitle = selectedTitles.display;
    const nativeTitle = selectedTitles.native;
    const rawEnglishCandidate = selectedTitles.english;

    const coverUrl =
      dlsiteEdition?.coverUrl ||
      preferredEh?.coverUrl ||
      muEdition?.coverUrl ||
      preferredNh?.coverUrl ||
      mdEdition?.coverUrl ||
      null;

    const dated = editions
      .map((e) => e.releaseDate)
      .filter((d): d is string => Boolean(d))
      .sort();
    const releaseDate = dated[0] ?? null;

    const pageCount = editions
      .map((e) => e.pageCount)
      .filter((n): n is number => typeof n === 'number' && n > 0)
      .sort((a, b) => b - a)[0];

    const category =
      dlsiteEdition?.category ||
      preferredEh?.category ||
      muEdition?.category ||
      preferredNh?.category ||
      mdEdition?.category;

    const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
      male: new Set(),
      female: new Set(),
      mixed: new Set(),
      other: new Set(),
    };
    const flatSet = new Set<string>();
    const assigned = new Set<string>();

    for (const ed of editions) {
      if (ed.namespacedTags) {
        (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
          for (const t of ed.namespacedTags![ns]) {
            const clean = t.trim().toLowerCase();
            if (clean) {
              nsBuckets[ns].add(clean);
              assigned.add(clean);
              flatSet.add(clean);
            }
          }
        });
      }
      if (ed.tags.length > 0) {
        const normalized = TagNormalizer.normalize(ed.tags);
        for (const t of normalized.englishTags) {
          const clean = t.trim().toLowerCase();
          if (clean) {
            flatSet.add(clean);
            if (!assigned.has(clean)) {
              nsBuckets[TagNormalizer.inferNamespace(clean)].add(clean);
              assigned.add(clean);
            }
          }
        }
      }
    }

    const isNonHentai = Boolean(category && /^non-h$/i.test(category.trim()));
    const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));
    const previewTags = isNonHentai
      ? Array.from(flatSet)
      : [
          ...DEFAULT_HENTAI_TAGS,
          ...Array.from(flatSet).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
        ];

    const identifiers: ArtistCatalogEntry['identifiers'] = {};
    if (dlsiteEdition?.identifiers.dlsiteId) {
      identifiers.dlsiteId = dlsiteEdition.identifiers.dlsiteId;
    }
    if (preferredEh?.identifiers.ehGalleryId) {
      identifiers.ehGalleryId = preferredEh.identifiers.ehGalleryId;
      identifiers.ehGalleryToken = preferredEh.identifiers.ehGalleryToken;
    }
    if (muEdition?.identifiers.mangaUpdatesId) {
      identifiers.mangaUpdatesId = muEdition.identifiers.mangaUpdatesId;
    } else if (mdEdition?.identifiers.mangaUpdatesId) {
      identifiers.mangaUpdatesId = mdEdition.identifiers.mangaUpdatesId;
    }
    if (preferredNh?.identifiers.nhentaiId) {
      identifiers.nhentaiId = preferredNh.identifiers.nhentaiId;
    }
    if (mdEdition?.identifiers.mangaDexId) {
      identifiers.mangaDexId = mdEdition.identifiers.mangaDexId;
    }
    if (mdEdition?.identifiers.anilistId) {
      identifiers.anilistId = mdEdition.identifiers.anilistId;
    }

    // Build optimal resolveInput combining clean title + artist with direct IDs so ALL 5 sourcers enrich on click
    const primaryArtist = Array.from(artistSet)[0] || queryCreator.trim();
    const cleanForSearch = cleanDisplayTitle(
      rawEnglishCandidate || dlsiteEdition?.title || displayTitle
    );
    const idTokens: string[] = [];
    if (identifiers.dlsiteId) idTokens.push(`[${identifiers.dlsiteId}]`);
    if (preferredEh?.url) idTokens.push(preferredEh.url);
    if (muEdition?.url) idTokens.push(muEdition.url);
    if (identifiers.nhentaiId) idTokens.push(`nh:${identifiers.nhentaiId}`);
    if (mdEdition?.url) idTokens.push(mdEdition.url);

    const resolveInput = `[${primaryArtist}] ${cleanForSearch}${idTokens.length > 0 ? ' ' + idTokens.join(' ') : ''}`.slice(
      0,
      480
    );

    const stableId =
      identifiers.dlsiteId ||
      (identifiers.ehGalleryId ? `EH-${identifiers.ehGalleryId}` : undefined) ||
      (identifiers.mangaUpdatesId ? `MU-${identifiers.mangaUpdatesId}` : undefined) ||
      (identifiers.nhentaiId ? `NH-${identifiers.nhentaiId}` : undefined) ||
      (identifiers.mangaDexId ? `MD-${identifiers.mangaDexId}` : undefined) ||
      coreTitleKey;

    return {
      id: stableId,
      coreTitleKey,
      displayTitle,
      nativeTitle: nativeTitle && nativeTitle !== displayTitle ? nativeTitle : undefined,
      englishTitle: rawEnglishCandidate,
      coverUrl,
      releaseDate,
      sources,
      languages: Array.from(languageSet),
      identifiers,
      creators: {
        circle,
        artists: Array.from(artistSet),
      },
      category,
      pageCount,
      previewTags,
      previewNamespacedTags: {
        male: Array.from(nsBuckets.male),
        female: Array.from(nsBuckets.female),
        mixed: Array.from(nsBuckets.mixed),
        other: Array.from(nsBuckets.other),
      },
      editions,
      resolveInput,
    };
  }
}
