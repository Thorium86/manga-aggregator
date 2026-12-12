import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PipelineOrchestrator,
  DEFAULT_CHAPTER_CONCURRENCY,
  MAX_CHAPTER_CONCURRENCY,
  clampChapterConcurrency,
} from '../modules/pipeline/PipelineOrchestrator.ts';
import type { AcquisitionEngine, AcquiredPageImage } from '../modules/pipeline/AcquisitionEngine.ts';
import type { MangaDotClient } from '../modules/publishers/MangaDotClient.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';
import { AdaptiveHostLimiter } from '../modules/http/AdaptiveHostLimiter.ts';
import { PersistentResponseCache } from '../modules/cache/PersistentResponseCache.ts';
import { AliasBridgeStore } from '../modules/cache/AliasBridgeStore.ts';
import { SynopsisTranslator } from '../modules/normalizers/SynopsisTranslator.ts';
import { ArtistCatalogAggregator } from '../modules/aggregators/ArtistCatalogAggregator.ts';
import type { DLsiteSourcer } from '../modules/sourcers/DLsiteSourcer.ts';
import type { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer.ts';
import type {
  ArtistCatalogStreamEvent,
  ArtistSourcerDiscovery,
  ITranslatorModule,
} from '../core/types.ts';
import {
  selectMinimalSourcesForTarget,
  TieredHydrationScheduler,
  type CatalogLoadAllTarget,
} from '../modules/pipeline/CatalogLoadAll.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeChapters(count: number): PipelineChapterDraft[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `ch-${idx + 1}`,
    chapterNumber: String(idx + 1),
    volume: '',
    title: `Chapter ${idx + 1}`,
    language: 'en',
    scanlationGroup: 'TestGroup',
    segments: [
      {
        id: `seg-${idx + 1}`,
        sourceType: 'nhentai',
        sourceId: String(500000 + idx),
        sourceUrl: `https://nhentai.net/g/${500000 + idx}/`,
        title: `Chapter ${idx + 1}`,
        pageCount: 2,
        probeStatus: 'ready',
      },
    ],
  }));
}

