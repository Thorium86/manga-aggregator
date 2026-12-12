import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdaptiveHostLimiter,
  CircuitOpenError,
  parseRetryAfterMs,
} from '../modules/http/AdaptiveHostLimiter.ts';
import { MicroBatcher, SingleFlight } from '../modules/http/SingleFlight.ts';
import { UnifiedHttpClient } from '../modules/http/UnifiedHttpClient.ts';
import { PersistentResponseCache } from '../modules/cache/PersistentResponseCache.ts';
import { HubDatabase } from '../modules/db/HubDatabase.ts';
import { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer.ts';
import { MangaDexSourcer } from '../modules/sourcers/MangaDexSourcer.ts';
import { MangaUpdatesSourcer } from '../modules/sourcers/MangaUpdatesSourcer.ts';
import { NHentaiSourcer } from '../modules/sourcers/NHentaiSourcer.ts';
import { DLsiteSourcer } from '../modules/sourcers/DLsiteSourcer.ts';
import { SourceRegistry } from '../sources/registry.ts';
import { clearRecentParseIssues, getRecentParseIssues } from '../sources/schemas.ts';
import type { ISourcerModule } from '../core/types.ts';

describe('Workstream C — Source Layer Speed, Resilience & Plugin Registry', () => {
  describe('C3: AdaptiveHostLimiter (AIMD, Retry-After, priority lanes, circuit breaker)', () => {
    it('parses Retry-After both as delta-seconds and HTTP-date', () => {
      assert.equal(parseRetryAfterMs('12', 1000), 12_000);
      const future = new Date(Date.now() + 5000).toUTCString();
      const parsed = parseRetryAfterMs(future);
      assert.ok(parsed !== null && parsed >= 3000 && parsed <= 7000);
      assert.equal(parseRetryAfterMs('invalid'), null);
    });

    it('trips circuit breaker after consecutive failures and fast-fails with CircuitOpenError', async () => {
      const limiter = new AdaptiveHostLimiter({ failureThreshold: 2, circuitResetMs: 5000 });
      const fail503 = async () => {
        const err = new Error('Service Unavailable') as Error & { status: number };
        err.status = 503;
        throw err;
      };

      await assert.rejects(() => limiter.execute('slow.example.org', fail503, { policy: { minDelayMs: 0 } }));
      await assert.rejects(() => limiter.execute('slow.example.org', fail503, { policy: { minDelayMs: 0 } }));

      assert.equal(limiter.isCircuitOpen('slow.example.org'), true);
      await assert.rejects(
        () => limiter.execute('slow.example.org', async () => 'ok', { policy: { minDelayMs: 0 } }),
        CircuitOpenError
      );
    });

    it('prioritizes interactive requests ahead of background queue', async () => {
      const limiter = new AdaptiveHostLimiter();
      const order: string[] = [];

      let releaseFirst!: () => void;
      const blocker = new Promise<void>((r) => {
        releaseFirst = r;
      });

      const p0 = limiter.execute(
        'prio.example.org',
        async () => {
          order.push('first');
          await blocker;
        },
        { priority: 'interactive', policy: { minDelayMs: 0, maxConcurrency: 1 } }
      );

      // Give p0 a tick to occupy the single slot
      await new Promise((r) => setTimeout(r, 10));

      const pBg = limiter.execute(
        'prio.example.org',
        async () => {
          order.push('background');
        },
        { priority: 'background', policy: { minDelayMs: 0, maxConcurrency: 1 } }
      );
      const pInt = limiter.execute(
        'prio.example.org',
        async () => {
          order.push('interactive');
        },
        { priority: 'interactive', policy: { minDelayMs: 0, maxConcurrency: 1 } }
      );

      releaseFirst();
      await Promise.all([p0, pBg, pInt]);
      assert.deepEqual(order, ['first', 'interactive', 'background']);
    });
  });

  describe('C4: SingleFlight ref-counted abort semantics & MicroBatcher', () => {
    it('coalesces concurrent calls and keeps upstream alive when only one waiter aborts', async () => {
      const sf = new SingleFlight();
      let upstreamCalls = 0;
      let upstreamAborted = false;

      const task = (sig: AbortSignal) =>
        new Promise<string>((resolve, reject) => {
          upstreamCalls += 1;
          sig.addEventListener('abort', () => {
            upstreamAborted = true;
            reject(new Error('upstream aborted'));
          });
          setTimeout(() => resolve('shared-result'), 35);
        });

      const ac1 = new AbortController();
      const ac2 = new AbortController();

      const p1 = sf.do('key-1', task, ac1.signal);
      const p2 = sf.do('key-1', task, ac2.signal);

      // Abort caller 1 only
      ac1.abort(new Error('caller 1 cancelled'));
      await assert.rejects(() => p1, /caller 1 cancelled/);
      const res2 = await p2;
      assert.equal(res2, 'shared-result');
      assert.equal(upstreamCalls, 1);
      assert.equal(upstreamAborted, false);
    });

    it('aborts upstream only when ALL single-flight waiters abort', async () => {
      const sf = new SingleFlight();
      let upstreamAborted = false;
      const ac1 = new AbortController();
      const ac2 = new AbortController();

      const task = (sig: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          sig.addEventListener('abort', () => {
            upstreamAborted = true;
            reject(new Error('upstream aborted'));
          });
        });

      const p1 = sf.do('key-2', task, ac1.signal);
      const p2 = sf.do('key-2', task, ac2.signal);
      ac1.abort(new Error('c1'));
      ac2.abort(new Error('c2'));
      await assert.rejects(() => p1);
      await assert.rejects(() => p2);
      assert.equal(upstreamAborted, true);
    });

    it('MicroBatcher coalesces individual items into one batched upstream call', async () => {
      let dispatches = 0;
      const batcher = new MicroBatcher<string, string>({
        maxBatchSize: 25,
        windowMs: 15,
        keyOf: (k) => k,
        dispatchBatch: async (items) => {
          dispatches += 1;
          return new Map(items.map((k) => [k, `val:${k}`]));
        },
      });

      const results = await Promise.all([
        batcher.load('a'),
        batcher.load('b'),
        batcher.load('c'),
        batcher.load('a'),
      ]);
      assert.deepEqual(results, ['val:a', 'val:b', 'val:c', 'val:a']);
      assert.equal(dispatches, 1);
    });
  });

  describe('C5: E-Hentai 25-item gdata micro-batching', () => {
    it('batches concurrent EHentaiSourcer direct gallery resolves into a single gdata POST via UnifiedHttpClient', async () => {
      const postBatches: number[] = [];
      const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          gidlist: Array<[number, string]>;
        };
        postBatches.push(body.gidlist.length);
        return new Response(
          JSON.stringify({
            gmetadata: body.gidlist.map(([gid, token]) => ({
              gid,
              token,
              title: `[Artist] Gallery ${gid}`,
              title_jpn: `[Artist] 作品 ${gid}`,
              category: 'Doujinshi',
              tags: ['artist:tester', 'female:schoolgirl uniform'],
              posted: '1700000000',
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch;

      const httpClient = new UnifiedHttpClient({
        cache: null,
        db: null,
        limiter: new AdaptiveHostLimiter(),
        singleFlight: new SingleFlight(),
        fetchImpl: mockFetch,
        dnsLookup: null,
      });

      const sourcer = new EHentaiSourcer({
        minDelayMs: 0,
        cache: null,
        batchWindowMs: 15,
        httpClient,
      });

      const queries = [1, 2, 3, 4, 5, 6].map((n) => ({
        rawInput: `https://e-hentai.org/g/${100000 + n}/a1b2c3d4e${n}/`,
        cleanTitle: '',
        ehGalleryId: String(100000 + n),
        ehGalleryToken: `a1b2c3d4e${n}`,
        flags: [],
      }));

      const results = await Promise.all(queries.map((q) => sourcer.resolve(q)));
      assert.equal(results.length, 6);
      assert.ok(results.every((r) => r !== null && r.sourceName === 'e-hentai'));
      assert.deepEqual(
        postBatches,
        [6],
        `Expected 1 batched gdata call of 6 items, got ${JSON.stringify(postBatches)}`
      );
    });
  });

  describe('C6: All 5 migrated sourcers execute recorded responses via UnifiedHttpClient', () => {
    function makeTestHttpClient(mockFetch: typeof fetch): UnifiedHttpClient {
      return new UnifiedHttpClient({
        cache: null,
        db: null,
        limiter: new AdaptiveHostLimiter(),
        singleFlight: new SingleFlight(),
        fetchImpl: mockFetch,
        dnsLookup: null,
      });
    }

    it('MangaDexSourcer resolves manga UUID and chapter feed through UnifiedHttpClient', async () => {
      const uuid = '11111111-2222-3333-4444-555555555555';
      const seenUrls: string[] = [];
      const mockFetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        seenUrls.push(u);
        if (u.includes(`/manga/${uuid}/feed`)) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'ch-1',
                  attributes: {
                    chapter: '1',
                    title: 'Prologue',
                    translatedLanguage: 'en',
                    pages: 24,
                    publishAt: '2025-01-10T00:00:00Z',
                  },
                  relationships: [
                    { id: 'grp-1', type: 'scanlation_group', attributes: { name: 'ExampleScans' } },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              id: uuid,
              attributes: {
                title: { en: 'Midnight Courtyard' },
                altTitles: [{ ja: '真夜中の中庭' }],
                description: { en: 'Should still be parsed by sourcer, excluded by synthesizer.' },
                originalLanguage: 'ja',
                status: 'completed',
                year: 2024,
                contentRating: 'suggestive',
                tags: [{ id: 't1', attributes: { name: { en: 'Romance' }, group: 'genre' } }],
              },
              relationships: [
                { id: 'a1', type: 'author', attributes: { name: 'Aoi Hana' } },
                { id: 'c1', type: 'cover_art', attributes: { fileName: 'cover.jpg' } },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch;

      const sourcer = new MangaDexSourcer({
        minDelayMs: 0,
        httpClient: makeTestHttpClient(mockFetch),
      });
      const result = await sourcer.resolve({
        rawInput: `https://mangadex.org/title/${uuid}`,
        cleanTitle: 'Midnight Courtyard',
        mangaDexId: uuid,
        flags: [],
      });

      assert.ok(result);
      assert.equal(result.sourceName, 'mangadex');
      assert.equal(result.identifiers.mangaDexId, uuid);
      assert.equal(result.titleEnglish, 'Midnight Courtyard');
      assert.deepEqual(result.artists, ['Aoi Hana']);
      assert.equal(result.series?.externalChapters?.length, 1);
      assert.equal(result.series?.externalChapters?.[0].scanlationGroup, 'ExampleScans');
      assert.ok(seenUrls.some((u) => u.includes(`/manga/${uuid}`)));
    });

    it('MangaUpdatesSourcer resolves series search and detail through UnifiedHttpClient', async () => {
      const seenRequests: Array<{ method: string; url: string }> = [];
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        seenRequests.push({ method, url });
        if (url.endsWith('/series/search') && method === 'POST') {
          return new Response(
            JSON.stringify({
              results: [
                {
                  hit_title: 'Lantern Alley',
                  record: {
                    series_id: 987654,
                    title: 'Lantern Alley',
                    type: 'Manga',
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            series_id: 987654,
            title: 'Lantern Alley',
            url: 'https://www.mangaupdates.com/series/lantern-alley',
            associated: [{ title: '提灯横丁' }],
            description: 'A quiet anthology set in [b]Lantern Alley[/b].',
            type: 'Manga',
            year: '2023',
            completed: true,
            genres: [{ genre: 'Slice of Life' }],
            authors: [{ name: 'Kuroda Ren', type: 'Author' }],
            image: { url: { original: 'https://cdn.mangaupdates.com/image/i123.jpg' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch;

      const sourcer = new MangaUpdatesSourcer({
        minDelayMs: 0,
        httpClient: makeTestHttpClient(mockFetch),
      });
      const result = await sourcer.resolve({
        rawInput: 'Lantern Alley',
        cleanTitle: 'Lantern Alley',
        flags: [],
      });

      assert.ok(result);
      assert.equal(result.sourceName, 'mangaupdates');
      assert.equal(result.identifiers.mangaUpdatesId, '987654');
      assert.equal(result.titleEnglish, 'Lantern Alley');
      assert.equal(result.descriptionEnglish, 'A quiet anthology set in Lantern Alley.');
      assert.deepEqual(result.artists, ['Kuroda Ren']);
      assert.equal(seenRequests[0].method, 'POST');
      assert.equal(seenRequests[1].method, 'GET');
    });

    it('NHentaiSourcer resolves gallery by ID and retries once on HTTP 429 via UnifiedHttpClient', async () => {
      let calls = 0;
      const mockFetch = (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('Rate limited', {
            status: 429,
            headers: { 'retry-after': '0.02' },
          });
        }
        return new Response(
          JSON.stringify({
            id: 456789,
            media_id: '246801',
            title: {
              english: '[CircleMoon (Hoshino)] Starlit Chapter [English] [TestTL]',
              japanese: '[サークル月 (星野)] 星明かりの章',
              pretty: 'Starlit Chapter',
            },
            cover: { path: 'galleries/246801/cover.jpg' },
            upload_date: 1700000000,
            num_pages: 32,
            tags: [
              { type: 'artist', name: 'hoshino' },
              { type: 'group', name: 'circlemoon' },
              { type: 'language', name: 'english' },
              { type: 'tag', name: 'sole female' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch;

      const sourcer = new NHentaiSourcer({
        minDelayMs: 0,
        httpClient: makeTestHttpClient(mockFetch),
      });
      const result = await sourcer.resolve({
        rawInput: 'https://nhentai.net/g/456789/',
        cleanTitle: 'Starlit Chapter',
        nhentaiId: '456789',
        flags: [],
      });

      assert.equal(calls, 2);
      assert.ok(result);
      assert.equal(result.sourceName, 'nhentai');
      assert.equal(result.identifiers.nhentaiId, '456789');
      assert.equal(result.circle, 'circlemoon');
      assert.deepEqual(result.artists, ['hoshino']);
      assert.ok(result.tags.includes('sole female'));
    });

    it('DLsiteSourcer resolves RJ product JSON and multi-block HTML summary via UnifiedHttpClient', async () => {
      const seenUrls: string[] = [];
      const mockFetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        seenUrls.push(u);
        if (u.includes('product.json') && u.includes('locale=ja_JP')) {
          return new Response(
            JSON.stringify([
              {
                product_id: 'RJ01234567',
                work_name: '真夜中の庭園',
                maker_name: '星影サークル',
                intro_s: '短いあらすじ...',
                regist_date: '2025-02-14 00:00:00',
                age_category_string: 'R18',
                image_main: { url: '//img.dlsite.jp/modpub/images2/work/doujin/RJ01234567/main.jpg' },
                genres: [{ name: 'ファンタジー' }],
                creaters: { created_by: [{ name: 'ミナモト' }] },
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.includes('product.json') && u.includes('locale=en_US')) {
          return new Response(
            JSON.stringify([
              {
                product_id: 'RJ01234567',
                work_name: 'Midnight Garden',
                intro_s: 'Short teaser...',
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          `<html><body>
            <div class="work_parts_container">
              <div class="work_parts_area"><p>第一段落の詳しい物語紹介です。</p></div>
              <div class="work_parts_area"><p>第二段落の補足と収録内容です。</p></div>
            </div>
          </body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        );
      }) as typeof fetch;

      const sourcer = new DLsiteSourcer({
        minDelayMs: 0,
        cache: null,
        httpClient: makeTestHttpClient(mockFetch),
      });
      const result = await sourcer.resolve({
        rawInput: 'RJ01234567',
        cleanTitle: '真夜中の庭園',
        workCode: 'RJ01234567',
        flags: [],
      });

      assert.ok(result);
      assert.equal(result.sourceName, 'dlsite');
      assert.equal(result.identifiers.dlsiteId, 'RJ01234567');
      assert.equal(result.titleNative, '真夜中の庭園');
      assert.equal(result.titleEnglish, 'Midnight Garden');
      assert.equal(result.circle, '星影サークル');
      assert.deepEqual(result.artists, ['ミナモト']);
      assert.ok(result.description?.includes('第一段落の詳しい物語紹介です。'));
      assert.ok(result.description?.includes('第二段落の補足と収録内容です。'));
      // Truncated en_US teaser must be rejected so local ONNX translator translates the full JP summary
      assert.equal(result.descriptionEnglish, undefined);
      assert.equal(seenUrls.length, 3);
    });
  });

  describe('C2 + B2: UnifiedHttpClient caching, negative caching, ETag 304 & telemetry', () => {
    it('caches 200 responses, negative-caches 404 responses, and records SQLite telemetry', async () => {
      const db = new HubDatabase(':memory:');
      const cache = new PersistentResponseCache(undefined, { db });
      const limiter = new AdaptiveHostLimiter();
      const sf = new SingleFlight();
      const client = new UnifiedHttpClient({ cache, limiter, singleFlight: sf, db });

      let fetchCalls = 0;
      const mockFetch = (async (input: RequestInfo | URL) => {
        fetchCalls += 1;
        const u = String(input);
        if (u.includes('missing')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response('{"ok":true}', { status: 200, headers: { etag: '"v1"' } });
      }) as typeof fetch;

      const r1 = await client.requestText('https://api.example.org/item/1', {
        source: 'dlsite',
        operation: 'resolve',
        cache: { namespace: 'test', key: 'item-1', ttlMs: 60_000 },
        fetchImpl: mockFetch,
        dnsLookup: null,
        limiterPolicy: { minDelayMs: 0 },
      });
      const r2 = await client.requestText('https://api.example.org/item/1', {
        source: 'dlsite',
        operation: 'resolve',
        cache: { namespace: 'test', key: 'item-1', ttlMs: 60_000 },
        fetchImpl: mockFetch,
        dnsLookup: null,
        limiterPolicy: { minDelayMs: 0 },
      });
      assert.equal(r1.fromCache, false);
      assert.equal(r2.fromCache, true);
      assert.equal(r2.text, '{"ok":true}');

      // 404 negative caching
      const m1 = await client.requestText('https://api.example.org/missing', {
        source: 'dlsite',
        operation: 'resolve',
        cache: { namespace: 'test', key: 'missing-1', ttlMs: 60_000, negativeTtlMs: 30_000 },
        fetchImpl: mockFetch,
        dnsLookup: null,
        limiterPolicy: { minDelayMs: 0 },
      });
      const m2 = await client.requestText('https://api.example.org/missing', {
        source: 'dlsite',
        operation: 'resolve',
        cache: { namespace: 'test', key: 'missing-1', ttlMs: 60_000, negativeTtlMs: 30_000 },
        fetchImpl: mockFetch,
        dnsLookup: null,
        limiterPolicy: { minDelayMs: 0 },
      });
      assert.equal(m1.status, 404);
      assert.equal(m2.isNegativeCacheHit, true);
      assert.equal(fetchCalls, 2);

      const telemetry = db.getSourceTelemetry();
      assert.equal(telemetry[0].totalCalls, 4);
      assert.equal(telemetry[0].cacheHits, 2);
      db.close();
    });
  });

  describe('C1/C8/C11: SourceRegistry plugin registration, policies & MangaDex description invariant', () => {
    it('registers custom plugins dynamically, enforces MangaDex descriptionTrusted=false, and toggles kill switches', () => {
      clearRecentParseIssues();
      const db = new HubDatabase(':memory:');
      const limiter = new AdaptiveHostLimiter();
      const registry = new SourceRegistry({ db, limiter });

      const dummyMd: ISourcerModule = {
        name: 'mangadex',
        priority: 5,
        canHandle: () => true,
        resolve: async () => null,
      };
      const customPluginSourcer: ISourcerModule = {
        name: 'melons-custom',
        priority: 6,
        canHandle: () => true,
        resolve: async () => null,
      };

      const mdPlugin = registry.registerSourcerModule(dummyMd, {
        capabilities: { descriptionTrusted: true }, // Should still be forced false!
      });
      assert.equal(mdPlugin.capabilities.descriptionTrusted, false);

      registry.registerSourcerModule(customPluginSourcer, {
        displayName: 'Melonbooks Custom',
        hosts: ['www.melonbooks.co.jp'],
      });

      assert.equal(registry.listPlugins().length, 2);
      assert.equal(registry.isEnabled('melons-custom'), true);
      registry.updatePolicy('melons-custom', { enabled: false });
      assert.equal(registry.isEnabled('melons-custom'), false);

      const health = registry.getHealthReports();
      const customHealth = health.find((h) => h.id === 'melons-custom');
      assert.equal(customHealth?.status, 'disabled');
      assert.equal(getRecentParseIssues().length, 0);
      db.close();
    });
  });
});
