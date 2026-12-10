import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ArtistSourcerSummary,
  ChapterGroupingOverrides,
  ITranslatorModule,
} from '../../core/types.ts';
import { DLsiteSourcer } from '../sourcers/DLsiteSourcer.ts';
import { EHentaiSourcer } from '../sourcers/EHentaiSourcer.ts';
import { MangaUpdatesSourcer } from '../sourcers/MangaUpdatesSourcer.ts';
import { NHentaiSourcer } from '../sourcers/NHentaiSourcer.ts';
import { MangaDexSourcer } from '../sourcers/MangaDexSourcer.ts';
import {
  cleanSingleDisplayTitle,
  cleanTranslatedTitle,
  isJapaneseOrCjk,
  normalizeSeriesTitleKey,
  prepareJapaneseTitleForTranslation,
} from '../normalizers/TitleNormalizer.ts';
import { compileCatalog } from '../compiler/compileCatalog.ts';
import { adaptCompiledCatalog } from '../compiler/adapter.ts';
import { DLsiteRecoveryCache, recoverMissingDLsiteListings } from '../compiler/dlsiteRecovery.ts';
import { loadArtistOverrides } from '../compiler/overrideStore.ts';
import { recordArtistCatalogFixture } from '../compiler/fixtureRecorder.ts';

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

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
  overrides?: ChapterGroupingOverrides;
  recordFixture?: boolean;
  enableDLsiteRecovery?: boolean;
}

/**
 * Strips bracketed creator/event/language/edition tags and subtitles from a work title
 * to produce a normalized core title key via the unified TitleNormalizer.
 */
export function normalizeCoreTitle(rawTitle: string): string {
  if (!rawTitle) return '';
  const head = rawTitle.split('|')[0] || rawTitle;
  return normalizeSeriesTitleKey(head);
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
  private dlsiteRecoveryCache: DLsiteRecoveryCache;

  constructor(
    dlsite: DLsiteSourcer,
    ehentai: EHentaiSourcer,
    mangaUpdates?: MangaUpdatesSourcer,
    nhentai?: NHentaiSourcer,
    mangaDex?: MangaDexSourcer,
    translator?: ITranslatorModule,
    dlsiteRecoveryCache?: DLsiteRecoveryCache
  ) {
    this.dlsite = dlsite;
    this.ehentai = ehentai;
    this.mangaUpdates = mangaUpdates;
    this.nhentai = nhentai;
    this.mangaDex = mangaDex;
    this.translator = translator;
    this.dlsiteRecoveryCache = dlsiteRecoveryCache ?? new DLsiteRecoveryCache();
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
      // Run non-DLsite sourcers concurrently first so detected Japanese creator aliases bridge into DLsite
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

    // Targeted DLsite link recovery (Phase 4b): recover missing DLsite listings via embedded RJ/BJ/VJ codes
    if (options?.enableDLsiteRecovery !== false && allListings.length > 0) {
      try {
        const recovered = await recoverMissingDLsiteListings(
          allListings,
          this.dlsite,
          this.dlsiteRecoveryCache,
          4
        );
        if (recovered.length > 0) {
          allListings.push(...recovered);
        }
      } catch {
        // Non-fatal; fallback to E-Hentai structural metadata
      }
    }

    // Optional fixture capture for golden-test dataset building
    if (options?.recordFixture && allListings.length > 0) {
      try {
        recordArtistCatalogFixture(trimmedQuery, scope, activeDiscoveries);
      } catch {
        // Non-fatal if fixture cannot be written
      }
    }

    // Load disk-persisted manual merge/split overrides unless explicitly supplied
    const persistedOverrides = options?.overrides ?? loadArtistOverrides(trimmedQuery, scope);
    const compiled = compileCatalog(allListings, {
      queryCreator: trimmedQuery,
      overrides: persistedOverrides,
    });
    const { entries, seriesGroups } = adaptCompiledCatalog(compiled, trimmedQuery);

    await this.translateJapaneseOnlyEntries(entries, seriesGroups);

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

  private async translateJapaneseOnlyEntries(
    entries: ArtistCatalogEntry[],
    seriesGroups?: ArtistCatalogResponse['seriesGroups']
  ): Promise<void> {
    if (!this.translator) return;

    const translatedByEntryId = new Map<string, { display: string; native: string }>();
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
          translatedByEntryId.set(entry.id, { display: cleaned, native: originalJapanese });
        }
      } catch {
        // Keep clean Japanese title if local ONNX translation fails for an entry
      }
    }

    if (seriesGroups && translatedByEntryId.size > 0) {
      for (const series of seriesGroups) {
        for (const ch of series.chapters) {
          const hit = translatedByEntryId.get(ch.entryId);
          if (hit) {
            ch.entry.nativeTitle = hit.native;
            ch.entry.displayTitle = hit.display;
            ch.entry.englishTitle = hit.display;
            ch.entry.titleTranslated = true;
          }
        }
        if (isJapaneseOrCjk(series.baseTitle)) {
          const primaryHit = translatedByEntryId.get(series.primaryChapterId);
          if (primaryHit) {
            series.nativeBaseTitle = series.nativeBaseTitle || series.baseTitle;
            series.baseTitle = primaryHit.display;
            series.titleTranslated = true;
          }
        }
      }
    }
  }

  /**
   * Deduplicates overlapping works across DLsite, E-Hentai, MangaUpdates, nhentai, and MangaDex
   * via the unified Work-Graph Catalog Compiler.
   */
  public static mergeListings(
    listings: ArtistCatalogListing[],
    queryCreator: string
  ): ArtistCatalogEntry[] {
    const compiled = compileCatalog(listings, { queryCreator });
    return adaptCompiledCatalog(compiled, queryCreator).entries;
  }
}
