import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistSeriesGroup,
  NamespacedTags,
  ResolvedChapterItem,
  SeriesBundleItem,
} from '../core/types.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';
import {
  MAX_EXTRA_CHAPTER_URLS_PER_TARGET,
  buildLoadAllTargetsForCatalog,
  createInitialLoadAllState,
  extractExplicitSourcesForEntry,
  extractExplicitSourcesForSeries,
  mergeHydratedChaptersIntoBase,
  runCatalogLoadAllQueue,
} from '../modules/pipeline/CatalogLoadAll.ts';

function emptyNamespaces(): NamespacedTags {
  return { male: [], female: [], mixed: [], other: [] };
}

function makeListing(
  overrides: Partial<ArtistCatalogListing> & Pick<ArtistCatalogListing, 'source' | 'sourceId' | 'title'>
): ArtistCatalogListing {
  return {
    source: overrides.source,
    sourceId: overrides.sourceId,
    title: overrides.title,
    url: overrides.url ?? '',
    language: overrides.language ?? 'English',
    authors: overrides.authors ?? ['Kurogane'],
    tags: overrides.tags ?? [],
    identifiers: overrides.identifiers ?? {},
  };
}

function makeEntry(overrides: Partial<ArtistCatalogEntry> = {}): ArtistCatalogEntry {
  return {
    id: overrides.id ?? 'entry-1',
    coreTitleKey: overrides.coreTitleKey ?? 'midnight garden',
    displayTitle: overrides.displayTitle ?? 'Midnight Garden Ch. 1',
    coverUrl: overrides.coverUrl ?? null,
    releaseDate: overrides.releaseDate ?? null,
    sources: overrides.sources ?? ['dlsite'],
    languages: overrides.languages ?? ['English'],
    identifiers: overrides.identifiers ?? { dlsiteId: 'RJ123456' },
    creators: overrides.creators ?? { artists: ['Kurogane'], circle: 'Moonlight' },
    previewTags: overrides.previewTags ?? [],
    previewNamespacedTags: overrides.previewNamespacedTags ?? emptyNamespaces(),
    editions: overrides.editions ?? [
      makeListing({
        source: 'dlsite',
        sourceId: 'RJ123456',
        title: 'Midnight Garden Ch. 1',
        url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html',
      }),
    ],
    resolveInput: overrides.resolveInput ?? 'RJ123456',
  };
}

function makeSeries(
  entries: ArtistCatalogEntry[],
  extraBundles: SeriesBundleItem[] = []
): ArtistSeriesGroup {
  const chapters: ResolvedChapterItem[] = entries.map((entry, idx) => ({
    entryId: entry.id,
    entry,
    chapterKind: 'main',
    chapterNumber: idx + 1,
    chapterNumberText: String(idx + 1),
    chapterTitle: entry.displayTitle,
    chapterLabel: `Ch. ${idx + 1}`,
    sortOrder: idx + 1,
    isPrimary: idx === 0,
  }));

  return {
    id: 'series-midnight',
    baseTitle: 'Midnight Garden',
    coverUrl: null,
    releaseDate: null,
    latestReleaseDate: null,
    sources: Array.from(new Set(entries.flatMap((e) => e.sources))),
    languages: ['English'],
    creators: { artists: ['Kurogane'], circle: 'Moonlight' },
    mergedTags: [],
    mergedNamespacedTags: emptyNamespaces(),
    chapters,
    bundles: extraBundles,
    primaryChapterId: chapters[0]?.entryId ?? '',
    isMultiChapter: chapters.length > 1,
    isManualGroup: false,
  };
}

function makeChapterDraft(overrides: Partial<PipelineChapterDraft> = {}): PipelineChapterDraft {
  return {
    id: overrides.id ?? 'ch-1',
    chapterNumber: overrides.chapterNumber ?? '1',
    volume: overrides.volume ?? '',
    title: overrides.title ?? 'Chapter 1',
    language: overrides.language ?? 'en',
    scanlationGroup: overrides.scanlationGroup ?? '',
    scanlatorSource: overrides.scanlatorSource,
    scanlatorCandidates: overrides.scanlatorCandidates,
    segments: overrides.segments ?? [],
  };
}

