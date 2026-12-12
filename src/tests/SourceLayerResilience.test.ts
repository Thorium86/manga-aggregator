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
    it('batches concurrent EHentaiSourcer direct gallery resolves into a single gdata POST', async () => {
      const sourcer = new EHentaiSourcer({ minDelayMs: 0, cache: null, batchWindowMs: 15 });
      const postBatches: number[] = [];

      // Stub axios instance post method
      (sourcer as unknown as { http: { post: (...args: unknown[]) => Promise<unknown> } }).http.post =
        async (_url: unknown, body: unknown) => {
          const gidlist = (body as { gidlist: Array<[number, string]> }).gidlist;
          postBatches.push(gidlist.length);
          return {
            data: {
              gmetadata: gidlist.map(([gid, token]) => ({
                gid,
                token,
                title: `[Artist] Gallery ${gid}`,
                title_jpn: `[Artist] 作品 ${gid}`,
                category: 'Doujinshi',
                tags: ['artist:tester', 'female:schoolgirl uniform'],
                posted: '1700000000',
              })),
            },
          };
        };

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
      assert.deepEqual(postBatches, [6], `Expected 1 batched gdata call of 6 items, got ${JSON.stringify(postBatches)}`);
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
