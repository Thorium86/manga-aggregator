import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MasterClient } from '../core/MasterClient.ts';
import type { CanonicalMetadata, ISourcerModule, ParsedQuery, SourcerResult } from '../core/types.ts';
import { TitleParser } from '../modules/parsers/TitleParser.ts';
import {
  mergeDiscoveredChapters,
  mergeDraftWithRegenerated,
} from '../modules/pipeline/SelectiveRegenerator.ts';
import { ChapterAutoFinder } from '../modules/pipeline/ChapterAutoFinder.ts';
import type { AcquisitionEngine } from '../modules/pipeline/AcquisitionEngine.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';
import { createBlankMangaDotDraft } from '../modules/publishers/MangaDotTagMapper.ts';

function makeMockSourcer(
  name: string,
  priority: number,
  handler: (query: ParsedQuery) => SourcerResult | null
): { sourcer: ISourcerModule; getCalls: () => ParsedQuery[] } {
  const calls: ParsedQuery[] = [];
  const sourcer: ISourcerModule = {
    name,
    priority,
    canHandle(): boolean {
      return true;
    },
    async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
      calls.push({ ...query });
      return handler(query);
    },
  };
  return { sourcer, getCalls: () => calls };
}

describe('MasterClient selective source regeneration', () => {
  it('queries only enabledSources and marks disabled providers as skipped', async () => {
    const master = new MasterClient(new TitleParser());

    const dlsite = makeMockSourcer('dlsite', 1, () => ({
      sourceName: 'dlsite',
      confidence: 0.95,
      sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ01112222.html',
      identifiers: { dlsiteId: 'RJ01112222' },
      titleNative: 'サンプル作品',
      titleEnglish: 'Sample Work',
      artists: [],
      description: '',
      descriptionEnglish: 'A complete DLsite synopsis.',
      tags: ['romance'],
    }));

    const ehentai = makeMockSourcer('e-hentai', 2, () => ({
      sourceName: 'e-hentai',
      confidence: 0.9,
      sourceUrl: 'https://e-hentai.org/g/12345/abcdef0123/',
      identifiers: { ehGalleryId: '12345', ehGalleryToken: 'abcdef0123' },
      titleNative: 'Sample Work',
      artists: [],
      description: '',
      tags: ['full color'],
    }));

    const mangadex = makeMockSourcer('mangadex', 5, () => ({
      sourceName: 'mangadex',
      confidence: 0.85,
      sourceUrl: 'https://mangadex.org/title/11111111-2222-3333-4444-555555555555',
      identifiers: { mangaDexId: '11111111-2222-3333-4444-555555555555' },
      titleNative: 'Sample Work',
      artists: [],
      description: '',
      descriptionEnglish: 'MangaDex release note that must be excluded.',
      tags: ['comedy'],
    }));

    master.registerSourcer(dlsite.sourcer);
    master.registerSourcer(ehentai.sourcer);
    master.registerSourcer(mangadex.sourcer);

    const result = await master.process('Sample Work', {
      enabledSources: ['e-hentai'],
    });

    assert.equal(dlsite.getCalls().length, 0);
    assert.equal(ehentai.getCalls().length, 1);
    assert.equal(mangadex.getCalls().length, 0);

    const bySource = new Map(result.sourcerResponses.map((r) => [r.sourceName, r.status]));
    assert.equal(bySource.get('dlsite'), 'skipped');
    assert.equal(bySource.get('e-hentai'), 'matched');
    assert.equal(bySource.get('mangadex'), 'skipped');
    assert.equal(result.identifiers.ehGalleryId, '12345');
    assert.equal(result.identifiers.dlsiteId, undefined);
  });

  it('merges explicit per-source URL/ID overrides into ParsedQuery and enforces MangaDex description exclusion', async () => {
    const master = new MasterClient(new TitleParser());

    const dlsite = makeMockSourcer('dlsite', 1, (q) => ({
      sourceName: 'dlsite',
      confidence: 1,
      sourceUrl: `https://www.dlsite.com/maniax/work/=/product_id/${q.workCode}.html`,
      identifiers: { dlsiteId: q.workCode },
      titleNative: 'DLsite Direct',
      titleEnglish: 'DLsite Direct',
      artists: [],
      description: '',
      tags: [],
    }));

    const nhentai = makeMockSourcer('nhentai', 4, (q) => ({
      sourceName: 'nhentai',
      confidence: 1,
      sourceUrl: `https://nhentai.net/g/${q.nhentaiId}/`,
      identifiers: { nhentaiId: q.nhentaiId },
      titleNative: 'NH Direct',
      artists: [],
      description: '',
      tags: ['sole female'],
    }));

    const mangadex = makeMockSourcer('mangadex', 5, (q) => ({
      sourceName: 'mangadex',
      confidence: 1,
      sourceUrl: `https://mangadex.org/title/${q.mangaDexId}`,
      identifiers: { mangaDexId: q.mangaDexId },
      titleNative: 'MD Direct',
      artists: [],
      description: '',
      descriptionEnglish: 'Chapter 1-5 scanlated release notes',
      tags: [],
    }));

    master.registerSourcer(dlsite.sourcer);
    master.registerSourcer(nhentai.sourcer);
    master.registerSourcer(mangadex.sourcer);

    const result = await master.process('Fallback Title', {
      enabledSources: ['dlsite', 'nhentai', 'mangadex'],
      explicitSources: {
        dlsite: 'RJ01998877',
        nhentai: 'https://nhentai.net/g/554433/',
        mangadex: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      },
      artistHint: 'TestArtist',
      circleHint: 'TestCircle',
    });

    assert.equal(dlsite.getCalls()[0]?.workCode, 'RJ01998877');
    assert.equal(nhentai.getCalls()[0]?.nhentaiId, '554433');
    assert.equal(mangadex.getCalls()[0]?.mangaDexId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    assert.equal(dlsite.getCalls()[0]?.artist, 'TestArtist');
    assert.equal(dlsite.getCalls()[0]?.circle, 'TestCircle');
    // MangaDex description MUST still be excluded even when explicitly selected
    assert.equal(result.description.english, undefined);
    assert.equal(result.description.native, '');
  });
});

describe('SelectiveRegenerator merge helpers', () => {
  it('preserves user edits in fill-missing mode while upgrading untranslated CJK descriptions and adding missing genres', () => {
    const current = {
      ...createBlankMangaDotDraft(),
      title: 'My Custom Title',
      description: '日本語のあらすじのみ\n\nSources:\n- DLsite: https://www.dlsite.com/',
      authors: 'Custom Author',
      artists: '',
      coverUrl: 'https://example.com/custom-cover.jpg',
      genres: ['Adult', 'Hentai'],
      scanlator: 'My Scan Group',
    };

    const regenerated = {
      ...createBlankMangaDotDraft(),
      title: 'Regenerated Title',
      description: 'A clean English synopsis.\n\nSources:\n- DLsite: https://www.dlsite.com/',
      authors: 'Other Author',
      artists: 'Resolved Artist',
      coverUrl: 'https://example.com/new-cover.jpg',
      genres: ['Adult', 'Doujinshi', 'Romance'],
      scanlator: 'Other Group',
      mangaupdates_id: '98765',
    };

    const res = mergeDraftWithRegenerated(current, regenerated, 'fill-missing');
    assert.equal(res.draft.title, 'My Custom Title');
    assert.equal(res.draft.authors, 'Custom Author');
    assert.equal(res.draft.coverUrl, 'https://example.com/custom-cover.jpg');
    assert.equal(res.draft.scanlator, 'My Scan Group');
    // Filled missing / upgraded fields:
    assert.equal(res.draft.artists, 'Resolved Artist');
    assert.equal(res.draft.mangaupdates_id, '98765');
    assert.match(res.draft.description, /clean English synopsis/);
    assert.deepEqual(res.draft.genres, ['Adult', 'Hentai', 'Doujinshi', 'Romance']);
    assert.ok(res.updatedFields.includes('description'));
    assert.ok(res.updatedFields.includes('artists'));
    assert.ok(res.updatedFields.includes('genres'));
  });

  it('replaces metadata fields in overwrite mode while keeping existing cover if regenerated cover is blank', () => {
    const current = {
      ...createBlankMangaDotDraft(),
      title: 'Old Title',
      authors: 'Old Author',
      coverUrl: 'https://example.com/existing.jpg',
      scanlator: 'Existing Group',
    };
    const regenerated = {
      ...createBlankMangaDotDraft(),
      title: 'Fresh Title',
      authors: 'Fresh Author',
      coverUrl: '',
      scanlator: '',
    };

    const res = mergeDraftWithRegenerated(current, regenerated, 'overwrite');
    assert.equal(res.draft.title, 'Fresh Title');
    assert.equal(res.draft.authors, 'Fresh Author');
    assert.equal(res.draft.coverUrl, 'https://example.com/existing.jpg');
    assert.equal(res.draft.scanlator, 'Existing Group');
  });

  it('deduplicates segments, attaches to unsourced placeholder chapters, and appends new chapters without clobbering edits', () => {
    const existing: PipelineChapterDraft[] = [
      {
        id: 'ch-1',
        chapterNumber: '1',
        volume: '',
        title: 'My Edited Ch 1',
        language: 'en',
        scanlationGroup: 'User Scanlator',
        segments: [
          {
            id: 'seg-existing',
            sourceType: 'nhentai',
            sourceId: '100001',
            sourceUrl: 'https://nhentai.net/g/100001/',
            title: 'Ch 1',
            probeStatus: 'ready',
          },
        ],
      },
      {
        id: 'ch-2',
        chapterNumber: '2',
        volume: '',
        title: 'Placeholder Ch 2',
        language: 'en',
        scanlationGroup: '',
        segments: [],
      },
    ];

    const discovered: PipelineChapterDraft[] = [
      // Duplicate of ch-1 segment — must be skipped
      {
        id: 'disc-dup',
        chapterNumber: '1',
        volume: '',
        title: 'Dup Ch 1',
        language: 'en',
        scanlationGroup: 'Other Group',
        segments: [
          {
            id: 'seg-dup',
            sourceType: 'nhentai',
            sourceId: '100001',
            sourceUrl: 'https://nhentai.net/g/100001/',
            title: 'Ch 1',
            probeStatus: 'ready',
          },
        ],
      },
      // Matches unsourced ch-2 — must attach segment & fill blank scanlator, preserving title
      {
        id: 'disc-2',
        chapterNumber: '2',
        volume: '',
        title: 'Discovered Ch 2',
        language: 'en',
        scanlationGroup: 'Auto Group',
        scanlatorSource: 'title-bracket',
        segments: [
          {
            id: 'seg-2',
            sourceType: 'nhentai',
            sourceId: '100002',
            sourceUrl: 'https://nhentai.net/g/100002/',
            title: 'Ch 2',
            probeStatus: 'ready',
          },
        ],
      },
      // Brand new ch-3 — must be appended
      {
        id: 'disc-3',
        chapterNumber: '3',
        volume: '',
        title: 'Ch. 3',
        language: 'en',
        scanlationGroup: 'Auto Group',
        segments: [
          {
            id: 'seg-3',
            sourceType: 'e-hentai',
            sourceId: '9999/0123456789',
            sourceUrl: 'https://e-hentai.org/g/9999/0123456789/',
            title: 'Ch 3',
            probeStatus: 'ready',
          },
        ],
      },
    ];

    const merged = mergeDiscoveredChapters(existing, discovered);
    assert.equal(merged.skippedDuplicates, 1);
    assert.equal(merged.attachedCount, 1);
    assert.equal(merged.addedCount, 1);
    assert.equal(merged.chapters.length, 3);

    // Ch 1 untouched
    assert.equal(merged.chapters[0].title, 'My Edited Ch 1');
    assert.equal(merged.chapters[0].scanlationGroup, 'User Scanlator');

    // Ch 2 attached segment, preserved title, filled blank scanlator
    assert.equal(merged.chapters[1].title, 'Placeholder Ch 2');
    assert.equal(merged.chapters[1].scanlationGroup, 'Auto Group');
    assert.equal(merged.chapters[1].segments.length, 1);
    assert.equal(merged.chapters[1].segments[0].sourceId, '100002');

    // Ch 3 appended
    assert.equal(merged.chapters[2].chapterNumber, '3');
    assert.equal(merged.chapters[2].segments[0].sourceType, 'e-hentai');

    // Merge a Japanese version of Ch 1 and a compilation 00 — must keep chapterNumber '1' for JA and '00' with title COMPLETE EDITION
    const multiLangMerge = mergeDiscoveredChapters(merged.chapters, [
      {
        id: 'disc-ch1-ja',
        chapterNumber: '1',
        volume: '',
        title: 'Ch. 1',
        language: 'ja',
        scanlationGroup: '',
        segments: [
          {
            id: 'seg-1-ja',
            sourceType: 'e-hentai',
            sourceId: '8888/abcdef0123',
            sourceUrl: 'https://e-hentai.org/g/8888/abcdef0123/',
            title: 'Ch 1 Raw',
            probeStatus: 'ready',
          },
        ],
      },
      {
        id: 'disc-comp-00',
        chapterNumber: '00',
        volume: '',
        title: 'COMPLETE EDITION',
        language: 'en',
        scanlationGroup: 'User Scanlator',
        segments: [
          {
            id: 'seg-comp-00',
            sourceType: 'nhentai',
            sourceId: '100099',
            sourceUrl: 'https://nhentai.net/g/100099/',
            title: 'Complete Edition',
            probeStatus: 'ready',
          },
        ],
      },
    ]);
    const ch1Rows = multiLangMerge.chapters.filter((c) => c.chapterNumber === '1');
    assert.equal(ch1Rows.length, 2);
    assert.deepEqual(
      ch1Rows.map((c) => c.language).sort(),
      ['en', 'ja']
    );
    const compRow = multiLangMerge.chapters.find((c) => c.chapterNumber === '00');
    assert.ok(compRow);
    assert.equal(compRow.title, 'COMPLETE EDITION');
  });
});

describe('ChapterAutoFinder', () => {
  it('probes direct acquirable URLs, preserves multi-language versions under the same chapter number, numbers compilations 00 COMPLETE EDITION, and blocks untrusted URLs', async () => {
    const probedUrls: string[] = [];
    const fakeAcquisition = {
      async probeUrl(url: string) {
        probedUrls.push(url);
        if (url.includes('555111')) {
          return {
            ok: true,
            input: url,
            sourceType: 'nhentai' as const,
            sourceId: '555111',
            sourceUrl: 'https://nhentai.net/g/555111/',
            title: '[Circle] Cool Story Ch. 1 [English] [CoolTL]',
            rawTitle: '[Circle] Cool Story Ch. 1 [English] [CoolTL]',
            pageCount: 28,
            language: 'en',
            inferredScanlator: 'CoolTL',
            scanlatorSource: 'title-bracket' as const,
          };
        }
        throw new Error('Unexpected probe URL');
      },
    } as unknown as AcquisitionEngine;

    const fakeNh = {
      async searchMatchingGalleries() {
        return [
          {
            id: '555111',
            url: 'https://nhentai.net/g/555111/',
            title: '[Circle] Cool Story Ch. 1 [English] [CoolTL]',
            language: 'English',
            pageCount: 28,
            score: 0.95,
          },
          {
            id: '555222',
            url: 'https://nhentai.net/g/555222/',
            title: '[Circle] Cool Story Ch. 2 [English] [CoolTL]',
            language: 'English',
            pageCount: 32,
            score: 0.92,
          },
          {
            id: '555999',
            url: 'https://nhentai.net/g/555999/',
            title: '[Circle] Cool Story (Complete Edition) [English] [CoolTL]',
            language: 'English',
            pageCount: 90,
            score: 0.9,
          },
        ];
      },
    };

    const fakeEh = {
      async searchMatchingGalleries() {
        return [
          // Chapter 2 in Japanese — preserved alongside English Chapter 2 under the same chapter number '2'
          {
            gid: '777888',
            token: 'abcdef0123',
            sourceId: '777888/abcdef0123',
            url: 'https://e-hentai.org/g/777888/abcdef0123/',
            title: '[Circle] Cool Story 第2話',
            score: 0.85,
          },
        ];
      },
    };

    const finder = new ChapterAutoFinder(fakeAcquisition, fakeNh, fakeEh);
    const meta: CanonicalMetadata = {
      identifiers: {},
      title: { display: 'Cool Story', native: 'Cool Story' },
      creators: { artists: ['ArtistA'], circle: 'Circle' },
      description: { native: '' },
      releaseDate: null,
      ageRating: 'R18',
      coverUrl: null,
      taxonomies: {
        parodies: [],
        tags: [],
        namespacedTags: { male: [], female: [], mixed: [], other: [] },
        nativeTags: [],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [],
      sourcerResponses: [],
      parseContext: { rawInput: 'Cool Story', cleanTitle: 'Cool Story', flags: [] },
      status: 'matched',
      errors: [],
    };

    const found = await finder.findChapters({
      queryTitle: 'Cool Story',
      metadata: meta,
      enabledSources: ['nhentai', 'e-hentai'],
      extraChapterUrls: [
        'https://nhentai.net/g/555111/',
        'http://127.0.0.1/evil-ssrf',
      ],
    });

    assert.equal(found.chapters.length, 4);
    // Compilation 00 sorted first with title COMPLETE EDITION
    assert.equal(found.chapters[0].chapterNumber, '00');
    assert.equal(found.chapters[0].title, 'COMPLETE EDITION');
    assert.equal(found.chapters[0].segments[0].sourceId, '555999');

    // Chapter 1 (EN)
    assert.equal(found.chapters[1].chapterNumber, '1');
    assert.equal(found.chapters[1].language, 'en');
    assert.equal(found.chapters[1].segments[0].sourceId, '555111');
    assert.equal(found.chapters[1].scanlationGroup, 'CoolTL');

    // Chapter 2 (EN and JA both listed under chapterNumber '2')
    assert.equal(found.chapters[2].chapterNumber, '2');
    assert.equal(found.chapters[2].language, 'en');
    assert.equal(found.chapters[2].segments[0].sourceId, '555222');

    assert.equal(found.chapters[3].chapterNumber, '2');
    assert.equal(found.chapters[3].language, 'ja');
    assert.equal(found.chapters[3].segments[0].sourceId, '777888/abcdef0123');

    // Verify SSRF / disallowed URL was completely blocked from probing
    assert.deepEqual(probedUrls, ['https://nhentai.net/g/555111/']);
  });
});
