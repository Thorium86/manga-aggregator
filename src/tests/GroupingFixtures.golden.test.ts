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
import { compileCatalog } from '../modules/compiler/compileCatalog.ts';
import { adaptCompiledCatalog } from '../modules/compiler/adapter.ts';
import {
  DEFAULT_CURATION_FILE,
  loadArtistOverrides,
  loadGlobalCuration,
  saveArtistOverrides,
  saveGlobalCuration,
  sanitizeOverrides,
} from '../modules/compiler/overrideStore.ts';
import { groupEntriesIntoSeries } from '../modules/aggregators/ChapterResolver.ts';
import {
  applyBorderlineLinkDecision,
  applyMergeWindowPlan,
  buildInitialMergeLanes,
  buildMemberSetKey,
  resolveSeriesCustomization,
} from '../modules/pipeline/SeriesMergePlanner.ts';

interface GroupingFixture {
  description: string;
  artistQuery: string;
  circleQuery: string;
  artistListings: ArtistCatalogListing[];
  circleListings: ArtistCatalogListing[];
}

function loadGroupingFixture(): GroupingFixture {
  const fixturePath = path.join(
    process.cwd(),
    'src',
    'tests',
    'fixtures',
    'grouping-corrections',
    'shared-artist-circle-curation.json'
  );
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as GroupingFixture;
}

function emptyNs(): NamespacedTags {
  return { male: [], female: [], mixed: [], other: [] };
}

function makeEntry(
  id: string,
  displayTitle: string,
  extra?: Partial<ArtistCatalogEntry>
): ArtistCatalogEntry {
  return {
    id,
    coreTitleKey: displayTitle.toLowerCase(),
    displayTitle,
    coverUrl: extra?.coverUrl ?? null,
    releaseDate: extra?.releaseDate ?? null,
    sources: extra?.sources ?? ['e-hentai'],
    languages: extra?.languages ?? ['English'],
    identifiers: extra?.identifiers ?? {},
    creators: extra?.creators ?? { artists: ['Kurohane'], circle: 'Studio Kuro' },
    pageCount: extra?.pageCount ?? 24,
    previewTags: extra?.previewTags ?? [],
    previewNamespacedTags: emptyNs(),
    editions: [
      {
        source: 'e-hentai',
        sourceId: id,
        title: displayTitle,
        url: `https://e-hentai.org/g/${id}/abcdef1234/`,
        coverUrl: extra?.coverUrl ?? undefined,
        language: 'English',
        authors: ['Kurohane'],
        circle: 'Studio Kuro',
        tags: [],
        identifiers: {},
      },
    ],
    resolveInput: displayTitle,
  };
}

