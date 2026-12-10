import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistCatalogStreamEvent,
  ArtistCatalogTimings,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ArtistSourcerSummary,
  CatalogSourceName,
  CatalogTranslationPatch,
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
import { AliasBridgeStore } from '../cache/AliasBridgeStore.ts';
import {
  CATALOG_SNAPSHOT_FRESH_TTL_MS,
  CATALOG_SNAPSHOT_STALE_TTL_MS,
  PersistentResponseCache,
} from '../cache/PersistentResponseCache.ts';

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
  forceRefresh?: boolean;
}

export interface ArtistCatalogAggregatorOptions {
  aliasBridgeStore?: AliasBridgeStore | null;
  responseCache?: PersistentResponseCache | null;
  enableTimingLogs?: boolean;
}

interface CachedCatalogSnapshot {
  query: string;
  scope: ArtistSearchScope;
  detectedAliases: string[];
  rawListings: ArtistCatalogListing[];
  sourcers: ArtistSourcerSummary[];
  hasMore: boolean;
  nextCursors: ArtistCatalogResponse['nextCursors'];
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
const TRANSLATION_STREAM_BATCH_SIZE = 4;

export class ArtistCatalogAggregator {
  private dlsite: DLsiteSourcer;
  private ehentai: EHentaiSourcer;
  private mangaUpdates?: MangaUpdatesSourcer;
  private nhentai?: NHentaiSourcer;
  private mangaDex?: MangaDexSourcer;
  private translator?: ITranslatorModule;
  private dlsiteRecoveryCache: DLsiteRecoveryCache;
  private aliasBridgeStore?: AliasBridgeStore;
  private responseCache?: PersistentResponseCache;
  private enableTimingLogs: boolean;

  constructor(
    dlsite: DLsiteSourcer,
    ehentai: EHentaiSourcer,
    mangaUpdates?: MangaUpdatesSourcer,
    nhentai?: NHentaiSourcer,
    mangaDex?: MangaDexSourcer,
    translator?: ITranslatorModule,
    dlsiteRecoveryCache?: DLsiteRecoveryCache,
    options?: ArtistCatalogAggregatorOptions
  ) {
    this.dlsite = dlsite;
    this.ehentai = ehentai;
    this.mangaUpdates = mangaUpdates;
    this.nhentai = nhentai;
    this.mangaDex = mangaDex;
    this.translator = translator;
    this.dlsiteRecoveryCache = dlsiteRecoveryCache ?? new DLsiteRecoveryCache();
    this.aliasBridgeStore = options?.aliasBridgeStore ?? undefined;
    this.responseCache = options?.responseCache ?? undefined;
    this.enableTimingLogs = options?.enableTimingLogs ?? false;
  }

  public setTranslator(translator: ITranslatorModule): void {
    this.translator = translator;
  }

