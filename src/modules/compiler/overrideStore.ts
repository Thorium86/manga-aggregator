import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistSearchScope,
  ChapterGroupingOverrides,
  SeriesCustomizationOverride,
} from '../../core/types.ts';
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

function isSafeCoverUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  return /^https?:\/\//i.test(trimmed);
}

export function sanitizeOverrides(
  input?: Partial<ChapterGroupingOverrides> | null
): ChapterGroupingOverrides {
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

  const discardedEntryIds = Array.from(
    new Set(
      (Array.isArray(input?.discardedEntryIds) ? input.discardedEntryIds : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 200)
    )
  ).slice(0, 1000);

  const seriesCustomizations: Record<string, SeriesCustomizationOverride> = {};
  if (
    input?.seriesCustomizations &&
    typeof input.seriesCustomizations === 'object' &&
    !Array.isArray(input.seriesCustomizations)
  ) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(input.seriesCustomizations)) {
      if (count >= 300) break;
      const key = rawKey.trim().slice(0, 200);
      if (!key || !rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;

      const custom: SeriesCustomizationOverride = {};
      if (typeof rawVal.title === 'string' && rawVal.title.trim()) {
        custom.title = rawVal.title.trim().slice(0, 300);
      }
      if (rawVal.coverUrl === null) {
        custom.coverUrl = null;
      } else if (isSafeCoverUrl(rawVal.coverUrl)) {
        custom.coverUrl = rawVal.coverUrl.trim();
      }
      if (Array.isArray(rawVal.chapterOrder)) {
        const cleanOrder = Array.from(
          new Set(
            rawVal.chapterOrder
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter((id) => id.length > 0 && id.length <= 200)
          )
        ).slice(0, 200);
        if (cleanOrder.length > 0) {
          custom.chapterOrder = cleanOrder;
        }
      }
      if (
        rawVal.chapterNumbers &&
        typeof rawVal.chapterNumbers === 'object' &&
        !Array.isArray(rawVal.chapterNumbers)
      ) {
        const cleanNumbers: Record<string, string> = {};
        let numCount = 0;
        for (const [entryId, chNum] of Object.entries(rawVal.chapterNumbers)) {
          if (numCount >= 200) break;
          const cleanId = entryId.trim().slice(0, 200);
          const cleanNum = typeof chNum === 'string' ? chNum.trim().slice(0, 24) : '';
          if (cleanId && cleanNum) {
            cleanNumbers[cleanId] = cleanNum;
            numCount += 1;
          }
        }
        if (Object.keys(cleanNumbers).length > 0) {
          custom.chapterNumbers = cleanNumbers;
        }
      }

      if (Object.keys(custom).length > 0) {
        seriesCustomizations[key] = custom;
        count += 1;
      }
    }
  }

  const result: ChapterGroupingOverrides = { forcedMerges, forcedSplits };
  if (discardedEntryIds.length > 0) {
    result.discardedEntryIds = discardedEntryIds;
  }
  if (Object.keys(seriesCustomizations).length > 0) {
    result.seriesCustomizations = seriesCustomizations;
  }
  return result;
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
    ...(clean.discardedEntryIds?.length ? { discardedEntryIds: clean.discardedEntryIds } : {}),
    ...(clean.seriesCustomizations && Object.keys(clean.seriesCustomizations).length > 0
      ? { seriesCustomizations: clean.seriesCustomizations }
      : {}),
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return record;
}
