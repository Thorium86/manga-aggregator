import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistCatalogEntry, CanonicalMetadata } from '../core/types';
import {
  buildSeriesCanonicalMetadata,
  groupEntriesIntoSeries,
  parseChapterDescriptor,
} from '../modules/aggregators/ChapterResolver';

function makeEntry(overrides: Partial<ArtistCatalogEntry> & { id: string; displayTitle: string }): ArtistCatalogEntry {
  return {
    id: overrides.id,
    coreTitleKey: overrides.coreTitleKey ?? `core:${overrides.id}`,
    displayTitle: overrides.displayTitle,
    nativeTitle: overrides.nativeTitle,
    englishTitle: overrides.englishTitle,
    coverUrl: overrides.coverUrl ?? null,
    releaseDate: overrides.releaseDate ?? null,
    sources: overrides.sources ?? ['dlsite'],
    languages: overrides.languages ?? ['Japanese'],
    identifiers: overrides.identifiers ?? { dlsiteId: overrides.id },
    creators: overrides.creators ?? { artists: ['Minamoto'] },
    category: overrides.category,
    pageCount: overrides.pageCount,
    previewTags: overrides.previewTags ?? ['Adult', 'Hentai', 'Doujinshi'],
    previewNamespacedTags: overrides.previewNamespacedTags ?? {
      male: [],
      female: [],
      mixed: [],
      other: [],
    },
    editions: overrides.editions ?? [
      {
        source: 'dlsite',
        sourceId: overrides.id,
        title: overrides.displayTitle,
        url: `https://www.dlsite.com/books/work/=/product_id/${overrides.id}.html`,
        coverUrl: overrides.coverUrl ?? undefined,
        language: 'Japanese',
        authors: ['Minamoto'],
        tags: [],
        identifiers: { dlsiteId: overrides.id },
      },
    ],
    resolveInput: overrides.resolveInput ?? overrides.id,
  };
}

