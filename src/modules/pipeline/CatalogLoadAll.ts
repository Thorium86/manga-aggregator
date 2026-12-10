import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CatalogSourceName,
} from '../../core/types.ts';
import type { PipelineChapterDraft } from './types.ts';
import {
  ALL_METADATA_SOURCES,
  mergeDiscoveredChapters,
  type ExplicitSourceMap,
} from './SelectiveRegenerator.ts';

export const DEFAULT_LOAD_ALL_CONCURRENCY = 3;
export const MAX_LOAD_ALL_CONCURRENCY = 6;
export const MAX_LOAD_ALL_EXTRA_PAGES = 6;
export const MAX_EXTRA_CHAPTER_URLS_PER_TARGET = 12;

export type LoadAllItemStatus = 'queued' | 'loading' | 'loaded' | 'error';

export type LoadAllPhase = 'idle' | 'paging' | 'hydrating' | 'completed' | 'cancelled';

export interface CatalogLoadAllTarget {
  /** Stable identifier (series.id in grouped mode, entry.id in flat mode). */
  targetId: string;
  /** Session edit / hydrated chapter map key (`series:<id>` or `entry:<id>`). */
  editKey: string;
  /** Primary ArtistCatalogEntry ID used to populate `resolvedCache`. */
  primaryEntryId: string;
  /** Every entry ID covered by this target. */
  entryIds: string[];
  /** Human-readable display title for progress UI. */
  title: string;
  /** Search query sent to `/api/resolve/selective`. */
  query: string;
  artist?: string;
  circle?: string;
  enabledSources: CatalogSourceName[];
  explicitSources: ExplicitSourceMap;
  extraChapterUrls: string[];
}

export interface CatalogLoadAllState {
  phase: LoadAllPhase;
  pagesFetched: number;
  totalTargets: number;
  completedTargets: number;
  failedTargets: number;
  chaptersPulled: number;
  activeTitles: string[];
  itemStatusById: Record<string, LoadAllItemStatus>;
  itemErrorById: Record<string, string>;
  errorSummary?: string;
}

export function createInitialLoadAllState(): CatalogLoadAllState {
  return {
    phase: 'idle',
    pagesFetched: 0,
    totalTargets: 0,
    completedTargets: 0,
    failedTargets: 0,
    chaptersPulled: 0,
    activeTitles: [],
    itemStatusById: {},
    itemErrorById: {},
  };
}

function isSafeAcquirableGalleryUrl(url?: string): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  return /(?:^https?:\/\/(?:www\.)?(?:nhentai\.net|e-hentai\.org|exhentai\.org|asmhentai\.com|hitomi\.la)\/)/i.test(
    trimmed
  );
}

/**
 * Extracts validated explicit source IDs/URLs and acquirable chapter URLs from a single catalog entry.
 */
