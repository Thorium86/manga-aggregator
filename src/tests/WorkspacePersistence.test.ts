import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ArtistCatalogResponse, CanonicalMetadata } from '../core/types.ts';
import {
  WorkspacePersistenceStore,
  stripSensitiveFields,
} from '../modules/cache/WorkspacePersistenceStore.ts';

process.env.MMH_SKIP_SERVER_LISTEN = '1';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeStubCatalog(query: string): ArtistCatalogResponse {
  const entry = {
    id: 'entry-rj01000001',
    coreTitleKey: 'sample work',
    displayTitle: 'Sample Work',
    coverUrl: null,
    releaseDate: null,
    sources: ['dlsite' as const],
    languages: ['ja'],
    identifiers: { dlsiteId: 'RJ01000001' },
    creators: { artists: [query] },
    previewTags: ['romance'],
    previewNamespacedTags: { male: [], female: [], mixed: [], other: ['romance'] },
    editions: [],
    resolveInput: 'RJ01000001',
  };
  return {
    query,
    scope: 'artist',
    detectedAliases: [],
    totalEntries: 1,
    totalSeriesGroups: 1,
    entries: [entry],
    seriesGroups: [
      {
        id: 'series-1',
        baseTitle: 'Sample Work',
        coverUrl: null,
        releaseDate: null,
        latestReleaseDate: null,
        sources: ['dlsite'],
        languages: ['ja'],
        creators: { artists: [query] },
        mergedTags: ['romance'],
        mergedNamespacedTags: { male: [], female: [], mixed: [], other: ['romance'] },
        chapters: [],
        primaryChapterId: 'entry-rj01000001',
        isMultiChapter: false,
        isManualGroup: false,
      },
    ],
    sourcers: [],
    hasMore: false,
    nextCursors: {},
    durationMs: 42,
  };
}

function makeStubMetadata(title: string): CanonicalMetadata {
  return {
    status: 'matched',
    parseContext: {
      rawInput: title,
      cleanTitle: title,
      flags: [],
    },
    title: {
      display: title,
      native: title,
      english: title,
      altTitles: [],
    },
    identifiers: { dlsiteCode: 'RJ01000001' },
    creators: { artists: ['Test Artist'] },
    description: { native: 'テスト', english: 'Test synopsis' },
    releaseDate: null,
    ageRating: 'R18',
    coverUrl: null,
    taxonomies: {
      parodies: [],
      tags: ['romance'],
      namespacedTags: { male: [], female: [], mixed: [], other: ['romance'] },
      nativeTags: [],
    },
    series: {
      chapters: [],
      externalChapters: [],
      relatedWorks: [],
    },
    sourceUrls: [],
    sourcerResponses: [],
    errors: [],
  };
}