  private buildSnapshotKey(query: string, scope: ArtistSearchScope): string {
    return `${scope}:${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  }

  private logTimings(query: string, scope: ArtistSearchScope, timings: ArtistCatalogTimings, streaming: boolean): void {
    if (!this.enableTimingLogs) return;
    const sourcerSummary = Object.entries(timings.sourcers)
      .map(([k, v]) => `${k}=${v}ms`)
      .join(' ');
    console.log(
      `[CatalogTiming${streaming ? ':stream' : ''}] query="${query}" scope=${scope} total=${timings.totalMs}ms cacheHit=${timings.cacheHit} aliasHit=${Boolean(timings.aliasBridgeHit)} recovery=${timings.dlsiteRecoveryMs}ms compile=${timings.compileMs}ms translate=${timings.translateMs}ms sourcers=[${sourcerSummary}]`
    );
  }

  private compileSnapshotPayload(
    snapshot: CachedCatalogSnapshot,
    overrides: ChapterGroupingOverrides | undefined,
    elapsedMs: number,
    stale: boolean
  ): ArtistCatalogResponse {
    const compileStart = performance.now();
    const compiled = compileCatalog(snapshot.rawListings, {
      queryCreator: snapshot.query,
      overrides,
    });
    const { entries, seriesGroups, borderlineLinks } = adaptCompiledCatalog(
      compiled,
      snapshot.query
    );
    const compileMs = Math.round(performance.now() - compileStart);

    // Synchronously patch any already-cached translations (0ms I/O)
    this.applyCachedTranslationsSync(entries, seriesGroups);

    const timings: ArtistCatalogTimings = {
      sourcers: {},
      aliasBridgeMs: 0,
      dlsiteRecoveryMs: 0,
      compileMs,
      translateMs: 0,
      totalMs: Math.round(elapsedMs),
      cacheHit: !stale,
      staleSnapshotServed: stale,
    };

    return {
      query: snapshot.query,
      scope: snapshot.scope,
      detectedAliases: snapshot.detectedAliases,
      entries,
      totalEntries: entries.length,
      seriesGroups,
      borderlineLinks,
      totalSeriesGroups: seriesGroups.length,
      sourcers: snapshot.sourcers,
      hasMore: snapshot.hasMore,
      nextCursors: snapshot.nextCursors,
      durationMs: Math.round(elapsedMs),
      timings,
    };
  }

  /**
   * Non-streaming search (preserves full backwards compatibility with existing JSON endpoint & tests).
   */
  public async searchArtistWorks(
    query: string,
    options?: ArtistCatalogSearchOptions
  ): Promise<ArtistCatalogResponse> {
    let finalCatalog: ArtistCatalogResponse | null = null;
    await this.executeSearch(query, options, {
      streaming: false,
      onCompiled: (catalog) => {
        finalCatalog = catalog;
      },
    });
    if (!finalCatalog) {
      throw new Error('Catalog search failed to produce a compiled response');
    }
    return finalCatalog;
  }

  /**
   * Progressive streaming search (Phases 0–4):
   * 1. Immediately emits a cached SWR snapshot (fresh or stale) if available.
   * 2. Streams each sourcer's listings as soon as that sourcer resolves (DLsite runs in parallel
   *    whenever an alias bridge hit exists or query is CJK).
   * 3. Emits the compiled + override-applied catalog with already-cached translations applied
   *    synchronously BEFORE uncached ONNX translations run.
   * 4. Translates remaining Japanese titles in the background and streams incremental patch batches.
   * 5. Emits final `done` event with full per-stage timings.
   */
  public async searchArtistWorksStream(
    query: string,
    options: ArtistCatalogSearchOptions | undefined,
    emit: (event: ArtistCatalogStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    await this.executeSearch(query, options, {
      streaming: true,
      emit,
      signal,
    });
  }

  private async executeSearch(
    query: string,
    options: ArtistCatalogSearchOptions | undefined,
    mode: {
      streaming: boolean;
      emit?: (event: ArtistCatalogStreamEvent) => void;
      signal?: AbortSignal;
      onCompiled?: (catalog: ArtistCatalogResponse) => void;
    }
  ): Promise<void> {
    const startedAt = performance.now();
    const trimmedQuery = query.trim();
    const scope: ArtistSearchScope = options?.scope === 'circle' ? 'circle' : 'artist';
    const isLoadMore = Boolean(options?.isLoadMore);
    const forceRefresh = Boolean(options?.forceRefresh);
    const emit = mode.emit;
    const isAborted = () => Boolean(mode.signal?.aborted);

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
    let dlsiteCreatorId =
      options?.dlsiteCreatorId && /^(AJ|RG|BG)\d+$/i.test(options.dlsiteCreatorId.trim())
        ? options.dlsiteCreatorId.trim().toUpperCase()
        : undefined;
    let muAuthorId =
      options?.muAuthorId && /^\d{1,16}$/.test(options.muAuthorId.trim())
        ? options.muAuthorId.trim()
        : undefined;
    let mdAuthorId =
      options?.mdAuthorId &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        options.mdAuthorId.trim()
      )
        ? options.mdAuthorId.trim()
        : undefined;

    const persistedOverrides = options?.overrides ?? loadArtistOverrides(trimmedQuery, scope);

    // Phase 4 SWR Snapshot check (initial search only, when responseCache is configured)
    let staleSnapshotServed = false;
    const snapshotKey = this.buildSnapshotKey(trimmedQuery, scope);
    if (!isLoadMore && this.responseCache) {
      const snapHit = this.responseCache.get<CachedCatalogSnapshot>('catalog-snapshot', snapshotKey, {
        allowStale: true,
      });
      if (snapHit.hit && snapHit.value) {
        const snapshotCatalog = this.compileSnapshotPayload(
          snapHit.value,
          persistedOverrides,
          performance.now() - startedAt,
          !snapHit.fresh
        );

        if (snapHit.fresh && !forceRefresh) {
          // Fresh snapshot hit: serve immediately and finish (still translate any uncached titles in background)
          if (mode.streaming && emit) {
            emit({
              type: 'snapshot',
              catalog: snapshotCatalog,
              stale: false,
              elapsedMs: Math.round(performance.now() - startedAt),
            });
            const translateStart = performance.now();
            await this.translateJapaneseOnlyEntriesAsync(
              snapshotCatalog.entries,
              snapshotCatalog.seriesGroups,
              (patches) => {
                if (!isAborted()) {
                  emit({
                    type: 'translations',
                    patches,
                    elapsedMs: Math.round(performance.now() - startedAt),
                  });
                }
              },
              mode.signal
            );
            const translateMs = Math.round(performance.now() - translateStart);
            const totalMs = Math.round(performance.now() - startedAt);
            const doneTimings: ArtistCatalogTimings = {
              ...(snapshotCatalog.timings ?? {
                sourcers: {},
                aliasBridgeMs: 0,
                dlsiteRecoveryMs: 0,
                compileMs: 0,
                translateMs: 0,
                totalMs,
                cacheHit: true,
              }),
              translateMs,
              totalMs,
              cacheHit: true,
            };
            this.logTimings(trimmedQuery, scope, doneTimings, true);
            if (!isAborted()) {
              emit({ type: 'done', timings: doneTimings, durationMs: totalMs });
            }
            return;
          } else {
            // Non-streaming with fresh snapshot hit
            const translateStart = performance.now();
            await this.translateJapaneseOnlyEntries(
              snapshotCatalog.entries,
              snapshotCatalog.seriesGroups
            );
            const translateMs = Math.round(performance.now() - translateStart);
            const totalMs = Math.round(performance.now() - startedAt);
            snapshotCatalog.durationMs = totalMs;
            if (snapshotCatalog.timings) {
              snapshotCatalog.timings.translateMs = translateMs;
              snapshotCatalog.timings.totalMs = totalMs;
            }
            this.logTimings(trimmedQuery, scope, snapshotCatalog.timings!, false);
            mode.onCompiled?.(snapshotCatalog);
            return;
          }
        }

        // Stale snapshot (or forceRefresh with cached preview): show instantly while revalidating!
        if (mode.streaming && emit && !isAborted()) {
          staleSnapshotServed = true;
          emit({
            type: 'snapshot',
            catalog: snapshotCatalog,
            stale: true,
            elapsedMs: Math.round(performance.now() - startedAt),
          });
        }
      }
    }

    // Phase 2: Consult persisted alias bridge so repeat Latin-script searches run DLsite in parallel
    const aliasBridgeStart = performance.now();
    const storedBridge = !isLoadMore ? this.aliasBridgeStore?.get(trimmedQuery, scope) : null;
    const aliasBridgeHit = Boolean(
      storedBridge && (storedBridge.aliases.length > 0 || storedBridge.dlsiteCreatorId)
    );
    if (!dlsiteCreatorId && storedBridge?.dlsiteCreatorId) {
      dlsiteCreatorId = storedBridge.dlsiteCreatorId;
    }
    if (!muAuthorId && storedBridge?.muAuthorId) {
      muAuthorId = storedBridge.muAuthorId;
    }
    if (!mdAuthorId && storedBridge?.mdAuthorId) {
      mdAuthorId = storedBridge.mdAuthorId;
    }

    const seedAliases = Array.from(
      new Set([
        ...(options?.aliases ?? []),
        ...(storedBridge?.aliases ?? []),
      ])
    )
      .map((a) => a.trim())
      .filter((a) => a.length >= 2 && a.length <= 60);
    const aliasBridgeMs = Math.round(performance.now() - aliasBridgeStart);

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

    const sourcerTimings: Partial<Record<CatalogSourceName, number>> = {};

    const trackAndEmit = async (
      source: CatalogSourceName,
      runner: () => Promise<ArtistSourcerDiscovery | null>
    ): Promise<ArtistSourcerDiscovery | null> => {
      const t0 = performance.now();
      const discovery = await runner();
      if (!discovery) return null;
      const elapsed = Math.round(performance.now() - t0);
      sourcerTimings[source] = elapsed;

      if (mode.streaming && emit && !isAborted()) {
        emit({
          type: 'listings',
          source,
          items: discovery.items,
          sourcerSummary: {
            sourceName: discovery.sourceName,
            status: discovery.status,
            count: discovery.items.length,
            durationMs: discovery.durationMs,
            hasMore: discovery.hasMore,
            detectedCreatorId: discovery.detectedCreatorId,
            error: discovery.error,
          },
          durationMs: elapsed,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
      }
      return discovery;
    };

    const runDlsite = (aliasesForDl: string[]): Promise<ArtistSourcerDiscovery | null> =>
      shouldRunDlsite
        ? trackAndEmit('dlsite', () =>
            this.dlsite.searchByCreator(trimmedQuery, {
              scope,
              aliases: aliasesForDl,
              page: dlsitePage ?? 1,
              creatorId: dlsiteCreatorId,
            })
          )
        : Promise.resolve(null);

    const runEhentai = (): Promise<ArtistSourcerDiscovery | null> =>
      shouldRunEhentai
        ? trackAndEmit('e-hentai', () =>
            this.ehentai.searchByCreator(trimmedQuery, {
              scope,
              nextCursor: ehNext,
            })
          )
        : Promise.resolve(null);

    const runMu = (): Promise<ArtistSourcerDiscovery | null> =>
      this.mangaUpdates && shouldRunMu
        ? trackAndEmit('mangaupdates', () =>
            this.mangaUpdates!.searchByCreator(trimmedQuery, {
              scope,
              authorId: muAuthorId,
              aliases: seedAliases,
            })
          )
        : Promise.resolve(null);

    const runNh = (): Promise<ArtistSourcerDiscovery | null> =>
      this.nhentai && shouldRunNh
        ? trackAndEmit('nhentai', () =>
            this.nhentai!.searchByCreator(trimmedQuery, { scope, page: nhPage ?? 1 })
          )
        : Promise.resolve(null);

    const runMd = (): Promise<ArtistSourcerDiscovery | null> =>
      this.mangaDex && shouldRunMd
        ? trackAndEmit('mangadex', () =>
            this.mangaDex!.searchByCreator(trimmedQuery, {
              scope,
              authorId: mdAuthorId,
              offset: mdOffset ?? 0,
              aliases: seedAliases,
            })
          )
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
      // Cold Latin-script search: run non-DLsite sourcers concurrently first to discover Japanese aliases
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
      if (!isAborted()) {
        dlDiscovery = await runDlsite(bridgedAliases);
      }
    }

    if (isAborted()) return;

    const detectedAliases = Array.from(
      new Set([
        ...seedAliases,
        ...(ehDiscovery?.detectedAliases ?? []),
        ...(nhDiscovery?.detectedAliases ?? []),
      ])
    ).filter((a) => a.toLowerCase() !== trimmedQuery.toLowerCase());

    // Persist discovered aliases & creator IDs so subsequent searches parallelize DLsite immediately
    if (!isLoadMore && this.aliasBridgeStore) {
      this.aliasBridgeStore.save({
        query: trimmedQuery,
        scope,
        aliases: detectedAliases,
        dlsiteCreatorId: dlDiscovery?.detectedCreatorId || dlsiteCreatorId,
        muAuthorId: muDiscovery?.detectedCreatorId || muAuthorId,
        mdAuthorId: mdDiscovery?.detectedCreatorId || mdAuthorId,
      });
    }

    const activeDiscoveries = [
      dlDiscovery,
      ehDiscovery,
      muDiscovery,
      nhDiscovery,
      mdDiscovery,
    ].filter((d): d is ArtistSourcerDiscovery => Boolean(d));

    const allListings: ArtistCatalogListing[] = activeDiscoveries.flatMap((d) => d.items);

    // Targeted DLsite link recovery (Phase 4b): recover missing DLsite listings via embedded RJ/BJ/VJ codes
    const recoveryStart = performance.now();
    if (options?.enableDLsiteRecovery !== false && allListings.length > 0 && !isAborted()) {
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
    const dlsiteRecoveryMs = Math.round(performance.now() - recoveryStart);

    // Optional fixture capture for golden-test dataset building
    if (options?.recordFixture && allListings.length > 0) {
      try {
        recordArtistCatalogFixture(trimmedQuery, scope, activeDiscoveries);
      } catch {
        // Non-fatal if fixture cannot be written
      }
    }

    const compileStart = performance.now();
    const compiled = compileCatalog(allListings, {
      queryCreator: trimmedQuery,
      overrides: persistedOverrides,
    });
    const { entries, seriesGroups, borderlineLinks } = adaptCompiledCatalog(
      compiled,
      trimmedQuery
    );
    const compileMs = Math.round(performance.now() - compileStart);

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

    const hasMore = Boolean(
      nextCursors.dlsitePage ||
        nextCursors.ehNext ||
        nextCursors.nhPage ||
        nextCursors.mdOffset !== undefined
    );

    // Save raw snapshot for instant SWR hits on repeat searches
    if (!isLoadMore && this.responseCache && allListings.length > 0) {
      const snapshotPayload: CachedCatalogSnapshot = {
        query: trimmedQuery,
        scope,
        detectedAliases,
        rawListings: allListings,
        sourcers,
        hasMore,
        nextCursors,
      };
      this.responseCache.set(
        'catalog-snapshot',
        snapshotKey,
        snapshotPayload,
        CATALOG_SNAPSHOT_FRESH_TTL_MS,
        CATALOG_SNAPSHOT_STALE_TTL_MS
      );
    }

    if (mode.streaming && emit) {
      // Phase 3: Apply already-cached translations synchronously, emit compiled catalog immediately,
      // then translate remaining Japanese titles asynchronously and push incremental patches!
      this.applyCachedTranslationsSync(entries, seriesGroups);

      const preTranslateMs = Math.round(performance.now() - startedAt);
      const compiledTimings: ArtistCatalogTimings = {
        sourcers: sourcerTimings,
        aliasBridgeMs,
        dlsiteRecoveryMs,
        compileMs,
        translateMs: 0,
        totalMs: preTranslateMs,
        cacheHit: false,
        staleSnapshotServed,
        aliasBridgeHit,
      };

      const compiledResponse: ArtistCatalogResponse = {
        query: trimmedQuery,
        scope,
        detectedAliases,
        entries,
        totalEntries: entries.length,
        seriesGroups,
        borderlineLinks,
        totalSeriesGroups: seriesGroups.length,
        sourcers,
        hasMore,
        nextCursors,
        durationMs: preTranslateMs,
        timings: compiledTimings,
      };

      if (!isAborted()) {
        emit({
          type: 'compiled',
          catalog: compiledResponse,
          elapsedMs: preTranslateMs,
        });
      }

      const translateStart = performance.now();
      await this.translateJapaneseOnlyEntriesAsync(
        entries,
        seriesGroups,
        (patches) => {
          if (!isAborted()) {
            emit({
              type: 'translations',
              patches,
              elapsedMs: Math.round(performance.now() - startedAt),
            });
          }
        },
        mode.signal
      );
      const translateMs = Math.round(performance.now() - translateStart);
      const totalMs = Math.round(performance.now() - startedAt);
      const finalTimings: ArtistCatalogTimings = {
        ...compiledTimings,
        translateMs,
        totalMs,
      };

      this.logTimings(trimmedQuery, scope, finalTimings, true);
      if (!isAborted()) {
        emit({
          type: 'done',
          timings: finalTimings,
          durationMs: totalMs,
        });
      }
      return;
    }

    // Non-streaming path: keep synchronous translation for backwards compatibility
    const translateStart = performance.now();
    await this.translateJapaneseOnlyEntries(entries, seriesGroups);
    const translateMs = Math.round(performance.now() - translateStart);
    const totalMs = Math.round(performance.now() - startedAt);

    const timings: ArtistCatalogTimings = {
      sourcers: sourcerTimings,
      aliasBridgeMs,
      dlsiteRecoveryMs,
      compileMs,
      translateMs,
      totalMs,
      cacheHit: false,
      staleSnapshotServed,
      aliasBridgeHit,
    };

    this.logTimings(trimmedQuery, scope, timings, false);

    mode.onCompiled?.({
      query: trimmedQuery,
      scope,
      detectedAliases,
      entries,
      totalEntries: entries.length,
      seriesGroups,
      borderlineLinks,
      totalSeriesGroups: seriesGroups.length,
      sourcers,
      hasMore,
      nextCursors,
      durationMs: totalMs,
      timings,
    });
  }

  /**
   * Synchronously patches any entry/series titles that already exist in the persistent translation cache.
   */
  private applyCachedTranslationsSync(
    entries: ArtistCatalogEntry[],
    seriesGroups?: ArtistCatalogResponse['seriesGroups']
  ): void {
    if (!this.translator?.getCachedTranslation) return;

    const translatedByEntryId = new Map<string, { display: string; native: string }>();

    for (const entry of entries) {
      if (!isJapaneseOrCjk(entry.displayTitle)) continue;
      const originalJapanese = entry.nativeTitle || entry.displayTitle;
      const prepared = prepareJapaneseTitleForTranslation(originalJapanese);
      if (!prepared || !isJapaneseOrCjk(prepared)) continue;

      const cachedRaw = this.translator.getCachedTranslation(prepared);
      const cleaned = cachedRaw ? cleanTranslatedTitle(cachedRaw) : '';
      if (cleaned && !isJapaneseOrCjk(cleaned)) {
        entry.nativeTitle = originalJapanese;
        entry.displayTitle = cleaned;
        entry.englishTitle = cleaned;
        entry.titleTranslated = true;
        translatedByEntryId.set(entry.id, { display: cleaned, native: originalJapanese });
      }
    }

    if (seriesGroups && translatedByEntryId.size > 0) {
      this.applyTranslatedMapToSeries(seriesGroups, translatedByEntryId);
    }
  }

  private applyTranslatedMapToSeries(
    seriesGroups: ArtistCatalogResponse['seriesGroups'],
    translatedByEntryId: Map<string, { display: string; native: string }>
  ): Map<string, string> {
    const entryToSeriesId = new Map<string, string>();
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
          entryToSeriesId.set(series.primaryChapterId, series.id);
        }
      }
    }
    return entryToSeriesId;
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
      this.applyTranslatedMapToSeries(seriesGroups, translatedByEntryId);
    }
  }

  private async translateJapaneseOnlyEntriesAsync(
    entries: ArtistCatalogEntry[],
    seriesGroups: ArtistCatalogResponse['seriesGroups'],
    onPatchBatch: (patches: CatalogTranslationPatch[]) => void,
    signal?: AbortSignal
  ): Promise<void> {
    if (!this.translator) return;

    let translatedCount = 0;
    let pendingPatches: CatalogTranslationPatch[] = [];

    const flush = () => {
      if (pendingPatches.length === 0) return;
      onPatchBatch(pendingPatches);
      pendingPatches = [];
    };

    for (const entry of entries) {
      if (signal?.aborted) break;
      if (translatedCount >= MAX_AUTO_TRANSLATE_CATALOG_TITLES) break;
      if (!isJapaneseOrCjk(entry.displayTitle)) continue;

      const originalJapanese = entry.nativeTitle || entry.displayTitle;
      const prepared = prepareJapaneseTitleForTranslation(originalJapanese);
      if (!prepared || !isJapaneseOrCjk(prepared)) continue;

      translatedCount += 1;
      try {
        const translatedRaw = await this.translator.translateToEnglish(prepared);
        if (signal?.aborted) break;
        const cleaned = translatedRaw ? cleanTranslatedTitle(translatedRaw) : '';
        if (cleaned && !isJapaneseOrCjk(cleaned)) {
          entry.nativeTitle = originalJapanese;
          entry.displayTitle = cleaned;
          entry.englishTitle = cleaned;
          entry.titleTranslated = true;

          const miniMap = new Map([[entry.id, { display: cleaned, native: originalJapanese }]]);
          const seriesMap = this.applyTranslatedMapToSeries(seriesGroups, miniMap);

          pendingPatches.push({
            entryId: entry.id,
            displayTitle: cleaned,
            nativeTitle: originalJapanese,
            ...(seriesMap.get(entry.id) ? { seriesId: seriesMap.get(entry.id) } : {}),
          });

          if (pendingPatches.length >= TRANSLATION_STREAM_BATCH_SIZE) {
            flush();
          }
        }
      } catch {
        // Keep clean Japanese title if local ONNX translation fails for an entry
      }
    }

    if (!signal?.aborted) {
      flush();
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
