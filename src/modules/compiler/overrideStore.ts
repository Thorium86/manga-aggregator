import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistSearchScope,
  BorderlineLinkDecision,
  ChapterGroupingOverrides,
  SeriesCustomizationOverride,
} from '../../core/types.ts';
import { buildMemberSetKey } from '../pipeline/SeriesMergePlanner.ts';

export interface CatalogCurationRegistry extends ChapterGroupingOverrides {
  schemaVersion: 2;
  /** Optional audit trail of recent queries that contributed decisions */
  contributors?: Array<{ query: string; scope: ArtistSearchScope; updatedAt: string }>;
  updatedAt: string;
}

/** Backwards-compatible alias returned by saveArtistOverrides */
export interface PersistedArtistOverrides extends ChapterGroupingOverrides {
  schemaVersion: 2;
  query: string;
  scope: ArtistSearchScope;
  updatedAt: string;
}

const DEFAULT_CURATION_DIR = path.resolve(process.cwd(), 'data');
const DEFAULT_CURATION_FILENAME = 'catalog-curation.json';
export const DEFAULT_CURATION_FILE = path.resolve(DEFAULT_CURATION_DIR, DEFAULT_CURATION_FILENAME);
const LEGACY_CACHE_OVERRIDES_DIR = path.resolve(process.cwd(), '.cache', 'catalog-overrides');

