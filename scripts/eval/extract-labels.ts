import fs from 'node:fs';
import path from 'node:path';
import {
  buildSeedLabeledPairs,
  extractLabeledPairsFromRegistry,
  saveLabeledCorpusFile,
  type LabeledPair,
} from '../../src/eval/labels.ts';
import { loadFullCurationRegistry } from '../../src/modules/compiler/overrideStore.ts';
import { extractEdition } from '../../src/modules/compiler/extractEdition.ts';
import type { ArtistCatalogListing } from '../../src/core/types.ts';
import type { Edition } from '../../src/modules/compiler/types.ts';

function collectEditionsFromWorkspace(workspaceDir: string): Map<string, Edition> {
  const map = new Map<string, Edition>();
  const catalogsDir = path.join(workspaceDir, 'catalogs');
  if (!fs.existsSync(catalogsDir)) return map;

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
      for (const entry of parsed?.catalog?.entries ?? []) {
        for (const listing of entry.listings ?? []) {
          const ed = extractEdition(listing);
          map.set(ed.editionKey, ed);
        }
      }
    } catch {
      // Skip malformed workspace snapshots
    }
  }
  return map;
}

const outPath = path.resolve(process.argv[2] || 'data/eval/labels.json');
const workspaceDir = path.resolve('data/workspace');
const editionsByKey = collectEditionsFromWorkspace(workspaceDir);
const registry = loadFullCurationRegistry();
const extracted = extractLabeledPairsFromRegistry(registry, editionsByKey);
const seed = buildSeedLabeledPairs();

const mergedMap = new Map<string, LabeledPair>();
for (const p of [...seed, ...extracted]) {
  mergedMap.set(p.id, p);
}

const corpus = {
  version: 1 as const,
  generatedAt: new Date().toISOString(),
  pairs: Array.from(mergedMap.values()),
};

saveLabeledCorpusFile(outPath, corpus);
console.log(
  `Saved ${corpus.pairs.length} labeled pairs (${seed.length} seed + ${extracted.length} extracted from curation) to ${outPath}`
);
