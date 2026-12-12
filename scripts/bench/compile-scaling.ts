import { performance } from 'node:perf_hooks';
import type { ArtistCatalogListing } from '../../src/core/types.ts';
import { compileCatalog } from '../../src/modules/compiler/compileCatalog.ts';
import { extractEdition } from '../../src/modules/compiler/extractEdition.ts';
import { scoreSameWork } from '../../src/modules/compiler/linker.ts';
import { TitleParser } from '../../src/modules/parsers/TitleParser.ts';

function generateSyntheticCatalog(count: number): ArtistCatalogListing[] {
  const listings: ArtistCatalogListing[] = [];
  const sources = ['dlsite', 'e-hentai', 'nhentai', 'mangaupdates', 'mangadex'] as const;
  const languages = ['Japanese', 'English', 'Chinese', 'Korean'] as const;
  const workCount = Math.max(1, Math.floor(count / 3));

  for (let i = 0; i < count; i++) {
    const workIdx = i % workCount;
    const chapterNum = (workIdx % 6) + 1;
    const seriesIdx = Math.floor(workIdx / 6);
    const source = sources[i % sources.length];
    const lang = languages[i % languages.length];
    const rj = `RJ${String(100000 + workIdx).padStart(6, '0')}`;
    const baseJp = `放課後シリーズ${seriesIdx}`;
    const baseEn = `After School Series ${seriesIdx}`;

    listings.push({
      source,
      sourceId: source === 'dlsite' ? rj : `${500000 + i}`,
      title:
        source === 'dlsite'
          ? `${baseJp} 第${chapterNum}話`
          : `[BenchCircle (BenchArtist)] ${baseEn} Ch. ${chapterNum} [${lang}]`,
      titleNative: `${baseJp} 第${chapterNum}話`,
      titleEnglish: `${baseEn} Ch. ${chapterNum}`,
      url: `https://example.org/${source}/${i}`,
      language: lang,
      authors: ['BenchArtist'],
      circle: 'BenchCircle',
      parodies: ['original'],
      tags: ['schoolgirl uniform', 'sole female', 'sole male'],
      pageCount: 24 + (workIdx % 12),
      releaseDate: `2024-${String((seriesIdx % 12) + 1).padStart(2, '0')}-15`,
      identifiers:
        source === 'dlsite'
          ? { dlsiteId: rj }
          : source === 'e-hentai'
            ? { ehGalleryId: `${500000 + i}` }
            : { nhentaiId: `${500000 + i}` },
    });
  }

  return listings;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function runBenchmarks(): void {
  const sizes = [12, 100, 300, 600, 1200];
  console.log('# Performance Benchmark — Manga Metadata Hub\n');
  console.log('## 1. compileCatalog Scaling');
  console.log('| Editions | Works | Series | Time (ms) | Editions/sec |');
  console.log('| ---: | ---: | ---: | ---: | ---: |');

  for (const n of sizes) {
    const listings = generateSyntheticCatalog(n);
    const t0 = performance.now();
    const compiled = compileCatalog(listings, { queryCreator: 'BenchArtist' });
    const elapsed = performance.now() - t0;
    const rate = elapsed > 0 ? Math.round((n / elapsed) * 1000) : n;
    console.log(
      `| ${n} | ${compiled.works.length} | ${compiled.series.length} | ${elapsed.toFixed(1)} | ${rate} |`
    );
  }

  // TitleParser p99 budget (< 1.0 ms)
  const parser = new TitleParser();
  const sampleTitles = [
    '(C104) [TestCircle (TestArtist)] 放課後の秘密レッスン♡ Ch. 3 [English] [ScanGroup] [Digital] [RJ01234567].cbz',
    'https://e-hentai.org/g/2984721/a1b2c3d4e5/',
    '[Circle (Artist)] Very Long Manga Title With (Parody) [Chinese] [Uncensored] Vol. 2 Ch. 12-15',
  ];
  const parseLatencies: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const input = sampleTitles[i % sampleTitles.length];
    const t0 = performance.now();
    parser.parse(input);
    parseLatencies.push(performance.now() - t0);
  }
  parseLatencies.sort((a, b) => a - b);

  // scoreSameWork p99 budget (< 0.2 ms)
  const sampleEditions = generateSyntheticCatalog(60).map((l) => extractEdition(l));
  const scoreLatencies: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const a = sampleEditions[i % sampleEditions.length];
    const b = sampleEditions[(i * 7 + 3) % sampleEditions.length];
    const t0 = performance.now();
    scoreSameWork(a, b);
    scoreLatencies.push(performance.now() - t0);
  }
  scoreLatencies.sort((a, b) => a - b);

  console.log('\n## 2. Micro-Budgets (1,000 iterations)');
  console.log(
    `- \`TitleParser.parse\`: p50=${percentile(parseLatencies, 50).toFixed(4)}ms, p99=${percentile(parseLatencies, 99).toFixed(4)}ms (budget < 1.0ms)`
  );
  console.log(
    `- \`scoreSameWork\`: p50=${percentile(scoreLatencies, 50).toFixed(4)}ms, p99=${percentile(scoreLatencies, 99).toFixed(4)}ms (budget < 0.2ms)`
  );
}

runBenchmarks();
