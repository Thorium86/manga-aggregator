import fs from 'node:fs';
import path from 'node:path';
import type { ArtistSearchScope, ChapterGroupingOverrides } from '../../core/types.ts';
import { resolveConfinedPath, sanitizeFixtureSlug } from './fixtureRecorder.ts';

export interface PersistedArtistOverrides extends ChapterGroupingOverrides {
  schemaVersion: 1;
  query: string;
  scope: ArtistSearchScope;
  updatedAt: string;
}

const DEFAULT_OVERRIDES_DIR = path.resolve(process.cwd(), '.cache', 'catalog-overrides');

function buildOverrideFilename(query: string, scope: ArtistSearchScope): string {
  const slug = sanitizeFixtureSlug(`${scope}_${query}`);
  return `${slug}.json`;
}

function sanitizeOverrides(input?: Partial<ChapterGroupingOverrides> | null): ChapterGroupingOverrides {
  const forcedMerges: string[][] = [];
  if (Array.isArray(input?.forcedMerges)) {
    for (const group of input.forcedMerges) {
      if (!Array.isArray(group)) continue;
      const clean = Array.from(
        new Set(
          group
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter((id) => id.length > 0 && id.length <= 200)
        )
      );
      if (clean.length >= 2) {
        forcedMerges.push(clean);
      }
    }
  }

  const forcedSplits = Array.from(
    new Set(
      (Array.isArray(input?.forcedSplits) ? input.forcedSplits : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 200)
    )
  );

  return { forcedMerges, forcedSplits };
}

/**
 * Loads persisted manual merge/split overrides for a given artist/circle from disk.
 * Returns empty overrides when no file exists or if the file cannot be read.
 */
export function loadArtistOverrides(
  query: string,
  scope: ArtistSearchScope = 'artist',
  baseDir: string = DEFAULT_OVERRIDES_DIR
): ChapterGroupingOverrides {
  const trimmed = (query || '').trim();
  if (!trimmed) return { forcedMerges: [], forcedSplits: [] };

  try {
    const filePath = resolveConfinedPath(baseDir, buildOverrideFilename(trimmed, scope));
    if (!fs.existsSync(filePath)) {
      return { forcedMerges: [], forcedSplits: [] };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedArtistOverrides>;
    return sanitizeOverrides(parsed);
  } catch {
    return { forcedMerges: [], forcedSplits: [] };
  }
}

/**
 * Saves manual merge/split overrides for a given artist/circle to disk under `.cache/catalog-overrides/`.
 * Survives both pagination and server restarts.
 */
export function saveArtistOverrides(
  query: string,
  scope: ArtistSearchScope,
  overrides: ChapterGroupingOverrides,
  baseDir: string = DEFAULT_OVERRIDES_DIR
): PersistedArtistOverrides {
  const trimmed = (query || '').trim();
  if (!trimmed) {
    throw new Error('Cannot save overrides for an empty artist/circle query.');
  }

  const clean = sanitizeOverrides(overrides);
  const filePath = resolveConfinedPath(baseDir, buildOverrideFilename(trimmed, scope));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const record: PersistedArtistOverrides = {
    schemaVersion: 1,
    query: trimmed,
    scope,
    forcedMerges: clean.forcedMerges,
    forcedSplits: clean.forcedSplits,
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return record;
}
