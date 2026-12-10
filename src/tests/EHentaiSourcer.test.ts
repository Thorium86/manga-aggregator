import test from 'node:test';
import assert from 'node:assert/strict';
import { EHentaiSourcer } from '../modules/sourcers/EHentaiSourcer';
import { MasterClient } from '../core/MasterClient';
import { TitleParser } from '../modules/parsers/TitleParser';
import type { ISourcerModule, ParsedQuery, SourcerResult } from '../core/types';

test('EHentaiSourcer.canHandle validates gallery URLs and title queries', () => {
  const parser = new TitleParser();
  const sourcer = new EHentaiSourcer();

  assert.equal(sourcer.canHandle(parser.parse('https://e-hentai.org/g/4117167/74486f0b1e/')), true);
  assert.equal(
    sourcer.canHandle(
      parser.parse('[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]')
    ),
    true
  );
  assert.equal(
    sourcer.canHandle({
      rawInput: 'a',
      cleanTitle: 'a',
      flags: [],
    }),
    false
  );
  assert.equal(
    sourcer.canHandle({
      rawInput: 'bad-token',
      cleanTitle: '',
      ehGalleryId: '4117167',
      ehGalleryToken: 'not-hex',
      flags: [],
    }),
    false
  );
});

test('EHentaiSourcer.classifyTags splits male/female/mixed/other and builds stripped flat tags', () => {
  const classified = EHentaiSourcer.classifyTags([
    'artist:minamoto',
    'group:test circle',
    'parody:original',
    'language:english',
    'language:translated',
    'reclass:manga',
    'male:gyaru-oh',
    'female:milf',
    'female:netorare',
    'female:MILF',
    'mixed:ffm threesome',
    'other:full color',
    'character:heroine',
    'uncategorized tag',
  ]);

  assert.deepEqual(classified.artists, ['minamoto']);
  assert.equal(classified.circle, 'test circle');
  assert.deepEqual(classified.parodies, ['original']);
  assert.deepEqual(classified.namespacedTags.male, ['gyaru-oh']);
  assert.deepEqual(classified.namespacedTags.female, ['milf', 'netorare']);
  assert.deepEqual(classified.namespacedTags.mixed, ['ffm threesome']);
  assert.deepEqual(classified.namespacedTags.other, [
    'full color',
    'heroine',
    'uncategorized tag',
  ]);
  assert.deepEqual(classified.flatTags, [
    'gyaru-oh',
    'milf',
    'netorare',
    'ffm threesome',
    'full color',
    'heroine',
    'uncategorized tag',
  ]);
});

test('MasterClient prioritizes DLsite for core fields while merging E-Hentai namespaced and flat tags', async () => {
  const master = new MasterClient(new TitleParser());

  const dlsiteStub: ISourcerModule = {
    name: 'dlsite',
    priority: 1,
    canHandle: () => true,
    resolve: async (): Promise<SourcerResult> => ({
      sourceName: 'dlsite',
      sourceUrl: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
      confidence: 0.85,
      identifiers: { dlsiteId: 'BJ01067399' },
      titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
      circle: '出版社',
      artists: ['みな本'],
      description: 'DLsite native Japanese synopsis.',
      descriptionEnglish: 'DLsite English synopsis.',
      releaseDate: '2025-10-01',
      ageRating: 'R18',
      coverUrl: 'https://img.dlsite.jp/sample-cover.jpg',
      tags: ['人妻', '熟女', '寝取られ'],
    }),
  };

  const ehentaiStub: ISourcerModule = {
    name: 'e-hentai',
    priority: 2,
    canHandle: () => true,
    resolve: async (): Promise<SourcerResult> => ({
      sourceName: 'e-hentai',
      sourceUrl: 'https://e-hentai.org/g/4117167/74486f0b1e/',
      confidence: 1.0,
      identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
      titleNative: 'EH Fallback Title',
      titleEnglish: 'EH English Title',
      artists: ['minamoto'],
      description: '',
      releaseDate: '2025-11-12',
      ageRating: 'R18',
      coverUrl: 'https://ehgt.org/sample-thumb.jpg',
      tags: ['gyaru-oh', 'milf', 'cheating', 'sole female'],
      namespacedTags: {
        male: ['gyaru-oh'],
        female: ['milf', 'cheating', 'sole female'],
        mixed: [],
        other: ['mosaic censorship'],
      },
      parodies: ['original'],
    }),
  };

  // Register E-Hentai first to prove MasterClient sorts by priority
  master.registerSourcer(ehentaiStub);
  master.registerSourcer(dlsiteStub);

  const result = await master.process(
    '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]'
  );

  assert.equal(result.status, 'matched');
  assert.equal(result.title.display, 'EH English Title');
  assert.equal(result.title.english, 'EH English Title');
  assert.equal(result.title.native, '妻に黙って即売会に行くんじゃなかった【デジタル特装版】');
  assert.equal(result.coverUrl, 'https://img.dlsite.jp/sample-cover.jpg');
  assert.equal(result.description.english, 'DLsite English synopsis.');
  assert.equal(result.releaseDate, '2025-10-01');
  assert.equal(result.identifiers.dlsiteId, 'BJ01067399');
  assert.equal(result.identifiers.ehGalleryId, '4117167');

  // Namespaced tags include BOTH E-Hentai tags and DLsite normalized tags in their namespaces
  assert.deepEqual(result.taxonomies.namespacedTags.male, ['gyaru-oh']);
  assert.deepEqual(result.taxonomies.namespacedTags.female, [
    'milf',
    'cheating',
    'sole female',
    'married woman',
    'netorare (ntr)',
  ]);
  assert.deepEqual(result.taxonomies.namespacedTags.mixed, []);
  assert.deepEqual(result.taxonomies.namespacedTags.other, ['mosaic censorship']);

  // Merged flat tags start with Adult, Hentai, Doujinshi followed by all combined deduplicated tags
  assert.deepEqual(result.taxonomies.tags.slice(0, 3), ['Adult', 'Hentai', 'Doujinshi']);
  assert.ok(result.taxonomies.tags.includes('married woman'));
  assert.ok(result.taxonomies.tags.includes('milf'));
  assert.ok(result.taxonomies.tags.includes('gyaru-oh'));
  assert.ok(result.taxonomies.tags.includes('cheating'));
  assert.ok(result.taxonomies.tags.includes('mosaic censorship'));
  assert.equal(
    result.taxonomies.tags.filter((t) => t === 'milf').length,
    1,
    'Duplicate tags across DLsite and E-Hentai must be deduplicated in flat tags'
  );

  // Native Japanese tags preserved from DLsite
  assert.deepEqual(result.taxonomies.nativeTags, ['人妻', '熟女', '寝取られ']);

  // Individual sourcer responses preserved in priority order for verification
  assert.equal(result.sourcerResponses.length, 2);
  assert.equal(result.sourcerResponses[0].sourceName, 'dlsite');
  assert.equal(result.sourcerResponses[0].status, 'matched');
  assert.equal(result.sourcerResponses[0].result?.identifiers.dlsiteId, 'BJ01067399');
  assert.equal(result.sourcerResponses[1].sourceName, 'e-hentai');
  assert.equal(result.sourcerResponses[1].status, 'matched');
  assert.equal(result.sourcerResponses[1].result?.identifiers.ehGalleryId, '4117167');
});

