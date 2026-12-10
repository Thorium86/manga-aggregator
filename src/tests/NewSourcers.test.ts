import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MasterClient } from '../core/MasterClient';
import { ISourcerModule, ParsedQuery, SourcerResult } from '../core/types';
import { TitleParser } from '../modules/parsers/TitleParser';
import {
  cleanMangaUpdatesDescription,
  decodeMangaUpdatesId,
  MangaUpdatesSourcer,
  scoreMangaUpdatesTitle,
} from '../modules/sourcers/MangaUpdatesSourcer';
import { NHentaiSourcer, scoreNHentaiTitle } from '../modules/sourcers/NHentaiSourcer';
import { MangaDexSourcer, scoreMangaDexTitle } from '../modules/sourcers/MangaDexSourcer';
import { buildMangaDotDraftFromMetadata } from '../modules/publishers/MangaDotTagMapper';
import { ArtistCatalogAggregator } from '../modules/aggregators/ArtistCatalogAggregator';
import type { DLsiteSourcer } from '../modules/sourcers/DLsiteSourcer';
import type { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer';

class StubSourcer implements ISourcerModule {
  public name: string;
  public priority: number;
  private result: SourcerResult | null;

  constructor(name: string, priority: number, result: SourcerResult | null) {
    this.name = name;
    this.priority = priority;
    this.result = result;
  }

  public canHandle(): boolean {
    return true;
  }

  public async resolve(_query: ParsedQuery): Promise<SourcerResult | null> {
    return this.result;
  }
}

describe('TitleParser direct source URL & ID extraction', () => {
  const parser = new TitleParser();

  it('extracts MangaUpdates base36 slug URLs and legacy numeric IDs', () => {
    const modern = parser.parse('https://www.mangaupdates.com/series/njeqwry/berserk');
    assert.equal(modern.mangaUpdatesId, 'njeqwry');
    assert.equal(modern.cleanTitle, '');

    const legacy = parser.parse('https://www.mangaupdates.com/series.html?id=88');
    assert.equal(legacy.mangaUpdatesId, '88');
    assert.equal(legacy.cleanTitle, '');
  });

  it('extracts nhentai gallery URLs and nh:<id> tokens', () => {
    const urlParsed = parser.parse('https://nhentai.net/g/512345/');
    assert.equal(urlParsed.nhentaiId, '512345');
    assert.equal(urlParsed.cleanTitle, '');

    const tokenParsed = parser.parse('[Minamoto] Sample Work [nh:512345]');
    assert.equal(tokenParsed.nhentaiId, '512345');
    assert.equal(tokenParsed.artist, 'Minamoto');
    assert.equal(tokenParsed.cleanTitle, 'Sample Work');
  });

  it('extracts MangaDex UUID URLs both standalone and combined with title text', () => {
    const uuid = '801513ba-a712-498c-8f57-cae55b38cc92';
    const bare = parser.parse(`https://mangadex.org/title/${uuid}/berserk`);
    assert.equal(bare.mangaDexId, uuid);
    assert.equal(bare.cleanTitle, '');

    const combined = parser.parse(
      `[Kentaro Miura] Berserk https://mangadex.org/title/${uuid}`
    );
    assert.equal(combined.mangaDexId, uuid);
    assert.equal(combined.artist, 'Kentaro Miura');
    assert.equal(combined.cleanTitle, 'Berserk');
  });
});

describe('MangaUpdatesSourcer helpers', () => {
  it('decodes base36 series slugs into numeric series IDs and passes numeric IDs through', () => {
    assert.equal(decodeMangaUpdatesId('njeqwry'), '51239621230');
    assert.equal(MangaUpdatesSourcer.decodeMangaUpdatesId('51239621230'), '51239621230');
    assert.equal(decodeMangaUpdatesId('bad!slug'), null);
  });

  it('cleans BBCode, HTML tags, and entities from MangaUpdates descriptions', () => {
    const cleaned = cleanMangaUpdatesDescription(
      '[b]Synopsis[/b]: [url=https://example.com]Hero[/url] &amp; [i]Mage[/i].<br/>Next line.'
    );
    assert.equal(cleaned, 'Synopsis: Hero & Mage.\nNext line.');
  });
});

describe('NHentaiSourcer v2 tag classification', () => {
  it('classifies typed v2 tags into artists, circle, parodies, languages, and namespaces', () => {
    const classified = NHentaiSourcer.classifyV2Tags([
      { id: 1, type: 'artist', name: 'minamoto' },
      { id: 2, type: 'group', name: 'minamoto club' },
      { id: 3, type: 'parody', name: 'original' },
      { id: 4, type: 'language', name: 'english' },
      { id: 5, type: 'language', name: 'translated' },
      { id: 6, type: 'tag', name: 'milf' },
      { id: 7, type: 'tag', name: 'sole male' },
      { id: 8, type: 'tag', name: 'full color' },
    ]);

    assert.deepEqual(classified.artists, ['minamoto']);
    assert.equal(classified.circle, 'minamoto club');
    assert.deepEqual(classified.parodies, ['original']);
    assert.deepEqual(classified.languages, ['English']);
    assert.deepEqual(classified.flatTags, ['milf', 'sole male', 'full color']);
    assert.deepEqual(classified.namespacedTags.female, ['milf']);
    assert.deepEqual(classified.namespacedTags.male, ['sole male']);
    assert.deepEqual(classified.namespacedTags.other, ['full color']);
  });
});

describe('MangaDexSourcer chapter deduplication', () => {
  it('deduplicates chapter feed entries with English preference and numeric chapter sorting', () => {
    const chapters = MangaDexSourcer.deduplicateChapters([
      {
        id: 'ch-10-en',
        attributes: {
          volume: '2',
          chapter: '10',
          title: 'Ten',
          translatedLanguage: 'en',
          pages: 20,
          publishAt: '2024-03-01T00:00:00Z',
        },
      },
      {
        id: 'ch-2-ja',
        attributes: {
          volume: '1',
          chapter: '2',
          title: '第二話',
          translatedLanguage: 'ja',
          pages: 18,
          publishAt: '2024-01-10T00:00:00Z',
        },
      },
      {
        id: 'ch-1-en',
        attributes: {
          volume: '1',
          chapter: '1',
          title: 'Prologue',
          translatedLanguage: 'en',
          pages: 24,
          publishAt: '2024-01-01T00:00:00Z',
        },
      },
      {
        id: 'ch-2-en',
        attributes: {
          volume: '1',
          chapter: '2',
          title: 'Chapter Two',
          translatedLanguage: 'en',
          pages: 18,
          publishAt: '2024-01-12T00:00:00Z',
        },
        relationships: [{ id: 'grp-1', type: 'scanlation_group', attributes: { name: 'ScanTeam' } }],
      },
    ]);

    assert.equal(chapters.length, 3);
    assert.deepEqual(
      chapters.map((c) => c.chapterNumber),
      ['1', '2', '10']
    );
    assert.equal(chapters[1].language, 'English');
    assert.equal(chapters[1].title, 'Chapter Two');
    assert.equal(chapters[1].scanlationGroup, 'ScanTeam');
    assert.equal(chapters[1].sourceUrl, 'https://mangadex.org/chapter/ch-2-en');
  });
});

describe('MasterClient 5-source priority synthesis & MangaDot auto-fill', () => {
  it('enforces DLsite > E-Hentai > MangaUpdates > nhentai > MangaDex priority and merges alt titles, IDs, and chapters', async () => {
    const master = new MasterClient(new TitleParser());

    // Register out of order to prove MasterClient sorts by priority 1..5
    master.registerSourcer(
      new StubSourcer('mangadex', 5, {
        sourceName: 'mangadex',
        sourceUrl: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92',
        identifiers: {
          mangaDexId: '801513ba-a712-498c-8f57-cae55b38cc92',
          mangaUpdatesId: '999999', // Should yield to MangaUpdates (priority 3)
          anilistId: '30002',
        },
        titleNative: 'MD Native',
        titleEnglish: 'MD English Title',
        altTitles: ['MD Scanlation Alias', 'Shared Alias'],
        artists: ['MD Artist'],
        description: 'MangaDex English synopsis',
        ageRating: 'R18',
        publicationStatus: 'Ongoing',
        originalLanguage: 'ja',
        coverUrl: 'https://uploads.mangadex.org/covers/md.jpg',
        tags: ['fantasy'],
        series: {
          relatedWorks: [],
          externalChapters: [
            {
              id: 'md-ch-1',
              source: 'mangadex',
              volume: '1',
              chapterNumber: '1',
              title: 'Opening Act',
              language: 'English',
              pageCount: 25,
              sourceUrl: 'https://mangadex.org/chapter/md-ch-1',
            },
          ],
        },
        confidence: 0.9,
      })
    );

    master.registerSourcer(
      new StubSourcer('nhentai', 4, {
        sourceName: 'nhentai',
        sourceUrl: 'https://nhentai.net/g/555111/',
        identifiers: { nhentaiId: '555111' },
        titleNative: 'NH Native',
        titleEnglish: 'NH English Title',
        altTitles: ['NH Pretty Title'],
        artists: ['NH Artist'],
        description: '',
        ageRating: 'R18',
        coverUrl: 'https://t3.nhentai.net/galleries/123/cover.jpg',
        tags: ['full color'],
        namespacedTags: { male: [], female: [], mixed: [], other: ['full color'] },
        confidence: 0.9,
      })
    );

    master.registerSourcer(
      new StubSourcer('mangaupdates', 3, {
        sourceName: 'mangaupdates',
        sourceUrl: 'https://www.mangaupdates.com/series/njeqwry/sample',
        identifiers: { mangaUpdatesId: '51239621230' },
        titleNative: 'MU Native',
        titleEnglish: 'MU Official Title',
        altTitles: ['MU Scanlation Title', 'Shared Alias'],
        artists: ['MU Artist'],
        description: 'MangaUpdates authoritative English synopsis',
        descriptionEnglish: 'MangaUpdates authoritative English synopsis',
        ageRating: 'R18',
        publicationStatus: 'Completed',
        originalLanguage: 'ja',
        coverUrl: 'https://cdn.mangaupdates.com/image/sample.jpg',
        tags: ['milf'],
        confidence: 0.95,
      })
    );

    master.registerSourcer(
      new StubSourcer('e-hentai', 2, {
        sourceName: 'e-hentai',
        sourceUrl: 'https://e-hentai.org/g/4117167/74486f0b1e/',
        identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
        titleNative: 'EH Native',
        titleEnglish: 'EH English Title',
        artists: ['EH Artist'],
        description: '',
        ageRating: 'R18',
        coverUrl: 'https://ehgt.org/sample.jpg',
        tags: ['gyaru'],
        namespacedTags: { male: [], female: ['gyaru'], mixed: [], other: [] },
        confidence: 0.95,
      })
    );

    master.registerSourcer(
      new StubSourcer('dlsite', 1, {
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ999001.html',
        identifiers: { dlsiteId: 'RJ999001' },
        titleNative: 'DLsite 公式タイトル',
        circle: 'DLsite Circle',
        artists: ['DLsite Artist'],
        description: 'DLsite native description',
        ageRating: 'R18',
        coverUrl: 'https://img.dlsite.jp/sample.jpg',
        tags: ['巨乳'],
        confidence: 1.0,
      })
    );

    const metadata = await master.process('[DLsite Artist] Sample Work [RJ999001]');

    // Priority order assertions: DLsite(1) > E-Hentai(2) > MangaUpdates(3) > nhentai(4) > MangaDex(5)
    assert.deepEqual(
      metadata.sourcerResponses?.map((r) => r.sourceName),
      ['dlsite', 'e-hentai', 'mangaupdates', 'nhentai', 'mangadex']
    );
    assert.equal(metadata.title.native, 'DLsite 公式タイトル');
    assert.equal(metadata.title.english, 'EH English Title');
    assert.equal(metadata.coverUrl, 'https://img.dlsite.jp/sample.jpg');
    // DLsite description ALWAYS takes priority over MangaUpdates/MangaDex when DLsite provides one
    assert.equal(metadata.description.native, 'DLsite native description');
    assert.equal(metadata.description.english, undefined);
    assert.equal(metadata.identifiers.dlsiteId, 'RJ999001');
    assert.equal(metadata.identifiers.ehGalleryId, '4117167');
    assert.equal(metadata.identifiers.mangaUpdatesId, '51239621230'); // Priority 3 beats Priority 5
    assert.equal(metadata.identifiers.nhentaiId, '555111');
    assert.equal(metadata.identifiers.mangaDexId, '801513ba-a712-498c-8f57-cae55b38cc92');
    assert.equal(metadata.identifiers.anilistId, '30002');
    assert.equal(metadata.publicationStatus, 'Completed'); // Priority 3 beats Priority 5
    assert.equal(metadata.originalLanguage, 'ja');

    // Alt titles & MangaDex chapters surfaced
    assert.ok(metadata.title.altTitles?.includes('MU Scanlation Title'));
    assert.ok(metadata.title.altTitles?.includes('NH Pretty Title'));
    assert.ok(metadata.title.altTitles?.includes('MD Scanlation Alias'));
    assert.equal(metadata.series.externalChapters?.length, 1);
    assert.equal(metadata.series.externalChapters?.[0].title, 'Opening Act');

    // MangaDot draft auto-fill assertions
    const { draft } = buildMangaDotDraftFromMetadata(metadata);
    assert.equal(draft.mangaupdates_id, '51239621230');
    assert.equal(draft.anilist_id, '30002');
    assert.equal(draft.status, 'Completed');
    assert.equal(draft.country_of_origin, 'JP');
    assert.ok(draft.description.startsWith('DLsite native description\n\nSources:\n'));
    assert.ok(
      draft.description.includes(
        '- DLsite: https://www.dlsite.com/maniax/work/=/product_id/RJ999001.html'
      )
    );
    assert.ok(draft.description.includes('- E-Hentai: https://e-hentai.org/g/4117167/74486f0b1e/'));
    assert.equal(draft.description.includes('nhentai.net'), false);
    assert.equal(draft.description.includes('mangadex.org'), false);
    assert.equal(draft.description.includes('mangaupdates.com'), false);
    assert.ok(draft.description.includes('| Category | Genre |\n| --- | --- |'));
    assert.ok(draft.description.includes('| Female |'));
    assert.ok(draft.alt_titles.includes('MU Scanlation Title'));
    assert.ok(draft.alt_titles.includes('MD Scanlation Alias'));
    assert.ok(draft.genres.includes('Adult'));
    assert.ok(draft.genres.includes('MILF'));
    assert.ok(draft.genres.includes('Gyaru'));
  });

  it('always translates DLsite native description instead of using MangaUpdates, and falls back only when DLsite has no description', async () => {
    const masterWithDlsite = new MasterClient(new TitleParser());
    masterWithDlsite.setTranslator({
      name: 'stub-translator',
      translateToEnglish: async (text) => `Translated: ${text}`,
    });
    masterWithDlsite.registerSourcer(
      new StubSourcer('dlsite', 1, {
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ777001.html',
        identifiers: { dlsiteId: 'RJ777001' },
        titleNative: 'DLsite 作品',
        artists: ['Minamoto'],
        description: 'DLsite公式の日本語説明文です。',
        ageRating: 'R18',
        tags: [],
        confidence: 1.0,
      })
    );
    masterWithDlsite.registerSourcer(
      new StubSourcer('mangaupdates', 3, {
        sourceName: 'mangaupdates',
        sourceUrl: 'https://www.mangaupdates.com/series/njeqwry/sample',
        identifiers: { mangaUpdatesId: '51239621230' },
        titleNative: 'MU Title',
        titleEnglish: 'MU Title',
        artists: ['Minamoto'],
        description: 'MangaUpdates English description',
        descriptionEnglish: 'MangaUpdates English description',
        ageRating: 'R18',
        tags: [],
        confidence: 0.9,
      })
    );

    const withDlsite = await masterWithDlsite.process('[Minamoto] Sample [RJ777001]');
    assert.equal(withDlsite.description.native, 'DLsite公式の日本語説明文です。');
    assert.equal(withDlsite.description.english, 'Translated: DLsite公式の日本語説明文です。');

    // When DLsite has NO description, fall back to MangaUpdates
    const masterFallback = new MasterClient(new TitleParser());
    masterFallback.registerSourcer(
      new StubSourcer('dlsite', 1, {
        sourceName: 'dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ777002.html',
        identifiers: { dlsiteId: 'RJ777002' },
        titleNative: 'DLsite Empty Desc',
        artists: ['Minamoto'],
        description: '',
        ageRating: 'R18',
        tags: [],
        confidence: 1.0,
      })
    );
    masterFallback.registerSourcer(
      new StubSourcer('mangaupdates', 3, {
        sourceName: 'mangaupdates',
        sourceUrl: 'https://www.mangaupdates.com/series/njeqwry/sample',
        identifiers: { mangaUpdatesId: '51239621230' },
        titleNative: 'MU Title',
        titleEnglish: 'MU Title',
        artists: ['Minamoto'],
        description: 'MangaUpdates fallback English description',
        descriptionEnglish: 'MangaUpdates fallback English description',
        ageRating: 'R18',
        tags: [],
        confidence: 0.9,
      })
    );

    const fallback = await masterFallback.process('[Minamoto] Sample [RJ777002]');
    assert.equal(fallback.description.english, 'MangaUpdates fallback English description');
  });

  it('deduplicates overlapping 5-source artist listings in exact priority order', () => {
    const merged = ArtistCatalogAggregator.mergeListings(
      [
        {
          source: 'mangadex',
          sourceId: '801513ba-a712-498c-8f57-cae55b38cc92',
          title: 'Midnight Shrine',
          url: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92',
          language: 'English',
          authors: ['Minamoto'],
          tags: ['fantasy'],
          identifiers: { mangaDexId: '801513ba-a712-498c-8f57-cae55b38cc92' },
        },
        {
          source: 'nhentai',
          sourceId: '512345',
          title: '[Minamoto] Midnight Shrine [English]',
          url: 'https://nhentai.net/g/512345/',
          coverUrl: 'https://t3.nhentai.net/galleries/512/cover.jpg',
          language: 'English',
          authors: ['minamoto'],
          tags: ['milf'],
          identifiers: { nhentaiId: '512345' },
        },
        {
          source: 'mangaupdates',
          sourceId: '51239621230',
          title: 'Midnight Shrine',
          url: 'https://www.mangaupdates.com/series/njeqwry/midnight-shrine',
          coverUrl: 'https://cdn.mangaupdates.com/image/shrine.jpg',
          language: 'English',
          authors: ['Minamoto'],
          tags: ['ecchi'],
          identifiers: { mangaUpdatesId: '51239621230' },
        },
      ],
      'Minamoto'
    );

    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].sources, ['mangaupdates', 'nhentai', 'mangadex']);
    assert.equal(merged[0].coverUrl, 'https://cdn.mangaupdates.com/image/shrine.jpg');
    assert.equal(merged[0].identifiers.mangaUpdatesId, '51239621230');
    assert.equal(merged[0].identifiers.nhentaiId, '512345');
    assert.equal(merged[0].identifiers.mangaDexId, '801513ba-a712-498c-8f57-cae55b38cc92');
    assert.ok(merged[0].resolveInput.includes('nh:512345'));
    assert.ok(merged[0].resolveInput.includes('mangaupdates.com/series/njeqwry/midnight-shrine'));
    assert.ok(merged[0].resolveInput.includes('mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92'));
  });

  it('rejects short-title false-positive substring matches across MangaUpdates, nhentai, and MangaDex', () => {
    for (const scoreFn of [scoreMangaUpdatesTitle, scoreNHentaiTitle, scoreMangaDexTitle]) {
      // Unrelated short title must NOT match longer query
      assert.ok(scoreFn('Fubinna Elf', 'Elf') < 0.65);
      // Exact short title still matches 1.0
      assert.equal(scoreFn('Elf', 'Elf'), 1);
      // Substantial substring match still succeeds
      assert.ok(
        scoreFn(
          'Tsuma ni Damatte Sokubaikai',
          'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta'
        ) >= 0.85
      );
    }
  });

  it('skips already-exhausted sourcers during ArtistCatalogAggregator Load More pagination', async () => {
    const calls: string[] = [];

    const mockDlsite = {
      searchByCreator: async () => {
        calls.push('dlsite');
        return { sourceName: 'dlsite' as const, status: 'ok' as const, durationMs: 1, items: [], hasMore: false };
      },
    } as unknown as DLsiteSourcer;

    const mockEhentai = {
      searchByCreator: async () => {
        calls.push('e-hentai');
        return {
          sourceName: 'e-hentai' as const,
          status: 'ok' as const,
          durationMs: 1,
          items: [
            {
              source: 'e-hentai' as const,
              sourceId: '999/abc',
              title: 'Page Two Work',
              url: 'https://e-hentai.org/g/999/abc/',
              language: 'English',
              authors: ['Minamoto'],
              tags: [],
              identifiers: { ehGalleryId: '999', ehGalleryToken: 'abc' },
            },
          ],
          hasMore: false,
        };
      },
    } as unknown as EHentaiSourcer;

    const mockMu = {
      searchByCreator: async () => {
        calls.push('mangaupdates');
        return { sourceName: 'mangaupdates' as const, status: 'ok' as const, durationMs: 1, items: [], hasMore: false };
      },
    } as unknown as MangaUpdatesSourcer;

    const mockNh = {
      searchByCreator: async () => {
        calls.push('nhentai');
        return { sourceName: 'nhentai' as const, status: 'ok' as const, durationMs: 1, items: [], hasMore: false };
      },
    } as unknown as NHentaiSourcer;

    const mockMd = {
      searchByCreator: async () => {
        calls.push('mangadex');
        return { sourceName: 'mangadex' as const, status: 'ok' as const, durationMs: 1, items: [], hasMore: false };
      },
    } as unknown as MangaDexSourcer;

    const aggregator = new ArtistCatalogAggregator(
      mockDlsite,
      mockEhentai,
      mockMu,
      mockNh,
      mockMd
    );

    const page2 = await aggregator.searchArtistWorks('Minamoto', {
      isLoadMore: true,
      ehNext: '3237677',
      nhPage: 2,
    });

    assert.deepEqual(calls.sort(), ['e-hentai', 'nhentai']);
    assert.equal(page2.entries.length, 1);
    assert.deepEqual(
      page2.sourcers.map((s) => s.sourceName),
      ['e-hentai', 'nhentai']
    );
  });
});