describe('CatalogLoadAll', () => {
  it('createInitialLoadAllState returns a clean idle state', () => {
    const state = createInitialLoadAllState();
    assert.equal(state.phase, 'idle');
    assert.equal(state.totalTargets, 0);
    assert.equal(state.completedTargets, 0);
    assert.equal(state.failedTargets, 0);
    assert.equal(state.chaptersPulled, 0);
    assert.deepEqual(state.activeTitles, []);
    assert.deepEqual(state.itemStatusById, {});
  });

  it('extractExplicitSourcesForEntry extracts all 5 providers and only acquirable gallery URLs', () => {
    const entry = makeEntry({
      sources: ['dlsite', 'e-hentai', 'nhentai', 'mangaupdates', 'mangadex'],
      identifiers: {
        dlsiteId: 'RJ999111',
        ehGalleryId: '1234567',
        ehGalleryToken: 'abcdef0123',
        nhentaiId: '543210',
        mangaUpdatesId: '98765',
        mangaDexId: '11111111-2222-3333-4444-555555555555',
      },
      editions: [
        makeListing({
          source: 'dlsite',
          sourceId: 'RJ999111',
          title: 'Work',
          url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ999111.html',
        }),
        makeListing({
          source: 'e-hentai',
          sourceId: '1234567/abcdef0123',
          title: 'Work EH',
          url: 'https://e-hentai.org/g/1234567/abcdef0123/',
        }),
        makeListing({
          source: 'nhentai',
          sourceId: '543210',
          title: 'Work NH',
          url: 'https://nhentai.net/g/543210/',
        }),
        makeListing({
          source: 'e-hentai',
          sourceId: 'bad',
          title: 'Unsafe SSRF',
          url: 'http://127.0.0.1:8080/g/123/abc/',
        }),
      ],
    });

    const { explicitSources, extraChapterUrls } = extractExplicitSourcesForEntry(entry);
    assert.equal(
      explicitSources.dlsite,
      'https://www.dlsite.com/maniax/work/=/product_id/RJ999111.html'
    );
    assert.equal(explicitSources['e-hentai'], 'https://e-hentai.org/g/1234567/abcdef0123/');
    assert.equal(explicitSources.nhentai, 'https://nhentai.net/g/543210/');
    assert.equal(explicitSources.mangaupdates, '98765');
    assert.equal(explicitSources.mangadex, '11111111-2222-3333-4444-555555555555');

    assert.deepEqual(extraChapterUrls, [
      'https://e-hentai.org/g/1234567/abcdef0123/',
      'https://nhentai.net/g/543210/',
    ]);
  });

  it('extractExplicitSourcesForSeries aggregates chapters and bundle editions and caps extra URLs at 12', () => {
    const ch1 = makeEntry({
      id: 'c1',
      identifiers: { dlsiteId: 'RJ100001' },
      editions: [
        makeListing({
          source: 'dlsite',
          sourceId: 'RJ100001',
          title: 'Ch 1',
          url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ100001.html',
        }),
        ...Array.from({ length: 10 }, (_, idx) =>
          makeListing({
            source: 'nhentai',
            sourceId: String(400000 + idx),
            title: `Ch 1 Mirror ${idx}`,
            url: `https://nhentai.net/g/${400000 + idx}/`,
          })
        ),
      ],
    });

    const ch2 = makeEntry({
      id: 'c2',
      identifiers: { ehGalleryId: '2222222', ehGalleryToken: '0123456789' },
      editions: [
        makeListing({
          source: 'e-hentai',
          sourceId: '2222222/0123456789',
          title: 'Ch 2',
          url: 'https://e-hentai.org/g/2222222/0123456789/',
        }),
      ],
    });

    const bundleEntry = makeEntry({
      id: 'bundle-entry-1',
      displayTitle: 'Midnight Garden Complete Edition',
      sources: ['nhentai'],
      identifiers: { nhentaiId: '900001' },
      editions: [
        makeListing({
          source: 'nhentai',
          sourceId: '900001',
          title: 'Complete',
          url: 'https://nhentai.net/g/900001/',
        }),
        makeListing({
          source: 'nhentai',
          sourceId: '900002',
          title: 'Complete 2',
          url: 'https://nhentai.net/g/900002/',
        }),
        makeListing({
          source: 'nhentai',
          sourceId: '900003',
          title: 'Complete 3',
          url: 'https://nhentai.net/g/900003/',
        }),
      ],
    });

    const series = makeSeries([ch1, ch2], [
      {
        entryId: bundleEntry.id,
        entry: bundleEntry,
        bundleKind: 'official-compilation',
        ch00Eligible: true,
        selectedForCh00: true,
        languages: ['English'],
        selectedCh00Languages: ['en'],
        coveredChapterNumbers: [1, 2],
        label: 'Complete Edition',
        spanSummary: 'Ch. 1-2',
      },
    ]);

    const { primaryEntry, explicitSources, extraChapterUrls } =
      extractExplicitSourcesForSeries(series);
    assert.equal(primaryEntry?.id, 'c1');
    assert.equal(
      explicitSources.dlsite,
      'https://www.dlsite.com/maniax/work/=/product_id/RJ100001.html'
    );
    assert.equal(explicitSources['e-hentai'], 'https://e-hentai.org/g/2222222/0123456789/');
    assert.equal(extraChapterUrls.length, MAX_EXTRA_CHAPTER_URLS_PER_TARGET);
    assert.ok(extraChapterUrls.includes('https://e-hentai.org/g/2222222/0123456789/'));
    assert.ok(extraChapterUrls.includes('https://nhentai.net/g/900001/'));
  });

  it('buildLoadAllTargetsForCatalog respects grouped vs flat mode, alreadyLoadedIds, and forceReload', () => {
    const e1 = makeEntry({ id: 'e1', displayTitle: 'Alpha 1', resolveInput: 'RJ1' });
    const e2 = makeEntry({ id: 'e2', displayTitle: 'Alpha 2', resolveInput: 'RJ2' });
    const series = makeSeries([e1, e2]);

    const groupedFresh = buildLoadAllTargetsForCatalog({
      viewMode: 'grouped',
      seriesGroups: [series],
      entries: [e1, e2],
    });
    assert.equal(groupedFresh.length, 1);
    assert.equal(groupedFresh[0].targetId, 'series-midnight');
    assert.equal(groupedFresh[0].editKey, 'series:series-midnight');
    assert.deepEqual(groupedFresh[0].entryIds, ['e1', 'e2']);

    const groupedSkipped = buildLoadAllTargetsForCatalog({
      viewMode: 'grouped',
      seriesGroups: [series],
      entries: [e1, e2],
      alreadyLoadedIds: new Set(['series-midnight']),
    });
    assert.equal(groupedSkipped.length, 0);

    const groupedForced = buildLoadAllTargetsForCatalog({
      viewMode: 'grouped',
      seriesGroups: [series],
      entries: [e1, e2],
      alreadyLoadedIds: new Set(['series-midnight']),
      forceReload: true,
    });
    assert.equal(groupedForced.length, 1);

    const flatTargets = buildLoadAllTargetsForCatalog({
      viewMode: 'flat',
      seriesGroups: [series],
      entries: [e1, e2],
      alreadyLoadedIds: new Set(['e1']),
    });
    assert.equal(flatTargets.length, 1);
    assert.equal(flatTargets[0].targetId, 'e2');
    assert.equal(flatTargets[0].editKey, 'entry:e2');
  });

  it('mergeHydratedChaptersIntoBase enriches existing segments, attaches missing material, and appends new language rows', () => {
    const baseChapters: PipelineChapterDraft[] = [
      makeChapterDraft({
        id: 'base-1',
        chapterNumber: '1',
        language: 'en',
        scanlationGroup: '',
        segments: [
          {
            id: 'seg-1',
            sourceType: 'nhentai',
            sourceId: '500100',
            sourceUrl: 'https://nhentai.net/g/500100/',
            title: 'Ch 1',
            pageCount: 0,
            coverUrl: null,
            probeStatus: 'idle',
          },
        ],
      }),
      makeChapterDraft({
        id: 'base-2',
        chapterNumber: '2',
        language: 'en',
        scanlationGroup: '',
        segments: [],
      }),
    ];

    const discoveredChapters: PipelineChapterDraft[] = [
      makeChapterDraft({
        id: 'disc-1',
        chapterNumber: '1',
        language: 'en',
        scanlationGroup: 'FAKKU',
        segments: [
          {
            id: 'dseg-1',
            sourceType: 'nhentai',
            sourceId: '500100',
            sourceUrl: 'https://nhentai.net/g/500100/',
            title: 'Ch 1 [FAKKU]',
            pageCount: 34,
            coverUrl: 'https://t3.nhentai.net/galleries/500100/cover.jpg',
            inferredScanlator: 'FAKKU',
            scanlatorSource: 'official',
            probeStatus: 'ready',
          },
        ],
      }),
      makeChapterDraft({
        id: 'disc-2',
        chapterNumber: '2',
        language: 'en',
        scanlationGroup: 'Irodori Comics',
        segments: [
          {
            id: 'dseg-2',
            sourceType: 'e-hentai',
            sourceId: '9999999/abcdef0123',
            sourceUrl: 'https://e-hentai.org/g/9999999/abcdef0123/',
            title: 'Ch 2',
            pageCount: 28,
            coverUrl: 'https://ehgt.org/cover.jpg',
            inferredScanlator: 'Irodori Comics',
            probeStatus: 'ready',
          },
        ],
      }),
      makeChapterDraft({
        id: 'disc-1-ja',
        chapterNumber: '1',
        language: 'ja',
        scanlationGroup: '',
        segments: [
          {
            id: 'dseg-1-ja',
            sourceType: 'e-hentai',
            sourceId: '8888888/1234567890',
            sourceUrl: 'https://e-hentai.org/g/8888888/1234567890/',
            title: 'Ch 1 Raw',
            pageCount: 34,
            coverUrl: null,
            probeStatus: 'ready',
          },
        ],
      }),
    ];

    const result = mergeHydratedChaptersIntoBase(baseChapters, discoveredChapters);
    assert.equal(result.enrichedCount, 1);
    assert.equal(result.attachedCount, 1);
    assert.equal(result.addedCount, 1);
    assert.equal(result.chapters.length, 3);

    const ch1En = result.chapters.find((c) => c.chapterNumber === '1' && c.language === 'en');
    assert.equal(ch1En?.segments[0].pageCount, 34);
    assert.equal(ch1En?.segments[0].coverUrl, 'https://t3.nhentai.net/galleries/500100/cover.jpg');
    assert.equal(ch1En?.scanlationGroup, 'FAKKU');

    const ch2En = result.chapters.find((c) => c.chapterNumber === '2' && c.language === 'en');
    assert.equal(ch2En?.segments.length, 1);
    assert.equal(ch2En?.segments[0].pageCount, 28);
    assert.equal(ch2En?.scanlationGroup, 'Irodori Comics');

    const ch1Ja = result.chapters.find((c) => c.chapterNumber === '1' && c.language === 'ja');
    assert.equal(ch1Ja?.segments.length, 1);
  });

  it('runCatalogLoadAllQueue enforces bounded concurrency and isolates per-item failures', async () => {
    const entries = Array.from({ length: 7 }, (_, i) =>
      makeEntry({ id: `item-${i}`, displayTitle: `Title ${i}`, resolveInput: `RJ${i}` })
    );
    const targets = buildLoadAllTargetsForCatalog({
      viewMode: 'flat',
      seriesGroups: [],
      entries,
    });

    let inFlight = 0;
    let peakInFlight = 0;
    const succeeded: string[] = [];
    const errored: string[] = [];

    const summary = await runCatalogLoadAllQueue({
      targets,
      concurrency: 3,
      executeTarget: async (target) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        if (target.targetId === 'item-2') {
          throw new Error('Upstream 429');
        }
        return target.targetId;
      },
      onItemDone: (target) => succeeded.push(target.targetId),
      onItemError: (target, msg) => errored.push(`${target.targetId}:${msg}`),
    });

    assert.ok(peakInFlight <= 3, `Expected peak concurrency <= 3, got ${peakInFlight}`);
    assert.ok(peakInFlight >= 2, `Expected concurrent execution, got peak ${peakInFlight}`);
    assert.equal(summary.completed, 6);
    assert.equal(summary.failed, 1);
    assert.equal(summary.cancelled, false);
    assert.equal(succeeded.length, 6);
    assert.deepEqual(errored, ['item-2:Upstream 429']);
  });

  it('runCatalogLoadAllQueue halts cleanly when aborted via AbortSignal', async () => {
    const entries = Array.from({ length: 8 }, (_, i) =>
      makeEntry({ id: `abort-${i}`, displayTitle: `Abort ${i}`, resolveInput: `RJ${i}` })
    );
    const targets = buildLoadAllTargetsForCatalog({
      viewMode: 'flat',
      seriesGroups: [],
      entries,
    });

    const controller = new AbortController();
    let started = 0;

    const summary = await runCatalogLoadAllQueue({
      targets,
      concurrency: 2,
      signal: controller.signal,
      executeTarget: async (_target, signal) => {
        started += 1;
        if (started >= 2) {
          controller.abort();
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 40);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
        return 'ok';
      },
    });

    assert.equal(summary.cancelled, true);
    assert.ok(started < targets.length, `Expected abort to stop remaining items (started ${started})`);
  });
});