describe('ChapterResolver — parseChapterDescriptor', () => {
  it('parses trailing numbers, decimals, full-width digits, and circled numerals', () => {
    const bare = parseChapterDescriptor('Night Shift 2');
    assert.equal(bare.baseTitle, 'Night Shift');
    assert.equal(bare.chapterNumber, 2);
    assert.equal(bare.chapterLabel, 'Ch. 2');
    assert.equal(bare.hasExplicitMarker, true);

    const decimal = parseChapterDescriptor('Night Shift 2.5');
    assert.equal(decimal.baseTitle, 'Night Shift');
    assert.equal(decimal.chapterNumber, 2.5);
    assert.equal(decimal.chapterLabel, 'Ch. 2.5');

    const fullWidth = parseChapterDescriptor('秘密の放課後２');
    assert.equal(fullWidth.baseTitle, '秘密の放課後');
    assert.equal(fullWidth.chapterNumber, 2);
    assert.equal(fullWidth.hasExplicitMarker, true);

    const circled = parseChapterDescriptor('人妻の誘惑③');
    assert.equal(circled.baseTitle, '人妻の誘惑');
    assert.equal(circled.chapterNumber, 3);
    assert.equal(circled.chapterLabel, 'Ch. 3');
  });

  it('parses explicit Vol / Ch / Part / # / 第N話 / N巻 tokens', () => {
    const vol = parseChapterDescriptor('コミックアンリアル Vol.88');
    assert.equal(vol.baseTitle, 'コミックアンリアル');
    assert.equal(vol.chapterNumber, 88);
    assert.equal(vol.chapterLabel, 'Ch. 88');

    const ch = parseChapterDescriptor('Midnight Club Ch. 4');
    assert.equal(ch.baseTitle, 'Midnight Club');
    assert.equal(ch.chapterNumber, 4);

    const jp = parseChapterDescriptor('異世界の夜 第3話');
    assert.equal(jp.baseTitle, '異世界の夜');
    assert.equal(jp.chapterNumber, 3);

    const hash = parseChapterDescriptor('Office Secret #5');
    assert.equal(hash.baseTitle, 'Office Secret');
    assert.equal(hash.chapterNumber, 5);
  });

  it('parses Roman numerals and Japanese part markers', () => {
    const roman = parseChapterDescriptor('Crimson Tale IV');
    assert.equal(roman.baseTitle, 'Crimson Tale');
    assert.equal(roman.chapterNumber, 4);
    assert.equal(roman.chapterLabel, 'Ch. 4');

    const zenpen = parseChapterDescriptor('秘密の旅行 前編');
    assert.equal(zenpen.baseTitle, '秘密の旅行');
    assert.equal(zenpen.chapterNumber, 1);
    assert.equal(zenpen.chapterLabel, 'Ch. 1 (前編)');

    const kouhen = parseChapterDescriptor('秘密の旅行 後編');
    assert.equal(kouhen.baseTitle, '秘密の旅行');
    assert.equal(kouhen.chapterLabel, 'Ch. 3 (後編)');

    const kanketsu = parseChapterDescriptor('秘密の旅行 完結編');
    assert.equal(kanketsu.baseTitle, '秘密の旅行');
    assert.equal(kanketsu.chapterKind, 'epilogue');
  });

  it('parses Prologue, Epilogue, After Story, Extra, and Omake suffixes', () => {
    const ep = parseChapterDescriptor('妻に黙って即売会に行くんじゃなかった エピローグ');
    assert.equal(ep.baseTitle, '妻に黙って即売会に行くんじゃなかった');
    assert.equal(ep.chapterKind, 'epilogue');
    assert.equal(ep.chapterLabel, 'Epilogue');
    assert.equal(ep.hasExplicitMarker, true);

    const pro = parseChapterDescriptor('Summer Retreat Prologue');
    assert.equal(pro.baseTitle, 'Summer Retreat');
    assert.equal(pro.chapterKind, 'prologue');
    assert.equal(pro.sortOrder, 0);

    const extra = parseChapterDescriptor('Summer Retreat 番外編');
    assert.equal(extra.baseTitle, 'Summer Retreat');
    assert.equal(extra.chapterKind, 'extra');

    const omake = parseChapterDescriptor('Summer Retreat おまけ');
    assert.equal(omake.baseTitle, 'Summer Retreat');
    assert.equal(omake.chapterKind, 'omake');
  });

  it('protects calendar years and very short base titles from false splitting', () => {
    const yearTitle = parseChapterDescriptor('HOT LIMIT 2020');
    assert.equal(yearTitle.hasExplicitMarker, false);
    assert.equal(yearTitle.baseTitle, 'HOT LIMIT 2020');

    const shortBase = parseChapterDescriptor('A 2');
    assert.equal(shortBase.hasExplicitMarker, false);
    assert.equal(shortBase.baseTitle, 'A 2');
  });

  it('classifies compilations, omnibuses, and multi-chapter ranges as Ch. 00 — COMPLETE EDITION', () => {
    const completeEn = parseChapterDescriptor('Night Shift (Complete Edition)');
    assert.equal(completeEn.baseTitle, 'Night Shift');
    assert.equal(completeEn.chapterKind, 'compilation');
    assert.equal(completeEn.chapterNumber, 0);
    assert.equal(completeEn.chapterNumberText, '00');
    assert.equal(completeEn.chapterTitle, 'COMPLETE EDITION');
    assert.equal(completeEn.chapterLabel, 'Ch. 00 — COMPLETE EDITION');
    assert.equal(completeEn.hasExplicitMarker, true);

    const soushuuhen = parseChapterDescriptor('妻に黙って即売会に行くんじゃなかった 総集編');
    assert.equal(soushuuhen.baseTitle, '妻に黙って即売会に行くんじゃなかった');
    assert.equal(soushuuhen.chapterKind, 'compilation');
    assert.equal(soushuuhen.chapterNumberText, '00');
    assert.equal(soushuuhen.chapterTitle, 'COMPLETE EDITION');

    const kanzenbanBracket = parseChapterDescriptor('[みな本] 秘密の放課後 [完全版]');
    assert.equal(kanzenbanBracket.baseTitle, '秘密の放課後');
    assert.equal(kanzenbanBracket.chapterKind, 'compilation');
    assert.equal(kanzenbanBracket.chapterNumberText, '00');
    assert.equal(kanzenbanBracket.chapterTitle, 'COMPLETE EDITION');

    const rangeCh = parseChapterDescriptor('Midnight Club Ch. 1-3');
    assert.equal(rangeCh.baseTitle, 'Midnight Club');
    assert.equal(rangeCh.chapterKind, 'compilation');
    assert.equal(rangeCh.rangeStart, 1);
    assert.equal(rangeCh.rangeEnd, 3);
    assert.equal(rangeCh.bundleKind, 'partial-range');
    assert.equal(rangeCh.ch00Eligible, false);

    const ongoingRange = parseChapterDescriptor('Midnight Club Ch. 1-3 [Ongoing]');
    assert.equal(ongoingRange.baseTitle, 'Midnight Club');
    assert.equal(ongoingRange.ongoing, true);
    assert.equal(ongoingRange.bundleKind, 'ongoing-range');
    assert.equal(ongoingRange.ch00Eligible, false);
  });
});

