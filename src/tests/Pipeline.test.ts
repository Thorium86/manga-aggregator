import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import yauzl from 'yauzl';
import {
  buildHitomiImageUrls,
  isAllowedAcquisitionUrl,
  isPrivateOrBlockedHost,
  MAX_PAGES_PER_CHAPTER,
  parseAcquisitionInput,
  parseASMHentaiGalleryHtml,
  parseHitomiGgScript,
  type AcquiredPageImage,
  type AcquisitionEngine,
} from '../modules/pipeline/AcquisitionEngine.ts';
import { buildCbzArchive, stitchSegmentPages } from '../modules/pipeline/ChapterStitcher.ts';
import { PipelineOrchestrator } from '../modules/pipeline/PipelineOrchestrator.ts';
import {
  CatalogBatchManager,
  MAX_CATALOG_BATCH_CONCURRENCY,
  type CatalogBatchItemInput,
  type MetadataResolverLike,
} from '../modules/pipeline/CatalogBatchManager.ts';
import { encodeTusMetadata, MangaDotClient } from '../modules/publishers/MangaDotClient.ts';
import { createBlankMangaDotDraft } from '../modules/publishers/MangaDotTagMapper.ts';

describe('AcquisitionEngine URL parsing & SSRF allowlist', () => {
  it('parses nhentai URLs and shorthand tokens', () => {
    const fromUrl = parseAcquisitionInput('https://nhentai.net/g/512345/');
    assert.deepEqual(fromUrl, {
      sourceType: 'nhentai',
      sourceId: '512345',
      canonicalUrl: 'https://nhentai.net/g/512345/',
    });

    const fromToken = parseAcquisitionInput('nh:401234');
    assert.deepEqual(fromToken, {
      sourceType: 'nhentai',
      sourceId: '401234',
      canonicalUrl: 'https://nhentai.net/g/401234/',
    });
  });

  it('parses E-Hentai gallery URLs with hex token', () => {
    const parsed = parseAcquisitionInput('https://e-hentai.org/g/2987654/a1b2c3d4e5/');
    assert.deepEqual(parsed, {
      sourceType: 'e-hentai',
      sourceId: '2987654/a1b2c3d4e5',
      ehToken: 'a1b2c3d4e5',
      canonicalUrl: 'https://e-hentai.org/g/2987654/a1b2c3d4e5/',
    });
  });

  it('parses ASMHentai URLs and asm:<id> tokens', () => {
    const fromUrl = parseAcquisitionInput('https://asmhentai.com/g/482910/');
    assert.deepEqual(fromUrl, {
      sourceType: 'asmhentai',
      sourceId: '482910',
      canonicalUrl: 'https://asmhentai.com/g/482910/',
    });

    const fromToken = parseAcquisitionInput('asm:99123');
    assert.deepEqual(fromToken, {
      sourceType: 'asmhentai',
      sourceId: '99123',
      canonicalUrl: 'https://asmhentai.com/g/99123/',
    });
  });

  it('parses Hitomi.la slug, galleries, reader URLs, and hitomi:<id>', () => {
    const slugUrl = parseAcquisitionInput(
      'https://hitomi.la/doujinshi/sample-work-english-2845123.html#1'
    );
    assert.deepEqual(slugUrl, {
      sourceType: 'hitomi',
      sourceId: '2845123',
      canonicalUrl: 'https://hitomi.la/galleries/2845123.html',
    });

    const readerUrl = parseAcquisitionInput('https://hitomi.la/reader/1928374.html');
    assert.equal(readerUrl?.sourceType, 'hitomi');
    assert.equal(readerUrl?.sourceId, '1928374');

    const token = parseAcquisitionInput('hitomi:778899');
    assert.equal(token?.sourceType, 'hitomi');
    assert.equal(token?.sourceId, '778899');
  });

  it('rejects unsupported URLs and plain text', () => {
    assert.equal(parseAcquisitionInput('https://example.com/manga/123'), null);
    assert.equal(parseAcquisitionInput('random search query'), null);
    assert.equal(parseAcquisitionInput(''), null);
  });

  it('blocks private, loopback, metadata IPs, and untrusted domains', () => {
    assert.equal(isPrivateOrBlockedHost('localhost'), true);
    assert.equal(isPrivateOrBlockedHost('127.0.0.1'), true);
    assert.equal(isPrivateOrBlockedHost('169.254.169.254'), true);
    assert.equal(isPrivateOrBlockedHost('10.0.0.5'), true);
    assert.equal(isPrivateOrBlockedHost('192.168.1.1'), true);
    assert.equal(isPrivateOrBlockedHost('::1'), true);
    assert.equal(isPrivateOrBlockedHost('metadata.google.internal'), true);

    assert.equal(isAllowedAcquisitionUrl('http://127.0.0.1:8080/secret'), null);
    assert.equal(isAllowedAcquisitionUrl('http://169.254.169.254/latest/meta-data/'), null);
    assert.equal(isAllowedAcquisitionUrl('https://evil.example.com/1.jpg'), null);
    assert.equal(isAllowedAcquisitionUrl('file:///etc/passwd'), null);
    assert.equal(isAllowedAcquisitionUrl('https://user:pass@nhentai.net/g/1/'), null);

    // Trusted acquisition hosts pass
    assert.ok(isAllowedAcquisitionUrl('https://i.nhentai.net/galleries/12345/1.jpg'));
    assert.ok(isAllowedAcquisitionUrl('https://images.asmhentai.com/012/34567/1.jpg'));
    assert.ok(isAllowedAcquisitionUrl('https://w1.gold-usergeneratedcontent.net/123/45/abc.webp'));
    assert.ok(isAllowedAcquisitionUrl('https://e-hentai.org/g/12345/abcdef1234/'));
  });
});

