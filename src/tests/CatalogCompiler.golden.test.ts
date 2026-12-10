import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import type { ArtistCatalogListing } from '../core/types.ts';
import type { RecordedCatalogFixture } from '../modules/compiler/fixtureRecorder.ts';
import { recordArtistCatalogFixture } from '../modules/compiler/fixtureRecorder.ts';
import { compileCatalog } from '../modules/compiler/compileCatalog.ts';
import { adaptCompiledCatalog } from '../modules/compiler/adapter.ts';
import { parseChapterSpan } from '../modules/compiler/parseChapterSpan.ts';
import { extractEdition } from '../modules/compiler/extractEdition.ts';
import { scoreSameWork } from '../modules/compiler/linker.ts';
import { loadArtistOverrides, saveArtistOverrides } from '../modules/compiler/overrideStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.resolve(__dirname, 'fixtures', 'catalog');

interface GoldenExpectedSpec {
  fixture: string;
  baselineDuplicates: number;
  expectedSeriesCount: number;
  expectedSeries: Array<{
    baseTitleIncludes: string;
    mustContainSourceIds: string[];
    mustExcludeSourceIds: string[];
    expectedIndividualChapterNumbers: number[];
    expectedCh00Languages: string[];
    maxCh00PerLanguage: number;
    expectedPlaceholderChapterNumbers: number[];
    expectedBundleCountMin: number;
  }>;
}

function loadGoldenFixture(name: string): {
  fixture: RecordedCatalogFixture;
  expected: GoldenExpectedSpec;
} {
  const fixturePath = path.join(FIXTURES_DIR, `${name}.json`);
  const expectedPath = path.join(FIXTURES_DIR, `${name}.expected.json`);
  return {
    fixture: JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as RecordedCatalogFixture,
    expected: JSON.parse(fs.readFileSync(expectedPath, 'utf8')) as GoldenExpectedSpec,
  };
}

describe('CatalogCompiler — Golden Fixture Metrics & Gates (Phase 0 + 4a)', () => {
  for (const fixtureName of ['minamoto', 'hatake_no_oniku']) {
    it(`meets golden metrics (0 wrong merges, 0 order errors, duplicates < baseline) for ${fixtureName}`, () => {
      const { fixture, expected } = loadGoldenFixture(fixtureName);
      const listings = fixture.discoveries.flatMap((d) => d.items);

      const compiled = compileCatalog(listings, { queryCreator: fixture.query });
      const { seriesGroups } = adaptCompiledCatalog(compiled, fixture.query);

      let wrongMerges = 0;
      let chapterOrderErrors = 0;

      // Check series count and per-series invariants
      assert.equal(
        seriesGroups.length,
        expected.expectedSeriesCount,
        `Expected ${expected.expectedSeriesCount} series for ${fixtureName}, got ${seriesGroups.length}: ${seriesGroups.map((s) => s.baseTitle).join(', ')}`
      );

      for (const spec of expected.expectedSeries) {
        const series = seriesGroups.find((s) =>
          s.baseTitle.toLowerCase().includes(spec.baseTitleIncludes.toLowerCase())
        );
        assert.ok(series, `Missing expected series containing "${spec.baseTitleIncludes}"`);

        const allSeriesSourceIds = new Set<string>();
        for (const ch of series.chapters) {
          for (const ed of ch.entry.editions) allSeriesSourceIds.add(ed.sourceId);
        }
        for (const b of series.bundles ?? []) {
          for (const ed of b.entry.editions) allSeriesSourceIds.add(ed.sourceId);
        }

        for (const reqId of spec.mustContainSourceIds) {
          assert.ok(
            allSeriesSourceIds.has(reqId),
            `Series "${series.baseTitle}" missing expected sourceId ${reqId}`
          );
        }
        for (const bannedId of spec.mustExcludeSourceIds) {
          if (allSeriesSourceIds.has(bannedId)) {
            wrongMerges += 1;
          }
          assert.ok(
            !allSeriesSourceIds.has(bannedId),
            `Series "${series.baseTitle}" should have excluded superseded/wrong sourceId ${bannedId}`
          );
        }

        // Individual chapter numbering & strict ascending order check
        const individualNums = series.chapters
          .filter((c) => c.chapterKind !== 'compilation')
          .map((c) => c.chapterNumber ?? 0);
        for (let i = 1; i < individualNums.length; i++) {
          if (individualNums[i] < individualNums[i - 1]) {
            chapterOrderErrors += 1;
          }
        }
        assert.deepEqual(individualNums, spec.expectedIndividualChapterNumbers);

        // Ch. 00 deduplication gate: at most 1 uploadable Ch. 00 per series per language
        const ch00Rows = series.chapters.filter((c) => c.chapterKind === 'compilation');
        const ch00CountByLang = new Map<string, number>();
        for (const row of ch00Rows) {
          assert.equal(row.chapterNumberText, '00');
          assert.equal(row.chapterTitle, 'COMPLETE EDITION');
          assert.equal(row.ch00Eligible, true);
          assert.equal(row.selectedForCh00, true);
          for (const lang of row.entry.languages) {
            ch00CountByLang.set(lang, (ch00CountByLang.get(lang) ?? 0) + 1);
          }
        }
        for (const [lang, count] of ch00CountByLang.entries()) {
          assert.ok(
            count <= spec.maxCh00PerLanguage,
            `Series "${series.baseTitle}" has ${count} Ch. 00 rows for ${lang} (max ${spec.maxCh00PerLanguage})`
          );
        }
        const actualCh00Langs = Array.from(ch00CountByLang.keys()).sort();
        assert.deepEqual(actualCh00Langs, [...spec.expectedCh00Languages].sort());

        // Placeholder chapters inferred from bundle spans
        const placeholderNums = (series.placeholders ?? []).map((p) => p.chapterNumber);
        assert.deepEqual(placeholderNums, spec.expectedPlaceholderChapterNumbers);

        // Bundle strip count
        assert.ok(
          (series.bundles ?? []).length >= spec.expectedBundleCountMin,
          `Expected at least ${spec.expectedBundleCountMin} bundles on "${series.baseTitle}"`
        );
      }

      // Compute duplicate works metric (repeated individual chapter numbers inside any series)
      let duplicateWorks = 0;
      for (const s of seriesGroups) {
        const seenMainNums = new Set<number>();
        for (const ch of s.chapters) {
          if (ch.chapterKind === 'main' && ch.chapterNumber !== undefined) {
            if (seenMainNums.has(ch.chapterNumber)) duplicateWorks += 1;
            seenMainNums.add(ch.chapterNumber);
          }
        }
      }

      assert.equal(wrongMerges, 0, 'Golden gate failed: zero wrong merges required');
      assert.equal(chapterOrderErrors, 0, 'Golden gate failed: zero chapter order errors required');
      assert.ok(
        duplicateWorks < expected.baselineDuplicates,
        `Golden gate failed: duplicateWorks (${duplicateWorks}) must be strictly below baseline (${expected.baselineDuplicates})`
      );
    });
  }
});

