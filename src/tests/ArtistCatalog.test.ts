import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistCatalogListing, ArtistSourcerDiscovery } from '../core/types';
import {
  ArtistCatalogAggregator,
  cleanDisplayTitle,
  normalizeCoreTitle,
} from '../modules/aggregators/ArtistCatalogAggregator';
import { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer';
import type { DLsiteSourcer } from '../modules/sourcers/DLsiteSourcer';

test('normalizeCoreTitle and cleanDisplayTitle strip brackets, conventions, and subtitle noise', () => {
  assert.equal(
    normalizeCoreTitle('[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]'),
    normalizeCoreTitle('妻に黙って即売会に行くんじゃなかった【デジタル特装版】')
  );

  assert.equal(
    normalizeCoreTitle(
      '(C102) [Hatake no Oniku (Minamoto)] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta | I Should Not Have Gone [English] [Digital]'
    ),
    'tsumanidamattesokubaikainiikunjanakatta'
  );

  assert.equal(
    cleanDisplayTitle(
      '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [English] [Digital]'
    ),
    'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta'
  );
});

test('EHentaiSourcer.extractJapaneseCreatorAliases extracts recurring Japanese artist or circle names', () => {
  const sampleTitles = [
    '[みな本] 訪問姦誘 + メロンブックス 小冊子',
    '(C102) [畑のお肉 (みな本)] 妻に黙って即売会に行くんじゃなかった [DL版]',
    '[みな本] 別の作品 [デジタル]',
    '[EnglishOnly] Ignored Latin Title',
  ];

  assert.deepEqual(
    EHentaiSourcer.extractJapaneseCreatorAliases(sampleTitles, 'artist'),
    ['みな本']
  );

  assert.deepEqual(
    EHentaiSourcer.extractJapaneseCreatorAliases(
      ['(C102) [畑のお肉 (みな本)] 作品A', '[畑のお肉 (みな本)] 作品B'],
      'circle'
    ),
    ['畑のお肉']
  );
});

test('EHentaiSourcer.detectLanguageFromTags identifies English, Japanese, Chinese, and defaults cleanly', () => {
  assert.equal(
    EHentaiSourcer.detectLanguageFromTags(['language:translated', 'language:english']),
    'English'
  );
  assert.equal(
    EHentaiSourcer.detectLanguageFromTags(['language:chinese', 'language:translated']),
    'Chinese'
  );
  assert.equal(EHentaiSourcer.detectLanguageFromTags(['female:milf'], '[Minamoto] Sample'), 'Japanese');
});

test('ArtistCatalogAggregator.mergeListings merges overlapping DLsite & multi-language E-Hentai editions', () => {
  const listings: ArtistCatalogListing[] = [
    {
      source: 'dlsite',
      sourceId: 'BJ01067399',
      title: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      url: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
      coverUrl: 'https://img.dlsite.jp/bj01067399.jpg',
      language: 'Japanese',
      category: 'マンガ',
      authors: ['みな本'],
      circle: 'みな本',
      tags: ['人妻'],
      identifiers: { dlsiteId: 'BJ01067399' },
    },
    {
      source: 'e-hentai',
      sourceId: '4117167/74486f0b1e',
      title: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [English] [Digital]',
      titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]',
      titleEnglish: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [English] [Digital]',
      url: 'https://e-hentai.org/g/4117167/74486f0b1e/',
      coverUrl: 'https://ehgt.org/eh-en.jpg',
      releaseDate: '2025-11-12',
      language: 'English',
      category: 'Manga',
      pageCount: 24,
      authors: ['minamoto'],
      tags: ['milf', 'cheating'],
      namespacedTags: {
        male: [],
        female: ['milf', 'cheating'],
        mixed: [],
        other: [],
      },
      identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
    },
    {
      source: 'e-hentai',
      sourceId: '4117200/abcdef1234',
      title: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Chinese] [Digital]',
      titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [中国翻訳] [DL版]',
      titleEnglish: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Chinese] [Digital]',
      url: 'https://e-hentai.org/g/4117200/abcdef1234/',
      coverUrl: 'https://ehgt.org/eh-zh.jpg',
      releaseDate: '2025-11-13',
      language: 'Chinese',
      category: 'Manga',
      pageCount: 24,
      authors: ['minamoto'],
      tags: ['milf'],
      namespacedTags: {
        male: [],
        female: ['milf'],
        mixed: [],
        other: [],
      },
      identifiers: { ehGalleryId: '4117200', ehGalleryToken: 'abcdef1234' },
    },
    {
      source: 'e-hentai',
      sourceId: '9999999/0123456789',
      title: '[Minamoto] All Ages Sketchbook',
      titleEnglish: '[Minamoto] All Ages Sketchbook',
      url: 'https://e-hentai.org/g/9999999/0123456789/',
      releaseDate: '2024-05-01',
      language: 'Japanese',
      category: 'Non-H',
      pageCount: 40,
      authors: ['minamoto'],
      tags: ['artbook'],
      namespacedTags: {
        male: [],
        female: [],
        mixed: [],
        other: ['artbook'],
      },
      identifiers: { ehGalleryId: '9999999', ehGalleryToken: '0123456789' },
    },
  ];

  const merged = ArtistCatalogAggregator.mergeListings(listings, 'Minamoto');
  assert.equal(merged.length, 2);

  // Multi-source work ranks first
  const primary = merged[0];
  assert.deepEqual(primary.sources, ['dlsite', 'e-hentai']);
  assert.equal(primary.editions.length, 3);
  assert.equal(primary.coverUrl, 'https://img.dlsite.jp/bj01067399.jpg');
  assert.deepEqual(primary.languages, ['Japanese', 'English', 'Chinese']);
  assert.equal(primary.identifiers.dlsiteId, 'BJ01067399');
  assert.equal(primary.identifiers.ehGalleryId, '4117167');
  assert.deepEqual(primary.previewTags.slice(0, 3), ['Adult', 'Hentai', 'Doujinshi']);
  assert.ok(primary.previewTags.includes('milf'));
  assert.ok(primary.previewTags.includes('married woman'));
  assert.match(primary.resolveInput, /BJ01067399/);

  // Non-H work omits Adult/Hentai/Doujinshi prefix
  const nonH = merged[1];
  assert.deepEqual(nonH.previewTags, ['artbook']);
});

