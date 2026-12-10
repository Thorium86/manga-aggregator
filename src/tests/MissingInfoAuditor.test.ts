import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
} from '../core/types.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';
import {
  auditCatalogEntryMissingInfo,
  auditChapterMissingFields,
  auditSeriesMissingInfo,
  auditWorkbenchMissingInfo,
  extractDescriptionSummary,
} from '../modules/pipeline/MissingInfoAuditor.ts';
import { createBlankMangaDotDraft } from '../modules/publishers/MangaDotTagMapper.ts';

function makeEntry(overrides: Partial<ArtistCatalogEntry> = {}): ArtistCatalogEntry {
  return {
    id: 'entry-1',
    coreTitleKey: 'sample work',
    displayTitle: 'Sample Work',
    coverUrl: 'https://img.dlsite.jp/sample.jpg',
    releaseDate: '2025-01-15',
    sources: ['dlsite', 'nhentai'],
    languages: ['English'],
    identifiers: { dlsiteId: 'RJ123456', nhentaiId: '500123' },
    creators: { artists: ['Minamoto'], circle: 'Hatake no Oniku' },
    previewTags: ['schoolgirl', 'romance'],
    previewNamespacedTags: { male: [], female: ['schoolgirl'], mixed: [], other: [] },
    editions: [],
    resolveInput: 'RJ123456',
    ...overrides,
  };
}

function makeChapter(overrides: Partial<PipelineChapterDraft> = {}): PipelineChapterDraft {
  return {
    id: 'ch-1',
    chapterNumber: '1',
    volume: '',
    title: 'Chapter 1',
    language: 'en',
    scanlationGroup: 'Kitsune Scans',
    segments: [
      {
        id: 'seg-1',
        sourceType: 'nhentai',
        sourceId: '500123',
        sourceUrl: 'https://nhentai.net/g/500123/',
        title: 'Sample Work',
        probeStatus: 'ready',
      },
    ],
    ...overrides,
  };
}