function resolveRegistryFilePath(baseDir?: string): string {
  if (baseDir) {
    return path.resolve(baseDir, DEFAULT_CURATION_FILENAME);
  }
  const envFile = process.env.CATALOG_CURATION_FILE?.trim();
  if (envFile) {
    return path.resolve(envFile);
  }
  return path.resolve(DEFAULT_CURATION_DIR, DEFAULT_CURATION_FILENAME);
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
  ).slice(0, 2000);

  const discardedEntryIds = Array.from(
    new Set(
      (Array.isArray(input?.discardedEntryIds) ? input.discardedEntryIds : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 200)
    )
  ).slice(0, 2000);

  const seriesCustomizations: Record<string, SeriesCustomizationOverride> = {};
  if (
    input?.seriesCustomizations &&
    typeof input.seriesCustomizations === 'object' &&
    !Array.isArray(input.seriesCustomizations)
  ) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(input.seriesCustomizations)) {
      if (count >= 500) break;
      const key = rawKey.trim().slice(0, 200);
      if (!key || !rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;

      const custom: SeriesCustomizationOverride = {};
      if (Array.isArray(rawVal.memberIds)) {
        const cleanMembers = Array.from(
          new Set(
            rawVal.memberIds
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter((id) => id.length > 0 && id.length <= 200)
          )
        ).slice(0, 200);
        if (cleanMembers.length > 0) {
          custom.memberIds = cleanMembers;
        }
      }

      if (typeof rawVal.title === 'string' && rawVal.title.trim()) {
        custom.title = rawVal.title.trim().slice(0, 300);
      }

      // Never persist coverUrl: null (only persist explicit, safe HTTP/HTTPS cover URLs)
      if (isSafeCoverUrl(rawVal.coverUrl)) {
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

      if (typeof rawVal.updatedAt === 'string' && rawVal.updatedAt.trim()) {
        custom.updatedAt = rawVal.updatedAt.trim().slice(0, 64);
      }

      const hasSubstantiveFields = Boolean(
        custom.title ||
          custom.coverUrl ||
          (custom.chapterOrder && custom.chapterOrder.length > 0) ||
          (custom.chapterNumbers && Object.keys(custom.chapterNumbers).length > 0)
      );

      if (hasSubstantiveFields) {
        // Ensure memberIds are populated even when migrating legacy single-entry keys
        if (!custom.memberIds || custom.memberIds.length === 0) {
          if (custom.chapterOrder && custom.chapterOrder.length > 0) {
            custom.memberIds = [...custom.chapterOrder];
          } else if (key.startsWith('set:')) {
            const parsed = key.slice(4).split('|').filter(Boolean);
            if (parsed.length > 0) custom.memberIds = parsed;
          } else {
            custom.memberIds = [key];
          }
        }
        const canonicalKey =
          custom.memberIds && custom.memberIds.length > 0
            ? buildMemberSetKey(custom.memberIds)
            : key;
        seriesCustomizations[canonicalKey] = custom;
        count += 1;
      }
    }
  }

  const borderlineDecisions: Record<string, BorderlineLinkDecision> = {};
  if (
    input?.borderlineDecisions &&
    typeof input.borderlineDecisions === 'object' &&
    !Array.isArray(input.borderlineDecisions)
  ) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(input.borderlineDecisions)) {
      if (count >= 2000) break;
      const key = rawKey.trim().slice(0, 240);
      if (key && (rawVal === 'confirmed' || rawVal === 'rejected')) {
        borderlineDecisions[key] = rawVal;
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
  if (Object.keys(borderlineDecisions).length > 0) {
    result.borderlineDecisions = borderlineDecisions;
  }
  return result;
}

/**
 * Merges two ChapterGroupingOverrides objects without losing unrelated artist/circle decisions.
 * When `scopedEntryIds` is provided, existing rules touching those entry IDs are replaced by `incoming`,
 * while rules for completely unrelated entry IDs are preserved untouched.
 */
export function mergeCurationOverrides(
  existing: ChapterGroupingOverrides,
  incoming: ChapterGroupingOverrides,
  scopedEntryIds?: string[]
): ChapterGroupingOverrides {
  const cleanExisting = sanitizeOverrides(existing);
  const cleanIncoming = sanitizeOverrides(incoming);

  // If no scope filter is provided, treat incoming as the authoritative global snapshot
  if (!scopedEntryIds || scopedEntryIds.length === 0) {
    return cleanIncoming;
  }

  const scopeSet = new Set(scopedEntryIds.map((id) => id.trim()).filter(Boolean));
  if (scopeSet.size === 0) return cleanIncoming;

  // Preserve existing forcedMerges that don't intersect the active catalog scope
  const untouchedMerges = cleanExisting.forcedMerges.filter(
    (grp) => !grp.some((id) => scopeSet.has(id))
  );
  const mergedForcedMerges = [...untouchedMerges, ...cleanIncoming.forcedMerges];

  // Preserve existing forcedSplits & discardedEntryIds outside the active catalog scope
  const untouchedSplits = cleanExisting.forcedSplits.filter((id) => !scopeSet.has(id));
  const mergedForcedSplits = Array.from(new Set([...untouchedSplits, ...cleanIncoming.forcedSplits]));

  const untouchedDiscarded = (cleanExisting.discardedEntryIds ?? []).filter(
    (id) => !scopeSet.has(id)
  );
  const mergedDiscarded = Array.from(
    new Set([...untouchedDiscarded, ...(cleanIncoming.discardedEntryIds ?? [])])
  );

  // Preserve existing seriesCustomizations outside the active catalog scope
  const mergedCustomizations: Record<string, SeriesCustomizationOverride> = {};
  for (const [k, v] of Object.entries(cleanExisting.seriesCustomizations ?? {})) {
    const members = v.memberIds ?? [k];
    if (!members.some((id) => scopeSet.has(id))) {
      mergedCustomizations[k] = v;
    }
  }
  for (const [k, v] of Object.entries(cleanIncoming.seriesCustomizations ?? {})) {
    mergedCustomizations[k] = v;
  }

  // Merge borderline decisions (incoming overrides matching keys; unrelated pairs stay preserved)
  const mergedBorderline: Record<string, BorderlineLinkDecision> = {
    ...(cleanExisting.borderlineDecisions ?? {}),
    ...(cleanIncoming.borderlineDecisions ?? {}),
  };

  return sanitizeOverrides({
    forcedMerges: mergedForcedMerges,
    forcedSplits: mergedForcedSplits,
    discardedEntryIds: mergedDiscarded,
    seriesCustomizations: mergedCustomizations,
    borderlineDecisions: mergedBorderline,
  });
}

/**
 * One-time migration from legacy per-artist `.cache/catalog-overrides/*.json` files into the
 * single shared curation registry when `data/catalog-curation.json` does not yet exist.
 */
function migrateLegacyCacheOverridesIfPresent(): ChapterGroupingOverrides | null {
  try {
    if (!fs.existsSync(LEGACY_CACHE_OVERRIDES_DIR)) return null;
    const files = fs
      .readdirSync(LEGACY_CACHE_OVERRIDES_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();
    if (files.length === 0) return null;

    const mergedMerges: string[][] = [];
    const mergedSplits = new Set<string>();
    const mergedDiscarded = new Set<string>();
    const mergedCustomizations: Record<string, SeriesCustomizationOverride> = {};
    const mergedBorderline: Record<string, BorderlineLinkDecision> = {};

    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(LEGACY_CACHE_OVERRIDES_DIR, file), 'utf8');
        const parsed = sanitizeOverrides(JSON.parse(raw) as Partial<ChapterGroupingOverrides>);
        parsed.forcedMerges.forEach((g) => mergedMerges.push(g));
        parsed.forcedSplits.forEach((id) => mergedSplits.add(id));
        (parsed.discardedEntryIds ?? []).forEach((id) => mergedDiscarded.add(id));
        Object.assign(mergedCustomizations, parsed.seriesCustomizations ?? {});
        Object.assign(mergedBorderline, parsed.borderlineDecisions ?? {});
      } catch {
        // Skip malformed legacy files
      }
    }

    return sanitizeOverrides({
      forcedMerges: mergedMerges,
      forcedSplits: Array.from(mergedSplits),
      discardedEntryIds: Array.from(mergedDiscarded),
      seriesCustomizations: mergedCustomizations,
      borderlineDecisions: mergedBorderline,
    });
  } catch {
    return null;
  }
}