test('ArtistCatalogAggregator.searchArtistWorks bridges Japanese aliases from E-Hentai into DLsite', async () => {
  let receivedAliasesInDlsite: string[] = [];

  const stubEh = {
    searchByCreator: async (): Promise<ArtistSourcerDiscovery> => ({
      sourceName: 'e-hentai',
      status: 'ok',
      durationMs: 120,
      hasMore: true,
      nextCursor: '3237677',
      detectedAliases: ['みな本'],
      items: [
        {
          source: 'e-hentai',
          sourceId: '4117167/74486f0b1e',
          title: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
          titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]',
          titleEnglish: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
          url: 'https://e-hentai.org/g/4117167/74486f0b1e/',
          releaseDate: '2025-11-12',
          language: 'Japanese',
          authors: ['minamoto'],
          tags: ['milf'],
          identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
        },
      ],
    }),
  } as unknown as EHentaiSourcer;

  const stubDl = {
    searchByCreator: async (
      _creator: string,
      opts?: { aliases?: string[] }
    ): Promise<ArtistSourcerDiscovery> => {
      receivedAliasesInDlsite = opts?.aliases ?? [];
      return {
        sourceName: 'dlsite',
        status: 'ok',
        durationMs: 180,
        hasMore: true,
        nextPage: 2,
        detectedCreatorId: 'AJ016513',
        items: [
          {
            source: 'dlsite',
            sourceId: 'BJ01067399',
            title: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
            titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
            url: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
            coverUrl: 'https://img.dlsite.jp/bj01067399.jpg',
            language: 'Japanese',
            authors: ['みな本'],
            circle: 'みな本',
            tags: [],
            identifiers: { dlsiteId: 'BJ01067399' },
          },
        ],
      };
    },
  } as unknown as DLsiteSourcer;

  const aggregator = new ArtistCatalogAggregator(stubDl, stubEh);
  const response = await aggregator.searchArtistWorks('Minamoto', { scope: 'artist' });

  assert.deepEqual(receivedAliasesInDlsite, ['みな本']);
  assert.deepEqual(response.detectedAliases, ['みな本']);
  assert.equal(response.totalEntries, 1);
  assert.equal(response.hasMore, true);
  assert.equal(response.nextCursors.dlsitePage, 2);
  assert.equal(response.nextCursors.ehNext, '3237677');
  assert.equal(
    response.sourcers.find((s) => s.sourceName === 'dlsite')?.detectedCreatorId,
    'AJ016513'
  );
});
