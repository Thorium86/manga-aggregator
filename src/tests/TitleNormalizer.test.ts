import test from 'node:test';
import assert from 'node:assert/strict';
import { MasterClient } from '../core/MasterClient';
import { TitleParser } from '../modules/parsers/TitleParser';
import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistSourcerDiscovery,
  ISourcerModule,
  ITranslatorModule,
  SourcerResult,
} from '../core/types';
import {
  cleanSingleDisplayTitle,
  cleanTranslatedTitle,
  prepareJapaneseTitleForTranslation,
  selectCanonicalTitles,
  splitCompoundTitle,
} from '../modules/normalizers/TitleNormalizer';
import {
  ArtistCatalogAggregator,
  cleanDisplayTitle,
} from '../modules/aggregators/ArtistCatalogAggregator';
import { groupEntriesIntoSeries } from '../modules/aggregators/ChapterResolver';
import { buildMangaDotDraftFromMetadata } from '../modules/publishers/MangaDotTagMapper';
import type { DLsiteSourcer } from '../modules/sourcers/DLsiteSourcer';
import type { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer';

test('TitleNormalizer splits compound pipe/slash gallery titles and picks clean English over Romaji', () => {
  const compound =
    '(C102) [Hatake no Oniku (Minamoto)] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta | I Should Not Have Gone to the Event Without Telling My Wife [English] [danke-Empire] [Digital] {ScanTeam}';

  const parts = splitCompoundTitle(compound);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].text, 'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta');
  assert.equal(parts[1].text, 'I Should Not Have Gone to the Event Without Telling My Wife');

  assert.equal(
    cleanSingleDisplayTitle(compound, 'e-hentai'),
    'I Should Not Have Gone to the Event Without Telling My Wife'
  );
  assert.equal(
    cleanDisplayTitle(compound),
    'I Should Not Have Gone to the Event Without Telling My Wife'
  );

  // Reversed order: English | Romaji still chooses English
  assert.equal(
    cleanSingleDisplayTitle('My Wife’s Secret | Tsuma no Himitsu [English]'),
    'My Wife’s Secret'
  );

  // Bilingual Japanese / English slash split chooses English
  assert.equal(
    cleanSingleDisplayTitle('夏の思い出 / Summer Memories'),
    'Summer Memories'
  );

  // Non-compound internal slashes like Fate/stay night are never split
  assert.equal(cleanSingleDisplayTitle('[Artist] Fate/stay night [English]'), 'Fate/stay night');

  // 3-way pipe dump still picks the single best English title
  assert.equal(
    cleanSingleDisplayTitle('[Circle] 夏休み | Natsuyasumi | Summer Vacation [English] [Digital]'),
    'Summer Vacation'
  );
});

test('TitleNormalizer cleans translated title output and prepares Japanese titles cleanly', () => {
  assert.equal(
    prepareJapaneseTitleForTranslation('[みな本] 妻に黙って即売会に行くんじゃなかった【デジタル特装版】'),
    '妻に黙って即売会に行くんじゃなかった'
  );
  assert.equal(cleanTranslatedTitle('"Summer Memories."'), 'Summer Memories');
  assert.equal(cleanTranslatedTitle('「My Secret Vacation」'), 'My Secret Vacation');
  assert.equal(cleanTranslatedTitle('Wait for me...'), 'Wait for me...');
});

