import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MasterClient } from '../core/MasterClient.ts';
import type { ISourcerModule, ParsedQuery, SourcerResult } from '../core/types.ts';
import { TitleParser } from '../modules/parsers/TitleParser.ts';
import { AcquisitionEngine } from '../modules/pipeline/AcquisitionEngine.ts';
import { buildCbzArchive } from '../modules/pipeline/ChapterStitcher.ts';

class DynamicStubSourcer implements ISourcerModule {
  public readonly name: string;
  public readonly priority: number;
  private readonly handler: (query: ParsedQuery, callIndex: number) => SourcerResult | null;
  private readonly canHandleFn?: (query: ParsedQuery) => boolean;
  public calls: ParsedQuery[] = [];

  constructor(
    name: string,
    priority: number,
    handler: (query: ParsedQuery, callIndex: number) => SourcerResult | null,
    canHandleFn?: (query: ParsedQuery) => boolean
  ) {
    this.name = name;
    this.priority = priority;
    this.handler = handler;
    this.canHandleFn = canHandleFn;
  }

  public canHandle(query: ParsedQuery): boolean {
    return this.canHandleFn ? this.canHandleFn(query) : true;
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    const idx = this.calls.length;
    this.calls.push(query);
    return this.handler(query, idx);
  }
}

describe('Phase 5: MasterClient two-pass anchor validation & field policy synthesis', () => {
  it('rejects fuzzy wrong-work matches in Pass 1 and excludes their tags/identifiers from synthesis', async () => {
    const master = new MasterClient(new TitleParser());

    master.registerSourcer(
      new DynamicStubSourcer('dlsite', 1, () => ({
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ555001.html',
        identifiers: { dlsiteId: 'RJ555001' },
        titleNative: '夏休みの秘密',
        titleEnglish: 'Summer Vacation Secret',
        artists: ['Minamoto'],
        description: 'Official DLsite story summary.',
        descriptionEnglish: 'Official DLsite story summary.',
        ageRating: 'R18',
        tags: ['sole female'],
        confidence: 1.0,
      }))
    );

    master.registerSourcer(
      new DynamicStubSourcer('nhentai', 4, () => ({
        sourceName: 'nhentai',
        sourceUrl: 'https://nhentai.net/g/999888/',
        identifiers: { nhentaiId: '999888' },
        titleNative: '全く別の物語',
        titleEnglish: 'Completely Unrelated Anthology',
        artists: ['DifferentAuthor'],
        description: '',
        ageRating: 'R18',
        tags: ['guro', 'wrong-tag'],
        confidence: 0.68,
      }))
    );

    const metadata = await master.process('[Minamoto] Summer Vacation Secret [RJ555001]');
    const nhRecord = metadata.sourcerResponses.find((r) => r.sourceName === 'nhentai');
    assert.ok(nhRecord);
    assert.equal(nhRecord.status, 'rejected');
    assert.ok(nhRecord.rejectionReason && nhRecord.rejectionReason.length > 0);
    assert.equal(metadata.identifiers.nhentaiId, undefined);
    assert.equal(metadata.taxonomies.tags.includes('wrong-tag'), false);
    assert.equal(metadata.identifiers.dlsiteId, 'RJ555001');
  });

  it('allows a Pass-1 rejected sourcer to re-compete and recover in Pass 2 once the anchor reveals a Japanese title and RJ code', async () => {
    const master = new MasterClient(new TitleParser());

    // DLsite returns a wrong fuzzy match in Pass 1 (different RJ code) when queried with English title only,
    // then resolves the right product in Pass 2 once E-Hentai anchor reveals RJ987654 + native Japanese title.
    const dlsiteStub = new DynamicStubSourcer('dlsite', 1, (query) => {
      if (query.workCode === 'RJ987654') {
        return {
          sourceName: 'dlsite',
          sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ987654.html',
          identifiers: { dlsiteId: 'RJ987654' },
          titleNative: '夏の秘密',
          artists: ['Hana'],
          description: 'DLsite公式あらすじです。',
          descriptionEnglish: 'Official DLsite synopsis.',
          ageRating: 'R18',
          tags: ['romance'],
          confidence: 1.0,
        };
      }
      // Wrong fuzzy work in Pass 1 (conflicting work code RJ111111)
      return {
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ111111.html',
        identifiers: { dlsiteId: 'RJ111111' },
        titleNative: '全く関係ない作品',
        artists: ['SomeoneElse'],
        description: 'Wrong description.',
        ageRating: 'R18',
        tags: ['wrong-dlsite-tag'],
        confidence: 0.72,
      };
    });

    const ehStub = new DynamicStubSourcer('e-hentai', 2, () => ({
      sourceName: 'e-hentai',
      sourceUrl: 'https://e-hentai.org/g/2223334/abcdef1234/',
      identifiers: {
        ehGalleryId: '2223334',
        ehGalleryToken: 'abcdef1234',
        dlsiteId: 'RJ987654',
      },
      titleNative: '[Hana] 夏の秘密 [RJ987654]',
      titleEnglish: '[Hana] Summer Secret [English]',
      artists: ['Hana'],
      description: '',
      ageRating: 'R18',
      tags: ['sole female'],
      namespacedTags: { male: [], female: ['sole female'], mixed: [], other: [] },
      confidence: 0.95,
    }));

    master.registerSourcer(dlsiteStub);
    master.registerSourcer(ehStub);

    const metadata = await master.process('https://e-hentai.org/g/2223334/abcdef1234/');

    // DLsite was queried twice: rejected in Pass 1, then recovered in Pass 2 via anchor's RJ987654 + JP title
    assert.equal(dlsiteStub.calls.length, 2);
    assert.equal(dlsiteStub.calls[1].workCode, 'RJ987654');

    const dlRecord = metadata.sourcerResponses.find((r) => r.sourceName === 'dlsite');
    assert.ok(dlRecord);
    assert.equal(dlRecord.status, 'matched');
    assert.equal(dlRecord.recoveredInPass2, true);
    assert.equal(dlRecord.rejectionReason, undefined);
    assert.equal(metadata.identifiers.dlsiteId, 'RJ987654');
    assert.equal(metadata.description.english, 'Official DLsite synopsis.');
    assert.equal(metadata.taxonomies.tags.includes('wrong-dlsite-tag'), false);
  });

  it('never falsely rejects explicitly targeted multi-source URLs/IDs and surfaces field conflicts', async () => {
    const master = new MasterClient(new TitleParser());

    master.registerSourcer(
      new DynamicStubSourcer('dlsite', 1, () => ({
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ333444.html',
        identifiers: { dlsiteId: 'RJ333444' },
        titleNative: 'テスト作品',
        artists: ['Alpha'],
        description: '',
        ageRating: 'R18',
        tags: ['romance'],
        confidence: 1.0,
      }))
    );

    master.registerSourcer(
      new DynamicStubSourcer('mangadex', 5, () => ({
        sourceName: 'mangadex',
        sourceUrl: 'https://mangadex.org/title/11111111-2222-3333-4444-555555555555',
        identifiers: { mangaDexId: '11111111-2222-3333-4444-555555555555' },
        titleNative: 'テスト作品',
        titleEnglish: 'Test Work',
        artists: ['Alpha'],
        description: 'MangaDex release note that must be excluded',
        ageRating: 'All Ages',
        tags: ['comedy'],
        confidence: 0.9,
      }))
    );

    const metadata = await master.process('Test Work', {
      explicitSources: {
        dlsite: 'RJ333444',
        mangadex: '11111111-2222-3333-4444-555555555555',
      },
    });

    assert.equal(metadata.identifiers.dlsiteId, 'RJ333444');
    assert.equal(metadata.identifiers.mangaDexId, '11111111-2222-3333-4444-555555555555');
    // MangaDex description strictly excluded
    assert.equal(metadata.description.native, '');
    assert.equal(metadata.description.english, undefined);
    // R18 vs All Ages conflict surfaced for review
    assert.ok(metadata.conflicts && metadata.conflicts.length > 0);
    assert.equal(metadata.conflicts[0].field, 'ageRating');
  });
});

