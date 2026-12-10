import test from 'node:test';
import assert from 'node:assert/strict';
import { TagNormalizer } from '../modules/normalizers/TagNormalizer';
import { ArchiveInspector } from '../modules/inspectors/ArchiveInspector';
import { MasterClient } from '../core/MasterClient';
import { TitleParser } from '../modules/parsers/TitleParser';
import type { ISourcerModule, ParsedQuery, SourcerResult } from '../core/types';

test('TagNormalizer maps Japanese tags to canonical English while preserving native tags', () => {
  const { englishTags, nativeTags } = TagNormalizer.normalize([
    'エルフ',
    '巨乳',
    '褐色',
    '催眠',
    'フルカラー',
    'Original',
    '未知タグ',
  ]);

  assert.deepEqual(englishTags, [
    'elf',
    'big breasts',
    'dark skin',
    'hypnosis',
    'full color',
    'original',
  ]);
  assert.deepEqual(nativeTags, [
    'エルフ',
    '巨乳',
    '褐色',
    '催眠',
    'フルカラー',
    'Original',
    '未知タグ',
  ]);
});

test('ArchiveInspector segments clumped archive by internal subdirectories (Strategy 1)', () => {
  const inspector = new ArchiveInspector();
  const entries = [
    '__MACOSX/Chapter 01 - The Forest/._001.jpg',
    'Chapter 01 - The Forest/001.jpg',
    'Chapter 01 - The Forest/002.jpg',
    'Chapter 01 - The Forest/010.jpg',
    'Chapter 02 - The Cave/001.png',
    'Chapter 02 - The Cave/002.png',
    'ComicInfo.xml',
  ];

  const chapters = inspector.segmentEntries(entries);
  assert.equal(chapters.length, 2);
  assert.deepEqual(chapters[0], {
    chapterIndex: 1,
    chapterNumber: 1,
    name: 'Chapter 01 - The Forest',
    startPage: 0,
    endPage: 2,
    pageCount: 3,
  });
  assert.deepEqual(chapters[1], {
    chapterIndex: 2,
    chapterNumber: 2,
    name: 'Chapter 02 - The Cave',
    startPage: 3,
    endPage: 4,
    pageCount: 2,
  });
});

test('ArchiveInspector segments flat archive by chapter filename prefixes (Strategy 2)', () => {
  const inspector = new ArchiveInspector();
  const entries = [
    'ch01_001.jpg',
    'ch01_002.jpg',
    'ch02_001.jpg',
    'ch02_002.jpg',
    'ch02_003.jpg',
    'ch2.5_001.webp',
  ];

  const chapters = inspector.segmentEntries(entries);
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].chapterNumber, 1);
  assert.equal(chapters[0].pageCount, 2);
  assert.equal(chapters[1].chapterNumber, 2);
  assert.equal(chapters[1].startPage, 2);
  assert.equal(chapters[1].endPage, 4);
  assert.equal(chapters[2].chapterNumber, 2.5);
  assert.equal(chapters[2].startPage, 5);
  assert.equal(chapters[2].endPage, 5);
});

test('ArchiveInspector falls back to single unified chapter for unsegmented one-shots (Strategy 3)', () => {
  const inspector = new ArchiveInspector();
  const chapters = inspector.segmentEntries(['001.jpg', '002.jpg', '003.jpg', 'notes.txt']);
  assert.equal(chapters.length, 1);
  assert.deepEqual(chapters[0], {
    chapterIndex: 1,
    name: 'Complete',
    startPage: 0,
    endPage: 2,
    pageCount: 3,
  });
});

test('MasterClient synthesizes normalized English tags, native tags, internal chapters, and series graph', async () => {
  const stubSourcer: ISourcerModule = {
    name: 'stub-dlsite',
    priority: 1,
    canHandle: () => true,
    async resolve(query: ParsedQuery): Promise<SourcerResult> {
      return {
        sourceName: 'stub-dlsite',
        sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ294126.html',
        confidence: 1.0,
        identifiers: { dlsiteId: query.workCode || 'RJ294126' },
        titleNative: '不憫なエルフの受難記',
        titleEnglish: 'The Sorrows of an Elf',
        circle: 'Alice no Takarabako',
        artists: ['Alice'],
        description: 'Sample synopsis',
        tags: ['エルフ', '巨乳', '褐色', '催眠', 'フルカラー'],
        series: {
          seriesId: '99123',
          seriesName: 'エルフの受難記シリーズ',
          currentOrder: 1,
          totalInSeries: 2,
          relatedWorks: [
            {
              relationship: 'subsequent',
              workCode: 'RJ301290',
              title: '不憫なエルフの受難記 2',
              order: 2,
              sourceUrl: 'https://www.dlsite.com/maniax/work/=/product_id/RJ301290.html',
            },
          ],
        },
      };
    },
  };

  const client = new MasterClient(new TitleParser());
  client.registerSourcer(stubSourcer);

  const result = await client.process('[Alice no Takarabako (Alice)] Clumped [RJ294126].cbz', {
    internalChapters: [
      { chapterIndex: 1, chapterNumber: 1, name: 'Chapter 01', startPage: 0, endPage: 24, pageCount: 25 },
      { chapterIndex: 2, chapterNumber: 2, name: 'Chapter 02', startPage: 25, endPage: 52, pageCount: 28 },
    ],
  });

  assert.equal(result.status, 'matched');
  assert.deepEqual(result.taxonomies.tags, [
    'Adult',
    'Hentai',
    'Doujinshi',
    'elf',
    'big breasts',
    'dark skin',
    'hypnosis',
    'full color',
  ]);
  assert.deepEqual(result.taxonomies.namespacedTags.female, [
    'elf',
    'big breasts',
    'dark skin',
    'hypnosis',
  ]);
  assert.deepEqual(result.taxonomies.namespacedTags.other, ['full color']);
  assert.deepEqual(result.taxonomies.nativeTags, ['エルフ', '巨乳', '褐色', '催眠', 'フルカラー']);
  assert.equal(result.series.seriesName, 'エルフの受難記シリーズ');
  assert.equal(result.series.currentOrder, 1);
  assert.equal(result.series.chapters.length, 2);
  assert.equal(result.series.relatedWorks.length, 1);
  assert.equal(result.series.relatedWorks[0].workCode, 'RJ301290');
  assert.equal(result.series.relatedWorks[0].relationship, 'subsequent');
});

test('MasterClient translates native Japanese synopsis to English via registered translator', async () => {
  const stubSourcer: ISourcerModule = {
    name: 'stub-dlsite',
    priority: 1,
    canHandle: () => true,
    async resolve(): Promise<SourcerResult> {
      return {
        sourceName: 'stub-dlsite',
        sourceUrl: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
        confidence: 1.0,
        identifiers: { dlsiteId: 'BJ01067399' },
        titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
        artists: ['みな本'],
        description: 'みな本が描く人妻同人シリーズが待望のコミック化！',
        tags: ['人妻'],
      };
    },
  };

  const client = new MasterClient(new TitleParser());
  client.registerSourcer(stubSourcer);
  client.setTranslator({
    name: 'stub-translator',
    async translateToEnglish() {
      return 'The long-awaited comic adaptation of Minamoto’s married-woman doujin series!';
    },
  });

  const result = await client.process(
    '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]'
  );

  assert.equal(
    result.description.english,
    'The long-awaited comic adaptation of Minamoto’s married-woman doujin series!'
  );
  assert.equal(result.description.native, 'みな本が描く人妻同人シリーズが待望のコミック化！');
});
