import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HubDatabase, HUB_SCHEMA_VERSION } from '../modules/db/HubDatabase.ts';
import { CurationOpLog } from '../modules/db/CurationOpLog.ts';
import { LocalSearchIndex } from '../modules/db/LocalSearchIndex.ts';
import { CreatorGraphStore, isAutoMergeSafeCreatorName } from '../modules/db/CreatorGraphStore.ts';
import { migrateLegacyJsonToSqlite } from '../modules/db/legacyMigrator.ts';
import { makeFixtureEdition } from '../eval/labels.ts';

describe('Workstream B — SQLite Data Layer (WAL, Migrations, OpLog, FTS5, CreatorGraph, Backups)', () => {
  it('initializes schema v1, passes PRAGMA integrity_check, and creates rolling VACUUM INTO backups', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-db-'));
    try {
      const dbPath = path.join(tmpDir, 'hub.db');
      const db = new HubDatabase(dbPath);
      assert.equal(db.getSchemaVersion(), HUB_SCHEMA_VERSION);
      assert.equal(db.checkIntegrity().ok, true);

      db.recordSourceCall({
        source: 'dlsite',
        host: 'www.dlsite.com',
        operation: 'resolve',
        status: 200,
        ok: true,
        cacheHit: false,
        durationMs: 145,
      });
      db.recordSourceCall({
        source: 'dlsite',
        host: 'www.dlsite.com',
        operation: 'resolve',
        status: 200,
        ok: true,
        cacheHit: true,
        durationMs: 2,
      });
      db.recordUnmappedTag('未翻訳タグ', 'dlsite');
      db.recordUnmappedTag('未翻訳タグ', 'dlsite');

      const telemetry = db.getSourceTelemetry();
      assert.equal(telemetry.length, 1);
      assert.equal(telemetry[0].totalCalls, 2);
      assert.equal(telemetry[0].cacheHits, 1);
      assert.equal(telemetry[0].cacheHitRate, 0.5);

      const unmapped = db.listTopUnmappedTags(5);
      assert.equal(unmapped[0].rawTag, '未翻訳タグ');
      assert.equal(unmapped[0].seenCount, 2);

      const backupPath = db.createRollingBackup(path.join(tmpDir, 'backups'), 3);
      assert.ok(backupPath && fs.existsSync(backupPath));

      const stats = db.getStats();
      assert.equal(stats.schemaVersion, 1);
      assert.equal(stats.integrityOk, true);
      assert.equal(stats.counts.sourceCalls, 2);
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('folds event-sourced curation ops deterministically with undo/redo', () => {
    const db = new HubDatabase(':memory:');
    const log = new CurationOpLog(db);

    log.appendOp('artist:minamoto', 'merge', { entryIds: ['e1', 'e2'] });
    log.appendOp('artist:minamoto', 'borderline_decision', {
      pairKey: 'e3::e4',
      decision: 'rejected',
    });
    log.appendOp('artist:minamoto', 'discard', { entryId: 'e5' });

    let folded = log.getFoldedState('artist:minamoto');
    assert.deepEqual(folded.overrides.forcedMerges, [['e1', 'e2']]);
    assert.deepEqual(folded.overrides.borderlineDecisions, { 'e3::e4': 'rejected' });
    assert.deepEqual(folded.overrides.discardedEntryIds, ['e5']);

    // Undo discard
    const undone = log.undo('artist:minamoto');
    assert.ok(undone);
    folded = log.getFoldedState('artist:minamoto');
    assert.deepEqual(folded.overrides.discardedEntryIds, []);

    // Redo discard
    const redone = log.redo('artist:minamoto');
    assert.ok(redone);
    folded = log.getFoldedState('artist:minamoto');
    assert.deepEqual(folded.overrides.discardedEntryIds, ['e5']);
    db.close();
  });

  it('indexes editions into FTS5 trigram and falls back to LIKE for < 3 char CJK queries', () => {
    const db = new HubDatabase(':memory:');
    const index = new LocalSearchIndex(db);

    index.upsertMany([
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ880001',
        title: 'お肉屋さんの看板娘',
        titleEnglish: 'Butcher Shop Poster Girl',
        authors: ['Minamoto'],
        tags: ['slice of life'],
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '880002',
        title: '[Minamoto] Summer Beach Memories [English]',
        titleNative: '[Minamoto] 夏の海辺の思い出',
        language: 'English',
        authors: ['Minamoto'],
        tags: ['swimsuit'],
      }),
    ]);

    // 2-character CJK query (trigram FTS5 would return 0; hybrid fallback must match!)
    const shortHits = index.search('お肉');
    assert.equal(shortHits.length, 1);
    assert.equal(shortHits[0].sourceId, 'RJ880001');
    assert.equal(shortHits[0].matchKind, 'short-like');

    // 1-character CJK query
    const oneCharHits = index.search('肉');
    assert.equal(oneCharHits.length, 1);
    assert.equal(oneCharHits[0].sourceId, 'RJ880001');

    // >= 3-char query uses FTS5 trigram
    const ftsHits = index.search('Summer Beach');
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0].sourceId, '880002');
    assert.equal(ftsHits[0].matchKind, 'fts5-trigram');

    // Direct work code lookup via FTS5
    const codeHits = index.search('RJ880001');
    assert.equal(codeHits.length, 1);
    db.close();
  });

  it('persists creator/circle identity graph and blocks unsafe auto-merge of short/common names', () => {
    const db = new HubDatabase(':memory:');
    const graph = new CreatorGraphStore(db);

    assert.equal(isAutoMergeSafeCreatorName('Ai'), false);
    assert.equal(isAutoMergeSafeCreatorName('Sora'), false);
    assert.equal(isAutoMergeSafeCreatorName('Minamoto'), true);

    const artist = graph.upsertCreator('artist', 'Minamoto');
    const circle = graph.upsertCreator('circle', 'Minamoto Works');

    // Auto-merge of ambiguous short name is refused unless humanConfirmed
    assert.equal(graph.addAlias(artist.id, 'Ai', { source: 'e-hentai', humanConfirmed: false }), false);
    assert.equal(graph.addAlias(artist.id, 'みなもと', { source: 'dlsite', humanConfirmed: false }), true);
    assert.equal(graph.addAlias(artist.id, 'Ai', { source: 'manual', humanConfirmed: true }), true);

    graph.linkArtistToCircle(artist.id, circle.id, { source: 'dlsite', confidence: 0.95 });

    const resolved = graph.resolve('みなもと');
    assert.equal(resolved.canonical?.canonicalName, 'Minamoto');
    assert.equal(resolved.circles.length, 1);
    assert.equal(resolved.circles[0].canonicalName, 'Minamoto Works');
    db.close();
  });

  it('performs idempotent legacy JSON strangler migration with pre-migration backup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-mig-'));
    try {
      const catalogsDir = path.join(tmpDir, 'workspace', 'catalogs');
      fs.mkdirSync(catalogsDir, { recursive: true });
      fs.writeFileSync(
        path.join(catalogsDir, 'test.json'),
        JSON.stringify({
          catalog: {
            entries: [
              {
                listings: [
                  {
                    source: 'dlsite',
                    sourceId: 'RJ910001',
                    title: '旧データのテスト作品',
                    url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ910001.html',
                    language: 'Japanese',
                    authors: ['LegacyArtist'],
                    circle: 'LegacyCircle',
                    tags: ['romance'],
                    identifiers: { dlsiteId: 'RJ910001' },
                  },
                ],
              },
            ],
          },
        }),
        'utf8'
      );

      const db = new HubDatabase(path.join(tmpDir, 'hub.db'));
      const first = migrateLegacyJsonToSqlite(db, { dataDir: tmpDir });
      assert.equal(first.alreadyMigrated, false);
      assert.equal(first.importedEditions, 1);
      assert.ok(first.backupDir && fs.existsSync(first.backupDir));

      const second = migrateLegacyJsonToSqlite(db, { dataDir: tmpDir });
      assert.equal(second.alreadyMigrated, true);
      assert.equal(second.importedEditions, 0);

      const search = new LocalSearchIndex(db);
      assert.equal(search.search('旧データ').length, 1);
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