/**
 * Loads the single shared curation registry (`data/catalog-curation.json` outside `.cache/`).
 * Shared automatically across artist and circle queries and survives clearing `.cache/`.
 */
export function loadGlobalCuration(baseDir?: string): ChapterGroupingOverrides {
  const filePath = resolveRegistryFilePath(baseDir);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CatalogCurationRegistry>;
      return sanitizeOverrides(parsed);
    }
    // Only migrate legacy .cache files when using the default production registry
    if (!baseDir && !process.env.CATALOG_CURATION_FILE) {
      const migrated = migrateLegacyCacheOverridesIfPresent();
      if (migrated) {
        saveGlobalCuration(migrated);
        return migrated;
      }
    }
    return { forcedMerges: [], forcedSplits: [] };
  } catch {
    return { forcedMerges: [], forcedSplits: [] };
  }
}

/**
 * Persists the single shared curation registry (`data/catalog-curation.json` outside `.cache/`).
 */
export function saveGlobalCuration(
  overrides: ChapterGroupingOverrides,
  options?: {
    baseDir?: string;
    contributor?: { query: string; scope: ArtistSearchScope };
    scopedEntryIds?: string[];
  }
): CatalogCurationRegistry {
  const filePath = resolveRegistryFilePath(options?.baseDir);
  let existingRecord: Partial<CatalogCurationRegistry> | null = null;
  try {
    if (fs.existsSync(filePath)) {
      existingRecord = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CatalogCurationRegistry>;
    }
  } catch {
    existingRecord = null;
  }

  const nextOverrides = options?.scopedEntryIds?.length
    ? mergeCurationOverrides(
        sanitizeOverrides(existingRecord),
        overrides,
        options.scopedEntryIds
      )
    : sanitizeOverrides(overrides);

  const nowIso = new Date().toISOString();
  const contributors = Array.isArray(existingRecord?.contributors)
    ? [...existingRecord.contributors]
    : [];
  if (options?.contributor?.query?.trim()) {
    const q = options.contributor.query.trim();
    const s = options.contributor.scope;
    const filtered = contributors.filter(
      (c) => !(c.query.toLowerCase() === q.toLowerCase() && c.scope === s)
    );
    filtered.unshift({ query: q, scope: s, updatedAt: nowIso });
    contributors.length = 0;
    contributors.push(...filtered.slice(0, 100));
  }

  const record: CatalogCurationRegistry = {
    schemaVersion: 2,
    forcedMerges: nextOverrides.forcedMerges,
    forcedSplits: nextOverrides.forcedSplits,
    ...(nextOverrides.discardedEntryIds?.length
      ? { discardedEntryIds: nextOverrides.discardedEntryIds }
      : {}),
    ...(nextOverrides.seriesCustomizations &&
    Object.keys(nextOverrides.seriesCustomizations).length > 0
      ? { seriesCustomizations: nextOverrides.seriesCustomizations }
      : {}),
    ...(nextOverrides.borderlineDecisions &&
    Object.keys(nextOverrides.borderlineDecisions).length > 0
      ? { borderlineDecisions: nextOverrides.borderlineDecisions }
      : {}),
    ...(contributors.length > 0 ? { contributors } : {}),
    updatedAt: nowIso,
  };

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return record;
}

/**
 * Loads curation decisions from the single shared registry.
 * Artist and circle queries now share the same registry outside `.cache/`.
 */
export function loadArtistOverrides(
  _query: string,
  _scope: ArtistSearchScope = 'artist',
  baseDir?: string
): ChapterGroupingOverrides {
  return loadGlobalCuration(baseDir);
}

/**
 * Saves curation decisions to the single shared registry outside `.cache/`.
 */
export function saveArtistOverrides(
  query: string,
  scope: ArtistSearchScope,
  overrides: ChapterGroupingOverrides,
  baseDir?: string,
  scopedEntryIds?: string[]
): PersistedArtistOverrides {
  const trimmed = (query || '').trim() || 'global';
  const saved = saveGlobalCuration(overrides, {
    baseDir,
    contributor: { query: trimmed, scope },
    scopedEntryIds,
  });

  return {
    schemaVersion: 2,
    query: trimmed,
    scope,
    forcedMerges: saved.forcedMerges,
    forcedSplits: saved.forcedSplits,
    ...(saved.discardedEntryIds?.length ? { discardedEntryIds: saved.discardedEntryIds } : {}),
    ...(saved.seriesCustomizations && Object.keys(saved.seriesCustomizations).length > 0
      ? { seriesCustomizations: saved.seriesCustomizations }
      : {}),
    ...(saved.borderlineDecisions && Object.keys(saved.borderlineDecisions).length > 0
      ? { borderlineDecisions: saved.borderlineDecisions }
      : {}),
    updatedAt: saved.updatedAt,
  };
}
