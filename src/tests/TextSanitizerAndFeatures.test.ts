import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collapseTextDuplications,
  decodeUnicodeAndHtmlEntities,
  hasSevereRepetition,
  sanitizeDescriptionText,
  sanitizeTitleText,
  stripRepeatedDashes,
} from '../modules/normalizers/TextSanitizer.ts';
import { SynopsisTranslator } from '../modules/normalizers/SynopsisTranslator.ts';
import {
  inferLanguageCodeFromTitle,
  LANGUAGE_OPTIONS,
  normalizeLanguageCode,
} from '../modules/normalizers/LanguageCatalog.ts';
import { mergeDiscoveredChapters } from '../modules/pipeline/SelectiveRegenerator.ts';
import {
  computeChapterStorageKey,
  LocalChapterStore,
} from '../modules/pipeline/LocalChapterStore.ts';
import type { AcquisitionEngine, AcquiredPageImage } from '../modules/pipeline/AcquisitionEngine.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';

function makeSampleChapter(overrides: Partial<PipelineChapterDraft> = {}): PipelineChapterDraft {
  return {
    id: overrides.id ?? 'ch-1',
    chapterNumber: overrides.chapterNumber ?? '1',
    volume: overrides.volume ?? '',
    title: overrides.title ?? 'Chapter 1',
    language: overrides.language ?? 'en',
    scanlationGroup: overrides.scanlationGroup ?? 'Group Alpha',
    segments: overrides.segments ?? [
      {
        id: 'seg-1',
        sourceType: 'nhentai',
        sourceId: '123456',
        sourceUrl: 'https://nhentai.net/g/123456/',
        title: '[Artist] Sample Chapter [Group Alpha]',
        pageCount: 2,
        probeStatus: 'ready',
      },
    ],
  };
}

