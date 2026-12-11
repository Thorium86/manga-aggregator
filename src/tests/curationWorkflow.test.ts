import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  BorderlineLinkCandidate,
  CanonicalMetadata,
  ChapterGroupingOverrides,
  ClassificationRule,
  CurationHistoryEntry,
  NamespacedTags,
  ResolvedChapterItem,
} from '../core/types.ts';
import {
  MAX_HISTORY_PER_ARTIST,
  MAX_ROLLING_BACKUPS,
  isSafeRegexPattern,
  listCurationBackups,
  loadFullCurationRegistry,
  normalizeArtistKey,
  restoreCurationBackup,
  saveFullCurationPatch,
  saveGlobalCuration,
} from '../modules/compiler/overrideStore.ts';
import {
  applyClassificationRulesToChapters,
  buildLanguageLaneMatrix,
  computeSeriesVerificationFingerprint,
  computeTitleDiffTokens,
  computeUnmergeAction,
  detectProbableCompleteEditions,
  evaluateSeriesPreflight,
  findSeriesWithSameBaseTitle,
  findSimilarSeries,
  findSplitStandaloneConflicts,
  inferChapterClassifications,
  resolveSeriesStatusRecord,
} from '../modules/pipeline/CurationWorkflowEngine.ts';
import { auditSeriesMissingInfo } from '../modules/pipeline/MissingInfoAuditor.ts';
import type { ChapterSplitBackup, PipelineChapterDraft } from '../modules/pipeline/types.ts';

const EMPTY_NS: NamespacedTags = {
  female: [],
  male: [],
  mixed: [],
  other: [],
};

function makeEntry(
  overrides: Partial<ArtistCatalogEntry> & { id: string; displayTitle: string }
): ArtistCatalogEntry {
  const { id, displayTitle, ...rest } = overrides;
  return {
    id,
    displayTitle,
    coreTitleKey: rest.coreTitleKey ?? displayTitle.toLowerCase(),
    coverUrl: rest.coverUrl !== undefined ? rest.coverUrl : 'https://img.dlsite.jp/cover.jpg',
    releaseDate: rest.releaseDate !== undefined ? rest.releaseDate : '2025-05-01',
    pageCount: rest.pageCount ?? 24,
    creators: rest.creators ?? { artists: ['Test Artist'] },
    previewTags: rest.previewTags ?? ['romance', 'vanilla'],
    previewNamespacedTags: rest.previewNamespacedTags ?? EMPTY_NS,
    languages: rest.languages ?? ['en'],
    editions: rest.editions ?? [
      {
        source: 'nhentai',
        sourceId: id,
        title: displayTitle,
        url: `https://nhentai.net/g/${id}/`,
        language: 'en',
        pageCount: rest.pageCount ?? 24,
        authors: ['Test Artist'],
        tags: ['romance', 'vanilla'],
        identifiers: { nhentaiId: id },
      },
    ],
    identifiers: rest.identifiers ?? { nhentaiId: id },
    sources: rest.sources ?? ['nhentai'],
    resolveInput: rest.resolveInput ?? `https://nhentai.net/g/${id}/`,
    ...rest,
  };
}

function makeChapterItem(
  entry: ArtistCatalogEntry,
  overrides: Partial<ResolvedChapterItem> = {}
): ResolvedChapterItem {
  const num = overrides.chapterNumber ?? 1;
  return {
    entryId: entry.id,
    entry,
    chapterNumber: num,
    chapterNumberText: overrides.chapterNumberText ?? String(num),
    chapterLabel: overrides.chapterLabel ?? `Ch. ${num}`,
    sortOrder: overrides.sortOrder ?? num,
    chapterKind: overrides.chapterKind ?? 'main',
    chapterTitle: overrides.chapterTitle ?? entry.displayTitle,
    isPrimary: overrides.isPrimary ?? num === 1,
    ...overrides,
  };
}

