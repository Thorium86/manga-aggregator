import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistCatalogListing,
  ParsedQuery,
  SourcerResult,
} from '../../core/types.ts';
import { DLsiteSourcer } from '../sourcers/DLsiteSourcer.ts';
import {
  cleanSingleDisplayTitle,
  isJapaneseOrCjk,
  stripGalleryTitleNoise,
} from '../normalizers/TitleNormalizer.ts';
import { extractEdition, extractEditionFromSourcerResult } from './extractEdition.ts';
import { resolveConfinedPath } from './fixtureRecorder.ts';
import { scoreSameWork } from './linker.ts';
import type { Edition } from './types.ts';

interface DLsiteRecoveryCacheEntry {
  status: 'matched' | 'miss';
  workCode?: string;
  listing?: ArtistCatalogListing;
  checkedAt: number;
}

interface DLsiteRecoveryCacheFile {
  schemaVersion: 1;
  entries: Record<string, DLsiteRecoveryCacheEntry>;
}

const DEFAULT_CACHE_DIR = path.resolve(process.cwd(), '.cache');
const CACHE_FILENAME = 'dlsite-recovery.json';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CACHE_ENTRIES = 1000;

export class DLsiteRecoveryCache {
  private cachePath: string;
  private entries: Record<string, DLsiteRecoveryCacheEntry> = {};
  private loaded = false;

  constructor(cacheDir: string = DEFAULT_CACHE_DIR) {
    this.cachePath = resolveConfinedPath(cacheDir, CACHE_FILENAME);
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const raw = fs.readFileSync(this.cachePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DLsiteRecoveryCacheFile>;
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        this.entries = parsed.entries;
      }
    } catch {
      this.entries = {};
    }
  }

  public get(key: string): DLsiteRecoveryCacheEntry | null {
    this.ensureLoaded();
    const hit = this.entries[key];
    if (!hit) return null;
    if (Date.now() - hit.checkedAt > CACHE_TTL_MS) {
      delete this.entries[key];
      return null;
    }
    return hit;
  }

  public set(key: string, entry: DLsiteRecoveryCacheEntry): void {
    this.ensureLoaded();
    this.entries[key] = entry;
    const keys = Object.keys(this.entries);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => this.entries[a].checkedAt - this.entries[b].checkedAt)
        .slice(0, keys.length - MAX_CACHE_ENTRIES)
        .forEach((oldKey) => {
          delete this.entries[oldKey];
        });
    }
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const payload: DLsiteRecoveryCacheFile = {
        schemaVersion: 1,
        entries: this.entries,
      };
      fs.writeFileSync(this.cachePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } catch {
      // Non-fatal if cache cannot be flushed
    }
  }
}

function sourcerResultToCatalogListing(result: SourcerResult): ArtistCatalogListing {
  const workCode = String(result.identifiers.dlsiteId || result.sourceUrl);
  return {
    source: 'dlsite',
    sourceId: workCode,
    title: result.titleNative || result.titleEnglish || workCode,
    titleNative: result.titleNative,
    titleEnglish: result.titleEnglish,
    url: result.sourceUrl,
    coverUrl: result.coverUrl,
    releaseDate: result.releaseDate,
    language: 'Japanese',
    category: result.ageRating,
    authors: result.artists || [],
    circle: result.circle,
    parodies: result.parodies,
    tags: result.tags || [],
    seriesId: result.series?.seriesId,
    seriesName: result.series?.seriesName,
    identifiers: {
      dlsiteId: result.identifiers.dlsiteId,
    },
  };
}

/**
 * Targeted DLsite link recovery before falling back to E-Hentai structural metadata:
 * 1. Direct embedded RJ/BJ/VJ code in E-Hentai/nhentai title or tags
 * 2. Cleaned Japanese title (`title_jpn`) + circle/artist lookup validated by `scoreSameWork()`
 *    (creator overlap and ~10% page-count / title agreement, never blind fuzzy guesses)
 * Cached on disk under `.cache/dlsite-recovery.json`.
 */