describe('Phase 4d: AcquisitionEngine three-tier inspectSplitCandidates', () => {
  it('proposes Tier-2 compiler page-count offsets for flat galleries and falls back to Tier-3 manual split', async () => {
    const engine = new AcquisitionEngine();
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    // Build a flat 60-page local CBZ (no chapter subfolders, just 001.jpg..060.jpg)
    const flatPages = Array.from({ length: 60 }, (_, idx) => ({
      filename: `${String(idx + 1).padStart(3, '0')}.jpg`,
      bytes: fakeJpg,
      mimeType: 'image/jpeg',
    }));
    const flatCbz = buildCbzArchive(flatPages);
    const staged = await engine.stageLocalCbz('FlatCompilation.cbz', flatCbz);

    // Tier 2: compiler-offsets from sibling chapters (Ch. 1 = 32p, Ch. 2 = 28p)
    const tier2 = await engine.inspectSplitCandidates({
      cbzToken: staged.cbzToken,
      seriesChapterPageCounts: [
        { chapterNumber: '1', title: 'Chapter 1', pageCount: 32 },
        { chapterNumber: '2', title: 'Chapter 2', pageCount: 28 },
      ],
    });

    assert.equal(tier2.method, 'compiler-offsets');
    assert.equal(tier2.totalPages, 60);
    assert.equal(tier2.proposals.length, 2);
    assert.deepEqual(
      tier2.proposals.map((p) => [p.chapterNumber, p.startPage, p.endPage]),
      [
        ['1', 1, 32],
        ['2', 33, 60],
      ]
    );

    // Tier 3: no folders and no known chapter page counts -> manual fallback
    const tier3 = await engine.inspectSplitCandidates({
      cbzToken: staged.cbzToken,
      seriesChapterPageCounts: [],
    });

    assert.equal(tier3.method, 'manual');
    assert.equal(tier3.totalPages, 60);
    assert.equal(tier3.proposals.length, 2);
    assert.equal(tier3.proposals[0].startPage, 1);
    assert.equal(tier3.proposals[tier3.proposals.length - 1].endPage, 60);

    // Verify pageRange slicing works on local-cbz acquisition
    const sliced = await engine.acquireSegmentPages({
      id: 'seg-slice',
      sourceType: 'local-cbz',
      sourceId: staged.cbzToken,
      cbzToken: staged.cbzToken,
      title: 'FlatCompilation.cbz',
      probeStatus: 'ready',
      pageRange: { startPage: 33, endPage: 60 },
    });
    assert.equal(sliced.length, 28);
  });
});