async function withPersistenceServer(
  store: WorkspacePersistenceStore,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { createApiApp } = await import('../../server.ts');
  const { HubDatabase } = await import('../modules/db/HubDatabase.ts');
  const tmpDataDir = makeTempDir('mmh-persist-data-');
  const hubDb = new HubDatabase(':memory:');
  const app = createApiApp({ workspaceStore: store, dataDir: tmpDataDir, hubDb });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    hubDb.close();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

describe('WorkspacePersistenceStore & /api/workspace/* endpoints', () => {
  const createdDirs: string[] = [];

  after(() => {
    for (const dir of createdDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists workbench settings, layout, tabs, upload records, and exclusions while stripping secret fields', () => {
    const dir = makeTempDir('mmh-ws-unit-');
    createdDirs.push(dir);
    const store = new WorkspacePersistenceStore(dir);

    const saved = store.saveWorkbenchPatch({
      settings: {
        theme: 'dark',
        density: 'compact',
        defaultCatalogView: 'grid',
        defaultCatalogMode: 'grouped',
        defaultCatalogSort: 'ready',
        uploadToken: 'SHOULD_NEVER_BE_SAVED',
        cookies: 'secret-cookie',
      },
      layout: { sidePanelOpen: true, sidePanelWidth: 280 },
      tabs: [{ id: 'tab-1', kind: 'catalog', title: 'Minamoto' }],
      activeTabId: 'tab-1',
      uploadRecords: {
        'entry-1': {
          mangaId: '1234',
          title: 'Sample Work',
          uploadedAt: '2026-01-01T00:00:00.000Z',
          chapterCount: 2,
          mode: 'full-upload',
        },
      },
      excludedKeys: ['entry-2'],
    });

    assert.equal(saved.settings?.defaultCatalogView, 'grid');
    assert.equal('uploadToken' in (saved.settings ?? {}), false);
    assert.equal('cookies' in (saved.settings ?? {}), false);

    // Reload from a fresh store instance pointed at the same directory
    const reloadedStore = new WorkspacePersistenceStore(dir);
    const loaded = reloadedStore.loadWorkbenchState();
    assert.equal(loaded.settings?.defaultCatalogView, 'grid');
    assert.equal(loaded.activeTabId, 'tab-1');
    assert.deepEqual(loaded.excludedKeys, ['entry-2']);
    assert.ok(loaded.uploadRecords?.['entry-1']);

    // Verify raw file on disk contains no forbidden secret strings
    const rawDisk = fs.readFileSync(path.join(dir, 'workbench.json'), 'utf8');
    assert.equal(rawDisk.includes('SHOULD_NEVER_BE_SAVED'), false);
    assert.equal(rawDisk.includes('secret-cookie'), false);
  });

  it('recursively strips forbidden token and credential keys', () => {
    const cleaned = stripSensitiveFields({
      title: 'Safe Title',
      uploadToken: 'tok-123',
      nested: {
        authorization: 'Bearer xyz',
        password: 'pw',
        keepMe: true,
      },
    });
    assert.deepEqual(cleaned, {
      title: 'Safe Title',
      nested: { keepMe: true },
    });
  });

  it('saves, merges, lists, deletes, and clears artist workspaces with hydrated metadata and chapter edits', () => {
    const dir = makeTempDir('mmh-ws-catalog-');
    createdDirs.push(dir);
    const store = new WorkspacePersistenceStore(dir);

    const catalog = makeStubCatalog('Minamoto');
    const meta = makeStubMetadata('Sample Work');

    store.saveArtistWorkspace({
      query: 'Minamoto',
      scope: 'artist',
      catalog,
      resolvedCache: { 'entry-rj01000001': meta },
      sessionEdits: {
        'series-1': {
          draft: { title: 'Edited Title' },
          chapters: [{ id: 'ch-1', chapterNumber: '1' }],
        },
      },
    });

    const loaded = store.loadArtistWorkspace('minamoto', 'artist');
    assert.ok(loaded);
    assert.equal(loaded.catalog.entries.length, 1);
    assert.equal(loaded.resolvedCache['entry-rj01000001']?.title.display, 'Sample Work');
    assert.ok(loaded.sessionEdits['series-1']);

    // Re-saving a refreshed catalog preserves prior sessionEdits & resolvedCache when merged
    store.saveArtistWorkspace({
      query: 'Minamoto',
      scope: 'artist',
      catalog: makeStubCatalog('Minamoto'),
      replaceCatalog: true,
    });
    const afterRefresh = store.loadArtistWorkspace('Minamoto', 'artist');
    assert.ok(afterRefresh?.sessionEdits['series-1'], 'sessionEdits should survive catalog refresh');
    assert.ok(afterRefresh?.resolvedCache['entry-rj01000001'], 'resolvedCache should survive refresh');

    const listed = store.listSavedCatalogs();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].hydratedCount, 1);
    assert.equal(listed[0].editedCount, 1);

    // Draft & Resolve records + stats
    store.saveDraft('draft-1', { draft: { title: 'My Draft' }, chapters: [] });
    store.saveResolveRecord('input:rj01000001', { result: { metadata: meta } });

    const stats = store.getStats();
    assert.equal(stats.savedCatalogsCount, 1);
    assert.equal(stats.totalHydratedMetadata, 1);
    assert.equal(stats.totalEditedWorks, 1);
    assert.equal(stats.savedDraftsCount, 1);
    assert.equal(stats.savedResolvesCount, 1);
    assert.ok(stats.totalBytes > 0);

    // Delete single artist workspace
    assert.equal(store.deleteArtistWorkspace('Minamoto', 'artist'), true);
    assert.equal(store.loadArtistWorkspace('Minamoto', 'artist'), null);
    assert.equal(store.listSavedCatalogs().length, 0);

    // Clear all resolves
    store.clearAllResolveRecords();
    assert.equal(store.loadResolveRecord('input:rj01000001'), null);
  });

  it('serves /api/workspace/* and /api/curation/state HTTP routes with validation and full round-trip', async () => {
    const dir = makeTempDir('mmh-ws-http-');
    createdDirs.push(dir);
    const store = new WorkspacePersistenceStore(dir);

    await withPersistenceServer(store, async (baseUrl) => {
      // 1. PUT & GET /api/workspace/state
      const putStateRes = await fetch(`${baseUrl}/api/workspace/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { defaultCatalogView: 'compact', theme: 'light', uploadToken: 'DROP_ME' },
          activeTabId: 'tab-catalog-home',
        }),
      });
      assert.equal(putStateRes.status, 200);

      const getStateRes = await fetch(`${baseUrl}/api/workspace/state`);
      assert.equal(getStateRes.status, 200);
      const stateBody = (await getStateRes.json()) as {
        ok: boolean;
        state: { settings?: Record<string, unknown>; activeTabId?: string };
      };
      assert.equal(stateBody.ok, true);
      assert.equal(stateBody.state.settings?.defaultCatalogView, 'compact');
      assert.equal('uploadToken' in (stateBody.state.settings ?? {}), false);

      // 2. Validation error on missing catalog query
      const badCatalogRes = await fetch(`${baseUrl}/api/workspace/catalog`);
      assert.equal(badCatalogRes.status, 400);

      // 3. PUT & GET /api/workspace/catalog
      const putCatRes = await fetch(`${baseUrl}/api/workspace/catalog`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: 'AlphaArtist',
          scope: 'artist',
          catalog: makeStubCatalog('AlphaArtist'),
          resolvedCache: { 'entry-rj01000001': makeStubMetadata('Sample Work') },
          sessionEdits: { 'series-1': { draft: { title: 'Edited' } } },
        }),
      });
      assert.equal(putCatRes.status, 200);

      const getCatRes = await fetch(
        `${baseUrl}/api/workspace/catalog?query=AlphaArtist&scope=artist`
      );
      assert.equal(getCatRes.status, 200);
      const catBody = (await getCatRes.json()) as {
        ok: boolean;
        found: boolean;
        workspace?: { query: string; catalog: ArtistCatalogResponse };
      };
      assert.equal(catBody.ok, true);
      assert.equal(catBody.found, true);
      assert.equal(catBody.workspace?.catalog.entries.length, 1);

      // 4. PUT & GET & DELETE /api/workspace/draft
      const putDraftRes = await fetch(`${baseUrl}/api/workspace/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftKey: 'mmh:compose:draft:test-1',
          payload: { draft: { title: 'Draft Title' }, chapters: [] },
        }),
      });
      assert.equal(putDraftRes.status, 200);

      const getDraftRes = await fetch(
        `${baseUrl}/api/workspace/draft?key=${encodeURIComponent('mmh:compose:draft:test-1')}`
      );
      assert.equal(getDraftRes.status, 200);
      const draftBody = (await getDraftRes.json()) as {
        ok: boolean;
        found: boolean;
        record?: { payload?: { draft?: { title?: string } } };
      };
      assert.equal(draftBody.found, true);
      assert.equal(draftBody.record?.payload?.draft?.title, 'Draft Title');

      const delDraftRes = await fetch(
        `${baseUrl}/api/workspace/draft?key=${encodeURIComponent('mmh:compose:draft:test-1')}`,
        { method: 'DELETE' }
      );
      assert.equal(delDraftRes.status, 200);

      // 5. PUT & GET /api/workspace/resolve
      const putResolveRes = await fetch(`${baseUrl}/api/workspace/resolve`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: 'tab:resolve-1',
          payload: { input: 'RJ01000001', result: { metadata: makeStubMetadata('Sample Work') } },
        }),
      });
      assert.equal(putResolveRes.status, 200);

      const getResolveRes = await fetch(
        `${baseUrl}/api/workspace/resolve?key=${encodeURIComponent('tab:resolve-1')}`
      );
      assert.equal(getResolveRes.status, 200);
      const resolveBody = (await getResolveRes.json()) as { ok: boolean; found: boolean };
      assert.equal(resolveBody.found, true);

      // 6. GET /api/workspace/stats
      const statsRes = await fetch(`${baseUrl}/api/workspace/stats`);
      assert.equal(statsRes.status, 200);
      const statsBody = (await statsRes.json()) as {
        ok: boolean;
        stats?: { savedCatalogsCount: number; savedResolvesCount: number };
        catalogs?: unknown[];
      };
      assert.equal(statsBody.ok, true);
      assert.equal(statsBody.stats?.savedCatalogsCount, 1);
      assert.equal(statsBody.stats?.savedResolvesCount, 1);
      assert.equal(statsBody.catalogs?.length, 1);

      // 7. GET /api/curation/state exposes both top-level overrides and registry
      const curationRes = await fetch(`${baseUrl}/api/curation/state`);
      assert.equal(curationRes.status, 200);
      const curationBody = (await curationRes.json()) as {
        ok: boolean;
        overrides?: unknown;
        registry?: unknown;
      };
      assert.equal(curationBody.ok, true);
      assert.ok(curationBody.overrides && typeof curationBody.overrides === 'object');
      assert.ok(curationBody.registry && typeof curationBody.registry === 'object');
    });
  });
});
