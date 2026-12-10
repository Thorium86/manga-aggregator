import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { inferScanlator } from '../modules/parsers/ScanlatorInferrer.ts';
import {
  extractDLsiteProductSummary,
  selectDLsiteEnglishDescription,
} from '../modules/sourcers/DLsiteSourcer.ts';
import { MasterClient } from '../core/MasterClient.ts';
import { TitleParser } from '../modules/parsers/TitleParser.ts';
import { buildSeriesCanonicalMetadata } from '../modules/aggregators/ChapterResolver.ts';
import {
  SynopsisTranslator,
  splitJapaneseLineIntoChunks,
} from '../modules/normalizers/SynopsisTranslator.ts';
import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
  ISourcerModule,
  ITranslatorModule,
  ParsedQuery,
  SourcerResult,
} from '../core/types.ts';

function makeMockSourcer(
  name: string,
  priority: number,
  result: Partial<SourcerResult> | null
): ISourcerModule {
  return {
    name,
    priority,
    canHandle: () => true,
    resolve: async (_query: ParsedQuery) => {
      if (!result) return null;
      return {
        sourceName: name,
        sourceUrl: result.sourceUrl || `https://example.com/${name}/1`,
        confidence: result.confidence ?? 0.95,
        identifiers: result.identifiers ?? {},
        titleNative: result.titleNative ?? 'サンプル作品',
        titleEnglish: result.titleEnglish,
        circle: result.circle,
        artists: result.artists ?? ['Minamoto'],
        description: result.description ?? '',
        descriptionEnglish: result.descriptionEnglish,
        releaseDate: result.releaseDate,
        ageRating: result.ageRating ?? 'R18',
        coverUrl: result.coverUrl,
        tags: result.tags ?? [],
      };
    },
  };
}

describe('ScanlatorInferrer per-chapter inference', () => {
  it('extracts bracketed scanlator group while ignoring circle, artist, event, and format flags', () => {
    const res = inferScanlator({
      rawTitle:
        '(C104) [Hatake no Oniku (Minamoto)] Sample Work Title [English] [Digital] [B.E.C. Scans]',
      artists: ['Minamoto'],
      circles: ['Hatake no Oniku'],
      language: 'en',
    });

    assert.equal(res.inferredName, 'B.E.C. Scans');
    assert.equal(res.source, 'title-bracket');
    assert.ok(res.candidates.some((c) => c.name === 'B.E.C. Scans'));
  });

  it('extracts curly-brace scanlator credits with high priority', () => {
    const res = inferScanlator({
      rawTitle: '[Minamoto] Summer Memories [English] {Koushoku} [Decensored]',
      artists: ['Minamoto'],
      language: 'en',
    });

    assert.equal(res.inferredName, 'Koushoku');
    assert.equal(res.source, 'title-bracket');
  });

  it('extracts explicit "Translated by ..." / "TL by ..." credit phrases', () => {
    const res = inferScanlator({
      rawTitle: '[Minamoto] Night Shift (Translated by Team Moonlight) [English]',
      artists: ['Minamoto'],
      language: 'en',
    });

    assert.equal(res.inferredName, 'Team Moonlight');
    assert.equal(res.source, 'credit');
  });

  it('detects official English publishers cleanly', () => {
    const fakku = inferScanlator({
      rawTitle: '[Minamoto] After School Lesson (FAKKU)',
      artists: ['Minamoto'],
      language: 'en',
    });
    assert.equal(fakku.inferredName, 'FAKKU');
    assert.equal(fakku.source, 'official');

    const irodori = inferScanlator({
      rawTitle: '[Minamoto] Cozy Cafe [Irodori Comics]',
      artists: ['Minamoto'],
      language: 'en',
    });
    assert.equal(irodori.inferredName, 'Irodori Comics');
    assert.equal(irodori.source, 'official');
  });

  it('returns undefined (needs review) when only artist, circle, magazine, language, and format flags exist', () => {
    const res = inferScanlator({
      rawTitle:
        '(C103) [Studio Sakura (Minamoto)] Midnight Story (Comic Kairakuten 2024-05) [English] [Digital] [Uncensored] [x3200]',
      artists: ['Minamoto'],
      circles: ['Studio Sakura'],
      language: 'en',
    });

    assert.equal(res.inferredName, undefined);
    assert.equal(res.candidates.length, 0);
  });

  it('uses uploader fallback for translated works but skips (Disowned) and Japanese raws', () => {
    const valid = inferScanlator({
      rawTitle: '[Minamoto] Uncredited Translation [English]',
      artists: ['Minamoto'],
      uploader: 'MochiTL',
      language: 'en',
    });
    assert.equal(valid.inferredName, 'MochiTL');
    assert.equal(valid.source, 'uploader');

    const disowned = inferScanlator({
      rawTitle: '[Minamoto] Uncredited Translation [English]',
      artists: ['Minamoto'],
      uploader: '(Disowned)',
      language: 'en',
    });
    assert.equal(disowned.inferredName, undefined);

    const jpRaw = inferScanlator({
      rawTitle: '[みな本] サンプル作品 [DL版]',
      artists: ['みな本'],
      uploader: 'RawUploader99',
      language: 'ja',
    });
    assert.equal(jpRaw.inferredName, undefined);
  });

  it('infers scanlator from local CBZ filename and internal chapter folder name', () => {
    const fromCbz = inferScanlator({
      cbzFilename: '[Minamoto] Sample Work [English] [Starlight Scans].cbz',
      cbzChapterFolder: 'Chapter 01',
      artists: ['Minamoto'],
      language: 'en',
    });
    assert.equal(fromCbz.inferredName, 'Starlight Scans');
    assert.equal(fromCbz.source, 'cbz-name');

    const fromFolder = inferScanlator({
      cbzFilename: 'volume_bundle.cbz',
      cbzChapterFolder: 'Ch 02 - After Hours {DawnTL}',
      language: 'en',
    });
    assert.equal(fromFolder.inferredName, 'DawnTL');
    assert.equal(fromFolder.source, 'cbz-name');
  });
});