function makeSeries(
  id: string,
  baseTitle: string,
  chapters: ResolvedChapterItem[],
  overrides: Partial<ArtistSeriesGroup> = {}
): ArtistSeriesGroup {
  return {
    id,
    baseTitle,
    coverUrl: overrides.coverUrl !== undefined ? overrides.coverUrl : 'https://img.dlsite.jp/cover.jpg',
    releaseDate: overrides.releaseDate !== undefined ? overrides.releaseDate : '2025-05-01',
    latestReleaseDate:
      overrides.latestReleaseDate !== undefined ? overrides.latestReleaseDate : '2025-05-01',
    creators: overrides.creators ?? { artists: ['Test Artist'] },
    mergedTags: overrides.mergedTags ?? ['romance', 'vanilla', 'schoolgirl'],
    mergedNamespacedTags: overrides.mergedNamespacedTags ?? EMPTY_NS,
    sources: overrides.sources ?? ['nhentai', 'dlsite'],
    languages: overrides.languages ?? ['en'],
    primaryChapterId: overrides.primaryChapterId ?? chapters[0]?.entryId ?? id,
    isMultiChapter: overrides.isMultiChapter ?? chapters.length > 1,
    isManualGroup: overrides.isManualGroup ?? false,
    chapters,
    ...overrides,
  };
}