describe('Hitomi gg.js pure parser & ASMHentai HTML parser', () => {
  it('parses gg.js rules deterministically without eval and builds CDN URLs', () => {
    const sampleGg = `
      'use strict';
      var gg = {
        m: function(g) {
          var o = 0;
          switch (g) {
            case 355:
            case 412:
              o = 1; break;
          }
          return o;
        },
        b: '1733712000/',
        s: function(h) { return h; }
      };
    `;
    const cfg = parseHitomiGgScript(sampleGg);
    assert.equal(cfg.b, '1733712000');
    assert.equal(cfg.defaultSub, 0);
    assert.equal(cfg.caseSet.has(355), true);
    assert.equal(cfg.caseSet.has(412), true);

    // hash ending with '631' -> mKeyHex = '1' + '63' = 0x163 = 355 -> case match -> subNum = 1 -> w2
    const hashMatched = '0123456789abcdef0123456789abc631';
    const urlsMatched = buildHitomiImageUrls({ hash: hashMatched, hasavif: 1 }, cfg);
    assert.equal(
      urlsMatched[0],
      `https://w2.gold-usergeneratedcontent.net/1733712000/355/${hashMatched}.webp`
    );
    assert.ok(urlsMatched.some((u) => u.endsWith('.avif')));

    // hash ending with '001' -> mKeyHex = '1' + '00' = 0x100 = 256 -> default -> subNum = 0 -> w1
    const hashDefault = 'abcdef0123456789abcdef0123456001';
    const urlsDefault = buildHitomiImageUrls({ hash: hashDefault }, cfg);
    assert.equal(
      urlsDefault[0],
      `https://w1.gold-usergeneratedcontent.net/1733712000/256/${hashDefault}.webp`
    );
  });

  it('extracts ASMHentai gallery metadata, load_dir, and per-page extensions', () => {
    const html = `
      <html>
        <body>
          <div class="cover"><img data-src="//images.asmhentai.com/021/482910/thumb.jpg" /></div>
          <div class="info">
            <h1>[Minamoto] Test Gallery</h1>
            <a href="/language/english/">English 12345</a>
          </div>
          <input type="hidden" id="load_dir" value="021" />
          <input type="hidden" id="load_id" value="482910" />
          <input type="hidden" id="t_pages" value="3" />
          <div class="preview_thumb"><img data-src="https://images.asmhentai.com/021/482910/1t.jpg" /></div>
          <div class="preview_thumb"><img data-src="https://images.asmhentai.com/021/482910/2t.png" /></div>
          <div class="preview_thumb"><img data-src="https://images.asmhentai.com/021/482910/3t.webp" /></div>
        </body>
      </html>
    `;

    const parsed = parseASMHentaiGalleryHtml(html, '482910');
    assert.equal(parsed.title, '[Minamoto] Test Gallery');
    assert.equal(parsed.coverUrl, 'https://images.asmhentai.com/021/482910/thumb.jpg');
    assert.equal(parsed.loadDir, '021');
    assert.equal(parsed.loadId, '482910');
    assert.equal(parsed.pageCount, 3);
    assert.deepEqual(parsed.pageExtensions, ['jpg', 'png', 'webp']);
    assert.equal(parsed.language, 'English');
  });
});

describe('ChapterStitcher', () => {
  const makePage = (ext: string, size = 16): AcquiredPageImage => ({
    bytes: Buffer.alloc(size, 0xaa),
    mimeType: ext === 'png' ? 'image/png' : 'image/jpeg',
    ext,
  });

  it('stitches multiple segment page streams into continuously zero-padded filenames', () => {
    const segA = [makePage('jpg', 100), makePage('jpg', 120)];
    const segB = [makePage('png', 200), makePage('webp', 150)];

    const stitched = stitchSegmentPages([segA, segB]);
    assert.equal(stitched.pageCount, 4);
    assert.equal(stitched.totalBytes, 570);
    assert.deepEqual(
      stitched.pages.map((p) => p.filename),
      ['001.jpg', '002.jpg', '003.png', '004.webp']
    );
  });

  it('throws on empty page streams or exceeding MAX_PAGES_PER_CHAPTER', () => {
    assert.throws(() => stitchSegmentPages([[], []]), /0 acquired image pages/i);

    const tooMany = Array.from({ length: MAX_PAGES_PER_CHAPTER + 1 }, () => makePage('jpg', 4));
    assert.throws(() => stitchSegmentPages([tooMany]), /safety cap/i);
  });
});