describe('MissingInfoAuditor', () => {
  it('extracts narrative summary while stripping Mihon table footer', () => {
    assert.equal(
      extractDescriptionSummary('Full English synopsis here.\n\n---\n\n| Key | Value |\n| --- | --- |'),
      'Full English synopsis here.'
    );
    assert.equal(extractDescriptionSummary('---\n\n| Key | Value |'), '');
    assert.equal(extractDescriptionSummary('Source: DLsite (RJ123456)'), '');
    assert.equal(extractDescriptionSummary('   '), '');
  });

  it('reports zero missing items for a complete catalog entry with DLsite source and inferred scanlator', () => {
    const report = auditCatalogEntryMissingInfo(makeEntry(), [makeChapter()]);
    assert.equal(report.hasMissing, false);
    assert.equal(report.count, 0);
  });

  it('flags missing scanlator, description, source, cover, creators, and tags while ignoring release date', () => {
    const sparseEntry = makeEntry({
      coverUrl: null,
      releaseDate: null,
      sources: ['nhentai'], // No DLsite or MangaUpdates => missing description source
      creators: { artists: [] },
      previewTags: [],
    });
    const sparseChapter = makeChapter({
      scanlationGroup: '',
      segments: [],
    });

    const report = auditCatalogEntryMissingInfo(sparseEntry, [sparseChapter]);
    assert.equal(report.hasMissing, true);
    const kinds = new Set(report.items.map((i) => i.kind));
    assert.ok(kinds.has('source'));
    assert.ok(kinds.has('scanlator'));
    assert.ok(kinds.has('description'));
    assert.ok(kinds.has('cover'));
    assert.ok(kinds.has('creators'));
    assert.ok(kinds.has('tags'));
    assert.equal(report.items.length, 6);

    // Complete entry without releaseDate should have zero missing items
    const undatedComplete = auditCatalogEntryMissingInfo(
      makeEntry({ releaseDate: null }),
      [makeChapter()]
    );
    assert.equal(undatedComplete.hasMissing, false);
  });

  it('does not flag missing scanlator for Japanese raw chapters, and flags hydrated entries with empty English description', () => {
    const rawChapter = makeChapter({ language: 'ja', scanlationGroup: '' });
    const hydratedNoDesc: CanonicalMetadata = {
      identifiers: { dlsiteId: 'RJ123456' },
      title: { display: 'Sample Work', native: 'サンプル' },
      creators: { artists: ['Minamoto'] },
      description: { native: '', english: '' },
      releaseDate: '2025-01-15',
      ageRating: 'R18',
      coverUrl: 'https://img.dlsite.jp/sample.jpg',
      taxonomies: {
        parodies: [],
        tags: ['schoolgirl'],
        namespacedTags: { male: [], female: ['schoolgirl'], mixed: [], other: [] },
        nativeTags: [],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [],
      sourcerResponses: [],
      parseContext: { rawInput: 'RJ123456', cleanTitle: 'Sample Work', flags: [] },
      status: 'matched',
      errors: [],
    };

    const report = auditCatalogEntryMissingInfo(makeEntry(), [rawChapter], hydratedNoDesc);
    assert.equal(report.byKind.scanlator, undefined);
    assert.ok(report.byKind.description, 'Hydrated entry with blank description should be flagged');
  });

  it('aggregates missing chapter scanlators and sources across a multi-chapter series', () => {
    const entry1 = makeEntry({ id: 'e1' });
    const entry2 = makeEntry({ id: 'e2' });
    const series: ArtistSeriesGroup = {
      id: 'series-1',
      baseTitle: 'Sample Series',
      coverUrl: 'https://img.dlsite.jp/sample.jpg',
      releaseDate: '2025-01-01',
      latestReleaseDate: '2025-02-01',
      sources: ['nhentai'],
      languages: ['English'],
      creators: { artists: ['Minamoto'] },
      mergedTags: ['romance'],
      mergedNamespacedTags: { male: [], female: [], mixed: [], other: [] },
      chapters: [
        {
          entryId: 'e1',
          chapterKind: 'main',
          chapterNumber: 1,
          chapterLabel: 'Ch 1',
          sortOrder: 1,
          isPrimary: true,
          entry: entry1,
        },
        {
          entryId: 'e2',
          chapterKind: 'main',
          chapterNumber: 2,
          chapterLabel: 'Ch 2',
          sortOrder: 2,
          isPrimary: false,
          entry: entry2,
        },
      ],
      primaryChapterId: 'e1',
      isMultiChapter: true,
      isManualGroup: false,
    };

    const chapters = [
      makeChapter({ id: 'c1', scanlationGroup: 'GroupA' }),
      makeChapter({ id: 'c2', scanlationGroup: '', segments: [] }),
    ];

    const report = auditSeriesMissingInfo(series, chapters, {});
    assert.equal(report.hasMissing, true);
    assert.match(report.byKind.source?.detail || '', /1\/2 chapters missing gallery source/);
    assert.match(report.byKind.scanlator?.detail || '', /1\/2 chapters missing scanlator/);
    assert.ok(report.byKind.description);
  });

  it('audits live workbench drafts and individual chapters for missing info and untranslated Japanese', () => {
    const draft = {
      ...createBlankMangaDotDraft(),
      title: 'Test Title',
      coverUrl: 'https://img.dlsite.jp/c.jpg',
      description: '日本語の説明文です。\n\n---\n\n| Key | Value |',
      authors: '',
      artists: '',
      genres: ['Adult'],
    };

    const ch = makeChapter({ scanlationGroup: '', chapterNumber: '' });
    assert.deepEqual(
      auditChapterMissingFields(ch).map((i) => i.kind),
      ['title', 'scanlator']
    );

    const report = auditWorkbenchMissingInfo({
      targetMode: 'create-new',
      existingMangaId: '',
      draft,
      chapters: [ch],
      hasLocalCover: false,
      coverFailed: false,
    });
    assert.equal(report.hasMissing, true);
    assert.equal(report.byKind.description?.label, 'Description (JP)');
    assert.ok(report.byKind.creators);
    assert.ok(report.byKind.scanlator);
  });
});