function makeDraftChapter(
  id: string,
  chapterNumber: string,
  overrides: Partial<PipelineChapterDraft> = {}
): PipelineChapterDraft {
  return {
    id,
    chapterNumber,
    volume: overrides.volume ?? '',
    title: overrides.title ?? `Chapter ${chapterNumber}`,
    language: overrides.language ?? 'en',
    scanlationGroup: overrides.scanlationGroup !== undefined ? overrides.scanlationGroup : 'Test Scans',
    chapterType: overrides.chapterType ?? 'chapter',
    segments: overrides.segments ?? [
      {
        id: `seg-${id}`,
        sourceType: 'nhentai',
        sourceId: id,
        sourceUrl: `https://nhentai.net/g/${id}/`,
        title: overrides.title ?? `Chapter ${chapterNumber}`,
        pageCount: 24,
        language: overrides.language ?? 'en',
        probeStatus: 'ready',
      },
    ],
    ...overrides,
  };
}

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-curation-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('overrideStore: v3 atomic persistence, v2 backward compatibility, history cap (50), and rolling backups', () => {
  withTempDir((tmpDir) => {
    const filePath = path.join(tmpDir, 'catalog-curation.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        schemaVersion: 2,
        forcedMerges: [['e1', 'e2']],
        forcedSplits: ['e9'],
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      'utf8'
    );

    const migrated = loadFullCurationRegistry(tmpDir);
    assert.equal(migrated.schemaVersion, 3);
    assert.deepEqual(migrated.forcedMerges, [['e1', 'e2']]);
    assert.deepEqual(migrated.forcedSplits, ['e9']);

    const artistKey = normalizeArtistKey('Test Artist', 'artist');
    const sixtyHistory: CurationHistoryEntry[] = Array.from({ length: 60 }, (_, idx) => ({
      id: `hist-${idx + 1}`,
      timestamp: `2026-05-01T00:${String(idx).padStart(2, '0')}:00.000Z`,
      label: `Action ${idx + 1}`,
      overridesBefore: { forcedMerges: [], forcedSplits: [] },
      affectedMemberIds: ['e1'],
    }));

    const saved = saveFullCurationPatch(
      {
        artistKey,
        historyForArtist: sixtyHistory,
        classificationRules: [
          {
            id: 'rule-zh',
            scope: 'global',
            matchField: 'title',
            operator: 'contains',
            pattern: '[Chinese]',
            actions: { language: 'zh' },
            enabled: true,
            createdAt: '2026-05-01T00:00:00.000Z',
          },
          {
            id: 'rule-evil-regex',
            scope: 'global',
            matchField: 'title',
            operator: 'regex',
            pattern: '(a+)+$',
            actions: { language: 'ja' },
            enabled: true,
            createdAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        artistQueue: {
          items: [
            { artistName: 'Alpha Artist', scope: 'artist', status: 'active' },
            { artistName: 'Beta Artist', scope: 'artist', status: 'queued' },
          ],
          activeArtistName: 'Alpha Artist',
          lastSeriesKey: 'set:e1|e2',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        artistProgressEntry: {
          query: 'Test Artist',
          scope: 'artist',
          total: 10,
          done: 6,
          excluded: 1,
          flagged: 1,
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      },
      { baseDir: tmpDir }
    );

    assert.equal(saved.artistHistory?.[artistKey]?.length, MAX_HISTORY_PER_ARTIST);
    assert.equal(saved.artistHistory?.[artistKey]?.[0]?.id, 'hist-11');
    assert.equal(saved.artistHistory?.[artistKey]?.[49]?.id, 'hist-60');
    assert.equal(saved.classificationRules?.length, 1);
    assert.equal(saved.classificationRules?.[0]?.id, 'rule-zh');
    assert.equal(saved.artistQueue?.items.length, 2);
    assert.equal(saved.artistQueue?.lastSeriesKey, 'set:e1|e2');
    assert.equal(saved.artistProgress?.[artistKey]?.done, 6);

    const backupsAfterFirstSave = listCurationBackups(tmpDir);
    assert.equal(backupsAfterFirstSave.length, 1);

    for (let i = 0; i < 25; i += 1) {
      saveGlobalCuration({ forcedMerges: [['e1', `x${i}`]], forcedSplits: [] }, { baseDir: tmpDir });
    }
    const backups = listCurationBackups(tmpDir);
    assert.ok(backups.length <= MAX_ROLLING_BACKUPS);
    assert.ok(backups.length > 0);

    const restored = restoreCurationBackup(backups[backups.length - 1].filename, tmpDir);
    assert.equal(restored.schemaVersion, 3);

    assert.throws(() => restoreCurationBackup('../catalog-curation.json', tmpDir), /Invalid backup filename/);
    assert.throws(() => restoreCurationBackup('catalog-curation-missing.json', tmpDir), /not found/);
  });
});

test('overrideStore: isSafeRegexPattern rejects nested quantifiers and invalid syntax', () => {
  assert.equal(isSafeRegexPattern('\\[chinese\\]|漢化'), true);
  assert.equal(isSafeRegexPattern('(a+)+$'), false);
  assert.equal(isSafeRegexPattern('(.*)*foo'), false);
  assert.equal(isSafeRegexPattern('[unclosed'), false);
  assert.equal(isSafeRegexPattern(''), false);
});

test('CurationWorkflowEngine: Done verification fingerprint detects staleness when chapters or splits change', () => {
  const e1 = makeEntry({ id: 'e1', displayTitle: 'Series A Ch. 1' });
  const e2 = makeEntry({ id: 'e2', displayTitle: 'Series A Ch. 2' });
  const series = makeSeries('s-1', 'Series A', [
    makeChapterItem(e1, { chapterNumber: 1, sortOrder: 1 }),
    makeChapterItem(e2, { chapterNumber: 2, sortOrder: 2 }),
  ]);

  const chaptersV1 = [makeDraftChapter('ch-e1', '1'), makeDraftChapter('ch-e2', '2')];
  const fp1 = computeSeriesVerificationFingerprint(series, chaptersV1, []);
  const fp1Repeat = computeSeriesVerificationFingerprint(series, chaptersV1, []);
  assert.equal(fp1, fp1Repeat);

  const memberKey = 'set:e1|e2';
  const statuses = {
    [memberKey]: {
      memberIds: ['e1', 'e2'],
      status: 'done' as const,
      verifiedFingerprint: fp1,
      updatedAt: '2026-05-01T00:00:00.000Z',
    },
  };

  const fresh = resolveSeriesStatusRecord(series, statuses, fp1);
  assert.equal(fresh.state, 'done');
  assert.equal(fresh.isStale, false);

  const chaptersV2 = [
    makeDraftChapter('ch-e1', '1'),
    makeDraftChapter('ch-e2', '2', { language: 'ja' }),
  ];
  const fp2 = computeSeriesVerificationFingerprint(series, chaptersV2, []);
  assert.notEqual(fp1, fp2);

  const stale = resolveSeriesStatusRecord(series, statuses, fp2);
  assert.equal(stale.state, 'done');
  assert.equal(stale.isStale, true);

  const splitBackup: ChapterSplitBackup = {
    id: 'backup-1',
    createdAt: '2026-05-01T00:00:00.000Z',
    sourceLabel: 'Complete Edition',
    originalChapter: makeDraftChapter('ch-comp', '00'),
    proposals: [
      { chapterNumber: '1', title: 'Ch. 1', startPage: 1, endPage: 20, pageCount: 20 },
      { chapterNumber: '2', title: 'Ch. 2', startPage: 21, endPage: 40, pageCount: 20 },
    ],
    splitChapterIds: ['ch-s1', 'ch-s2'],
  };
  const fp3 = computeSeriesVerificationFingerprint(series, chaptersV1, [splitBackup]);
  assert.notEqual(fp1, fp3);
});

test('CurationWorkflowEngine: 7-point Preflight passes on clean series, exempts JP raws, never flags release date, and catches all failures', () => {
  const e1 = makeEntry({ id: 'e1', displayTitle: 'Clean Work Ch. 1', releaseDate: null, pageCount: 24 });
  const e2 = makeEntry({ id: 'e2', displayTitle: 'Clean Work Ch. 2', releaseDate: null, pageCount: 26 });
  const series = makeSeries(
    's-clean',
    'Clean Work',
    [
      makeChapterItem(e1, { chapterNumber: 1, sortOrder: 1 }),
      makeChapterItem(e2, { chapterNumber: 2, sortOrder: 2 }),
    ],
    { releaseDate: null, latestReleaseDate: null }
  );

  // Japanese raw chapter has empty scanlationGroup -> MUST pass scanlator check
  const chaptersClean = [
    makeDraftChapter('ch-e1', '1', { language: 'en', scanlationGroup: 'CleanTL' }),
    makeDraftChapter('ch-e2', '2', { language: 'ja', scanlationGroup: '' }),
  ];

  const resolvedMeta = {
    description: {
      english: 'A complete English story summary for this work.',
    },
    taxonomies: { tags: ['romance'], namespaced: EMPTY_NS },
  } as unknown as CanonicalMetadata;

  const missingReportClean = auditSeriesMissingInfo(series, chaptersClean, {
    e1: resolvedMeta,
  });
  assert.equal(missingReportClean.hasMissing, false);

  const passReport = evaluateSeriesPreflight({
    series,
    chapters: chaptersClean,
    effectiveTitle: 'Clean Work',
    effectiveCoverUrl: 'https://img.dlsite.jp/cover.jpg',
    missingReport: missingReportClean,
    borderlineLinks: [],
    splitBackups: [],
  });
  assert.equal(passReport.passed, true);
  assert.equal(passReport.checks.length, 7);
  assert.equal(passReport.failingChecks.length, 0);

  const eComp = makeEntry({
    id: 'e-comp',
    displayTitle: 'Clean Work 総集編 Complete Edition',
    pageCount: 52,
  });
  const seriesWithComp = makeSeries('s-fail', 'Clean Work', [
    makeChapterItem(e1, { chapterNumber: 1, sortOrder: 1 }),
    makeChapterItem(e2, { chapterNumber: 3, sortOrder: 3 }),
    makeChapterItem(eComp, { chapterNumber: 0, sortOrder: 0, chapterKind: 'compilation' }),
  ]);
  const chaptersBad = [
    makeDraftChapter('ch-e1', '1', { language: 'en', scanlationGroup: '' }),
    makeDraftChapter('ch-e2', '3', { language: '', scanlationGroup: 'CleanTL' }),
    makeDraftChapter('ch-e-comp', '00', { language: 'ja', scanlationGroup: '', chapterType: 'complete' }),
  ];
  const pendingLink: BorderlineLinkCandidate = {
    id: 'e1|e99',
    kind: 'same-series',
    leftEntryId: 'e1',
    rightEntryId: 'e99',
    leftTitle: 'Clean Work Ch. 1',
    rightTitle: 'Clean Work Side Story',
    leftCoverUrl: null,
    rightCoverUrl: null,
    leftSources: ['nhentai'],
    rightSources: ['nhentai'],
    actionTaken: 'kept-separate',
    score: 0.72,
    reasons: ['shared base tokens'],
    status: 'pending',
  };

  const failReport = evaluateSeriesPreflight({
    series: seriesWithComp,
    chapters: chaptersBad,
    effectiveTitle: 'Clean Work',
    effectiveCoverUrl: '',
    missingReport: {
      hasMissing: true,
      count: 1,
      items: [{ kind: 'description', label: 'Description', detail: 'Missing', severity: 'warning' }],
      byKind: {
        description: { kind: 'description', label: 'Description', detail: 'Missing', severity: 'warning' },
      },
    },
    borderlineLinks: [pendingLink],
    splitBackups: [],
    intentionalCompleteEditionIds: [],
  });
  assert.equal(failReport.passed, false);
  const failedIds = new Set(failReport.failingChecks.map((c) => c.id));
  assert.ok(failedIds.has('languages'));
  assert.ok(failedIds.has('chapter-numbers'));
  assert.ok(failedIds.has('scanlators'));
  assert.ok(failedIds.has('borderline'));
  assert.ok(failedIds.has('missing-info'));
  assert.ok(failedIds.has('cover-title'));
  assert.ok(failedIds.has('complete-editions'));

  const intentionalReport = evaluateSeriesPreflight({
    series: seriesWithComp,
    chapters: chaptersBad,
    effectiveTitle: 'Clean Work',
    effectiveCoverUrl: '',
    borderlineLinks: [],
    intentionalCompleteEditionIds: ['e-comp'],
  });
  const ceCheck = intentionalReport.checks.find((c) => c.id === 'complete-editions');
  assert.equal(ceCheck?.passed, true);
});

test('CurationWorkflowEngine: detectProbableCompleteEditions triggers on page-count sum ratio >= 85% and title markers', () => {
  const c1 = makeEntry({ id: 'c1', displayTitle: 'Story Ch. 1', pageCount: 25 });
  const c2 = makeEntry({ id: 'c2', displayTitle: 'Story Ch. 2', pageCount: 25 });
  const c3 = makeEntry({ id: 'c3', displayTitle: 'Story Full Book', pageCount: 48 });
  const series = makeSeries('s-pc', 'Story', [
    makeChapterItem(c1, { chapterNumber: 1, sortOrder: 1 }),
    makeChapterItem(c2, { chapterNumber: 2, sortOrder: 2 }),
    makeChapterItem(c3, { chapterNumber: 3, sortOrder: 3 }),
  ]);

  const detected = detectProbableCompleteEditions(series, []);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].entryId, 'c3');
  assert.match(detected[0].reason, /matches sum of 2 chapters/);
});

test('CurationWorkflowEngine: computeUnmergeAction supports restore-snapshot, return-auto, and separate-all', () => {
  const e1 = makeEntry({ id: 'e1', displayTitle: 'Work 1' });
  const e2 = makeEntry({ id: 'e2', displayTitle: 'Work 2' });
  const e3 = makeEntry({ id: 'e3', displayTitle: 'Work 3' });
  const mergedSeries = makeSeries(
    's-merged',
    'Merged Work',
    [makeChapterItem(e1), makeChapterItem(e2), makeChapterItem(e3)],
    { isManualGroup: true }
  );

  const currentOverrides: ChapterGroupingOverrides = {
    forcedMerges: [
      ['e1', 'e2', 'e3'],
      ['other1', 'other2'],
    ],
    forcedSplits: ['solo1'],
  };

  const history: CurationHistoryEntry[] = [
    {
      id: 'h1',
      timestamp: '2026-05-01T00:00:00.000Z',
      label: 'Merged 2 series into "Merged Work"',
      overridesBefore: {
        forcedMerges: [
          ['e1', 'e2'],
          ['other1', 'other2'],
        ],
        forcedSplits: ['solo1'],
      },
      sessionEditsBefore: { preservedSplit: true },
      affectedMemberIds: ['e1', 'e2', 'e3'],
    },
  ];

  const snapResult = computeUnmergeAction(currentOverrides, mergedSeries, 'restore-snapshot', history);
  assert.deepEqual(snapResult.nextOverrides.forcedMerges, [
    ['e1', 'e2'],
    ['other1', 'other2'],
  ]);
  assert.deepEqual(snapResult.restoredSessionEdits, { preservedSplit: true });
  assert.equal(snapResult.usedSnapshotLabel, 'Merged 2 series into "Merged Work"');

  const autoResult = computeUnmergeAction(currentOverrides, mergedSeries, 'return-auto', history);
  assert.deepEqual(autoResult.nextOverrides.forcedMerges, [['other1', 'other2']]);
  assert.deepEqual(autoResult.nextOverrides.forcedSplits, ['solo1']);

  const sepResult = computeUnmergeAction(currentOverrides, mergedSeries, 'separate-all', history);
  assert.deepEqual(sepResult.nextOverrides.forcedMerges, [['other1', 'other2']]);
  assert.deepEqual(sepResult.nextOverrides.forcedSplits, ['solo1', 'e1', 'e2', 'e3']);
});

test('CurationWorkflowEngine: similar series, same base title, and title diff tokens', () => {
  const s1 = makeSeries(
    's1',
    'Summer Beach Days Ch. 1',
    [makeChapterItem(makeEntry({ id: 'e1', displayTitle: 'Summer Beach Days Ch. 1' }))],
    { mergedTags: ['swimsuit', 'romance', 'beach'] }
  );
  const s2 = makeSeries(
    's2',
    'Summer Beach Days Ch. 2',
    [makeChapterItem(makeEntry({ id: 'e2', displayTitle: 'Summer Beach Days Ch. 2' }))],
    { mergedTags: ['swimsuit', 'romance', 'beach'] }
  );
  const s3 = makeSeries(
    's3',
    'Winter Mountain Cabin',
    [makeChapterItem(makeEntry({ id: 'e3', displayTitle: 'Winter Mountain Cabin' }))],
    { mergedTags: ['fantasy'], releaseDate: '2020-01-01' }
  );

  const sameBase = findSeriesWithSameBaseTitle(s1, [s1, s2, s3]);
  assert.deepEqual(
    sameBase.map((s) => s.id),
    ['s1', 's2']
  );

  const similar = findSimilarSeries(s1, [s1, s2, s3]);
  assert.equal(similar.length, 1);
  assert.equal(similar[0].series.id, 's2');
  assert.ok(similar[0].score >= 0.7);

  const diff = computeTitleDiffTokens('Summer Beach Days Vol. 1', 'Summer Beach Days Vol. 2');
  assert.equal(diff.left.find((t) => t.text === 'Summer')?.status, 'shared');
  assert.equal(diff.left.find((t) => t.text === '1')?.status, 'unique');
  assert.equal(diff.right.find((t) => t.text === '2')?.status, 'unique');
});

test('CurationWorkflowEngine: saved classification rules (global + per-artist) and inference', () => {
  const chapters = [
    makeDraftChapter('c1', '1', {
      title: '[Chinese] Moonlight Tale Ch. 1 {MoonTL}',
      language: 'en',
      scanlationGroup: '',
    }),
    makeDraftChapter('c2', '2', {
      title: 'Moonlight Tale Omake Extra',
      language: 'en',
      scanlationGroup: '',
    }),
  ];

  const rules: ClassificationRule[] = [
    {
      id: 'r-global-zh',
      scope: 'global',
      matchField: 'title',
      operator: 'contains',
      pattern: '[Chinese]',
      actions: { language: 'zh' },
      enabled: true,
      createdAt: '2026-05-01T00:00:00.000Z',
    },
    {
      id: 'r-artist-extra',
      scope: 'artist',
      artistKey: 'artist:moon author',
      matchField: 'title',
      operator: 'regex',
      pattern: 'omake|extra',
      actions: { chapterType: 'extra', scanlator: 'ArtistFanTL' },
      enabled: true,
      createdAt: '2026-05-01T00:00:00.000Z',
    },
  ];

  const otherArtistRes = applyClassificationRulesToChapters(chapters, rules, 'artist:other');
  assert.equal(otherArtistRes.appliedCount, 1);
  assert.equal(otherArtistRes.chapters[0].language, 'zh');
  assert.equal(otherArtistRes.chapters[1].chapterType, 'chapter');

  const sameArtistRes = applyClassificationRulesToChapters(chapters, rules, 'artist:moon author');
  assert.equal(sameArtistRes.appliedCount, 2);
  assert.equal(sameArtistRes.chapters[0].language, 'zh');
  assert.equal(sameArtistRes.chapters[1].chapterType, 'extra');
  assert.equal(sameArtistRes.chapters[1].scanlationGroup, 'ArtistFanTL');

  const inf0 = inferChapterClassifications(chapters[0]);
  assert.equal(inf0.suggestedLanguage, 'zh');
  assert.equal(inf0.suggestedScanlator, 'MoonTL');
  assert.ok(inf0.languageConfidence > 0.8);

  const inf1 = inferChapterClassifications(chapters[1]);
  assert.equal(inf1.suggestedType, 'extra');
});

test('CurationWorkflowEngine: language-lane matrix surfaces gaps & duplicates, and split conflicts detect collisions', () => {
  const chapters = [
    makeDraftChapter('c1-en', '1', { language: 'en', scanlationGroup: 'GroupA' }),
    makeDraftChapter('c1-ja', '1', { language: 'ja', scanlationGroup: '' }),
    makeDraftChapter('c2-ja', '2', { language: 'ja', scanlationGroup: '' }),
    makeDraftChapter('c4-en-a', '4', { language: 'en', scanlationGroup: 'GroupA' }),
    makeDraftChapter('c4-en-b', '4', { language: 'en', scanlationGroup: 'GroupA' }),
  ];

  const matrix = buildLanguageLaneMatrix(chapters);
  assert.deepEqual(matrix.languages, ['en', 'ja']);
  assert.deepEqual(matrix.gapNumbers, [3]);
  assert.equal(matrix.duplicateIssues.length, 1);

  const row2 = matrix.rows.find((r) => r.chapterKey === '2');
  assert.ok(row2?.missingLanguages.includes('en'));

  const row4 = matrix.rows.find((r) => r.chapterKey === '4');
  assert.equal(row4?.hasDuplicateInLane, true);

  const splitPieces = [
    makeDraftChapter('split-1', '1', { language: 'en' }),
    makeDraftChapter('split-2', '2', { language: 'en' }),
  ];
  const conflicts = findSplitStandaloneConflicts(splitPieces, chapters);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].chapterNumber, '1');
  assert.equal(conflicts[0].existingChapter.id, 'c1-en');
});