test('MasterClient prioritizes clean English title across all sourcers and splits compound alt titles', async () => {
  const master = new MasterClient(new TitleParser());

  const dlsiteStub: ISourcerModule = {
    name: 'dlsite',
    priority: 1,
    canHandle: () => true,
    resolve: async (): Promise<SourcerResult> => ({
      sourceName: 'dlsite',
      sourceUrl: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
      confidence: 1.0,
      identifiers: { dlsiteId: 'BJ01067399' },
      titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      artists: ['みな本'],
      description: 'テスト説明文',
      descriptionEnglish: 'Sample English synopsis.',
      ageRating: 'R18',
      tags: ['人妻'],
    }),
  };

  const ehStub: ISourcerModule = {
    name: 'e-hentai',
    priority: 2,
    canHandle: () => true,
    resolve: async (): Promise<SourcerResult> => ({
      sourceName: 'e-hentai',
      sourceUrl: 'https://e-hentai.org/g/4117167/74486f0b1e/',
      confidence: 1.0,
      identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
      titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]',
      titleEnglish:
        '(C102) [Hatake no Oniku (Minamoto)] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta | I Should Not Have Gone to the Event Without Telling My Wife [English] [GroupX] [Digital]',
      artists: ['minamoto'],
      description: '',
      ageRating: 'R18',
      tags: ['milf'],
    }),
  };

  let titleTranslatedCalls = 0;
  const translator: ITranslatorModule = {
    name: 'stub-translator',
    translateToEnglish: async (text) => {
      titleTranslatedCalls += 1;
      return `Translated: ${text}`;
    },
  };

  master.registerSourcer(dlsiteStub);
  master.registerSourcer(ehStub);
  master.setTranslator(translator);

  const meta = await master.process('[Minamoto] BJ01067399');

  assert.equal(meta.title.display, 'I Should Not Have Gone to the Event Without Telling My Wife');
  assert.equal(meta.title.english, 'I Should Not Have Gone to the Event Without Telling My Wife');
  assert.equal(meta.title.native, '妻に黙って即売会に行くんじゃなかった【デジタル特装版】');
  assert.equal(meta.title.translatedFromNative, undefined);
  assert.equal(titleTranslatedCalls, 0, 'Should not translate title when English title already exists');

  // Alt titles must contain clean split Romaji variant, never raw pipe-dumped strings
  assert.ok(meta.title.altTitles?.includes('Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta'));
  assert.equal(
    meta.title.altTitles?.some((t) => t.includes('|')),
    false,
    'Alt titles should never contain unsplit compound pipe strings'
  );

  // MangaDot draft also gets single clean English title and clean split alt titles
  const { draft } = buildMangaDotDraftFromMetadata(meta);
  assert.equal(draft.title, 'I Should Not Have Gone to the Event Without Telling My Wife');
  assert.equal(
    draft.alt_titles.some((t) => t.includes('|')),
    false
  );
});

test('MasterClient locally translates title to English when only Japanese title exists', async () => {
  const master = new MasterClient(new TitleParser());

  const dlsiteOnly: ISourcerModule = {
    name: 'dlsite',
    priority: 1,
    canHandle: () => true,
    resolve: async (): Promise<SourcerResult> => ({
      sourceName: 'dlsite',
      sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ555123.html',
      confidence: 1.0,
      identifiers: { dlsiteId: 'RJ555123' },
      titleNative: '夏の秘密の温泉旅行【デジタル特装版】',
      artists: ['みな本'],
      description: '温泉での秘密の物語。',
      ageRating: 'R18',
      tags: ['人妻'],
    }),
  };

  const translatedInputs: string[] = [];
  const translator: ITranslatorModule = {
    name: 'stub-local-onnx',
    translateToEnglish: async (text) => {
      translatedInputs.push(text);
      if (text === '夏の秘密の温泉旅行') return '"Secret Summer Hot Spring Trip."';
      return 'A secret story at the hot springs.';
    },
  };

  master.registerSourcer(dlsiteOnly);
  master.setTranslator(translator);

  const meta = await master.process('RJ555123');

  assert.equal(meta.title.display, 'Secret Summer Hot Spring Trip');
  assert.equal(meta.title.english, 'Secret Summer Hot Spring Trip');
  assert.equal(meta.title.native, '夏の秘密の温泉旅行【デジタル特装版】');
  assert.equal(meta.title.translatedFromNative, true);
  assert.equal(translatedInputs[0], '夏の秘密の温泉旅行');
  assert.equal(meta.description.english, 'A secret story at the hot springs.');
});

