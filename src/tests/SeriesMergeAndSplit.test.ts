import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ChapterGroupingOverrides,
  NamespacedTags,
} from '../core/types.ts';
import type { PipelineChapterDraft } from '../modules/pipeline/types.ts';
import { groupEntriesIntoSeries } from '../modules/aggregators/ChapterResolver.ts';
import {
  loadArtistOverrides,
  saveArtistOverrides,
} from '../modules/compiler/overrideStore.ts';
import {
  applyMergeWindowPlan,
  autoRenumberLaneChapters,
  buildInitialMergeLanes,
  computeMergeImpactSummary,
  moveAllChaptersToLane,
  moveChapterBetweenLanes,
  reorderLaneChapter,
  resolveSeriesCustomization,
  restoreDiscardedEntries,
  sortLaneChapters,
} from '../modules/pipeline/SeriesMergePlanner.ts';
import {
  applyUniversalChapterSplit,
  buildNextSplitProposal,
  migrateSplitsAcrossMerge,
  revertUniversalChapterSplit,
  suggestNextSplitChapterNumber,
  validateSplitProposals,
} from '../modules/pipeline/ChapterSplitManager.ts';

function emptyNs(): NamespacedTags {
  return { male: [], female: [], mixed: [], other: [] };
}

function makeListing(
  overrides: Partial<ArtistCatalogListing> & Pick<ArtistCatalogListing, 'source' | 'sourceId' | 'title'>
): ArtistCatalogListing {
  return {
    source: overrides.source,
    sourceId: overrides.sourceId,
    title: overrides.title,
    url: overrides.url ?? 'https://nhentai.net/g/100001/',
    coverUrl: overrides.coverUrl,
    language: overrides.language ?? 'English',
    authors: overrides.authors ?? ['ArtistA'],
    tags: overrides.tags ?? [],
    identifiers: overrides.identifiers ?? {},
  };
}

function makeEntry(overrides: Partial<ArtistCatalogEntry> & { id: string; displayTitle: string }): ArtistCatalogEntry {
  return {
    id: overrides.id,
    coreTitleKey: overrides.coreTitleKey ?? overrides.displayTitle.toLowerCase(),
    displayTitle: overrides.displayTitle,
    coverUrl: overrides.coverUrl ?? null,
    releaseDate: overrides.releaseDate ?? null,
    sources: overrides.sources ?? ['nhentai'],
    languages: overrides.languages ?? ['English'],
    identifiers: overrides.identifiers ?? {},
    creators: overrides.creators ?? { artists: ['ArtistA'] },
    pageCount: overrides.pageCount ?? 32,
    previewTags: overrides.previewTags ?? [],
    previewNamespacedTags: emptyNs(),
    editions: overrides.editions ?? [
      makeListing({
        source: 'nhentai',
        sourceId: overrides.id,
        title: overrides.displayTitle,
        coverUrl: overrides.coverUrl ?? undefined,
      }),
    ],
    resolveInput: overrides.resolveInput ?? overrides.displayTitle,
  };
}