describe('Grouping Correction Golden Fixtures & Curation Invariants', () => {
  it('Bug 1: never pins coverUrl to null on merge so covers discovered later appear automatically', () => {
    const fixture = loadGroupingFixture();
    // Initial Artist query: Summer Cabin Memories (EH-3100003 & NH-7100004) have NO covers yet
    const initialCompiled = compileCatalog(fixture.artistListings, {
      queryCreator: fixture.artistQuery,
    });
    const initialAdapted = adaptCompiledCatalog(initialCompiled, fixture.artistQuery);

    const cabinMain = initialAdapted.seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === 'EH-3100003')
    )!;
    const cabinSide = initialAdapted.seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === 'NH-7100004')
    )!;
    assert.equal(cabinMain.coverUrl, null);
    assert.equal(cabinSide.coverUrl, null);

    // User merges both coverless series in the Merge Window and renames the series WITHOUT picking a cover
    const { lanes } = buildInitialMergeLanes([cabinMain, cabinSide]);
    lanes[0].chapters.push(...lanes[1].chapters);
    lanes[1].chapters = [];
    lanes[1].disposition = 'delete';
    lanes[0].customTitle = 'Summer Cabin Anthology';

    const { nextOverrides } = applyMergeWindowPlan(
      { forcedMerges: [], forcedSplits: [] },
      lanes
    );

    const custom = resolveSeriesCustomization(
      ['EH-3100003', 'NH-7100004'],
      nextOverrides.seriesCustomizations
    );
    assert.ok(custom);
    assert.equal(custom.title, 'Summer Cabin Anthology');
    // Crucial: coverUrl MUST NOT be saved as null or undefined-pinned!
    assert.equal(custom.coverUrl, undefined);
    assert.equal('coverUrl' in custom, false);

    // Later Circle query discovers a real cover on EH-3100003!
    const laterCompiled = compileCatalog(fixture.circleListings, {
      queryCreator: fixture.circleQuery,
      overrides: nextOverrides,
    });
    const laterAdapted = adaptCompiledCatalog(laterCompiled, fixture.circleQuery);
    const resolvedGroups = groupEntriesIntoSeries(laterAdapted.entries, nextOverrides);
    const mergedCabin = resolvedGroups.find((g) =>
      g.chapters.some((c) => c.entryId === 'EH-3100003')
    )!;

    assert.equal(mergedCabin.baseTitle, 'Summer Cabin Anthology');
    assert.equal(mergedCabin.coverUrl, 'https://ehgt.org/t/31/00/3100003-later-found.jpg');

    // Also verify sanitizeOverrides strips legacy persisted `coverUrl: null`
    const legacyRaw = {
      forcedMerges: [['EH-3100003', 'NH-7100004']],
      forcedSplits: [],
      seriesCustomizations: {
        'EH-3100003': {
          title: 'Legacy Title',
          coverUrl: null as unknown as string,
        },
      },
    };
    const cleaned = sanitizeOverrides(legacyRaw);
    const cleanedCustom = resolveSeriesCustomization(
      ['EH-3100003', 'NH-7100004'],
      cleaned.seriesCustomizations
    );
    assert.equal(cleanedCustom?.title, 'Legacy Title');
    assert.equal(cleanedCustom?.coverUrl, undefined);
  });

  it('Bug 2: member-set customization keys survive anchor reordering/discarding and resolve regroup collisions deterministically', () => {
    const ch1 = makeEntry('ch-1', 'Alpha Ch. 1', { releaseDate: '2024-01-01' });
    const ch2 = makeEntry('ch-2', 'Alpha Ch. 2', { releaseDate: '2024-02-01' });
    const ch3 = makeEntry('ch-3', 'Alpha Ch. 3', { releaseDate: '2024-03-01' });

    const groups = groupEntriesIntoSeries([ch1, ch2, ch3], {
      forcedMerges: [['ch-1', 'ch-2', 'ch-3']],
      forcedSplits: [],
    });
    const { lanes } = buildInitialMergeLanes(groups);
    lanes[0].customTitle = 'Alpha Definitive';
    lanes[0].selectedCoverUrl = 'https://cdn.example.com/alpha-cover.jpg';
    lanes[0].coverModified = true;

    const { nextOverrides } = applyMergeWindowPlan(
      { forcedMerges: [], forcedSplits: [] },
      lanes
    );

    // Key must be order-independent member-set key (NOT raw 'ch-1')
    const expectedKey = buildMemberSetKey(['ch-1', 'ch-2', 'ch-3']);
    assert.ok(nextOverrides.seriesCustomizations?.[expectedKey]);
    assert.equal(nextOverrides.seriesCustomizations?.['ch-1'], undefined);

    // Even if anchor chapter ch-1 is discarded/absent later, remaining members [ch-2, ch-3] still keep customization!
    const withoutAnchor = groupEntriesIntoSeries([ch2, ch3], {
      ...nextOverrides,
      forcedMerges: [['ch-2', 'ch-3']],
      discardedEntryIds: ['ch-1'],
    });
    assert.equal(withoutAnchor.length, 1);
    assert.equal(withoutAnchor[0].baseTitle, 'Alpha Definitive');
    assert.equal(withoutAnchor[0].coverUrl, 'https://cdn.example.com/alpha-cover.jpg');

    // Deterministic tie-breaking when an automatic regroup combines two previously customized groups:
    // Group A (2 overlapping members) beats Group B (1 overlapping member) regardless of entry order.
    const competingCustomizations: ChapterGroupingOverrides['seriesCustomizations'] = {
      [buildMemberSetKey(['ch-3'])]: {
        memberIds: ['ch-3'],
        title: 'Small Single Override',
        updatedAt: '2025-05-01T00:00:00.000Z',
      },
      [buildMemberSetKey(['ch-1', 'ch-2'])]: {
        memberIds: ['ch-1', 'ch-2'],
        title: 'Larger Two-Chapter Override',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    };
    const winnerOrderA = resolveSeriesCustomization(
      ['ch-3', 'ch-1', 'ch-2'],
      competingCustomizations
    );
    const winnerOrderB = resolveSeriesCustomization(
      ['ch-2', 'ch-3', 'ch-1'],
      competingCustomizations
    );
    assert.equal(winnerOrderA?.title, 'Larger Two-Chapter Override');
    assert.equal(winnerOrderB?.title, 'Larger Two-Chapter Override');

    // Equal overlap & Jaccard breaks deterministically by newest updatedAt
    const equalOverlapCustomizations: ChapterGroupingOverrides['seriesCustomizations'] = {
      [buildMemberSetKey(['ch-1'])]: {
        memberIds: ['ch-1'],
        title: 'Older Override',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
      [buildMemberSetKey(['ch-2'])]: {
        memberIds: ['ch-2'],
        title: 'Newer Override',
        updatedAt: '2025-06-01T00:00:00.000Z',
      },
    };
    assert.equal(
      resolveSeriesCustomization(['ch-1', 'ch-2'], equalOverlapCustomizations)?.title,
      'Newer Override'
    );
  });

  it('Shared Curation Registry lives outside .cache/, shares decisions between artist & circle queries, and supports scoped updates', () => {
    // Verify default registry path is outside .cache/
    const rel = path.relative(process.cwd(), DEFAULT_CURATION_FILE).replace(/\\/g, '/');
    assert.equal(rel, 'data/catalog-curation.json');
    assert.equal(rel.startsWith('.cache/'), false);

    const fixture = loadGroupingFixture();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-curation-'));
    const cacheDir = path.join(tmpRoot, '.cache');
    const dataDir = path.join(tmpRoot, 'data');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    try {
      // Save curation under Artist query ("Kurohane") AND save an unrelated Artist B entry
      saveGlobalCuration(
        {
          forcedMerges: [['UNRELATED-1', 'UNRELATED-2']],
          forcedSplits: ['UNRELATED-3'],
        },
        { baseDir: dataDir }
      );

      saveArtistOverrides(
        fixture.artistQuery,
        'artist',
        {
          forcedMerges: [['EH-3100003', 'NH-7100004']],
          forcedSplits: [],
        },
        dataDir,
        ['EH-3100001', 'EH-3100002', 'EH-3100003', 'NH-7100004']
      );

      // Clearing .cache/ must NOT wipe curation!
      fs.rmSync(cacheDir, { recursive: true, force: true });
      assert.equal(fs.existsSync(path.join(dataDir, 'catalog-curation.json')), true);

      // Circle query ("Studio Kuro") immediately sees the exact same curation saved under Artist query!
      const loadedForCircle = loadArtistOverrides(fixture.circleQuery, 'circle', dataDir);
      assert.ok(
        loadedForCircle.forcedMerges.some(
          (g) => g.includes('EH-3100003') && g.includes('NH-7100004')
        )
      );
      // Unrelated Artist B curation was preserved because save was scoped!
      assert.ok(
        loadedForCircle.forcedMerges.some(
          (g) => g.includes('UNRELATED-1') && g.includes('UNRELATED-2')
        )
      );
      assert.ok(loadedForCircle.forcedSplits.includes('UNRELATED-3'));

      // Resetting only Kurohane's scoped entries leaves UNRELATED-* intact
      saveGlobalCuration(
        { forcedMerges: [], forcedSplits: [] },
        {
          baseDir: dataDir,
          scopedEntryIds: ['EH-3100001', 'EH-3100002', 'EH-3100003', 'NH-7100004'],
        }
      );
      const afterScopedReset = loadGlobalCuration(dataDir);
      assert.equal(
        afterScopedReset.forcedMerges.some((g) => g.includes('EH-3100003')),
        false
      );
      assert.ok(
        afterScopedReset.forcedMerges.some(
          (g) => g.includes('UNRELATED-1') && g.includes('UNRELATED-2')
        )
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Borderline Links Review Queue detects uncertain auto-merges & near-matches, ignores high-confidence IDs, and enforces confirm/reject decisions', () => {
    const fixture = loadGroupingFixture();
    const compiled = compileCatalog(fixture.artistListings, {
      queryCreator: fixture.artistQuery,
    });

    // High-confidence DLsite seriesId pair (RJ9011001 + RJ9011002) should NOT be flagged as borderline
    const dlsiteBorderline = compiled.borderlineLinks.find(
      (c) =>
        (c.leftEntryId === 'RJ9011001' && c.rightEntryId === 'RJ9011002') ||
        (c.leftEntryId === 'RJ9011002' && c.rightEntryId === 'RJ9011001')
    );
    assert.equal(dlsiteBorderline, undefined);

    // Near-match same-series pair: Midnight Train Lesson (EH-3100001) vs Midnight Train Lesson After Hours (EH-3100002)
    const midnightPair = compiled.borderlineLinks.find(
      (c) =>
        c.kind === 'same-series' &&
        [c.leftEntryId, c.rightEntryId].includes('EH-3100001') &&
        [c.leftEntryId, c.rightEntryId].includes('EH-3100002')
    );
    assert.ok(midnightPair, 'Expected Midnight Train near-match to appear in borderlineLinks');
    assert.equal(midnightPair.actionTaken, 'kept-separate');
    assert.equal(midnightPair.status, 'pending');

    // Confirming the near-match merges both into one series and clears it from pending
    const confirmedOverrides = applyBorderlineLinkDecision(
      { forcedMerges: [], forcedSplits: [] },
      midnightPair,
      'confirmed'
    );
    const recompiledConfirmed = compileCatalog(fixture.artistListings, {
      queryCreator: fixture.artistQuery,
      overrides: confirmedOverrides,
    });
    const mergedMidnightSeries = recompiledConfirmed.series.find((s) =>
      s.works.some((w) => w.id === 'EH-3100001')
    )!;
    assert.ok(
      mergedMidnightSeries.works.some((w) => w.id === 'EH-3100002'),
      'Confirmed borderline link must merge both works into the same series'
    );
    const updatedConfirmedCand = recompiledConfirmed.borderlineLinks.find(
      (c) => c.id === midnightPair.id
    );
    assert.equal(updatedConfirmedCand?.status, 'confirmed');

    // Now test rejecting an auto-merged borderline same-work pair (English-only match without hard ID):
    // Build a medium-confidence auto-merge pair (exactEnglish 0.56 + creator 0.22 = 0.78 < 0.84)
    const borderlineWorkListings: ArtistCatalogListing[] = [
      {
        source: 'e-hentai',
        sourceId: '990001',
        title: '[Studio Kuro (Kurohane)] Crimson Harbor [English]',
        titleEnglish: 'Crimson Harbor',
        url: 'https://e-hentai.org/g/990001/1122334455/',
        language: 'English',
        authors: ['Kurohane'],
        circle: 'Studio Kuro',
        tags: [],
        identifiers: { ehGalleryId: '990001', ehGalleryToken: '1122334455' },
      },
      {
        source: 'nhentai',
        sourceId: '880001',
        title: '[Studio Kuro (Kurohane)] Crimson Harbor [English]',
        titleEnglish: 'Crimson Harbor',
        url: 'https://nhentai.net/g/880001/',
        language: 'English',
        authors: ['Kurohane'],
        circle: 'Studio Kuro',
        tags: [],
        identifiers: { nhentaiId: '880001' },
      },
    ];

    const autoMergedCompiled = compileCatalog(borderlineWorkListings, {
      queryCreator: 'Kurohane',
    });
    assert.equal(autoMergedCompiled.works.length, 1);
    const workBorderline = autoMergedCompiled.borderlineLinks.find((c) => c.kind === 'same-work');
    assert.ok(workBorderline, 'Expected medium-confidence same-work auto-merge in borderlineLinks');
    assert.equal(workBorderline.actionTaken, 'auto-merged');
    assert.equal(workBorderline.status, 'pending');

    // User clicks "Keep Separate" -> re-compile splits them into 2 distinct works & 2 series!
    const rejectedOverrides = applyBorderlineLinkDecision(
      { forcedMerges: [], forcedSplits: [] },
      workBorderline,
      'rejected'
    );
    const recompiledRejected = compileCatalog(borderlineWorkListings, {
      queryCreator: 'Kurohane',
      overrides: rejectedOverrides,
    });
    assert.equal(recompiledRejected.works.length, 2);
    assert.equal(recompiledRejected.series.length, 2);
    const updatedRejectedCand = recompiledRejected.borderlineLinks.find(
      (c) => c.id === workBorderline.id
    );
    assert.equal(updatedRejectedCand?.status, 'rejected');
    assert.equal(updatedRejectedCand?.actionTaken, 'kept-separate');
  });
});
