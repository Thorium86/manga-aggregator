import fs from 'node:fs';
import path from 'node:path';
import type { ArtistCatalogListing } from '../../core/types.ts';
import { extractEdition } from '../compiler/extractEdition.ts';
import { loadFullCurationRegistry } from '../compiler/overrideStore.ts';
import type { HubDatabase } from './HubDatabase.ts';
import { CurationOpLog } from './CurationOpLog.ts';
import { LocalSearchIndex } from './LocalSearchIndex.ts';
import { CreatorGraphStore } from './CreatorGraphStore.ts';

export interface LegacyMigrationResult {
  alreadyMigrated: boolean;
  backupDir: string | null;
  importedEditions: number;
  importedCurationOps: number;
  importedCreators: number;
}

const MIGRATION_MARKER_KEY = 'migration:legacy_json_v1';

/**
 * Idempotent strangler migration from legacy JSON files (`data/catalog-curation.json` and
 * `data/workspace/catalogs/*.json`) into the unified SQLite database.
 * Creates an automatic timestamped backup before importing any file.
 */
export function migrateLegacyJsonToSqlite(
  db: HubDatabase,
  options?: { dataDir?: string; force?: boolean }
): LegacyMigrationResult {
  const existing = db.getKv<{ completedAt: string }>(MIGRATION_MARKER_KEY);
  if (existing && !options?.force) {
    return {
      alreadyMigrated: true,
      backupDir: null,
      importedEditions: 0,
      importedCurationOps: 0,
      importedCreators: 0,
    };
  }

  const dataDir = path.resolve(options?.dataDir || 'data');
  const curationPath = path.join(dataDir, 'catalog-curation.json');
  const catalogsDir = path.join(dataDir, 'workspace', 'catalogs');

  let backupDir: string | null = null;
  const hasCuration = fs.existsSync(curationPath);
  const hasCatalogs = fs.existsSync(catalogsDir);

  if (hasCuration || hasCatalogs) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupDir = path.join(dataDir, 'backups', `pre-sqlite-${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    if (hasCuration) {
      fs.copyFileSync(curationPath, path.join(backupDir, 'catalog-curation.json'));
    }
    if (hasCatalogs) {
      const targetCatDir = path.join(backupDir, 'catalogs');
      fs.mkdirSync(targetCatDir, { recursive: true });
      for (const file of fs.readdirSync(catalogsDir)) {
        if (!file.endsWith('.json')) continue;
        fs.copyFileSync(path.join(catalogsDir, file), path.join(targetCatDir, file));
      }
    }
  }

  let importedEditions = 0;
  let importedCurationOps = 0;
  let importedCreators = 0;

  // 1. Import workspace catalog editions into SQLite + FTS5 + CreatorGraph
  const searchIndex = new LocalSearchIndex(db);
  const creatorGraph = new CreatorGraphStore(db);

  if (hasCatalogs) {
    for (const file of fs.readdirSync(catalogsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(catalogsDir, file), 'utf8')) as {
          catalog?: {
            entries?: Array<{
              listings?: ArtistCatalogListing[];
            }>;
          };
        };
        const editions = [];
        for (const entry of parsed?.catalog?.entries ?? []) {
          for (const listing of entry.listings ?? []) {
            const ed = extractEdition(listing);
            editions.push(ed);

            if (ed.circle) {
              const circleRec = creatorGraph.upsertCreator('circle', ed.circle);
              importedCreators += 1;
              for (const author of ed.authors) {
                const artistRec = creatorGraph.upsertCreator('artist', author);
                creatorGraph.linkArtistToCircle(artistRec.id, circleRec.id, {
                  source: ed.source,
                  confidence: 0.8,
                });
              }
            } else {
              for (const author of ed.authors) {
                creatorGraph.upsertCreator('artist', author);
                importedCreators += 1;
              }
            }
          }
        }
        if (editions.length > 0) {
          searchIndex.upsertMany(editions);
          importedEditions += editions.length;
        }
      } catch {
        // Ignore corrupt legacy file
      }
    }
  }

  // 2. Import curation registry into event-sourced curation_ops
  if (hasCuration) {
    const registry = loadFullCurationRegistry(dataDir);
    const opLog = new CurationOpLog(db);
    const catalogKey = 'global';
    const existingOps = opLog.listOps(catalogKey);
    if (existingOps.length === 0) {
      for (const group of registry.forcedMerges ?? []) {
        opLog.appendOp(catalogKey, 'merge', { entryIds: group });
        importedCurationOps += 1;
      }
      for (const splitId of registry.forcedSplits ?? []) {
        opLog.appendOp(catalogKey, 'split', { entryId: splitId });
        importedCurationOps += 1;
      }
      for (const discardedId of registry.discardedEntryIds ?? []) {
        opLog.appendOp(catalogKey, 'discard', { entryId: discardedId });
        importedCurationOps += 1;
      }
      for (const [pairKey, decision] of Object.entries(registry.borderlineDecisions ?? {})) {
        opLog.appendOp(catalogKey, 'borderline_decision', { pairKey, decision });
        importedCurationOps += 1;
      }
    }
  }

  db.setKv(MIGRATION_MARKER_KEY, {
    completedAt: new Date().toISOString(),
    importedEditions,
    importedCurationOps,
    backupDir,
  });

  return {
    alreadyMigrated: false,
    backupDir,
    importedEditions,
    importedCurationOps,
    importedCreators,
  };
}