describe('ChapterResolver — groupEntriesIntoSeries', () => {
  it('combines individual numbered chapters and a compilation (00 COMPLETE EDITION) into one unified series', () => {
    const ch1 = makeEntry({
      id: 'CH-1',
      displayTitle: 'Night Shift 1',
      nativeTitle: 'ナイトシフト 1',
      englishTitle: 'Night Shift 1',
      coverUrl: 'https://img.dlsite.jp/ns-ch1.jpg',
      releaseDate: '2025-01-01',
      languages: ['Japanese', 'English'],
    });
    const ch2 = makeEntry({
      id: 'CH-2',
      displayTitle: 'Night Shift 2',
      nativeTitle: 'ナイトシフト 2',
      englishTitle: 'Night Shift 2',
      coverUrl: 'https://img.dlsite.jp/ns-ch2.jpg',
      releaseDate: '2025-02-01',
      languages: ['Japanese', 'English'],
    });
    const comp = makeEntry({
      id: 'COMP-00',
      displayTitle: 'Night Shift (Complete Edition)',
      nativeTitle: 'ナイトシフト 総集編',
      englishTitle: 'Night Shift (Complete Edition)',
      coverUrl: 'https://img.dlsite.jp/ns-comp.jpg',
      releaseDate: '2025-06-01',
      languages: ['Japanese', 'English'],
    });

    const groups = groupEntriesIntoSeries([ch2, comp, ch1]);
    assert.equal(groups.length, 1);

    const series = groups[0];
    assert.equal(series.baseTitle, 'Night Shift');
    assert.equal(series.isMultiChapter, true);
    assert.equal(series.chapters.length, 3);

    // Compilation 00 sorted first, followed by Ch. 1 and Ch. 2
    assert.equal(series.chapters[0].entryId, 'COMP-00');
    assert.equal(series.chapters[0].chapterKind, 'compilation');
    assert.equal(series.chapters[0].chapterNumber, 0);
    assert.equal(series.chapters[0].chapterNumberText, '00');
    assert.equal(series.chapters[0].chapterTitle, 'COMPLETE EDITION');
    assert.equal(series.chapters[0].chapterLabel, 'Ch. 00 — COMPLETE EDITION');

    assert.equal(series.chapters[1].entryId, 'CH-1');
    assert.equal(series.chapters[1].chapterNumber, 1);
    assert.equal(series.chapters[1].isPrimary, true);

    assert.equal(series.chapters[2].entryId, 'CH-2');
    assert.equal(series.chapters[2].chapterNumber, 2);

    // Cover remains anchored on Chapter 1
    assert.equal(series.coverUrl, 'https://img.dlsite.jp/ns-ch1.jpg');
  });

  it('groups base title + sequel + epilogue across scripts with Chapter 1 cover and unioned tags', () => {
    const ch1 = makeEntry({
      id: 'BJ01067399',
      displayTitle: '妻に黙って即売会に行くんじゃなかった',
      nativeTitle: '妻に黙って即売会に行くんじゃなかった',
      englishTitle: 'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta',
      coverUrl: 'https://img.dlsite.jp/ch1.jpg',
      releaseDate: '2025-10-01',
      sources: ['dlsite', 'e-hentai'],
      languages: ['Japanese', 'English'],
      pageCount: 40,
      previewTags: ['Adult', 'Hentai', 'Doujinshi', 'milf'],
      previewNamespacedTags: { male: [], female: ['milf'], mixed: [], other: [] },
    });

    const epilogue = makeEntry({
      id: 'EH-4200001',
      displayTitle: 'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta Epilogue',
      nativeTitle: '妻に黙って即売会に行くんじゃなかった エピローグ',
      coverUrl: 'https://ehgt.org/epilogue.jpg',
      releaseDate: '2025-12-10',
      sources: ['e-hentai'],
      languages: ['English'],
      pageCount: 18,
      previewTags: ['Adult', 'Hentai', 'Doujinshi', 'netorare', 'full color'],
      previewNamespacedTags: { male: [], female: ['netorare'], mixed: [], other: ['full color'] },
    });

    const groups = groupEntriesIntoSeries([epilogue, ch1]);
    assert.equal(groups.length, 1);

    const series = groups[0];
    assert.equal(series.isMultiChapter, true);
    assert.equal(series.chapters.length, 2);
    assert.equal(series.chapters[0].entryId, 'BJ01067399');
    assert.equal(series.chapters[0].chapterLabel, 'Ch. 1');
    assert.equal(series.chapters[0].isPrimary, true);
    assert.equal(series.chapters[1].entryId, 'EH-4200001');
    assert.equal(series.chapters[1].chapterLabel, 'Epilogue');

    // Anchored on Ch. 1 cover and base title, with total pages & unioned tags
    assert.equal(series.coverUrl, 'https://img.dlsite.jp/ch1.jpg');
    assert.equal(series.totalPages, 58);
    assert.deepEqual(series.mergedTags.slice(0, 3), ['Adult', 'Hentai', 'Doujinshi']);
    assert.ok(series.mergedTags.includes('milf'));
    assert.ok(series.mergedTags.includes('netorare'));
    assert.ok(series.mergedTags.includes('full color'));
    assert.deepEqual(series.mergedNamespacedTags.female.sort(), ['milf', 'netorare']);
  });

  it('normalizes 前編 + 後編 without 中編 into Ch. 1 and Ch. 2', () => {
    const part1 = makeEntry({
      id: 'RJ1',
      displayTitle: '夏の思い出 前編',
      releaseDate: '2024-07-01',
    });
    const part2 = makeEntry({
      id: 'RJ2',
      displayTitle: '夏の思い出 後編',
      releaseDate: '2024-08-01',
    });

    const groups = groupEntriesIntoSeries([part2, part1]);
    assert.equal(groups.length, 1);
    assert.deepEqual(
      groups[0].chapters.map((c) => c.chapterLabel),
      ['Ch. 1 (前編)', 'Ch. 2 (後編)']
    );
  });

  it('omits hentai default prefix tags for Non-H series', () => {
    const v1 = makeEntry({
      id: 'RJ901',
      displayTitle: 'Daily Slice Vol. 1',
      category: 'Non-H',
      previewTags: ['comedy'],
      previewNamespacedTags: { male: [], female: [], mixed: [], other: ['comedy'] },
    });
    const v2 = makeEntry({
      id: 'RJ902',
      displayTitle: 'Daily Slice Vol. 2',
      category: 'Non-H',
      previewTags: ['school'],
      previewNamespacedTags: { male: [], female: [], mixed: [], other: ['school'] },
    });

    const groups = groupEntriesIntoSeries([v1, v2]);
    assert.equal(groups.length, 1);
    assert.ok(!groups[0].mergedTags.includes('Hentai'));
    assert.deepEqual(groups[0].mergedTags.sort(), ['comedy', 'school']);
  });

  it('supports manual merge and split overrides cleanly', () => {
    const a = makeEntry({ id: 'A1', displayTitle: 'First Story Vol. 1', releaseDate: '2024-01-01' });
    const b = makeEntry({ id: 'A2', displayTitle: 'First Story Vol. 2', releaseDate: '2024-02-01' });
    const unrelated = makeEntry({ id: 'B1', displayTitle: 'Spin-off Special', releaseDate: '2024-03-01' });

    // Split A2 out of auto-group
    const afterSplit = groupEntriesIntoSeries([a, b, unrelated], {
      forcedMerges: [],
      forcedSplits: ['A2'],
    });
    assert.equal(afterSplit.length, 3);
    assert.equal(afterSplit.find((g) => g.chapters[0].entryId === 'A2')?.isManualGroup, true);

    // Manually merge A1 + unrelated together
    const afterMerge = groupEntriesIntoSeries([a, b, unrelated], {
      forcedMerges: [['A1', 'B1']],
      forcedSplits: [],
    });
    assert.equal(afterMerge.length, 2);
    const mergedSeries = afterMerge.find((g) => g.isManualGroup);
    assert.ok(mergedSeries);
    assert.equal(mergedSeries.chapters.length, 2);
    assert.deepEqual(
      mergedSeries.chapters.map((c) => c.entryId),
      ['A1', 'B1']
    );
  });
});