describe('TextSanitizer — Unicode decoding, DLsite dash cleanup, and runaway repetition collapse', () => {
  it('decodes literal unicode escapes and HTML entities (including double-encoded) into real characters', () => {
    const raw =
      'Heart \\u2665 &amp;amp; Star &#9733; &#x2728; \\u{1F525} &quot;Quote&quot; &rsquo;s café';
    const decoded = decodeUnicodeAndHtmlEntities(raw);
    assert.ok(decoded.includes('♥'), `Expected ♥ in "${decoded}"`);
    assert.ok(decoded.includes('&'), `Expected & in "${decoded}"`);
    assert.ok(decoded.includes('★'), `Expected ★ in "${decoded}"`);
    assert.ok(decoded.includes('✨'), `Expected ✨ in "${decoded}"`);
    assert.ok(decoded.includes('🔥'), `Expected 🔥 in "${decoded}"`);
    assert.ok(decoded.includes('"Quote"'), `Expected "Quote" in "${decoded}"`);
    assert.ok(!decoded.includes('\\u2665'));
    assert.ok(!decoded.includes('&#9733;'));
  });

  it('strips DLsite trailing/repeated dashes while allowing single hyphens and preserving Mihon markdown tables', () => {
    const dlsiteDesc = [
      'A well-written story about a one-on-one duel.',
      '-----',
      '- Bullet item one',
      '- Bullet item two ---',
      '──────────',
      'Footer note -- trailing',
    ].join('\n');

    const cleaned = stripRepeatedDashes(dlsiteDesc);
    assert.ok(cleaned.includes('one-on-one'), 'Single hyphen inside word must be preserved');
    assert.ok(cleaned.includes('- Bullet item one'), 'Single leading bullet dash must be preserved');
    assert.ok(!cleaned.includes('-----'), 'Multiple dashes must be stripped');
    assert.ok(!cleaned.includes('---'), 'Triple dashes must be stripped');
    assert.ok(!cleaned.includes('--'), 'Double dashes must be stripped');
    assert.ok(!cleaned.includes('───'), 'Box-drawing repeated dashes must be stripped');

    // Mihon markdown table separator row must survive intact
    const withTable = [
      'Synopsis line -----',
      '',
      '| Namespace | Tags |',
      '| --- | --- |',
      '| Female | big breasts |',
    ].join('\n');
    const cleanedTable = stripRepeatedDashes(withTable);
    assert.ok(cleanedTable.includes('| --- | --- |'), 'Markdown table divider must be preserved');
    assert.ok(!cleanedTable.includes('-----'), 'Synopsis trailing dashes must still be removed');
  });

  it('collapses runaway 200x repeated words, phrases, and character duplication', () => {
    const repeatedWord =
      'The protagonist enters the academy ' + Array(200).fill('school').join(' ') + '!';
    assert.equal(hasSevereRepetition(repeatedWord), true);
    const cleanedWord = collapseTextDuplications(repeatedWord);
    const schoolOccurrences = (cleanedWord.match(/\bschool\b/gi) || []).length;
    assert.ok(schoolOccurrences <= 2, `Expected <=2 occurrences of "school", got ${schoolOccurrences}`);

    const repeatedPhrase =
      'Intro sentence. ' + Array(80).fill('she said yes').join(' ');
    const cleanedPhrase = collapseTextDuplications(repeatedPhrase);
    assert.ok(cleanedPhrase.length < 120, `Phrase loop was not collapsed: ${cleanedPhrase}`);

    const charSpam = 'Ahhhhhhh!!!!!!!! Whatttttttt???????';
    const cleanedChars = sanitizeDescriptionText(charSpam);
    assert.ok(!cleanedChars.includes('hhhhhh'));
    assert.ok(!cleanedChars.includes('!!!!!!'));

    const title = sanitizeTitleText('Test \\u300cTitle\\u300d ----- ' + Array(30).fill('bonus').join(' '));
    assert.ok(title.includes('「Title」'));
    assert.ok(!title.includes('-----'));
    assert.ok((title.match(/\bbonus\b/gi) || []).length <= 2);
  });

  it('SynopsisTranslator sanitizes runaway repetitive translator output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-translator-test-'));
    try {
      const translator = new SynopsisTranslator({
        cacheDir: tmpDir,
        runner: async () =>
          'A touching story ' + Array(120).fill('very').join(' ') + ' ----- \\u2665',
      });
      const result = await translator.translateToEnglish('これは感動的な物語です。');
      assert.ok(result);
      assert.equal(hasSevereRepetition(result!), false);
      assert.ok(!result!.includes('-----'));
      assert.ok(result!.includes('♥'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('LanguageCatalog — Expanded 32 languages & normalization', () => {
  it('provides at least 30 popular languages and normalizes codes/aliases', () => {
    assert.ok(
      LANGUAGE_OPTIONS.length >= 30,
      `Expected at least 30 languages, got ${LANGUAGE_OPTIONS.length}`
    );
    assert.equal(normalizeLanguageCode('pt-BR'), 'pt-br');
    assert.equal(normalizeLanguageCode('es-419'), 'es-la');
    assert.equal(normalizeLanguageCode('Indonesian'), 'id');
    assert.equal(normalizeLanguageCode('Vietnamese'), 'vi');
    assert.equal(normalizeLanguageCode('Thai'), 'th');
    assert.equal(normalizeLanguageCode('Turkish'), 'tr');
    assert.equal(normalizeLanguageCode('Arabic'), 'ar');
    assert.equal(normalizeLanguageCode('Ukrainian'), 'uk');
    assert.equal(normalizeLanguageCode('Hindi'), 'hi');

    assert.equal(inferLanguageCodeFromTitle('[Artist] Work Title [Vietnamese]'), 'vi');
    assert.equal(inferLanguageCodeFromTitle('[Artist] Work Title [Indonesian]'), 'id');
    assert.equal(inferLanguageCodeFromTitle('[Artist] Work Title [Turkish]'), 'tr');
  });
});

describe('Multi-scanlator preservation for the same chapter', () => {
  it('keeps distinct scanlators on the same chapter number and language instead of dropping them as duplicates', () => {
    const chGroupA = makeSampleChapter({
      id: 'ch-1-a',
      chapterNumber: '1',
      language: 'en',
      scanlationGroup: 'FAKKU',
      segments: [
        {
          id: 'seg-a',
          sourceType: 'nhentai',
          sourceId: '100001',
          sourceUrl: 'https://nhentai.net/g/100001/',
          title: 'Chapter 1 [FAKKU]',
          probeStatus: 'ready',
        },
      ],
    });

    const chGroupB = makeSampleChapter({
      id: 'ch-1-b',
      chapterNumber: '1',
      language: 'en',
      scanlationGroup: 'Irodori Comics',
      segments: [
        {
          id: 'seg-b',
          sourceType: 'e-hentai',
          sourceId: '900002/abcdef1234',
          sourceUrl: 'https://e-hentai.org/g/900002/abcdef1234/',
          title: 'Chapter 1 [Irodori Comics]',
          probeStatus: 'ready',
        },
      ],
    });

    // Duplicate of Group A (same chapterNumber + language + scanlator)
    const chGroupADup = makeSampleChapter({
      id: 'ch-1-a-dup',
      chapterNumber: '1',
      language: 'en',
      scanlationGroup: 'FAKKU',
      segments: [
        {
          id: 'seg-a-dup',
          sourceType: 'nhentai',
          sourceId: '100001',
          sourceUrl: 'https://nhentai.net/g/100001/',
          title: 'Chapter 1 [FAKKU]',
          probeStatus: 'ready',
        },
      ],
    });

    const merged = mergeDiscoveredChapters([chGroupA], [chGroupB, chGroupADup]);
    assert.equal(merged.chapters.length, 2, 'Both distinct scanlators for Ch. 1 must be preserved');
    assert.equal(merged.skippedDuplicates, 1, 'Duplicate of identical gallery must be skipped');
    assert.deepEqual(
      merged.chapters.map((c) => c.scanlationGroup).sort(),
      ['FAKKU', 'Irodori Comics']
    );
  });
});

describe('LocalChapterStore — Persistent local CBZ storage & verbose download job', () => {
  it('saves/reloads CBZs, differentiates split page ranges, blocks traversal manifest entries, and runs verbose download jobs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-local-store-test-'));
    try {
      const store = new LocalChapterStore(tmpDir);
      const chFull = makeSampleChapter({ id: 'ch-full' });
      const chSplit = makeSampleChapter({
        id: 'ch-split',
        segments: [
          {
            ...chFull.segments[0],
            pageRange: { startPage: 1, endPage: 10 },
          },
        ],
      });

      const keyFull = computeChapterStorageKey(chFull);
      const keySplit = computeChapterStorageKey(chSplit);
      assert.notEqual(keyFull, keySplit, 'Split pageRange must produce a distinct storage key');

      const samplePages: AcquiredPageImage[] = [
        {
          originalName: '001.jpg',
          ext: 'jpg',
          mimeType: 'image/jpeg',
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        },
        {
          originalName: '002.png',
          ext: 'png',
          mimeType: 'image/png',
          bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        },
      ];

      // Mock AcquisitionEngine returning deterministic pages
      let acquireCalls = 0;
      const fakeAcquisition = {
        acquireSegmentPages: async (
          _seg: unknown,
          opts?: { onProgress?: (done: number, total: number) => void }
        ) => {
          acquireCalls += 1;
          opts?.onProgress?.(1, 2);
          opts?.onProgress?.(2, 2);
          return samplePages;
        },
      } as unknown as AcquisitionEngine;

      const job = store.startDownloadJob(
        fakeAcquisition,
        [{ itemId: 'work-1', workTitle: 'Test Work', chapters: [chFull] }],
        { concurrency: 2 }
      );
      const finished = await store.waitForDownloadJob(job.jobId);
      assert.ok(finished);
      assert.equal(finished!.status, 'completed');
      assert.equal(finished!.completedChapters, 1);
      assert.equal(finished!.totalPagesDownloaded, 2);
      assert.ok(finished!.logs.length >= 2, 'Verbose download logs must be recorded');
      assert.equal(acquireCalls, 1);

      // Loading stored chapter pages round-trips cleanly from local CBZ
      const loaded = await store.loadStoredChapterPages(chFull);
      assert.ok(loaded);
      assert.equal(loaded!.pages.length, 2);
      assert.equal(loaded!.pages[0].filename, '001.jpg');

      // Second download job skips already-stored local chapter without re-fetching
      const job2 = store.startDownloadJob(
        fakeAcquisition,
        [{ itemId: 'work-1', workTitle: 'Test Work', chapters: [chFull] }],
        { concurrency: 2 }
      );
      const finished2 = await store.waitForDownloadJob(job2.jobId);
      assert.ok(finished2);
      assert.equal(finished2!.cachedChapters, 1);
      assert.equal(acquireCalls, 1, 'Cached chapter should not invoke acquisition again');

      // Path traversal manifest entry is safely ignored on reload
      const poisonedManifestPath = path.join(tmpDir, 'index.json');
      fs.writeFileSync(
        poisonedManifestPath,
        JSON.stringify({
          version: 1,
          records: {
            evil: {
              storageKey: 'evil',
              fileName: '../../etc/passwd',
              workTitle: 'Evil',
              chapterNumber: '1',
              chapterTitle: 'Evil',
              language: 'en',
              scanlationGroup: '',
              pageCount: 1,
              sizeBytes: 10,
              sourceSummary: '',
              storedAt: new Date().toISOString(),
            },
          },
        }),
        'utf8'
      );
      const freshStore = new LocalChapterStore(tmpDir);
      assert.equal(freshStore.getStatus().chapterCount, 0);

      store.clearAll();
      assert.equal(store.getStatus().chapterCount, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