describe('Speed Optimization & Concurrent Chapter Downloads', () => {
  it('clampChapterConcurrency defaults to 10 and clamps between 1 and 20', () => {
    assert.equal(DEFAULT_CHAPTER_CONCURRENCY, 10);
    assert.equal(MAX_CHAPTER_CONCURRENCY, 20);
    assert.equal(clampChapterConcurrency(undefined), 10);
    assert.equal(clampChapterConcurrency(NaN), 10);
    assert.equal(clampChapterConcurrency(0), 1);
    assert.equal(clampChapterConcurrency(-5), 1);
    assert.equal(clampChapterConcurrency(4), 4);
    assert.equal(clampChapterConcurrency(99), 20);
  });

  it('PipelineOrchestrator downloads chapters concurrently up to chapterConcurrency budget (default 10 and custom 3)', async () => {
    const runWithBudget = async (chapterCount: number, budget?: number) => {
      let inFlight = 0;
      let peakInFlight = 0;

      const stubAcquisition = {
        acquireSegmentPages: async (
          _seg: unknown,
          opts?: { signal?: AbortSignal; onProgress?: (p: number, t: number) => void }
        ): Promise<AcquiredPageImage[]> => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          opts?.onProgress?.(1, 2);
          await new Promise((r) => setTimeout(r, 25));
          inFlight -= 1;
          return [
            { ext: 'jpg', mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) },
            { ext: 'jpg', mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) },
          ];
        },
      } as unknown as AcquisitionEngine;

      const stubClient = {
        uploadChapter: async () => ({
          ok: true,
          statusCode: 200,
          durationMs: 5,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: '101',
        }),
      } as unknown as MangaDotClient;

      const orchestrator = new PipelineOrchestrator(stubAcquisition, stubClient);
      const job = orchestrator.startJob({
        targetMode: 'existing-id',
        existingMangaId: '999',
        chapters: makeChapters(chapterCount),
        ...(budget !== undefined ? { chapterConcurrency: budget } : {}),
      });

      const finalState = await orchestrator.waitForJob(job.jobId);
      assert.equal(finalState?.status, 'completed');
      assert.equal(finalState?.chapters.length, chapterCount);
      assert.ok(finalState?.chapters.every((c) => c.stage === 'uploaded'));
      return peakInFlight;
    };

    const peakDefault = await runWithBudget(12);
    assert.ok(
      peakDefault >= 5 && peakDefault <= 10,
      `Expected default concurrency peak in [5..10], got ${peakDefault}`
    );

    const peakCustom = await runWithBudget(8, 3);
    assert.ok(
      peakCustom >= 2 && peakCustom <= 3,
      `Expected custom concurrency peak in [2..3], got ${peakCustom}`
    );
  });

  it('AdaptiveHostLimiter enforces strict per-host pacing without blocking other hosts', async () => {
    const limiter = new AdaptiveHostLimiter();
    const startsA: number[] = [];
    const orderA: number[] = [];

    const tasksA = [1, 2, 3, 4].map((n) =>
      limiter.execute(
        'host-a.example',
        async () => {
          startsA.push(Date.now());
          orderA.push(n);
          return n;
        },
        { policy: { minDelayMs: 30, maxConcurrency: 1 } }
      )
    );

    const hostBStart = Date.now();
    const taskB = limiter.execute(
      'host-b.example',
      async () => Date.now() - hostBStart,
      { policy: { minDelayMs: 30, maxConcurrency: 1 } }
    );

    const [resultsA, hostBDelay] = await Promise.all([Promise.all(tasksA), taskB]);
    assert.deepEqual(resultsA, [1, 2, 3, 4]);
    assert.deepEqual(orderA, [1, 2, 3, 4]);
    assert.ok(hostBDelay < 45, `Expected host-b to run without waiting on host-a, delay=${hostBDelay}ms`);

    for (let i = 1; i < startsA.length; i++) {
      const gap = startsA[i] - startsA[i - 1];
      assert.ok(gap >= 24, `Expected >=24ms spacing between host-a starts, got ${gap}ms`);
    }
  });

  it('PersistentResponseCache persists across instances, supports SWR stale hits, and confines paths', async () => {
    const tmpDir = makeTempDir('mmh-cache-test-');
    try {
      const cache1 = new PersistentResponseCache(tmpDir);
      cache1.set('dlsite-product', 'RJ123456', { title: 'Cached Work' }, 1000, 60_000);

      // Fresh read from second instance (disk hit)
      const cache2 = new PersistentResponseCache(tmpDir);
      const freshHit = cache2.get<{ title: string }>('dlsite-product', 'RJ123456');
      assert.equal(freshHit.hit, true);
      assert.equal(freshHit.fresh, true);
      assert.equal(freshHit.stale, false);
      assert.equal(freshHit.value?.title, 'Cached Work');

      // Simulate expired fresh window, still inside stale window
      const files = fs.readdirSync(path.join(tmpDir, 'dlsite-product'));
      assert.equal(files.length, 1);
      const filePath = path.join(tmpDir, 'dlsite-product', files[0]);
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      raw.expiresAt = Date.now() - 1000;
      raw.staleUntil = Date.now() + 60_000;
      fs.writeFileSync(filePath, JSON.stringify(raw), 'utf8');

      const cache3 = new PersistentResponseCache(tmpDir);
      const strictMiss = cache3.get('dlsite-product', 'RJ123456', { allowStale: false });
      assert.equal(strictMiss.hit, false);

      const staleHit = cache3.get<{ title: string }>('dlsite-product', 'RJ123456', {
        allowStale: true,
      });
      assert.equal(staleHit.hit, true);
      assert.equal(staleHit.fresh, false);
      assert.equal(staleHit.stale, true);
      assert.equal(staleHit.value?.title, 'Cached Work');

      // Path traversal attempt stays strictly inside tmpDir
      cache3.set('../../etc/passwd', '../secret', { safe: true }, 5000);
      const resolvedEntries = fs.readdirSync(tmpDir);
      assert.ok(resolvedEntries.length >= 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('SynopsisTranslator persists SHA-256 keyed translations on disk across restarts', async () => {
    const tmpDir = makeTempDir('mmh-trans-test-');
    const cacheFile = path.join(tmpDir, 'translations.json');
    try {
      let runnerCalls = 0;
      const tr1 = new SynopsisTranslator({
        diskCacheFile: cacheFile,
        runner: async (text) => {
          runnerCalls += 1;
          return `Translated: ${text}`;
        },
      });

      const first = await tr1.translateToEnglish('真夜中の庭園');
      assert.equal(first, 'Translated: 真夜中の庭園');
      assert.equal(runnerCalls, 1);
      assert.equal(fs.existsSync(cacheFile), true);

      // Second instance reads directly from disk cache with 0 runner calls
      let runner2Calls = 0;
      const tr2 = new SynopsisTranslator({
        diskCacheFile: cacheFile,
        runner: async () => {
          runner2Calls += 1;
          return 'Should not be called';
        },
      });

      assert.equal(tr2.getCachedTranslation('真夜中の庭園'), 'Translated: 真夜中の庭園');
      const second = await tr2.translateToEnglish('真夜中の庭園');
      assert.equal(second, 'Translated: 真夜中の庭園');
      assert.equal(runner2Calls, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ArtistCatalogAggregator persists alias bridge, parallelizes DLsite on repeat, and streams progressive events', async () => {
    const tmpDir = makeTempDir('mmh-agg-test-');
    const bridgePath = path.join(tmpDir, 'alias-bridge.json');
    const cacheDir = path.join(tmpDir, 'http-cache');

    try {
      let dlCallCount = 0;
      let ehCallCount = 0;
      let dlReceivedAliases: string[] = [];

      const stubDl = {
        searchByCreator: async (_q: string, opts?: { aliases?: string[] }): Promise<ArtistSourcerDiscovery> => {
          dlCallCount += 1;
          dlReceivedAliases = opts?.aliases ?? [];
          await new Promise((r) => setTimeout(r, 10));
          return {
            sourceName: 'dlsite',
            status: 'ok',
            durationMs: 10,
            hasMore: false,
            detectedCreatorId: 'RG12345',
            items: [
              {
                source: 'dlsite',
                sourceId: 'RJ900001',
                title: '真夜中の庭園',
                titleNative: '真夜中の庭園',
                url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ900001.html',
                coverUrl: 'https://img.dlsite.jp/modpub/images2/work/doujin/RJ900001/RJ900001_img_main.jpg',
                releaseDate: '2025-05-01',
                language: 'Japanese',
                authors: ['ミナモト'],
                tags: ['elf'],
                identifiers: { dlsiteId: 'RJ900001' },
              },
            ],
          };
        },
      } as unknown as DLsiteSourcer;

      const stubEh = {
        searchByCreator: async (): Promise<ArtistSourcerDiscovery> => {
          ehCallCount += 1;
          await new Promise((r) => setTimeout(r, 25));
          return {
            sourceName: 'e-hentai',
            status: 'ok',
            durationMs: 25,
            hasMore: false,
            detectedAliases: ['ミナモト'],
            items: [],
          };
        },
      } as unknown as EHentaiSourcer;

      const slowTranslator: ITranslatorModule = {
        name: 'stub-slow-translator',
        translateToEnglish: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return 'Midnight Garden';
        },
      };

      const bridge = new AliasBridgeStore(bridgePath);
      const respCache = new PersistentResponseCache(cacheDir);
      const aggregator = new ArtistCatalogAggregator(
        stubDl,
        stubEh,
        undefined,
        undefined,
        undefined,
        slowTranslator,
        undefined,
        { aliasBridgeStore: bridge, responseCache: respCache }
      );

      // Run 1: Cold Latin-script stream -> listings -> compiled -> translations -> done
      const events1: ArtistCatalogStreamEvent[] = [];
      await aggregator.searchArtistWorksStream(
        'Minamoto',
        { scope: 'artist', enableDLsiteRecovery: false },
        (ev) => events1.push(structuredClone(ev))
      );

      const types1 = events1.map((e) => e.type);
      const compiledIdx = types1.indexOf('compiled');
      const transIdx = types1.indexOf('translations');
      const doneIdx = types1.indexOf('done');

      assert.ok(types1.includes('listings'), 'Expected incremental listings event');
      assert.ok(compiledIdx >= 0, 'Expected compiled event');
      assert.ok(transIdx > compiledIdx, 'Expected translations to stream AFTER compiled event');
      assert.equal(doneIdx, types1.length - 1, 'Expected done as final event');

      const compiledEv = events1[compiledIdx];
      assert.equal(compiledEv.type, 'compiled');
      if (compiledEv.type === 'compiled') {
        // Before translation finishes, Japanese title is already visible
        assert.equal(compiledEv.catalog.entries[0].displayTitle, '真夜中の庭園');
      }

      const transEv = events1[transIdx];
      assert.equal(transEv.type, 'translations');
      if (transEv.type === 'translations') {
        assert.equal(transEv.patches.length, 1);
        assert.equal(transEv.patches[0].displayTitle, 'Midnight Garden');
      }

      // Verify alias bridge persisted Japanese alias & DLsite creator ID
      const savedBridge = new AliasBridgeStore(bridgePath).get('Minamoto', 'artist');
      assert.ok(savedBridge?.aliases.includes('ミナモト'));
      assert.equal(savedBridge?.dlsiteCreatorId, 'RG12345');

      // Run 2: Fresh snapshot hit serves snapshot immediately without re-calling sourcers
      const prevDlCalls = dlCallCount;
      const prevEhCalls = ehCallCount;
      const events2: ArtistCatalogStreamEvent[] = [];
      await aggregator.searchArtistWorksStream(
        'Minamoto',
        { scope: 'artist', enableDLsiteRecovery: false },
        (ev) => events2.push(ev)
      );
      assert.equal(events2[0].type, 'snapshot');
      if (events2[0].type === 'snapshot') {
        assert.equal(events2[0].stale, false);
      }
      assert.equal(dlCallCount, prevDlCalls);
      assert.equal(ehCallCount, prevEhCalls);

      // Run 3: forceRefresh bypasses snapshot and uses persisted alias bridge immediately
      const events3: ArtistCatalogStreamEvent[] = [];
      await aggregator.searchArtistWorksStream(
        'Minamoto',
        { scope: 'artist', forceRefresh: true, enableDLsiteRecovery: false },
        (ev) => events3.push(ev)
      );
      assert.ok(dlReceivedAliases.includes('ミナモト'));
      const done3 = events3.find((e) => e.type === 'done');
      assert.ok(done3 && done3.type === 'done' && done3.timings.aliasBridgeHit === true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Tiered Load-All narrows missing sources and prioritizes Tier 2 viewport items over paused Tier 3 background items', async () => {
    // Minimal source selection: work already has DLsite ID, cover, tags, and acquirable gallery URL -> only query DLsite!
    const minimal = selectMinimalSourcesForTarget({
      explicitSources: {
        dlsite: 'RJ123456',
        'e-hentai': 'https://e-hentai.org/g/12345/abcdef0123/',
      },
      extraChapterUrls: ['https://e-hentai.org/g/12345/abcdef0123/'],
      hasCover: true,
      tagCount: 8,
      hasDescription: false,
    });
    assert.deepEqual(minimal, ['dlsite']);

    // Scheduler priority & pauseBackground test
    const executedOrder: string[] = [];
    const scheduler = new TieredHydrationScheduler<string>({
      concurrency: 1,
      executeTarget: async (target) => {
        await new Promise((r) => setTimeout(r, 10));
        executedOrder.push(target.targetId);
        return target.targetId;
      },
    });

    const mkTarget = (id: string): CatalogLoadAllTarget => ({
      targetId: id,
      editKey: `series:${id}`,
      primaryEntryId: id,
      entryIds: [id],
      title: id,
      query: id,
      enabledSources: ['dlsite'],
      explicitSources: {},
      extraChapterUrls: [],
    });

    scheduler.pauseBackground();
    scheduler.enqueue(mkTarget('bg-1'), 'low');
    scheduler.enqueue(mkTarget('bg-2'), 'low');
    scheduler.enqueue(mkTarget('vp-1'), 'high');
    // Promote bg-2 to high priority
    scheduler.enqueue(mkTarget('bg-2'), 'high');

    await scheduler.waitUntilIdle();
    // Only high-priority items ran while background was paused!
    assert.deepEqual(executedOrder, ['vp-1', 'bg-2']);

    scheduler.resumeBackground();
    await scheduler.waitUntilIdle();
    assert.deepEqual(executedOrder, ['vp-1', 'bg-2', 'bg-1']);
  });
});