describe('SeriesMergePlanner & Extended Overrides', () => {
  it('supports cross-series chapter switching, cover aggregation, chronological sort, and one-click auto-renumber', () => {
    const e1 = makeEntry({
      id: 'e1',
      displayTitle: 'Moonlit Cafe Ch. 3',
      releaseDate: '2024-09-10',
      coverUrl: 'https://img.example.com/c1.jpg',
    });
    const e2 = makeEntry({
      id: 'e2',
      displayTitle: 'Moonlit Cafe Ch. 1',
      releaseDate: '2024-03-01',
      coverUrl: 'https://img.example.com/c2.jpg',
    });
    const e3 = makeEntry({
      id: 'e3',
      displayTitle: 'Starlight Bonus',
      releaseDate: '2024-06-15',
      coverUrl: 'https://img.example.com/c3.jpg',
    });
    const e4 = makeEntry({
      id: 'e4',
      displayTitle: 'Starlight Sketchbook',
      releaseDate: '2024-12-01',
      coverUrl: 'https://img.example.com/c4.jpg',
    });

    const initialGroups = groupEntriesIntoSeries([e1, e2, e3, e4], {
      forcedMerges: [
        ['e1', 'e2'],
        ['e3', 'e4'],
      ],
      forcedSplits: [],
    });
    assert.equal(initialGroups.length, 2);

    const { lanes, allCoverOptions } = buildInitialMergeLanes(initialGroups);
    assert.equal(lanes.length, 2);
    assert.equal(allCoverOptions.length, 4);

    const moonlit = lanes.find((l) => l.chapters.some((c) => c.entryId === 'e1'))!;
    const starlight = lanes.find((l) => l.chapters.some((c) => c.entryId === 'e3'))!;

    // Move e3 dynamically from Starlight into Moonlit
    let nextLanes = moveChapterBetweenLanes(lanes, 'e3', starlight.id, moonlit.id);
    assert.equal(nextLanes.find((l) => l.id === moonlit.id)!.chapters.length, 3);
    assert.equal(nextLanes.find((l) => l.id === starlight.id)!.chapters.length, 1);

    // Chronological ascending sort keeps existing chapter numbers untouched!
    nextLanes = sortLaneChapters(nextLanes, moonlit.id, 'chronological-asc');
    const orderedIds = nextLanes.find((l) => l.id === moonlit.id)!.chapters.map((c) => c.entryId);
    assert.deepEqual(orderedIds, ['e2', 'e3', 'e1']);
    const numbersBeforeRenumber = nextLanes
      .find((l) => l.id === moonlit.id)!
      .chapters.map((c) => c.chapterNumber);
    assert.deepEqual(numbersBeforeRenumber, ['1', '1', '3']);

    // Manual reorder works without mutating numbers
    nextLanes = reorderLaneChapter(nextLanes, moonlit.id, 'e1', -1);
    assert.deepEqual(
      nextLanes.find((l) => l.id === moonlit.id)!.chapters.map((c) => c.entryId),
      ['e2', 'e1', 'e3']
    );

    // One-click Auto-Renumber assigns 1, 2, 3 in current order
    nextLanes = autoRenumberLaneChapters(nextLanes, moonlit.id);
    assert.deepEqual(
      nextLanes.find((l) => l.id === moonlit.id)!.chapters.map((c) => c.chapterNumber),
      ['1', '2', '3']
    );

    // Mark Starlight for deletion (with e4 still inside) and choose e3's cover for Moonlit
    nextLanes = nextLanes.map((l) =>
      l.id === starlight.id
        ? { ...l, disposition: 'delete' }
        : {
            ...l,
            selectedCoverUrl: 'https://img.example.com/c3.jpg',
            coverModified: true,
            customTitle: 'Moonlit Cafe Complete',
          }
    );

    const impact = computeMergeImpactSummary(nextLanes);
    assert.equal(impact.canApply, true);
    assert.equal(impact.keptWithChaptersCount, 1);
    assert.equal(impact.deletedSeriesCount, 1);
    assert.equal(impact.movedChapterCount, 1);
    assert.equal(impact.discardedChapterCount, 1);

    // Apply merge plan -> e4 is discarded, Moonlit keeps chosen cover, order, numbers & title
    const { nextOverrides, discardedCount } = applyMergeWindowPlan(
      { forcedMerges: [], forcedSplits: [] },
      nextLanes
    );
    assert.equal(discardedCount, 1);
    assert.deepEqual(nextOverrides.discardedEntryIds, ['e4']);

    const finalGroups = groupEntriesIntoSeries([e1, e2, e3, e4], nextOverrides);
    assert.equal(finalGroups.length, 1);
    assert.equal(finalGroups[0].baseTitle, 'Moonlit Cafe Complete');
    assert.equal(finalGroups[0].coverUrl, 'https://img.example.com/c3.jpg');
    assert.deepEqual(
      finalGroups[0].chapters.map((c) => c.entryId),
      ['e2', 'e1', 'e3']
    );
    assert.deepEqual(
      finalGroups[0].chapters.map((c) => c.chapterNumberText),
      ['1', '2', '3']
    );

    // Restoring discarded entries brings e4 back cleanly
    const restoredOverrides = restoreDiscardedEntries(nextOverrides);
    const restoredGroups = groupEntriesIntoSeries([e1, e2, e3, e4], restoredOverrides);
    assert.equal(restoredGroups.length, 2);
    assert.ok(restoredGroups.some((g) => g.chapters.some((c) => c.entryId === 'e4')));
  });

  it('moveAllChaptersToLane transfers all chapters and persists extended overrides safely on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-overrides-'));
    try {
      const a = makeEntry({ id: 'a1', displayTitle: 'Work A' });
      const b = makeEntry({ id: 'b1', displayTitle: 'Work B' });
      const groups = groupEntriesIntoSeries([a, b], { forcedMerges: [], forcedSplits: ['a1', 'b1'] });
      const { lanes } = buildInitialMergeLanes(groups);
      const moved = moveAllChaptersToLane(lanes, lanes[1].id, lanes[0].id);
      assert.equal(moved[0].chapters.length, 2);
      assert.equal(moved[1].chapters.length, 0);

      const rawOverrides: ChapterGroupingOverrides = {
        forcedMerges: [['a1', 'b1']],
        forcedSplits: [],
        discardedEntryIds: ['c9'],
        seriesCustomizations: {
          a1: {
            title: 'Custom Merged Series',
            coverUrl: 'https://cdn.example.com/cover.jpg',
            chapterOrder: ['b1', 'a1'],
            chapterNumbers: { b1: '1', a1: '2' },
          },
          bad: {
            coverUrl: 'javascript:alert(1)',
          },
        },
      };

      saveArtistOverrides('Test Artist', 'artist', rawOverrides, tmpDir);
      const reloaded = loadArtistOverrides('Test Artist', 'artist', tmpDir);

      assert.deepEqual(reloaded.forcedMerges, [['a1', 'b1']]);
      assert.deepEqual(reloaded.discardedEntryIds, ['c9']);
      const matched = resolveSeriesCustomization(['a1', 'b1'], reloaded.seriesCustomizations);
      assert.ok(matched);
      assert.equal(matched.title, 'Custom Merged Series');
      assert.equal(matched.coverUrl, 'https://cdn.example.com/cover.jpg');
      assert.deepEqual(matched.chapterOrder, ['b1', 'a1']);
      assert.deepEqual(matched.chapterNumbers, { b1: '1', a1: '2' });
      // Unsafe javascript: cover URL must be stripped
      assert.equal(resolveSeriesCustomization(['bad'], reloaded.seriesCustomizations), undefined);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('ChapterSplitManager (Universal Split & Reversible Backups)', () => {
  function makeDraft(id: string, chNum: string, pages: number): PipelineChapterDraft {
    return {
      id,
      chapterNumber: chNum,
      volume: '',
      title: `Chapter ${chNum}`,
      language: 'en',
      scanlationGroup: 'FAKKU',
      segments: [
        {
          id: `seg-${id}`,
          sourceType: 'nhentai',
          sourceId: '555000',
          sourceUrl: 'https://nhentai.net/g/555000/',
          title: `Gallery ${chNum}`,
          pageCount: pages,
          coverUrl: 'https://t.nhentai.net/galleries/555000/cover.jpg',
          probeStatus: 'ready',
        },
      ],
    };
  }

  it('suggestNextSplitChapterNumber & buildNextSplitProposal handle integers, decimals, and contiguous starts', () => {
    assert.equal(suggestNextSplitChapterNumber([], '2'), '2');
    assert.equal(suggestNextSplitChapterNumber([], '00'), '1');
    const row1 = { chapterNumber: '2', title: 'Ch 2', startPage: 1, endPage: 24, pageCount: 24 };
    const row2 = buildNextSplitProposal([row1], 50, '2');
    assert.equal(row2.chapterNumber, '3');
    assert.equal(row2.startPage, 25);
    assert.equal(row2.endPage, 50);
    assert.equal(row2.pageCount, 26);

    const decRow = { chapterNumber: '3.1', title: 'Ch 3.1', startPage: 1, endPage: 10, pageCount: 10 };
    assert.equal(suggestNextSplitChapterNumber([decRow]), '3.2');
  });

  it('validateSplitProposals denies missing remaining splits, leftover pages, and over/under limits', () => {
    const bad = validateSplitProposals(
      [{ chapterNumber: '', title: '', startPage: 10, endPage: 5, pageCount: 0 }],
      40
    );
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.length >= 2);

    // Partial coverage (missing remaining split / leftover pages) must be DENIED with a clear warning
    const partial = validateSplitProposals(
      [
        { chapterNumber: '1', title: 'Ch 1', startPage: 1, endPage: 15, pageCount: 15 },
        { chapterNumber: '2', title: 'Ch 2', startPage: 20, endPage: 30, pageCount: 11 },
      ],
      40
    );
    assert.equal(partial.valid, false);
    assert.equal(partial.coveredPages, 26);
    assert.equal(partial.leftoverPageCount, 14);
    assert.ok(partial.missingPageRanges.length === 2);
    assert.ok(partial.errors.some((e) => e.includes('Leftover') || e.includes('16–19') || e.includes('31–40')));

    // Under chapter limit (< 2 chapters) must be DENIED
    const underLimit = validateSplitProposals(
      [{ chapterNumber: '1', title: 'Ch 1', startPage: 1, endPage: 40, pageCount: 40 }],
      40
    );
    assert.equal(underLimit.valid, false);
    assert.ok(underLimit.errors.some((e) => e.toLowerCase().includes('at least 2')));

    // Over page limit (> totalPages) must be DENIED
    const overPageLimit = validateSplitProposals(
      [
        { chapterNumber: '1', title: 'Ch 1', startPage: 1, endPage: 25, pageCount: 25 },
        { chapterNumber: '2', title: 'Ch 2', startPage: 26, endPage: 55, pageCount: 30 },
      ],
      40
    );
    assert.equal(overPageLimit.valid, false);
    assert.ok(overPageLimit.errors.some((e) => e.includes('exceeds')));

    // Exact full coverage with >= 2 chapters is accepted
    const validFull = validateSplitProposals(
      [
        { chapterNumber: '1', title: 'Ch 1', startPage: 1, endPage: 20, pageCount: 20 },
        { chapterNumber: '2', title: 'Ch 2', startPage: 21, endPage: 40, pageCount: 20 },
      ],
      40
    );
    assert.equal(validFull.valid, true);
    assert.equal(validFull.leftoverPageCount, 0);
    assert.equal(validFull.coveredPages, 40);
  });

  it('splits any chapter with custom new chapter numbers, archives original as backup, supports re-editing, and reverts losslessly', () => {
    const ch1 = makeDraft('ch-1', '1', 28);
    const ch2 = makeDraft('ch-2', '2', 60);
    const ch3 = makeDraft('ch-3', '3', 30);

    // Split regular Chapter 2 into Ch. 2.1 (p.1-30) and Ch. 2.2 (p.31-60)
    const firstSplit = applyUniversalChapterSplit({
      chapters: [ch1, ch2, ch3],
      splitBackups: [],
      sourceChapter: ch2,
      proposals: [
        { chapterNumber: '2.1', title: 'Part A', startPage: 1, endPage: 30, pageCount: 30 },
        { chapterNumber: '2.2', title: 'Part B', startPage: 31, endPage: 60, pageCount: 30 },
      ],
      now: 1700000000000,
    });

    // Active list now has [ch1, 2.1, 2.2, ch3] in exact order
    assert.deepEqual(
      firstSplit.chapters.map((c) => c.chapterNumber),
      ['1', '2.1', '2.2', '3']
    );
    assert.deepEqual(firstSplit.chapters[1].segments[0].pageRange, { startPage: 1, endPage: 30 });
    assert.deepEqual(firstSplit.chapters[2].segments[0].pageRange, { startPage: 31, endPage: 60 });
    assert.equal(firstSplit.chapters[1].scanlationGroup, 'FAKKU');

    // Original ch2 is safely archived in splitBackups
    assert.equal(firstSplit.splitBackups.length, 1);
    assert.equal(firstSplit.splitBackups[0].originalChapter.id, 'ch-2');
    assert.equal(firstSplit.splitBackups[0].originalChapter.segments[0].pageCount, 60);

    // Re-edit the split into 3 chapters -> still preserves original ch2 untouched
    const editedSplit = applyUniversalChapterSplit({
      chapters: firstSplit.chapters,
      splitBackups: firstSplit.splitBackups,
      sourceChapter: firstSplit.splitBackups[0].originalChapter,
      existingBackupId: firstSplit.backup.id,
      proposals: [
        { chapterNumber: '2', title: 'Ch 2', startPage: 1, endPage: 20, pageCount: 20 },
        { chapterNumber: '2.5', title: 'Interlude', startPage: 21, endPage: 40, pageCount: 20 },
        { chapterNumber: '2.9', title: 'Bonus', startPage: 41, endPage: 60, pageCount: 20 },
      ],
      now: 1700000005000,
    });

    assert.deepEqual(
      editedSplit.chapters.map((c) => c.chapterNumber),
      ['1', '2', '2.5', '2.9', '3']
    );
    assert.equal(editedSplit.splitBackups.length, 1);
    assert.equal(editedSplit.splitBackups[0].originalChapter.chapterNumber, '2');

    // One-click Revert to Original removes all 3 split children and restores exact original ch2 at index 1
    const reverted = revertUniversalChapterSplit({
      chapters: editedSplit.chapters,
      splitBackups: editedSplit.splitBackups,
      backupId: editedSplit.backup.id,
    });

    assert.deepEqual(
      reverted.chapters.map((c) => c.id),
      ['ch-1', 'ch-2', 'ch-3']
    );
    assert.equal(reverted.chapters[1].segments[0].pageCount, 60);
    assert.equal(reverted.chapters[1].segments[0].pageRange, undefined);
    assert.equal(reverted.splitBackups.length, 0);
  });

  it('migrateSplitsAcrossMerge persists split child chapters and backups when series are merged', () => {
    const chA = makeDraft('entry-a-en', '1', 60);
    const chB = makeDraft('entry-b-en', '2', 24);
    chB.segments[0].sourceId = '666000';
    chB.segments[0].sourceUrl = 'https://nhentai.net/g/666000/';

    // User splits chA (60p) into Ch 1.1 (1-30) and Ch 1.2 (31-60) BEFORE merging with series B
    const splitA = applyUniversalChapterSplit({
      chapters: [chA],
      splitBackups: [],
      sourceChapter: chA,
      proposals: [
        { chapterNumber: '1.1', title: 'Part 1', startPage: 1, endPage: 30, pageCount: 30 },
        { chapterNumber: '1.2', title: 'Part 2', startPage: 31, endPage: 60, pageCount: 30 },
      ],
      now: 1700000100000,
    });

    // Now Series A and Series B are merged; base merged chapters initially contain unsplit [chA, chB]
    const migrated = migrateSplitsAcrossMerge({
      baseMergedChapters: [chA, chB],
      sourceSnapshots: [
        {
          seriesId: 'series-a',
          chapters: splitA.chapters,
          splitBackups: splitA.splitBackups,
        },
      ],
      includedEntryIds: new Set(['entry-a', 'entry-b']),
    });

    assert.equal(migrated.migratedBackupCount, 1);
    assert.equal(migrated.splitBackups.length, 1);
    assert.deepEqual(
      migrated.chapters.map((c) => c.chapterNumber),
      ['1.1', '1.2', '2']
    );
    assert.deepEqual(migrated.chapters[0].segments[0].pageRange, { startPage: 1, endPage: 30 });
    assert.deepEqual(migrated.chapters[1].segments[0].pageRange, { startPage: 31, endPage: 60 });
    assert.equal(migrated.chapters[2].segments[0].sourceId, '666000');
  });
});