export function extractExplicitSourcesForEntry(entry: ArtistCatalogEntry): {
  explicitSources: ExplicitSourceMap;
  extraChapterUrls: string[];
} {
  const explicitSources: ExplicitSourceMap = {};
  const extraUrlSet = new Set<string>();

  const findEditionUrl = (src: CatalogSourceName) =>
    entry.editions.find((ed) => ed.source === src && /^https?:\/\//i.test(ed.url || ''))?.url?.trim();

  const dl = findEditionUrl('dlsite') || entry.identifiers.dlsiteId;
  if (dl) explicitSources.dlsite = String(dl);

  const eh =
    findEditionUrl('e-hentai') ||
    (entry.identifiers.ehGalleryId && entry.identifiers.ehGalleryToken
      ? `${entry.identifiers.ehGalleryId}/${entry.identifiers.ehGalleryToken}`
      : undefined);
  if (eh) explicitSources['e-hentai'] = eh;

  const mu = findEditionUrl('mangaupdates') || entry.identifiers.mangaUpdatesId;
  if (mu) explicitSources.mangaupdates = String(mu);

  const nh = findEditionUrl('nhentai') || entry.identifiers.nhentaiId;
  if (nh) explicitSources.nhentai = String(nh);

  const md = findEditionUrl('mangadex') || entry.identifiers.mangaDexId;
  if (md) explicitSources.mangadex = String(md);

  for (const ed of entry.editions) {
    if ((ed.source === 'e-hentai' || ed.source === 'nhentai') && isSafeAcquirableGalleryUrl(ed.url)) {
      extraUrlSet.add(ed.url.trim());
    }
  }

  return {
    explicitSources,
    extraChapterUrls: Array.from(extraUrlSet).slice(0, MAX_EXTRA_CHAPTER_URLS_PER_TARGET),
  };
}

/**
 * Extracts explicit source IDs/URLs (prioritizing primary chapter & DLsite chapters) and all
 * acquirable chapter/bundle gallery URLs (capped at 12) across an entire ArtistSeriesGroup.
 */
export function extractExplicitSourcesForSeries(series: ArtistSeriesGroup): {
  primaryEntry: ArtistCatalogEntry | null;
  explicitSources: ExplicitSourceMap;
  extraChapterUrls: string[];
} {
  const primaryEntry =
    series.chapters.find((c) => c.entryId === series.primaryChapterId)?.entry ??
    series.chapters[0]?.entry ??
    null;

  const explicitSources: ExplicitSourceMap = {};
  const extraUrlSet = new Set<string>();

  // Order entries with primary first, then DLsite-bearing entries, then remaining chapters
  const orderedEntries: ArtistCatalogEntry[] = [];
  if (primaryEntry) orderedEntries.push(primaryEntry);
  for (const ch of series.chapters) {
    if (!orderedEntries.some((e) => e.id === ch.entry.id)) {
      orderedEntries.push(ch.entry);
    }
  }

  for (const entry of orderedEntries) {
    const extracted = extractExplicitSourcesForEntry(entry);
    for (const src of ALL_METADATA_SOURCES) {
      if (!explicitSources[src] && extracted.explicitSources[src]) {
        explicitSources[src] = extracted.explicitSources[src];
      }
    }
    for (const url of extracted.extraChapterUrls) {
      extraUrlSet.add(url);
    }
  }

  // Also include acquirable bundle editions (e.g., official compilations / range galleries)
  for (const bundle of series.bundles ?? []) {
    const extracted = extractExplicitSourcesForEntry(bundle.entry);
    for (const src of ALL_METADATA_SOURCES) {
      if (!explicitSources[src] && extracted.explicitSources[src]) {
        explicitSources[src] = extracted.explicitSources[src];
      }
    }
    for (const url of extracted.extraChapterUrls) {
      extraUrlSet.add(url);
    }
  }

  return {
    primaryEntry,
    explicitSources,
    extraChapterUrls: Array.from(extraUrlSet).slice(0, MAX_EXTRA_CHAPTER_URLS_PER_TARGET),
  };
}

/**
 * Builds the ordered list of Load All hydration & material-pull targets for the current catalog view.
 */
export function buildLoadAllTargetsForCatalog(params: {
  viewMode: 'grouped' | 'flat';
  seriesGroups: ArtistSeriesGroup[];
  entries: ArtistCatalogEntry[];
  alreadyLoadedIds?: Set<string>;
  forceReload?: boolean;
}): CatalogLoadAllTarget[] {
  const { viewMode, seriesGroups, entries, alreadyLoadedIds, forceReload = false } = params;
  const targets: CatalogLoadAllTarget[] = [];

  if (viewMode === 'grouped') {
    for (const series of seriesGroups) {
      if (!forceReload && alreadyLoadedIds?.has(series.id)) continue;
      const { primaryEntry, explicitSources, extraChapterUrls } =
        extractExplicitSourcesForSeries(series);
      if (!primaryEntry) continue;

      targets.push({
        targetId: series.id,
        editKey: `series:${series.id}`,
        primaryEntryId: primaryEntry.id,
        entryIds: series.chapters.map((c) => c.entryId),
        title: series.baseTitle || primaryEntry.displayTitle,
        query: primaryEntry.resolveInput || series.baseTitle || primaryEntry.displayTitle,
        artist: series.creators.artists[0] || primaryEntry.creators.artists[0],
        circle: series.creators.circle || primaryEntry.creators.circle,
        enabledSources: [...ALL_METADATA_SOURCES],
        explicitSources,
        extraChapterUrls,
      });
    }
    return targets;
  }

  for (const entry of entries) {
    if (!forceReload && alreadyLoadedIds?.has(entry.id)) continue;
    const { explicitSources, extraChapterUrls } = extractExplicitSourcesForEntry(entry);
    targets.push({
      targetId: entry.id,
      editKey: `entry:${entry.id}`,
      primaryEntryId: entry.id,
      entryIds: [entry.id],
      title: entry.displayTitle,
      query: entry.resolveInput || entry.displayTitle,
      artist: entry.creators.artists[0],
      circle: entry.creators.circle,
      enabledSources: [...ALL_METADATA_SOURCES],
      explicitSources,
      extraChapterUrls,
    });
  }
  return targets;
}

/**
 * Merges probed/discovered chapter material into a chapter list without duplicating galleries,
 * and enriches existing segments with verified page counts, covers, and inferred scanlators.
 */
export function mergeHydratedChaptersIntoBase(
  baseChapters: PipelineChapterDraft[],
  discoveredChapters: PipelineChapterDraft[]
): {
  chapters: PipelineChapterDraft[];
  attachedCount: number;
  addedCount: number;
  enrichedCount: number;
} {
  if (discoveredChapters.length === 0) {
    return {
      chapters: baseChapters.map((c) => ({ ...c, segments: c.segments.map((s) => ({ ...s })) })),
      attachedCount: 0,
      addedCount: 0,
      enrichedCount: 0,
    };
  }

  // Index discovered segments by normalized sourceKey (`sourceType:sourceId`) to enrich existing segments
  const discoveredSegByKey = new Map<
    string,
    {
      pageCount?: number;
      coverUrl?: string | null;
      inferredScanlator?: string;
      scanlatorSource?: PipelineChapterDraft['scanlatorSource'];
      scanlatorCandidates?: PipelineChapterDraft['scanlatorCandidates'];
      title?: string;
    }
  >();

  for (const ch of discoveredChapters) {
    for (const seg of ch.segments) {
      const key = `${seg.sourceType}:${(seg.sourceId || seg.sourceUrl || '').trim().toLowerCase()}`;
      if (!key.endsWith(':')) {
        discoveredSegByKey.set(key, {
          pageCount: seg.pageCount,
          coverUrl: seg.coverUrl,
          inferredScanlator: seg.inferredScanlator || ch.scanlationGroup || undefined,
          scanlatorSource: seg.scanlatorSource || ch.scanlatorSource,
          scanlatorCandidates:
            seg.scanlatorCandidates?.length
              ? seg.scanlatorCandidates
              : ch.scanlatorCandidates,
          title: seg.title,
        });
      }
    }
  }

  let enrichedCount = 0;
  const enrichedBase = baseChapters.map((ch) => {
    let chapterScanlator = ch.scanlationGroup;
    let chapterScanSource = ch.scanlatorSource;
    let chapterScanCandidates = ch.scanlatorCandidates;

    const nextSegments = ch.segments.map((seg) => {
      const key = `${seg.sourceType}:${(seg.sourceId || seg.sourceUrl || '').trim().toLowerCase()}`;
      const match = discoveredSegByKey.get(key);
      if (!match) return { ...seg };

      let updated = false;
      const nextSeg = { ...seg };
      if ((!nextSeg.pageCount || nextSeg.pageCount <= 0) && match.pageCount && match.pageCount > 0) {
        nextSeg.pageCount = match.pageCount;
        updated = true;
      }
      if (!nextSeg.coverUrl && match.coverUrl) {
        nextSeg.coverUrl = match.coverUrl;
        updated = true;
      }
      if (!nextSeg.inferredScanlator && match.inferredScanlator) {
        nextSeg.inferredScanlator = match.inferredScanlator;
        nextSeg.scanlatorSource = match.scanlatorSource;
        updated = true;
      }
      if ((!nextSeg.scanlatorCandidates || nextSeg.scanlatorCandidates.length === 0) && match.scanlatorCandidates?.length) {
        nextSeg.scanlatorCandidates = match.scanlatorCandidates;
        updated = true;
      }
      if (!chapterScanlator.trim() && match.inferredScanlator) {
        chapterScanlator = match.inferredScanlator;
        chapterScanSource = match.scanlatorSource;
      }
      if ((!chapterScanCandidates || chapterScanCandidates.length === 0) && match.scanlatorCandidates?.length) {
        chapterScanCandidates = match.scanlatorCandidates;
      }
      if (updated) enrichedCount += 1;
      return nextSeg;
    });

    return {
      ...ch,
      scanlationGroup: chapterScanlator,
      scanlatorSource: chapterScanSource,
      scanlatorCandidates: chapterScanCandidates,
      segments: nextSegments,
    };
  });

  const merged = mergeDiscoveredChapters(enrichedBase, discoveredChapters);
  return {
    chapters: merged.chapters,
    attachedCount: merged.attachedCount,
    addedCount: merged.addedCount,
    enrichedCount,
  };
}

/**
 * Executes a bounded concurrent worker queue for loading metadata & pulling chapter material
 * across every catalog entry with clean AbortSignal cancellation and error isolation.
 */
export async function runCatalogLoadAllQueue<TResult>(params: {
  targets: CatalogLoadAllTarget[];
  concurrency?: number;
  signal?: AbortSignal;
  executeTarget: (target: CatalogLoadAllTarget, signal: AbortSignal) => Promise<TResult>;
  onItemStart?: (target: CatalogLoadAllTarget) => void;
  onItemDone?: (target: CatalogLoadAllTarget, result: TResult) => void;
  onItemError?: (target: CatalogLoadAllTarget, message: string) => void;
}): Promise<{
  completed: number;
  failed: number;
  cancelled: boolean;
}> {
  const { targets, signal, executeTarget, onItemStart, onItemDone, onItemError } = params;
  if (targets.length === 0) {
    return { completed: 0, failed: 0, cancelled: Boolean(signal?.aborted) };
  }

  const concurrency = Math.max(
    1,
    Math.min(MAX_LOAD_ALL_CONCURRENCY, Math.floor(params.concurrency ?? DEFAULT_LOAD_ALL_CONCURRENCY))
  );

  const internalController = new AbortController();
  const abortInternal = () => internalController.abort();
  if (signal) {
    if (signal.aborted) {
      return { completed: 0, failed: 0, cancelled: true };
    }
    signal.addEventListener('abort', abortInternal, { once: true });
  }

  let cursor = 0;
  let completed = 0;
  let failed = 0;

  const worker = async () => {
    while (!internalController.signal.aborted) {
      const idx = cursor;
      cursor += 1;
      if (idx >= targets.length) break;

      const target = targets[idx];
      onItemStart?.(target);

      try {
        const result = await executeTarget(target, internalController.signal);
        if (internalController.signal.aborted) break;
        completed += 1;
        onItemDone?.(target, result);
      } catch (err) {
        if (internalController.signal.aborted) break;
        const isAbortErr =
          err instanceof Error &&
          (err.name === 'AbortError' || /aborted/i.test(err.message));
        if (isAbortErr) break;
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        onItemError?.(target, message);
      }
    }
  };

  try {
    const workerCount = Math.min(concurrency, targets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    if (signal) {
      signal.removeEventListener('abort', abortInternal);
    }
  }

  return {
    completed,
    failed,
    cancelled: Boolean(signal?.aborted),
  };
}