describe('ChapterResolver — buildSeriesCanonicalMetadata', () => {
  it('synthesizes unified canonical metadata with Chapter 1 description and all chapter tags', () => {
    const ch1 = makeEntry({
      id: 'RJ501',
      displayTitle: 'Moonlight House Vol. 1',
      coverUrl: 'https://img.dlsite.jp/moon1.jpg',
      releaseDate: '2025-01-05',
      previewTags: ['Adult', 'Hentai', 'Doujinshi', 'milf'],
      previewNamespacedTags: { male: [], female: ['milf'], mixed: [], other: [] },
    });
    const ch2 = makeEntry({
      id: 'RJ502',
      displayTitle: 'Moonlight House Vol. 2',
      coverUrl: 'https://img.dlsite.jp/moon2.jpg',
      releaseDate: '2025-02-10',
      previewTags: ['Adult', 'Hentai', 'Doujinshi', 'gyaru'],
      previewNamespacedTags: { male: [], female: ['gyaru'], mixed: [], other: [] },
    });

    const [series] = groupEntriesIntoSeries([ch1, ch2]);
    const ch1ResolvedMeta: CanonicalMetadata = {
      identifiers: { dlsiteId: 'RJ501' },
      title: { display: 'Moonlight House Vol. 1', native: 'ムーンライトハウス 1' },
      creators: { circle: 'Moon Circle', artists: ['Minamoto'] },
      description: {
        native: '日本語の説明文',
        english: 'English description from Chapter 1.',
      },
      releaseDate: '2025-01-05',
      ageRating: 'R18',
      coverUrl: 'https://img.dlsite.jp/moon1-hd.jpg',
      taxonomies: {
        parodies: ['original'],
        tags: ['Adult', 'Hentai', 'Doujinshi', 'milf', 'big breasts'],
        namespacedTags: { male: [], female: ['milf', 'big breasts'], mixed: [], other: [] },
        nativeTags: ['人妻', '巨乳'],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [{ source: 'dlsite', url: 'https://www.dlsite.com/books/work/=/product_id/RJ501.html' }],
      sourcerResponses: [],
      parseContext: { rawInput: 'RJ501', cleanTitle: 'Moonlight House Vol. 1', flags: [] },
      status: 'matched',
      errors: [],
    };

    const canonical = buildSeriesCanonicalMetadata(series, {
      RJ501: { metadata: ch1ResolvedMeta, durationMs: 320 },
    });

    assert.equal(canonical.title.display, 'Moonlight House');
    assert.equal(canonical.coverUrl, 'https://img.dlsite.jp/moon1-hd.jpg');
    assert.equal(canonical.description.english, 'English description from Chapter 1.');
    assert.deepEqual(canonical.taxonomies.tags.slice(0, 3), ['Adult', 'Hentai', 'Doujinshi']);
    assert.ok(canonical.taxonomies.tags.includes('big breasts'));
    assert.ok(canonical.taxonomies.tags.includes('gyaru'));
    assert.equal(canonical.series.totalInSeries, 2);
    assert.equal(canonical.series.relatedWorks.length, 2);
  });

  it('always prioritizes a DLsite description across series chapters even if Chapter 1 is non-DLsite', () => {
    const ch1 = makeEntry({
      id: 'EH-1001',
      displayTitle: 'Moonlight House Vol. 1',
      sources: ['e-hentai', 'mangaupdates'],
      identifiers: { ehGalleryId: '1001', mangaUpdatesId: '99999' },
      coverUrl: 'https://ehgt.org/ch1.jpg',
      releaseDate: '2025-01-05',
    });
    const ch2 = makeEntry({
      id: 'RJ502',
      displayTitle: 'Moonlight House Vol. 2',
      sources: ['dlsite'],
      identifiers: { dlsiteId: 'RJ502' },
      coverUrl: 'https://img.dlsite.jp/ch2.jpg',
      releaseDate: '2025-02-10',
    });

    const [series] = groupEntriesIntoSeries([ch1, ch2]);
    const ch1Meta: CanonicalMetadata = {
      identifiers: { ehGalleryId: '1001', mangaUpdatesId: '99999' },
      title: { display: 'Moonlight House Vol. 1', native: 'Moonlight House Vol. 1' },
      creators: { artists: ['Minamoto'] },
      description: {
        native: 'MangaUpdates description',
        english: 'MangaUpdates description',
      },
      releaseDate: '2025-01-05',
      ageRating: 'R18',
      coverUrl: 'https://ehgt.org/ch1.jpg',
      taxonomies: {
        parodies: [],
        tags: ['Adult', 'Hentai', 'Doujinshi'],
        namespacedTags: { male: [], female: [], mixed: [], other: [] },
        nativeTags: [],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [{ source: 'mangaupdates', url: 'https://www.mangaupdates.com/series/99999' }],
      sourcerResponses: [],
      parseContext: { rawInput: 'EH-1001', cleanTitle: 'Moonlight House Vol. 1', flags: [] },
      status: 'matched',
      errors: [],
    };
    const ch2DlsiteMeta: CanonicalMetadata = {
      identifiers: { dlsiteId: 'RJ502' },
      title: { display: 'Moonlight House Vol. 2', native: 'ムーンライトハウス 2' },
      creators: { artists: ['Minamoto'] },
      description: {
        native: 'DLsiteの公式説明文',
        english: 'Official DLsite description.',
      },
      releaseDate: '2025-02-10',
      ageRating: 'R18',
      coverUrl: 'https://img.dlsite.jp/ch2.jpg',
      taxonomies: {
        parodies: [],
        tags: ['Adult', 'Hentai', 'Doujinshi'],
        namespacedTags: { male: [], female: [], mixed: [], other: [] },
        nativeTags: [],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [{ source: 'dlsite', url: 'https://www.dlsite.com/books/work/=/product_id/RJ502.html' }],
      sourcerResponses: [],
      parseContext: { rawInput: 'RJ502', cleanTitle: 'Moonlight House Vol. 2', flags: [] },
      status: 'matched',
      errors: [],
    };

    const canonical = buildSeriesCanonicalMetadata(series, {
      'EH-1001': { metadata: ch1Meta, durationMs: 200 },
      RJ502: { metadata: ch2DlsiteMeta, durationMs: 220 },
    });

    assert.equal(canonical.description.english, 'Official DLsite description.');
    assert.equal(canonical.description.native, 'DLsiteの公式説明文');
  });
});
