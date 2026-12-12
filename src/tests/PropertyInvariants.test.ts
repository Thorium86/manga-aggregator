import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { performance } from 'node:perf_hooks';
import { TitleParser } from '../modules/parsers/TitleParser.ts';
import { normalizeCoreTitle } from '../modules/aggregators/ArtistCatalogAggregator.ts';
import { parseChapterSpan } from '../modules/compiler/parseChapterSpan.ts';
import { linkEditionsIntoSeries, scoreSameWork } from '../modules/compiler/linker.ts';
import { makeFixtureEdition } from '../eval/labels.ts';

const titleArb = fc.string({ minLength: 0, maxLength: 140 });

const editionArb = fc.record({
  source: fc.constantFrom('dlsite' as const, 'e-hentai' as const, 'nhentai' as const),
  sourceId: fc.integer({ min: 100000, max: 999999 }).map(String),
  title: fc.constantFrom(
    '放課後の秘密',
    '[CircleA (Artist1)] After School Secret',
    '[CircleB (Artist2)] Summer Days Ch. 1',
    '[CircleB (Artist2)] Summer Days Ch. 2',
    '星空のカフェ♡',
    '[Artist3] Midnight Library [English]',
    '[Artist1] After School Secret [Chinese]'
  ),
  language: fc.constantFrom('Japanese', 'English', 'Chinese'),
  artist: fc.constantFrom('Artist1', 'Artist2', 'Artist3', 'Minamoto'),
  circle: fc.constantFrom('CircleA', 'CircleB', 'StudioC'),
  pageCount: fc.integer({ min: 12, max: 160 }),
});

describe('Workstream A5 — Property-Based & Algebraic Invariants', () => {
  const parser = new TitleParser();

  it('TitleParser.parse never throws and stays well under latency budget on arbitrary strings', () => {
    fc.assert(
      fc.property(titleArb, (raw) => {
        const t0 = performance.now();
        const parsed = parser.parse(raw);
        const dt = performance.now() - t0;
        assert.equal(typeof parsed.cleanTitle, 'string');
        assert.ok(Array.isArray(parsed.flags));
        assert.ok(dt < 50, `TitleParser took ${dt.toFixed(2)}ms on input length ${raw.length}`);
      }),
      { numRuns: 200, seed: 42 }
    );
  });

  it('normalizeCoreTitle is idempotent on arbitrary strings', () => {
    fc.assert(
      fc.property(titleArb, (raw) => {
        const once = normalizeCoreTitle(raw);
        const twice = normalizeCoreTitle(once);
        assert.equal(twice, once);
      }),
      { numRuns: 200, seed: 101 }
    );
  });

  it('parseChapterSpan always maintains start <= end and confidence in [0, 1]', () => {
    const chapterishArb = fc.oneof(
      titleArb,
      fc.tuple(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 1, max: 50 })).map(
        ([a, b]) => `[Artist] Test Series Ch. ${a}-${b}`
      ),
      fc.integer({ min: 1, max: 99 }).map((n) => `シリーズ Vol.${n} 第${n}話`)
    );

    fc.assert(
      fc.property(chapterishArb, (raw) => {
        const span = parseChapterSpan(raw);
        assert.ok(span.confidence >= 0 && span.confidence <= 1);
        if (span.start !== undefined && span.end !== undefined) {
          assert.ok(
            span.start <= span.end,
            `Expected start (${span.start}) <= end (${span.end}) for "${raw}"`
          );
        }
      }),
      { numRuns: 200, seed: 77 }
    );
  });

  it('scoreSameWork is symmetric and self-score is never cannotLink', () => {
    fc.assert(
      fc.property(editionArb, editionArb, (rawA, rawB) => {
        const a = makeFixtureEdition({
          source: rawA.source,
          sourceId: rawA.source === 'dlsite' ? `RJ${rawA.sourceId}` : rawA.sourceId,
          title: rawA.title,
          language: rawA.language,
          authors: [rawA.artist],
          circle: rawA.circle,
          pageCount: rawA.pageCount,
        });
        const b = makeFixtureEdition({
          source: rawB.source,
          sourceId: rawB.source === 'dlsite' ? `RJ${rawB.sourceId}` : rawB.sourceId,
          title: rawB.title,
          language: rawB.language,
          authors: [rawB.artist],
          circle: rawB.circle,
          pageCount: rawB.pageCount,
        });

        const ab = scoreSameWork(a, b);
        const ba = scoreSameWork(b, a);
        assert.ok(
          Math.abs(ab.score - ba.score) < 1e-9,
          `Asymmetric score: ab=${ab.score}, ba=${ba.score}`
        );
        assert.equal(ab.linked, ba.linked);
        assert.equal(ab.cannotLink, ba.cannotLink);

        const self = scoreSameWork(a, a);
        assert.equal(self.cannotLink, false);
        assert.ok(self.score >= 0.72, `Expected self-score >= 0.72, got ${self.score}`);
      }),
      { numRuns: 100, seed: 314 }
    );
  });

  it('linkEditionsIntoSeries produces the same work partitions regardless of input permutation', () => {
    const baseEditions = [
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ500001',
        title: '放課後の約束',
        authors: ['Minamoto'],
        pageCount: 32,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '500001',
        title: '[Minamoto] Houkago no Yakusoku [English]',
        titleNative: '[Minamoto] 放課後の約束',
        language: 'English',
        authors: ['Minamoto'],
        pageCount: 33,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '500002',
        title: '[Minamoto] Crimson Garden Ch. 1',
        language: 'English',
        authors: ['Minamoto'],
        pageCount: 24,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '500003',
        title: '[Minamoto] Crimson Garden Ch. 2',
        language: 'English',
        authors: ['Minamoto'],
        pageCount: 26,
      }),
      makeFixtureEdition({
        source: 'nhentai',
        sourceId: '500004',
        title: '[Minamoto] Crimson Garden Ch. 1 [Chinese]',
        language: 'Chinese',
        authors: ['Minamoto'],
        pageCount: 24,
      }),
    ];

    const partitionSignature = (editions: typeof baseEditions): string => {
      const compiled = linkEditionsIntoSeries(editions);
      return compiled.works
        .map((w) => w.editions.map((e) => e.editionKey).sort().join('+'))
        .sort()
        .join('|');
    };

    const baselineSig = partitionSignature(baseEditions);

    fc.assert(
      fc.property(fc.shuffledSubarray(baseEditions, { minLength: baseEditions.length, maxLength: baseEditions.length }), (perm) => {
        assert.equal(partitionSignature(perm), baselineSig);
      }),
      { numRuns: 40, seed: 2026 }
    );
  });
});