test('ArtistCatalogAggregator prioritizes English titles over DLsite Japanese and translates Japanese-only catalog works', async () => {
  const listings: ArtistCatalogListing[] = [
    {
      source: 'dlsite',
      sourceId: 'BJ01067399',
      title: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      url: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
      language: 'Japanese',
      authors: ['みな本'],
      tags: ['人妻'],
      identifiers: { dlsiteId: 'BJ01067399' },
    },
    {
      source: 'e-hentai',
      sourceId: '4117167/74486f0b1e',
      title:
        '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta | I Should Not Have Gone [English] [ScanGroup] [Digital]',
      titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]',
      titleEnglish:
        '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta | I Should Not Have Gone [English] [ScanGroup] [Digital]',
      url: 'https://e-hentai.org/g/4117167/74486f0b1e/',
      language: 'English',
      authors: ['minamoto'],
      tags: ['milf'],
      identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
    },
  ];

  const merged = ArtistCatalogAggregator.mergeListings(listings, 'Minamoto');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].displayTitle, 'I Should Not Have Gone');
  assert.equal(merged[0].englishTitle, 'I Should Not Have Gone');
  assert.equal(merged[0].nativeTitle, '妻に黙って即売会に行くんじゃなかった【デジタル特装版】');

  // Now verify searchArtistWorks translates Japanese-only DLsite works locally
  const stubDl = {
    searchByCreator: async (): Promise<ArtistSourcerDiscovery> => ({
      sourceName: 'dlsite',
      status: 'ok',
      durationMs: 50,
      hasMore: false,
      items: [
        {
          source: 'dlsite',
          sourceId: 'RJ888001',
          title: '雨の日の図書館【デジタル版】',
          titleNative: '雨の日の図書館【デジタル版】',
          url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ888001.html',
          language: 'Japanese',
          authors: ['みな本'],
          tags: [],
          identifiers: { dlsiteId: 'RJ888001' },
        },
      ],
    }),
  } as unknown as DLsiteSourcer;

  const stubEh = {
    searchByCreator: async (): Promise<ArtistSourcerDiscovery> => ({
      sourceName: 'e-hentai',
      status: 'empty',
      durationMs: 20,
      hasMore: false,
      items: [],
    }),
  } as unknown as EHentaiSourcer;

  const aggregator = new ArtistCatalogAggregator(stubDl, stubEh);
  aggregator.setTranslator({
    name: 'stub-translator',
    translateToEnglish: async (text) =>
      text === '雨の日の図書館' ? 'The Library on a Rainy Day.' : text,
  });

  const response = await aggregator.searchArtistWorks('みな本');
  assert.equal(response.entries.length, 1);
  assert.equal(response.entries[0].displayTitle, 'The Library on a Rainy Day');
  assert.equal(response.entries[0].englishTitle, 'The Library on a Rainy Day');
  assert.equal(response.entries[0].nativeTitle, '雨の日の図書館【デジタル版】');
  assert.equal(response.entries[0].titleTranslated, true);
  assert.equal(response.seriesGroups[0].baseTitle, 'The Library on a Rainy Day');
  assert.equal(response.seriesGroups[0].titleTranslated, true);
});

test('ChapterResolver keeps English baseTitle even when Japanese nativeTitle carries explicit part markers', () => {
  const makeEntry = (
    id: string,
    displayTitle: string,
    nativeTitle: string
  ): ArtistCatalogEntry => ({
    id,
    coreTitleKey: `core:${id}`,
    displayTitle,
    englishTitle: displayTitle,
    nativeTitle,
    coverUrl: null,
    releaseDate: '2025-01-01',
    sources: ['dlsite', 'e-hentai'],
    languages: ['English', 'Japanese'],
    identifiers: {},
    creators: { artists: ['Minamoto'] },
    previewTags: ['Adult', 'Hentai', 'Doujinshi'],
    previewNamespacedTags: { male: [], female: [], mixed: [], other: [] },
    editions: [],
    resolveInput: displayTitle,
  });

  const groups = groupEntriesIntoSeries([
    makeEntry('P1', 'Summer Vacation', '夏の休み 前編'),
    makeEntry('P2', 'Summer Vacation 2', '夏の休み 後編'),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].baseTitle, 'Summer Vacation');
  assert.equal(groups[0].nativeBaseTitle, '夏の休み');
  assert.equal(groups[0].chapters[0].chapterLabel, 'Ch. 1 (前編)');
  assert.equal(groups[0].chapters[1].chapterLabel, 'Ch. 2');

  const partGroups = groupEntriesIntoSeries([
    makeEntry('Q1', 'Summer Vacation', '夏の休み 前編'),
    makeEntry('Q2', 'Summer Vacation', '夏の休み 後編'),
  ]);
  assert.equal(partGroups.length, 1);
  assert.equal(partGroups[0].baseTitle, 'Summer Vacation');
  assert.equal(partGroups[0].chapters[0].chapterLabel, 'Ch. 1 (前編)');
  assert.equal(partGroups[0].chapters[1].chapterLabel, 'Ch. 2 (後編)');
});

test('selectCanonicalTitles picks real English from lower-priority source over pure Romaji from higher-priority source', () => {
  const selected = selectCanonicalTitles(
    [
      {
        source: 'dlsite',
        titleNative: '妻に黙って即売会に行くんじゃなかった',
      },
      {
        source: 'e-hentai',
        titleEnglish: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
      },
      {
        source: 'mangaupdates',
        titleEnglish: 'I Should Not Have Gone to the Event Without Telling My Wife',
      },
    ],
    'fallback'
  );

  assert.equal(selected.display, 'I Should Not Have Gone to the Event Without Telling My Wife');
  assert.equal(selected.english, 'I Should Not Have Gone to the Event Without Telling My Wife');
  assert.equal(selected.native, '妻に黙って即売会に行くんじゃなかった');
  assert.equal(selected.winningSource, 'mangaupdates');
  assert.equal(selected.needsTranslation, false);
});