describe('PipelineOrchestrator execution & idempotent retry', () => {
  const waitForTerminal = async (
    orch: PipelineOrchestrator,
    jobId: string,
    timeoutMs = 2000
  ) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const state = orch.getJob(jobId);
      if (state && state.status !== 'running') return state;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('Timed out waiting for pipeline job to settle');
  };

  it('creates entry once, uploads chapters sequentially, and retries failed chapters idempotently without re-creating entry', async () => {
    let createEntryCalls = 0;
    let uploadAttemptsCh2 = 0;
    const uploadedChapterNumbers: string[] = [];

    const mockAcquisition = {
      async acquireSegmentPages() {
        return [
          {
            bytes: Buffer.from('fake-jpeg-data'),
            mimeType: 'image/jpeg',
            ext: 'jpg',
          },
        ];
      },
    } as unknown as AcquisitionEngine;

    const mockMangaDot = {
      async createEntry() {
        createEntryCalls += 1;
        return {
          ok: true,
          statusCode: 200,
          durationMs: 5,
          endpointUrl: 'https://mangadot.net/api/manga',
          mangaId: 9042,
          mangaUrl: 'https://mangadot.net/manga/9042',
        };
      },
      async uploadChapter(input: { mangaId: string | number; chapterNumber: string }) {
        assert.equal(String(input.mangaId), '9042');
        if (input.chapterNumber === '2') {
          uploadAttemptsCh2 += 1;
          if (uploadAttemptsCh2 === 1) {
            return {
              ok: false,
              statusCode: 502,
              durationMs: 5,
              endpointUrl: 'https://mangadot.net/api/tus/',
              error: 'Simulated transient 502 on chapter 2',
            };
          }
        }
        uploadedChapterNumbers.push(input.chapterNumber);
        return {
          ok: true,
          statusCode: 204,
          durationMs: 5,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: `ch-${input.chapterNumber}`,
        };
      },
    } as unknown as MangaDotClient;

    const orchestrator = new PipelineOrchestrator(mockAcquisition, mockMangaDot);
    const draft = { ...createBlankMangaDotDraft(), title: 'Pipeline Test Series' };

    const initial = orchestrator.startJob({
      targetMode: 'create-new',
      draft,
      chapters: [
        {
          id: 'c1',
          chapterNumber: '1',
          volume: '',
          title: 'Chapter 1',
          language: 'en',
          scanlationGroup: '',
          segments: [
            {
              id: 's1',
              sourceType: 'nhentai',
              sourceId: '1001',
              sourceUrl: 'https://nhentai.net/g/1001/',
              title: 'Ch 1',
              probeStatus: 'ready',
            },
          ],
        },
        {
          id: 'c2',
          chapterNumber: '2',
          volume: '',
          title: 'Chapter 2',
          language: 'en',
          scanlationGroup: '',
          segments: [
            {
              id: 's2',
              sourceType: 'asmhentai',
              sourceId: '2002',
              sourceUrl: 'https://asmhentai.com/g/2002/',
              title: 'Ch 2',
              probeStatus: 'ready',
            },
          ],
        },
      ],
    });

    const afterFirstRun = await waitForTerminal(orchestrator, initial.jobId);
    assert.equal(createEntryCalls, 1);
    assert.equal(afterFirstRun.status, 'partial');
    assert.equal(String(afterFirstRun.mangaId), '9042');
    assert.equal(afterFirstRun.chapters[0].stage, 'uploaded');
    assert.equal(afterFirstRun.chapters[1].stage, 'failed');

    // Retry failed chapters — MUST NOT re-create the MangaDot entry
    const retried = orchestrator.retryFailedChapters(initial.jobId);
    assert.ok(retried);
    const afterRetry = await waitForTerminal(orchestrator, initial.jobId);

    assert.equal(createEntryCalls, 1, 'Retry must reuse created mangaId without calling createEntry again');
    assert.equal(afterRetry.status, 'completed');
    assert.equal(afterRetry.chapters[0].stage, 'uploaded');
    assert.equal(afterRetry.chapters[1].stage, 'uploaded');
    assert.deepEqual(uploadedChapterNumbers, ['1', '2']);
  });
});