describe('DLsite multi-line description extraction & teaser protection', () => {
  it('collects all sibling .work_parts_area blocks without stopping at the first block', () => {
    const html = `
      <div class="work_parts_container">
        <div class="work_parts type_text">
          <div class="work_parts_area">
            <p>第一段落のあらすじテキストです。</p>
          </div>
        </div>
        <div class="work_parts type_image">
          <img src="sample.jpg" alt="sample" />
        </div>
        <div class="work_parts type_text">
          <div class="work_parts_area">
            <p>第二段落のキャラクター紹介です。<br>改行も含まれます。</p>
          </div>
        </div>
        <div class="work_parts type_text">
          <div class="work_parts_area">
            <p>第三段落の収録内容：全32ページ。</p>
          </div>
        </div>
      </div>
    `;
    const $ = cheerio.load(html);
    const extracted = extractDLsiteProductSummary($);

    assert.ok(extracted.includes('第一段落のあらすじテキストです。'));
    assert.ok(extracted.includes('第二段落のキャラクター紹介です。'));
    assert.ok(extracted.includes('改行も含まれます。'));
    assert.ok(extracted.includes('第三段落の収録内容：全32ページ。'));
    assert.ok(extracted.split('\n').length >= 4);
  });

  it('collects multiple sibling divs under modern section.c-productContent without truncating after div 1', () => {
    const html = `
      <section class="c-productContent">
        <div>第一ラインの見出し。</div>
        <div>第二ラインの本文解説です。</div>
        <div>第三ラインの特典情報です。</div>
      </section>
    `;
    const $ = cheerio.load(html);
    const extracted = extractDLsiteProductSummary($);

    assert.ok(extracted.includes('第一ラインの見出し。'));
    assert.ok(extracted.includes('第二ラインの本文解説です。'));
    assert.ok(extracted.includes('第三ラインの特典情報です。'));
  });

  it('rejects 1-line truncated enData.intro_s teaser when a fuller multi-line Japanese description exists', () => {
    const fullJp = [
      'これは第一段落の詳しい作品説明文です。主人公は古い館を訪れます。',
      '第二段落では登場人物たちの関係性と物語の展開が描かれます。',
      '第三段落ではフルカラー特典と書き下ろしエピローグについて説明します。',
    ].join('\n\n');

    const truncatedTeaser = selectDLsiteEnglishDescription(
      { intro_s: 'This is a short one-line teaser...' },
      fullJp
    );
    assert.equal(truncatedTeaser, undefined);

    const completeEn = [
      'This is the first paragraph of the full English synopsis describing the protagonist visiting an old manor.',
      'The second paragraph explains the character relationships and how the main story unfolds over the weekend.',
      'The third paragraph covers the full-color bonus pages and newly drawn epilogue included in this edition.',
    ].join('\n\n');
    const accepted = selectDLsiteEnglishDescription({ intro: completeEn }, fullJp);
    assert.equal(accepted, completeEn);
  });
});