test('MasterClient falls back to E-Hentai cleanly for direct gallery URLs', async () => {
  const master = new MasterClient(new TitleParser());

  const dlsiteSkip: ISourcerModule = {
    name: 'dlsite',
    priority: 1,
    canHandle: (q: ParsedQuery) => Boolean(q.workCode || q.cleanTitle.length >= 2),
    resolve: async () => null,
  };

  const ehentaiDirect: ISourcerModule = {
    name: 'e-hentai',
    priority: 2,
    canHandle: (q: ParsedQuery) => Boolean(q.ehGalleryId && q.ehGalleryToken),
    resolve: async (q: ParsedQuery): Promise<SourcerResult> => ({
      sourceName: 'e-hentai',
      sourceUrl: `https://e-hentai.org/g/${q.ehGalleryId}/${q.ehGalleryToken}/`,
      confidence: 1.0,
      identifiers: {
        ehGalleryId: q.ehGalleryId!,
        ehGalleryToken: q.ehGalleryToken!,
      },
      titleNative: 'Direct Gallery JP',
      titleEnglish: 'Direct Gallery EN',
      artists: ['minamoto'],
      description: '',
      releaseDate: '2025-11-12',
      ageRating: 'R18',
      coverUrl: 'https://ehgt.org/direct-thumb.jpg',
      tags: ['milf', 'cheating'],
      namespacedTags: {
        male: [],
        female: ['milf', 'cheating'],
        mixed: [],
        other: [],
      },
    }),
  };

  master.registerSourcer(dlsiteSkip);
  master.registerSourcer(ehentaiDirect);

  const result = await master.process('https://e-hentai.org/g/4117167/74486f0b1e/');

  assert.equal(result.status, 'matched');
  assert.equal(result.title.display, 'Direct Gallery EN');
  assert.equal(result.coverUrl, 'https://ehgt.org/direct-thumb.jpg');
  assert.equal(result.identifiers.ehGalleryId, '4117167');
  assert.deepEqual(result.taxonomies.namespacedTags.female, ['milf', 'cheating']);
  assert.deepEqual(result.taxonomies.tags, ['Adult', 'Hentai', 'Doujinshi', 'milf', 'cheating']);

  assert.equal(result.sourcerResponses.length, 2);
  assert.equal(result.sourcerResponses[0].sourceName, 'dlsite');
  assert.equal(result.sourcerResponses[0].status, 'skipped');
  assert.equal(result.sourcerResponses[1].sourceName, 'e-hentai');
  assert.equal(result.sourcerResponses[1].status, 'matched');
});

test('MasterClient omits Adult/Hentai/Doujinshi prefix on explicit All Ages entries', async () => {
  const master = new MasterClient(new TitleParser());
  master.registerSourcer({
    name: 'dlsite',
    priority: 1,
    canHandle: () => true,
    resolve: async () => ({
      sourceName: 'dlsite',
      sourceUrl: 'https://www.dlsite.com/home/work/=/product_id/RJ000001.html',
      confidence: 1.0,
      identifiers: { dlsiteId: 'RJ000001' },
      titleNative: 'All Ages Sample',
      artists: ['Sample'],
      description: '',
      ageRating: 'All Ages',
      tags: ['ファンタジー', '日常'],
    }),
  });

  const result = await master.process('[Sample] All Ages Sample [RJ000001]');
  assert.deepEqual(result.taxonomies.tags, ['fantasy', 'slice of life']);
  assert.deepEqual(result.taxonomies.namespacedTags.other, ['fantasy', 'slice of life']);
});