describe('CatalogBatchManager 8-way concurrent Artist Catalog uploads', () => {
  const makeBatchItem = (idx: number, overrides?: Partial<CatalogBatchItemInput>): CatalogBatchItemInput => ({
    itemId: `series-${idx}`,
    recordKey: `series ${idx}`,
    title: `Artist Work #${idx}`,
    coverUrl: `https://img.dlsite.jp/work_${idx}.jpg`,
    targetMode: 'create-new',
    draft: {
      ...createBlankMangaDotDraft(),
      title: `Artist Work #${idx}`,
      coverUrl: `https://img.dlsite.jp/work_${idx}.jpg`,
    },
    chapters: [
      {
        id: `ch-${idx}-1`,
        chapterNumber: '1',
        volume: '',
        title: `Chapter 1`,
        language: 'en',
        scanlationGroup: 'TestScans',
        segments: [
          {
            id: `seg-${idx}-1`,
            sourceType: 'nhentai',
            sourceId: String(500000 + idx),
            sourceUrl: `https://nhentai.net/g/${500000 + idx}/`,
            title: `Artist Work #${idx}`,
            probeStatus: 'ready',
          },
        ],
      },
    ],
    ...overrides,
  });

  it('runs up to 8 uploads concurrently by default, clamps concurrency > 8, and completes all 16 items', async () => {
    let activeUploads = 0;
    let peakConcurrency = 0;
    let nextMangaId = 1000;

    const mockAcquisition = {
      async acquireSegmentPages() {
        activeUploads += 1;
        peakConcurrency = Math.max(peakConcurrency, activeUploads);
        await new Promise((r) => setTimeout(r, 35));
        activeUploads -= 1;
        return [
          {
            bytes: Buffer.from('fake-page'),
            mimeType: 'image/jpeg',
            ext: 'jpg',
          },
        ];
      },
    } as unknown as AcquisitionEngine;

    const mockMangaDot = {
      async createEntry(draft: { title: string }) {
        await new Promise((r) => setTimeout(r, 5));
        const id = ++nextMangaId;
        return {
          ok: true,
          statusCode: 200,
          durationMs: 5,
          endpointUrl: 'https://mangadot.net/api/manga',
          mangaId: id,
          mangaUrl: `https://mangadot.net/manga/${id}`,
          responseBody: { title: draft.title },
        };
      },
      async uploadChapter(input: { mangaId: string | number; chapterNumber: string }) {
        return {
          ok: true,
          statusCode: 204,
          durationMs: 4,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: `c-${input.mangaId}-${input.chapterNumber}`,
        };
      },
    } as unknown as MangaDotClient;

    const orchestrator = new PipelineOrchestrator(mockAcquisition, mockMangaDot);
    const manager = new CatalogBatchManager(orchestrator);

    const items = Array.from({ length: 16 }, (_, i) => makeBatchItem(i + 1));
    // Requesting 20 must clamp to MAX_CATALOG_BATCH_CONCURRENCY (8)
    const started = manager.startBatch({ concurrency: 20, items });
    assert.equal(started.concurrency, MAX_CATALOG_BATCH_CONCURRENCY);
    assert.equal(started.concurrency, 8);

    const finalState = await manager.waitForBatch(started.batchId);
    assert.ok(finalState);
    assert.equal(finalState.status, 'completed');
    assert.equal(finalState.completedCount, 16);
    assert.equal(finalState.failedCount, 0);
    assert.equal(peakConcurrency, 8, `Expected peak concurrency of 8, got ${peakConcurrency}`);
  });

  it('hydrates metadata before entry creation and retries failed items without duplicating MangaDot entries', async () => {
    const createCountsByTitle = new Map<string, number>();
    const receivedDescriptions = new Map<string, string>();
    let failOnceForItem2 = true;

    const mockResolver: MetadataResolverLike = {
      async process(rawInput: string) {
        if (rawInput === 'FAIL_RESOLVE') {
          throw new Error('Transient upstream timeout');
        }
        return {
          identifiers: { dlsiteId: 'RJ123456' },
          title: { display: 'Hydrated Title', native: 'ハイドレート作品', english: 'Hydrated Title' },
          creators: { artists: ['Minamoto'], circle: 'Hatake no Oniku' },
          description: {
            native: '日本語のあらすじ',
            english: 'Translated full English description from DLsite.',
            sourceName: 'dlsite',
            translatedFromNative: true,
          },
          releaseDate: '2025-02-01',
          ageRating: 'R18',
          coverUrl: 'https://img.dlsite.jp/hydrated.jpg',
          taxonomies: {
            parodies: [],
            tags: ['Adult', 'Hentai', 'Doujinshi', 'School'],
            namespacedTags: { male: [], female: ['schoolgirl'], mixed: [], other: [] },
            nativeTags: [],
          },
          series: { chapters: [], relatedWorks: [] },
          sourceUrls: [{ source: 'dlsite', url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html' }],
          sourcerResponses: [],
          parseContext: { rawInput, cleanTitle: 'Hydrated Title', flags: [] },
          status: 'matched',
          errors: [],
        };
      },
    };

    const mockAcquisition = {
      async acquireSegmentPages() {
        return [{ bytes: Buffer.from('img'), mimeType: 'image/jpeg', ext: 'jpg' }];
      },
    } as unknown as AcquisitionEngine;

    const mockMangaDot = {
      async createEntry(draft: { title: string; description: string }) {
        createCountsByTitle.set(draft.title, (createCountsByTitle.get(draft.title) ?? 0) + 1);
        receivedDescriptions.set(draft.title, draft.description);
        const mangaId = draft.title === 'Hydrated Title' ? 7001 : 7002;
        return {
          ok: true,
          statusCode: 200,
          durationMs: 3,
          endpointUrl: 'https://mangadot.net/api/manga',
          mangaId,
          mangaUrl: `https://mangadot.net/manga/${mangaId}`,
        };
      },
      async uploadChapter(input: { mangaId: string | number }) {
        if (String(input.mangaId) === '7002' && failOnceForItem2) {
          failOnceForItem2 = false;
          return {
            ok: false,
            statusCode: 503,
            durationMs: 3,
            endpointUrl: 'https://mangadot.net/api/tus/',
            error: 'Transient 503 on chapter upload',
          };
        }
        return {
          ok: true,
          statusCode: 204,
          durationMs: 3,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: `ch-${input.mangaId}`,
        };
      },
    } as unknown as MangaDotClient;

    const orchestrator = new PipelineOrchestrator(mockAcquisition, mockMangaDot);
    const manager = new CatalogBatchManager(orchestrator, mockResolver);

    const item1 = makeBatchItem(1, {
      hydrateMetadata: true,
      resolveInputs: ['RJ123456'],
    });
    const item2 = makeBatchItem(2, {
      hydrateMetadata: true,
      resolveInputs: ['FAIL_RESOLVE'],
    });

    const started = manager.startBatch({ concurrency: 4, items: [item1, item2] });
    const firstPass = await manager.waitForBatch(started.batchId);
    assert.ok(firstPass);
    assert.equal(firstPass.status, 'partial');
    assert.equal(firstPass.completedCount, 1);
    assert.equal(firstPass.failedCount, 1);
    assert.ok(
      receivedDescriptions.get('Hydrated Title')?.includes('Translated full English description from DLsite.')
    );
    assert.equal(createCountsByTitle.get('Artist Work #2'), 1);

    // Retry failed items: item2 already created mangaId 7002 so createEntry MUST NOT be called again
    const retried = manager.retryFailedItems(started.batchId);
    assert.ok(retried);
    const secondPass = await manager.waitForBatch(started.batchId);
    assert.ok(secondPass);
    assert.equal(secondPass.status, 'completed');
    assert.equal(secondPass.completedCount, 2);
    assert.equal(createCountsByTitle.get('Artist Work #2'), 1);
  });

  it('cancels an active batch and stops remaining queued works', async () => {
    const mockAcquisition = {
      async acquireSegmentPages(_seg: unknown, opts?: { signal?: AbortSignal }) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 250);
          opts?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('Aborted'));
          });
        });
        return [{ bytes: Buffer.from('img'), mimeType: 'image/jpeg', ext: 'jpg' }];
      },
    } as unknown as AcquisitionEngine;

    const mockMangaDot = {
      async createEntry() {
        return {
          ok: true,
          statusCode: 200,
          durationMs: 2,
          endpointUrl: 'https://mangadot.net/api/manga',
          mangaId: 8888,
          mangaUrl: 'https://mangadot.net/manga/8888',
        };
      },
      async uploadChapter() {
        return {
          ok: true,
          statusCode: 204,
          durationMs: 2,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: 'ch-1',
        };
      },
    } as unknown as MangaDotClient;

    const orchestrator = new PipelineOrchestrator(mockAcquisition, mockMangaDot);
    const manager = new CatalogBatchManager(orchestrator);

    const items = Array.from({ length: 10 }, (_, i) => makeBatchItem(i + 1));
    const started = manager.startBatch({ concurrency: 2, items });
    await new Promise((r) => setTimeout(r, 25));

    const cancelled = manager.cancelBatch(started.batchId);
    assert.ok(cancelled);
    assert.equal(cancelled.status, 'cancelled');

    const settled = await manager.waitForBatch(started.batchId);
    assert.ok(settled);
    assert.equal(settled.status, 'cancelled');
    assert.equal(settled.completedCount, 0);
    assert.equal(settled.cancelledCount, 10);
  });
});