export async function recoverDLsiteLinkForEdition(
  edition: Edition,
  dlsiteSourcer: DLsiteSourcer,
  cache: DLsiteRecoveryCache
): Promise<ArtistCatalogListing | null> {
  if (edition.source === 'dlsite') return edition.rawListing ?? null;

  const cacheKey = edition.editionKey;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached.status === 'matched' ? (cached.listing ?? null) : null;
  }

  // Step 1: Embedded RJ/BJ/VJ code directly in gallery title or tags
  const embeddedCode = edition.embeddedDlsiteIds[0];
  if (embeddedCode) {
    try {
      const directQuery: ParsedQuery = {
        rawInput: embeddedCode,
        cleanTitle: cleanSingleDisplayTitle(edition.titleNative || edition.title),
        workCode: embeddedCode,
        artist: edition.authors[0],
        circle: edition.circle,
        flags: [],
      };
      const resolved = await dlsiteSourcer.resolve(directQuery);
      if (resolved) {
        const listing = sourcerResultToCatalogListing(resolved);
        cache.set(cacheKey, {
          status: 'matched',
          workCode: resolved.identifiers.dlsiteId,
          listing,
          checkedAt: Date.now(),
        });
        return listing;
      }
    } catch {
      // Continue to step 2
    }
  }

  // Step 2: Cleaned Japanese title_jpn + circle/artist lookup validated via scoreSameWork()
  const nativeClean = edition.titleNative ? stripGalleryTitleNoise(edition.titleNative) : '';
  if (nativeClean && isJapaneseOrCjk(nativeClean) && nativeClean.length >= 2) {
    try {
      const query: ParsedQuery = {
        rawInput: nativeClean,
        cleanTitle: nativeClean,
        artist: edition.authors[0],
        circle: edition.circle,
        flags: [],
      };
      const resolved = await dlsiteSourcer.resolve(query);
      if (resolved && resolved.confidence >= 0.55) {
        const candidateEdition = extractEditionFromSourcerResult(resolved);
        const validation = scoreSameWork(edition, candidateEdition);
        if (!validation.cannotLink && (validation.linked || validation.score >= 0.62)) {
          const listing = sourcerResultToCatalogListing(resolved);
          cache.set(cacheKey, {
            status: 'matched',
            workCode: resolved.identifiers.dlsiteId,
            listing,
            checkedAt: Date.now(),
          });
          return listing;
        }
      }
    } catch {
      // Fall through to miss
    }
  }

  cache.set(cacheKey, { status: 'miss', checkedAt: Date.now() });
  return null;
}

/**
 * E-Hentai structural fallback selector:
 * When a work has multiple E-Hentai galleries in the same language (and no DLsite anchor),
 * picks the cleanest gallery per language preferring:
 * 1. non-expunged
 * 2. current_gid / latest version in chain
 * 3. highest page count
 * 4. earliest post date
 * Always preserves ALL languages as distinct sibling editions.
 */
export function selectBestEHentaiEditionPerLanguage(editions: Edition[]): Edition[] {
  const nonEh: Edition[] = [];
  const ehByLang = new Map<string, Edition[]>();

  for (const ed of editions) {
    if (ed.source !== 'e-hentai') {
      nonEh.push(ed);
      continue;
    }
    if (ed.expunged) continue;
    const list = ehByLang.get(ed.languageCode) ?? [];
    list.push(ed);
    ehByLang.set(ed.languageCode, list);
  }

  const chosenEh: Edition[] = [];
  for (const group of ehByLang.values()) {
    const sorted = [...group].sort((a, b) => {
      const curA = a.currentGid && a.currentGid === a.identifiers.ehGalleryId ? 1 : 0;
      const curB = b.currentGid && b.currentGid === b.identifiers.ehGalleryId ? 1 : 0;
      if (curB !== curA) return curB - curA;
      const pDiff = (b.pageCount ?? 0) - (a.pageCount ?? 0);
      if (pDiff !== 0) return pDiff;
      return (a.releaseDate || '9999-99-99').localeCompare(b.releaseDate || '9999-99-99');
    });
    if (sorted[0]) chosenEh.push(sorted[0]);
  }

  return [...nonEh, ...chosenEh];
}

/**
 * Runs bounded targeted DLsite recovery for catalog listings that have an embedded RJ code
 * without a corresponding DLsite listing already present in the discovery set.
 */
export async function recoverMissingDLsiteListings(
  listings: ArtistCatalogListing[],
  dlsiteSourcer: DLsiteSourcer,
  cache: DLsiteRecoveryCache,
  maxRecoveries = 4
): Promise<ArtistCatalogListing[]> {
  const existingDlsiteCodes = new Set(
    listings
      .filter((l) => l.source === 'dlsite' && l.identifiers.dlsiteId)
      .map((l) => l.identifiers.dlsiteId!.toUpperCase())
  );

  const recovered: ArtistCatalogListing[] = [];
  let attempts = 0;

  for (const listing of listings) {
    if (attempts >= maxRecoveries) break;
    if (listing.source === 'dlsite') continue;

    const ed = extractEdition(listing);
    const embeddedCode = ed.embeddedDlsiteIds[0];
    if (!embeddedCode || existingDlsiteCodes.has(embeddedCode)) continue;

    attempts += 1;
    const found = await recoverDLsiteLinkForEdition(ed, dlsiteSourcer, cache);
    if (found && found.identifiers.dlsiteId && !existingDlsiteCodes.has(found.identifiers.dlsiteId.toUpperCase())) {
      existingDlsiteCodes.add(found.identifiers.dlsiteId.toUpperCase());
      recovered.push(found);
    }
  }

  return recovered;
}
