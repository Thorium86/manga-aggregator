import fs from 'node:fs';
import path from 'node:path';
import type { ArtistSearchScope, ArtistSourcerDiscovery } from '../../core/types.ts';

export interface RecordedCatalogFixture {
  schemaVersion: 1;
  recordedAt: string;
  query: string;
  scope: ArtistSearchScope;
  discoveries: ArtistSourcerDiscovery[];
}

const DEFAULT_FIXTURE_DIR = path.resolve(process.cwd(), 'src', 'tests', 'fixtures', 'catalog');

/**
 * Produces a filesystem-safe ASCII/Unicode slug confined to a single filename component.
 */
export function sanitizeFixtureSlug(raw: string): string {
  const normalized = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return normalized || 'artist_fixture';
}

/**
 * Resolves a fixture file path strictly confined inside `baseDir`.
 */
export function resolveConfinedPath(baseDir: string, filename: string): string {
  const safeBase = path.resolve(baseDir);
  const cleanName = path.basename(filename);
  const resolved = path.resolve(safeBase, cleanName);
  const prefix = safeBase.endsWith(path.sep) ? safeBase : safeBase + path.sep;
  if (!resolved.startsWith(prefix)) {
    throw new Error(`Refused to access path outside confined directory: ${filename}`);
  }
  return resolved;
}

/**
 * Records raw multi-sourcer discovery output to `src/tests/fixtures/catalog/<slug>.json`
 * so the golden compiler test suite can replay real artist searches deterministically offline.
 */
export function recordArtistCatalogFixture(
  query: string,
  scope: ArtistSearchScope,
  discoveries: ArtistSourcerDiscovery[],
  baseDir: string = DEFAULT_FIXTURE_DIR
): { slug: string; filePath: string; itemCount: number } {
  const slug = sanitizeFixtureSlug(query);
  const filePath = resolveConfinedPath(baseDir, `${slug}.json`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const payload: RecordedCatalogFixture = {
    schemaVersion: 1,
    recordedAt: new Date().toISOString(),
    query: query.trim(),
    scope,
    discoveries,
  };

  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const itemCount = discoveries.reduce((sum, d) => sum + d.items.length, 0);
  return { slug, filePath, itemCount };
}