function readZipEntries(zipBuffer: Buffer): Promise<Array<{ fileName: string; data: Buffer }>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err || new Error('Failed to open ZIP buffer'));
        return;
      }
      const entries: Array<{ fileName: string; data: Buffer }> = [];
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            reject(streamErr || new Error('Failed to read ZIP entry stream'));
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            entries.push({ fileName: entry.fileName, data: Buffer.concat(chunks) });
            zipfile.readEntry();
          });
        });
      });
      zipfile.on('end', () => resolve(entries));
      zipfile.on('error', reject);
    });
  });
}

function decodeTusMetadata(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx === -1) {
      out[trimmed] = '';
    } else {
      const key = trimmed.slice(0, spaceIdx);
      const val = Buffer.from(trimmed.slice(spaceIdx + 1), 'base64').toString('utf8');
      out[key] = val;
    }
  }
  return out;
}

describe('MangaDot Uploads API compliance (CBZ + Batch Init + TUS 1.0.0)', () => {
  it('buildCbzArchive produces a valid PKZIP archive verified by yauzl with exact filenames and bytes', async () => {
    const page1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04]);
    const page2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);
    const cbz = buildCbzArchive([
      { filename: '001.jpg', mimeType: 'image/jpeg', bytes: page1 },
      { filename: '002.png', mimeType: 'image/png', bytes: page2 },
    ]);

    assert.equal(cbz.subarray(0, 4).toString('binary'), 'PK\x03\x04');
    const entries = await readZipEntries(cbz);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].fileName, '001.jpg');
    assert.deepEqual(entries[0].data, page1);
    assert.equal(entries[1].fileName, '002.png');
    assert.deepEqual(entries[1].data, page2);
  });

  it('encodeTusMetadata produces TUS 1.0.0 base64 key-value pairs and omits blank/undefined keys', () => {
    const header = encodeTusMetadata({
      manga_id: '1234',
      chapter_title: 'Afternoon Tea 日本語',
      empty_val: '',
      missing_val: undefined,
      null_val: null,
    });
    const decoded = decodeTusMetadata(header);
    assert.deepEqual(decoded, {
      manga_id: '1234',
      chapter_title: 'Afternoon Tea 日本語',
    });
    assert.ok(!header.includes('empty_val'));
    assert.ok(!header.includes('missing_val'));
  });

  it('executes exact MangaDot Batch Init -> TUS POST -> TUS PATCH (CBZ) -> Batch Complete sequence', async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.MANGADOT_UPLOAD_TOKEN;
    const originalCookies = process.env.MANGADOT_COOKIES;

    const calls: Array<{
      method: string;
      url: string;
      headers: Record<string, string>;
      bodyBytes?: Buffer;
      bodyText?: string;
    }> = [];

    process.env.MANGADOT_UPLOAD_TOKEN = 'test-upload-token-123';
    delete process.env.MANGADOT_COOKIES;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const rawHeaders = new Headers(init?.headers);
      const headers: Record<string, string> = {};
      rawHeaders.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });

      let bodyBytes: Buffer | undefined;
      let bodyText: string | undefined;
      if (typeof init?.body === 'string') {
        bodyText = init.body;
      } else if (init?.body instanceof Uint8Array) {
        bodyBytes = Buffer.from(init.body);
      }
      calls.push({ method, url, headers, bodyBytes, bodyText });

      if (method === 'POST' && url === 'https://mangadot.net/api/uploads/batch/init') {
        return new Response(JSON.stringify({ batch_id: 'batch-abc-789' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'POST' && url === 'https://mangadot.net/api/tus/') {
        return new Response(null, {
          status: 201,
          headers: {
            Location: '/api/tus/upload-xyz-001',
            'Tus-Resumable': '1.0.0',
          },
        });
      }

      if (method === 'PATCH' && url === 'https://mangadot.net/api/tus/upload-xyz-001') {
        const len = bodyBytes?.length ?? 0;
        return new Response(null, {
          status: 204,
          headers: {
            'Upload-Offset': String(len),
            'Tus-Resumable': '1.0.0',
          },
        });
      }

      if (method === 'POST' && url === 'https://mangadot.net/api/uploads/batch/batch-abc-789/complete') {
        return new Response(JSON.stringify({ ok: true, chapter_id: 55123 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Unexpected request', { status: 500 });
    }) as typeof fetch;

    try {
      const client = new MangaDotClient();
      const pageA = Buffer.from('jpeg-page-one-bytes');
      const pageB = Buffer.from('png-page-two-bytes');

      const result = await client.uploadChapter({
        mangaId: 4321,
        chapterNumber: '3.5',
        volume: '1',
        title: 'Afternoon Tea',
        language: 'EN',
        scanlationGroup: 'Kitsune Scans',
        pages: [
          { filename: '001.jpg', mimeType: 'image/jpeg', bytes: pageA },
          { filename: '002.png', mimeType: 'image/png', bytes: pageB },
        ],
      });

      assert.equal(result.ok, true);
      assert.equal(result.statusCode, 204);
      assert.equal(result.batchId, 'batch-abc-789');
      assert.equal(result.uploadLocation, 'https://mangadot.net/api/tus/upload-xyz-001');
      assert.equal(result.chapterId, 55123);
      assert.equal(result.chapterUrl, 'https://mangadot.net/chapter/55123');
      assert.equal(calls.length, 4);

      // 1. Batch Init check
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].url, 'https://mangadot.net/api/uploads/batch/init');
      assert.equal(calls[0].headers['origin'], 'https://mangadot.net');
      assert.equal(calls[0].headers['authorization'], 'Bearer test-upload-token-123');
      assert.equal(calls[0].headers['content-type'], 'application/json');
      const initJson = JSON.parse(calls[0].bodyText || '{}');
      assert.deepEqual(initJson, {
        manga_id: 4321,
        language: 'en',
        group_ids: [],
        type: 'chapter',
        scanlator_name: 'Kitsune Scans',
        chapters: [
          {
            chapter_number: 3.5,
            volume_number: 1,
            chapter_title: 'Afternoon Tea',
          },
        ],
      });

      // 2. TUS POST check
      assert.equal(calls[1].method, 'POST');
      assert.equal(calls[1].url, 'https://mangadot.net/api/tus/');
      assert.equal(calls[1].headers['tus-resumable'], '1.0.0');
      const tusMeta = decodeTusMetadata(calls[1].headers['upload-metadata'] || '');
      assert.equal(tusMeta.manga_id, '4321');
      assert.equal(tusMeta.chapter_number, '3.5');
      assert.equal(tusMeta.volume_number, '1');
      assert.equal(tusMeta.chapter_title, 'Afternoon Tea');
      assert.equal(tusMeta.language, 'en');
      assert.equal(tusMeta.scanlator_name, 'Kitsune Scans');
      assert.equal(tusMeta.batch_id, 'batch-abc-789');
      assert.equal(tusMeta.upload_type, 'chapter');
      assert.equal(tusMeta.filetype, 'application/zip');
      assert.equal(tusMeta.filename, 'Ch_3.5_Afternoon_Tea.cbz');

      // 3. TUS PATCH check — verify CBZ payload matches Upload-Length and unpacks cleanly
      assert.equal(calls[2].method, 'PATCH');
      assert.equal(calls[2].url, 'https://mangadot.net/api/tus/upload-xyz-001');
      assert.equal(calls[2].headers['tus-resumable'], '1.0.0');
      assert.equal(calls[2].headers['upload-offset'], '0');
      assert.equal(calls[2].headers['content-type'], 'application/offset+octet-stream');
      assert.ok(calls[2].bodyBytes);
      assert.equal(String(calls[2].bodyBytes.length), calls[1].headers['upload-length']);
      const uploadedEntries = await readZipEntries(calls[2].bodyBytes);
      assert.deepEqual(
        uploadedEntries.map((e) => e.fileName),
        ['001.jpg', '002.png']
      );
      assert.deepEqual(uploadedEntries[0].data, pageA);
      assert.deepEqual(uploadedEntries[1].data, pageB);

      // 4. Batch Complete check
      assert.equal(calls[3].method, 'POST');
      assert.equal(calls[3].url, 'https://mangadot.net/api/uploads/batch/batch-abc-789/complete');
      assert.equal(calls[3].headers['origin'], 'https://mangadot.net');
    } finally {
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.MANGADOT_UPLOAD_TOKEN;
      else process.env.MANGADOT_UPLOAD_TOKEN = originalToken;
      if (originalCookies === undefined) delete process.env.MANGADOT_COOKIES;
      else process.env.MANGADOT_COOKIES = originalCookies;
    }
  });

  it('recovers TUS Upload-Offset via HEAD after transient 503 during PATCH', async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.MANGADOT_UPLOAD_TOKEN;
    process.env.MANGADOT_UPLOAD_TOKEN = 'test-token-retry';

    let patchCalls = 0;
    let headCalls = 0;
    const patchOffsets: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);

      if (method === 'POST' && url.endsWith('/api/uploads/batch/init')) {
        return new Response(JSON.stringify({ batch_id: 'b-retry' }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/api/tus/')) {
        return new Response(null, { status: 201, headers: { Location: '/api/tus/up-retry' } });
      }
      if (method === 'PATCH') {
        patchCalls += 1;
        patchOffsets.push(headers.get('upload-offset') || '');
        if (patchCalls === 1) {
          return new Response(JSON.stringify({ detail: 'Temporary upstream 503' }), { status: 503 });
        }
        const chunkLen = init?.body instanceof Uint8Array ? init.body.length : 0;
        const startOffset = Number(headers.get('upload-offset') || '0');
        return new Response(null, {
          status: 204,
          headers: { 'Upload-Offset': String(startOffset + chunkLen) },
        });
      }
      if (method === 'HEAD') {
        headCalls += 1;
        // Simulate server persisted first 10 bytes before failing
        return new Response(null, { status: 200, headers: { 'Upload-Offset': '10' } });
      }
      if (method === 'POST' && url.endsWith('/complete')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('Unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const client = new MangaDotClient();
      const res = await client.uploadChapter({
        mangaId: 99,
        chapterNumber: '1',
        pages: [{ filename: '001.jpg', mimeType: 'image/jpeg', bytes: Buffer.alloc(64, 0x42) }],
      });

      assert.equal(res.ok, true);
      assert.equal(headCalls, 1);
      assert.deepEqual(patchOffsets, ['0', '10']);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.MANGADOT_UPLOAD_TOKEN;
      else process.env.MANGADOT_UPLOAD_TOKEN = originalToken;
    }
  });

  it('returns duplicate=true immediately without retrying on 409 Conflict and rejects untrusted TUS Location hosts', async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.MANGADOT_UPLOAD_TOKEN;
    process.env.MANGADOT_UPLOAD_TOKEN = 'test-token-dup';

    let tusPostCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();

      if (method === 'POST' && url.endsWith('/api/uploads/batch/init')) {
        return new Response(JSON.stringify({ batch_id: 'b-dup' }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/api/tus/')) {
        tusPostCalls += 1;
        if (tusPostCalls === 1) {
          return new Response(JSON.stringify({ detail: 'Chapter 1 already uploaded' }), {
            status: 409,
          });
        }
        return new Response(null, {
          status: 201,
          headers: { Location: 'https://evil.example.com/api/tus/hijack' },
        });
      }
      return new Response('Unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const client = new MangaDotClient();
      const dupResult = await client.uploadChapter({
        mangaId: 50,
        chapterNumber: '1',
        pages: [{ filename: '001.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('img') }],
      });
      assert.equal(dupResult.ok, false);
      assert.equal(dupResult.statusCode, 409);
      assert.equal(dupResult.duplicate, true);
      assert.equal(tusPostCalls, 1, '409 duplicate must not retry');

      const ssrfResult = await client.uploadChapter({
        mangaId: 50,
        chapterNumber: '2',
        pages: [{ filename: '001.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('img') }],
      });
      assert.equal(ssrfResult.ok, false);
      assert.match(ssrfResult.error || '', /untrusted host/i);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.MANGADOT_UPLOAD_TOKEN;
      else process.env.MANGADOT_UPLOAD_TOKEN = originalToken;
    }
  });

  it('uses per-request uploadTokenOverride without server env credentials and omits server cookies', async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = process.env.MANGADOT_UPLOAD_TOKEN;
    const originalCookies = process.env.MANGADOT_COOKIES;

    const seenHeaders: Array<{ url: string; auth?: string; cookie?: string }> = [];
    delete process.env.MANGADOT_UPLOAD_TOKEN;
    process.env.MANGADOT_COOKIES = 'session_id=server-secret-cookie; csrf_token=server-csrf';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      seenHeaders.push({
        url,
        auth: headers.get('authorization') ?? undefined,
        cookie: headers.get('cookie') ?? undefined,
      });

      if (method === 'POST' && url === client.getStatus().endpointUrl) {
        return new Response(JSON.stringify({ id: 777 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/api/uploads/batch/init')) {
        return new Response(JSON.stringify({ batch_id: 'b-override' }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/api/tus/')) {
        return new Response(null, { status: 201, headers: { Location: '/api/tus/up-override' } });
      }
      if (method === 'PATCH') {
        const len = init?.body instanceof Uint8Array ? init.body.length : 0;
        return new Response(null, { status: 204, headers: { 'Upload-Offset': String(len) } });
      }
      if (method === 'POST' && url.endsWith('/complete')) {
        return new Response(JSON.stringify({ ok: true, chapter_id: 888 }), { status: 200 });
      }
      return new Response('Unexpected', { status: 500 });
    }) as typeof fetch;

    const client = new MangaDotClient();

    try {
      const overrideToken = 'session-override-token-xyz';

      const created = await client.createEntry(
        { ...createBlankMangaDotDraft(), title: 'Override Entry' },
        {
          filename: 'cover.jpg',
          mimeType: 'image/jpeg',
          dataBase64: Buffer.from('fake-cover-bytes').toString('base64'),
        },
        overrideToken
      );
      assert.equal(created.ok, true, created.error);
      assert.equal(created.mangaId, 777);

      const uploaded = await client.uploadChapter(
        {
          mangaId: 777,
          chapterNumber: '1',
          pages: [{ filename: '001.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('img') }],
        },
        undefined,
        overrideToken
      );
      assert.equal(uploaded.ok, true);
      assert.equal(seenHeaders.length, 5);
      for (const req of seenHeaders) {
        assert.equal(req.auth, `Bearer ${overrideToken}`, `Expected override token on ${req.url}`);
        assert.equal(req.cookie, undefined, `Server cookies must not be sent when override token is active (${req.url})`);
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (originalToken === undefined) delete process.env.MANGADOT_UPLOAD_TOKEN;
      else process.env.MANGADOT_UPLOAD_TOKEN = originalToken;
      if (originalCookies === undefined) delete process.env.MANGADOT_COOKIES;
      else process.env.MANGADOT_COOKIES = originalCookies;
    }
  });

  it('forwards uploadTokenOverride through PipelineOrchestrator and CatalogBatchManager without leaking it into job or batch state', async () => {
    const receivedTokens: string[] = [];
    const secretToken = 'secret-session-token-do-not-serialize';

    const mockAcquisition = {
      async acquireSegmentPages() {
        return [{ bytes: Buffer.from('img'), mimeType: 'image/jpeg', ext: 'jpg' }];
      },
    } as unknown as AcquisitionEngine;

    const mockMangaDot = {
      async createEntry(_draft: unknown, _cover?: unknown, tokenOverride?: string) {
        if (tokenOverride) receivedTokens.push(`create:${tokenOverride}`);
        return {
          ok: true,
          statusCode: 200,
          durationMs: 2,
          endpointUrl: 'https://mangadot.net/api/manga',
          mangaId: 3333,
          mangaUrl: 'https://mangadot.net/manga/3333',
        };
      },
      async uploadChapter(_input: unknown, _signal?: AbortSignal, tokenOverride?: string) {
        if (tokenOverride) receivedTokens.push(`upload:${tokenOverride}`);
        return {
          ok: true,
          statusCode: 204,
          durationMs: 2,
          endpointUrl: 'https://mangadot.net/api/tus/',
          chapterId: 'ch-3333',
        };
      },
    } as unknown as MangaDotClient;

    const orchestrator = new PipelineOrchestrator(mockAcquisition, mockMangaDot);
    const manager = new CatalogBatchManager(orchestrator);

    const startedBatch = manager.startBatch({
      concurrency: 1,
      uploadTokenOverride: secretToken,
      items: [
        {
          itemId: 'tok-1',
          recordKey: 'tok 1',
          title: 'Token Test Work',
          targetMode: 'create-new',
          draft: { ...createBlankMangaDotDraft(), title: 'Token Test Work' },
          chapters: [
            {
              id: 'ch-tok-1',
              chapterNumber: '1',
              volume: '',
              title: 'Chapter 1',
              language: 'en',
              scanlationGroup: '',
              segments: [
                {
                  id: 'seg-tok-1',
                  sourceType: 'nhentai',
                  sourceId: '123456',
                  sourceUrl: 'https://nhentai.net/g/123456/',
                  title: 'Token Test Work',
                  probeStatus: 'ready',
                },
              ],
            },
          ],
        },
      ],
    });

    const settledBatch = await manager.waitForBatch(startedBatch.batchId);
    assert.ok(settledBatch);
    assert.equal(settledBatch.status, 'completed');
    assert.deepEqual(receivedTokens, [`create:${secretToken}`, `upload:${secretToken}`]);

    // Token must never appear in serialized batch state or underlying job state
    assert.equal(JSON.stringify(settledBatch).includes(secretToken), false);
    const jobId = settledBatch.items[0].jobId;
    assert.ok(jobId);
    const jobState = orchestrator.getJob(jobId);
    assert.ok(jobState);
    assert.equal(JSON.stringify(jobState).includes(secretToken), false);
  });
});