describe('CatalogCompiler — 4 PDF Reproduction Cases & Architectural Rules', () => {
  it('Repro 1: bridges cross-script editions transitively via union-find without losing links', () => {
    const listings: ArtistCatalogListing[] = [
      {
        source: 'dlsite',
        sourceId: 'RJ700001',
        title: '夜の授業',
        titleNative: '夜の授業',
        url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ700001.html',
        language: 'Japanese',
        pageCount: 30,
        authors: ['みな本'],
        tags: [],
        identifiers: { dlsiteId: 'RJ700001' },
      },
      {
        source: 'nhentai',
        sourceId: '700001',
        title: '[Minamoto] Night Lesson [English]',
        titleEnglish: '[Minamoto] Night Lesson [English]',
        url: 'https://nhentai.net/g/700001/',
        language: 'English',
        pageCount: 30,
        authors: ['minamoto'],
        tags: [],
        identifiers: { nhentaiId: '700001' },
      },
      // Arrives LAST: bridges both Japanese native title and English title!
      {
        source: 'e-hentai',
        sourceId: '700001/abcdef1234',
        title: '[Minamoto] Yoru no Jugyou | Night Lesson [English]',
        titleNative: '[みな本] 夜の授業',
        titleEnglish: '[Minamoto] Yoru no Jugyou | Night Lesson [English]',
        url: 'https://e-hentai.org/g/700001/abcdef1234/',
        language: 'English',
        pageCount: 30,
        authors: ['minamoto'],
        tags: [],
        identifiers: { ehGalleryId: '700001', ehGalleryToken: 'abcdef1234' },
      },
    ];

    const compiled = compileCatalog(listings);
    assert.equal(compiled.works.length, 1);
    assert.equal(compiled.works[0].editions.length, 3);
    assert.equal(compiled.series.length, 1);
  });

  it('Repro 2: separates official compilations (Ch. 00 eligible) from ongoing ranges (not Ch. 00) and keeps Ch. 1-2 distinct from Ch. 1-3', () => {
    const compSpan = parseChapterSpan('Night Shift 総集編');
    assert.equal(compSpan.kind, 'compilation');
    assert.equal(compSpan.bundleKind, 'official-compilation');
    assert.equal(compSpan.ch00Eligible, true);

    const range12 = parseChapterSpan('Night Shift Ch. 1-2 [Ongoing]');
    assert.equal(range12.kind, 'range');
    assert.equal(range12.start, 1);
    assert.equal(range12.end, 2);
    assert.equal(range12.ongoing, true);
    assert.equal(range12.bundleKind, 'ongoing-range');
    assert.equal(range12.ch00Eligible, false);

    const range13 = parseChapterSpan('Night Shift Ch. 1-3 [Ongoing]');
    assert.equal(range13.kind, 'range');
    assert.equal(range13.start, 1);
    assert.equal(range13.end, 3);
    assert.equal(range13.ch00Eligible, false);

    // Distinct ranges must NEVER merge into one work
    const ed12 = extractEdition({
      source: 'e-hentai',
      sourceId: '10/aaaaaaaaaa',
      title: 'Night Shift Ch. 1-2 [Ongoing]',
      url: 'https://e-hentai.org/g/10/aaaaaaaaaa/',
      language: 'English',
      authors: ['Artist'],
      tags: [],
      identifiers: { ehGalleryId: '10', ehGalleryToken: 'aaaaaaaaaa' },
    });
    const ed13 = extractEdition({
      source: 'e-hentai',
      sourceId: '11/bbbbbbbbbb',
      title: 'Night Shift Ch. 1-3 [Ongoing]',
      url: 'https://e-hentai.org/g/11/bbbbbbbbbb/',
      language: 'English',
      authors: ['Artist'],
      tags: [],
      identifiers: { ehGalleryId: '11', ehGalleryToken: 'bbbbbbbbbb' },
    });
    const link = scoreSameWork(ed12, ed13);
    assert.equal(link.cannotLink, true);
    assert.equal(link.linked, false);
  });

  it('Repro 3: protects Day 365 and 100% while recognizing sequels 続・ and 2nd', () => {
    const day365 = parseChapterSpan('Day 365');
    assert.equal(day365.hasExplicitMarker, false);
    assert.equal(day365.baseTitle, 'Day 365');

    const pct = parseChapterSpan('Sweet Love 100%');
    assert.equal(pct.hasExplicitMarker, false);
    assert.equal(pct.baseTitle, 'Sweet Love 100%');

    const zoku = parseChapterSpan('続・僕の彼女');
    assert.equal(zoku.hasExplicitMarker, true);
    assert.equal(zoku.baseTitle, '僕の彼女');
    assert.equal(zoku.start, 2);

    const ordinal = parseChapterSpan('Summer Secret 2nd');
    assert.equal(ordinal.hasExplicitMarker, true);
    assert.equal(ordinal.baseTitle, 'Summer Secret');
    assert.equal(ordinal.start, 2);
  });

  it('Repro 4: drops superseded E-Hentai versions using parent_gid / first_gid / current_gid', () => {
    const listings: ArtistCatalogListing[] = [
      {
        source: 'e-hentai',
        sourceId: '500/aaaaaaaaaa',
        title: '[Artist] Secret Room [English]',
        url: 'https://e-hentai.org/g/500/aaaaaaaaaa/',
        language: 'English',
        authors: ['Artist'],
        tags: [],
        firstGid: '500',
        currentGid: '502',
        identifiers: { ehGalleryId: '500', ehGalleryToken: 'aaaaaaaaaa' },
      },
      {
        source: 'e-hentai',
        sourceId: '502/bbbbbbbbbb',
        title: '[Artist] Secret Room [English]',
        url: 'https://e-hentai.org/g/502/bbbbbbbbbb/',
        language: 'English',
        authors: ['Artist'],
        tags: [],
        parentGid: '500',
        firstGid: '500',
        currentGid: '502',
        identifiers: { ehGalleryId: '502', ehGalleryToken: 'bbbbbbbbbb' },
      },
    ];

    const compiled = compileCatalog(listings);
    assert.equal(compiled.supersededDroppedCount, 1);
    assert.equal(compiled.works.length, 1);
    assert.equal(compiled.works[0].editions.length, 1);
    assert.equal(compiled.works[0].editions[0].sourceId, '502/bbbbbbbbbb');
  });

  it('persists manual merge/split overrides to disk and confines fixture paths safely', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-compiler-test-'));
    try {
      saveArtistOverrides(
        'Minamoto',
        'artist',
        { forcedMerges: [['RJ1', 'RJ2']], forcedSplits: ['EH-999'] },
        tmpDir
      );
      const reloaded = loadArtistOverrides('Minamoto', 'artist', tmpDir);
      assert.deepEqual(reloaded.forcedMerges, [['RJ1', 'RJ2']]);
      assert.deepEqual(reloaded.forcedSplits, ['EH-999']);

      const recorded = recordArtistCatalogFixture('../evil/../../Minamoto', 'artist', [], tmpDir);
      assert.ok(recorded.filePath.startsWith(path.resolve(tmpDir) + path.sep));
      assert.ok(fs.existsSync(recorded.filePath));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