describe('MasterClient & ChapterResolver MangaDex exclusion and full English translation', () => {
  it('excludes MangaDex completely from description creation and leaves summary blank when only MangaDex has text', async () => {
    const client = new MasterClient(new TitleParser());
    client.registerSourcer(
      makeMockSourcer('dlsite', 1, {
        identifiers: { dlsiteId: 'RJ999999' },
        description: '',
      })
    );
    client.registerSourcer(
      makeMockSourcer('mangadex', 5, {
        identifiers: { mangaDexId: '11111111-2222-3333-4444-555555555555' },
        description: 'Chapter 1: Release note only. Chapter 2: Coming soon.',
        descriptionEnglish: 'Chapter 1: Release note only. Chapter 2: Coming soon.',
      })
    );

    const meta = await client.process('RJ999999');
    assert.equal(meta.description.native, '');
    assert.equal(meta.description.english, undefined);
    assert.equal(meta.description.sourceName, undefined);
    assert.ok(!(meta.description.formatted || '').includes('Release note only'));
  });

  it('translates full multi-line Japanese DLsite description and ignores MangaDex description', async () => {
    const client = new MasterClient(new TitleParser());
    const jpMultiLine = '第一段落のストーリーです。\n\n第二段落の詳しい展開です。';
    let receivedForTranslation = '';

    const mockTranslator: ITranslatorModule = {
      name: 'mock-translator',
      translateToEnglish: async (text: string) => {
        receivedForTranslation = text;
        return 'First paragraph of the story.\n\nSecond paragraph with full details.';
      },
    };

    client.setTranslator(mockTranslator);
    client.registerSourcer(
      makeMockSourcer('dlsite', 1, {
        identifiers: { dlsiteId: 'RJ888888' },
        description: jpMultiLine,
      })
    );
    client.registerSourcer(
      makeMockSourcer('mangadex', 5, {
        identifiers: { mangaDexId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        description: 'Ch 1-3 chapter list on MangaDex',
        descriptionEnglish: 'Ch 1-3 chapter list on MangaDex',
      })
    );

    const meta = await client.process('RJ888888');
    assert.equal(receivedForTranslation, jpMultiLine);
    assert.equal(meta.description.sourceName, 'dlsite');
    assert.equal(meta.description.translatedFromNative, true);
    assert.equal(
      meta.description.english,
      'First paragraph of the story.\n\nSecond paragraph with full details.'
    );
    assert.ok(meta.description.formatted?.includes('First paragraph of the story.'));
    assert.ok(meta.description.formatted?.includes('Second paragraph with full details.'));
  });

  it('re-translates descriptionEnglish if it still contains Japanese/CJK characters', async () => {
    const client = new MasterClient(new TitleParser());
    client.setTranslator({
      name: 'mock-translator',
      translateToEnglish: async () => 'Clean full English translation without Japanese.',
    });
    client.registerSourcer(
      makeMockSourcer('mangaupdates', 3, {
        identifiers: { mangaUpdatesId: '12345' },
        description: 'Summary: これは日本語が残っている説明文です。',
        descriptionEnglish: 'Summary: これは日本語が残っている説明文です。',
      })
    );

    const meta = await client.process('mu:12345');
    assert.equal(meta.description.english, 'Clean full English translation without Japanese.');
    assert.equal(meta.description.translatedFromNative, true);
  });

  it('buildSeriesCanonicalMetadata skips MangaDex-only chapter descriptions and picks eligible non-MangaDex description', () => {
    const entry1: ArtistCatalogEntry = {
      id: 'entry-1',
      coreTitleKey: 'core:test',
      displayTitle: 'Test Series Ch. 1',
      coverUrl: 'https://example.com/1.jpg',
      releaseDate: '2025-01-01',
      sources: ['mangadex'],
      languages: ['English'],
      identifiers: { mangaDexId: 'md-1' },
      creators: { artists: ['Minamoto'] },
      previewTags: ['Adult', 'Hentai', 'Doujinshi'],
      previewNamespacedTags: { male: [], female: [], mixed: [], other: [] },
      editions: [],
      resolveInput: 'https://mangadex.org/title/md-1',
    };
    const entry2: ArtistCatalogEntry = {
      ...entry1,
      id: 'entry-2',
      displayTitle: 'Test Series Ch. 2',
      sources: ['dlsite'],
      identifiers: { dlsiteId: 'RJ777777' },
      resolveInput: 'RJ777777',
    };

    const series: ArtistSeriesGroup = {
      id: 'series:entry-1',
      baseTitle: 'Test Series',
      coverUrl: 'https://example.com/1.jpg',
      releaseDate: '2025-01-01',
      latestReleaseDate: '2025-02-01',
      sources: ['dlsite', 'mangadex'],
      languages: ['English'],
      creators: { artists: ['Minamoto'] },
      mergedTags: ['Adult', 'Hentai', 'Doujinshi'],
      mergedNamespacedTags: { male: [], female: [], mixed: [], other: [] },
      chapters: [
        {
          entryId: 'entry-1',
          entry: entry1,
          chapterKind: 'main',
          chapterNumber: 1,
          chapterLabel: 'Ch. 1',
          sortOrder: 1,
          isPrimary: true,
        },
        {
          entryId: 'entry-2',
          entry: entry2,
          chapterKind: 'main',
          chapterNumber: 2,
          chapterLabel: 'Ch. 2',
          sortOrder: 2,
          isPrimary: false,
        },
      ],
      primaryChapterId: 'entry-1',
      isMultiChapter: true,
      isManualGroup: false,
    };

    const mdOnlyMeta: CanonicalMetadata = {
      identifiers: { mangaDexId: 'md-1' },
      title: { display: 'Test Series Ch. 1', native: 'Test Series Ch. 1' },
      creators: { artists: ['Minamoto'] },
      description: {
        native: 'MangaDex chapter list only',
        english: 'MangaDex chapter list only',
        sourceName: 'mangadex',
      },
      releaseDate: '2025-01-01',
      ageRating: 'R18',
      coverUrl: 'https://example.com/1.jpg',
      taxonomies: {
        parodies: [],
        tags: ['Adult', 'Hentai', 'Doujinshi'],
        namespacedTags: { male: [], female: [], mixed: [], other: [] },
        nativeTags: [],
      },
      series: { chapters: [], relatedWorks: [] },
      sourceUrls: [{ source: 'mangadex', url: 'https://mangadex.org/title/md-1' }],
      sourcerResponses: [],
      parseContext: { rawInput: 'md-1', cleanTitle: 'Test Series', flags: [] },
      status: 'matched',
      errors: [],
    };

    const dlsiteMeta: CanonicalMetadata = {
      ...mdOnlyMeta,
      identifiers: { dlsiteId: 'RJ777777' },
      description: {
        native: '日本語のあらすじ',
        english: 'Full English description from DLsite.',
        sourceName: 'dlsite',
        translatedFromNative: true,
      },
      sourceUrls: [
        { source: 'dlsite', url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ777777.html' },
      ],
    };

    const synthesized = buildSeriesCanonicalMetadata(series, {
      'entry-1': { metadata: mdOnlyMeta, durationMs: 50 },
      'entry-2': { metadata: dlsiteMeta, durationMs: 80 },
    });

    assert.equal(synthesized.description.english, 'Full English description from DLsite.');
    assert.equal(synthesized.description.sourceName, 'dlsite');
    assert.equal(synthesized.description.translatedFromNative, true);

    // When ONLY entry-1 (MangaDex) is resolved, description must remain blank
    const mdOnlySynthesized = buildSeriesCanonicalMetadata(series, {
      'entry-1': { metadata: mdOnlyMeta, durationMs: 50 },
    });
    assert.equal(mdOnlySynthesized.description.native, '');
    assert.equal(mdOnlySynthesized.description.english, undefined);
  });
});

describe('Local ONNX SynopsisTranslator multi-line chunking and caching', () => {
  it('splits long Japanese lines on sentence and clause boundaries without losing content', () => {
    const shortLine = '短いあらすじです。';
    assert.deepEqual(splitJapaneseLineIntoChunks(shortLine, 180), [shortLine]);

    const longLine =
      '第一文は主人公が古びた洋館へ招待されるところから始まります。' +
      '第二文では魅力的なキャラクターたちが次々と登場します。' +
      '第三文は書き下ろしエピローグと特典イラストの詳しい説明です。';
    const chunks = splitJapaneseLineIntoChunks(longLine, 50);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks.every((c) => c.length <= 50));
    assert.ok(chunks.join('').includes('古びた洋館'));
    assert.ok(chunks.join('').includes('特典イラスト'));
  });

  it('preserves multi-line paragraphs, bullets, non-CJK lines, and caches repeat translations locally', async () => {
    const calls: string[] = [];
    const translator = new SynopsisTranslator({
      modelId: 'Xenova/opus-mt-ja-en',
      runner: async (chunk: string) => {
        calls.push(chunk);
        return `EN(${chunk})`;
      },
    });

    const status = translator.getStatus();
    assert.equal(status.engine, 'local-onnx');
    assert.equal(status.ready, true);

    // Pure English text skips runner completely
    const englishPass = await translator.translateToEnglish('Already English summary.');
    assert.equal(englishPass, 'Already English summary.');
    assert.equal(calls.length, 0);

    const input = [
      '第一段落の説明です。',
      '',
      '・フルカラー特典付き',
      '※全32ページ収録',
      'Bonus Track: Digital Edition',
    ].join('\n');

    const translated = await translator.translateToEnglish(input);
    assert.equal(
      translated,
      [
        'EN(第一段落の説明です。)',
        '',
        '- EN(フルカラー特典付き)',
        'Note: EN(全32ページ収録)',
        'Bonus Track: Digital Edition',
      ].join('\n')
    );
    assert.equal(calls.length, 3);

    // Second call with identical text hits cache without invoking runner
    const cached = await translator.translateToEnglish(input);
    assert.equal(cached, translated);
    assert.equal(calls.length, 3);
  });
});

