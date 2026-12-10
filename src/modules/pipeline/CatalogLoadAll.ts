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

export interface MinimalSourceSelectionContext {
  explicitSources: ExplicitSourceMap;
  extraChapterUrls: string[];
  hasCover: boolean;
  tagCount: number;
  hasDescription?: boolean;
  /** When true, bypasses narrowing and queries all 5 metadata sources. */
  queryAllSources?: boolean;
}

/**
 * Selects ONLY the metadata sources needed to fill missing fields for a work instead of
 * fanning out to all 5 sourcers on every hydration request (Phase 5).
 */
export function selectMinimalSourcesForTarget(
  ctx: MinimalSourceSelectionContext
): CatalogSourceName[] {
  if (ctx.queryAllSources) {
    return [...ALL_METADATA_SOURCES];
  }

  const chosen = new Set<CatalogSourceName>();
  const { explicitSources, extraChapterUrls, hasCover, tagCount, hasDescription = false } = ctx;

  // 1. Always prioritize DLsite when an explicit code/URL exists (best synopsis, cover, tags)
  if (explicitSources.dlsite) {
    chosen.add('dlsite');
  }

  // 2. If description or cover is missing and we have no DLsite ID, check MangaUpdates if known,
  //    otherwise include DLsite + E-Hentai for discovery.
  if (!hasDescription && !explicitSources.dlsite) {
    chosen.add('dlsite');
    if (explicitSources.mangaupdates) {
      chosen.add('mangaupdates');
    }
  }

  // 3. If explicit E-Hentai / nhentai URLs exist and tags, cover, or acquirable chapter material need enrichment,
  //    query only the specific gallery provider(s) already matched (or both when nothing acquirable is attached).
  const needsTagsOrCover = !hasCover || tagCount < 3;
  const needsChapterMaterial = extraChapterUrls.length === 0;

  if (explicitSources['e-hentai'] && (needsTagsOrCover || !explicitSources.dlsite)) {
    chosen.add('e-hentai');
  }
  if (explicitSources.nhentai && (needsTagsOrCover || (!explicitSources.dlsite && !explicitSources['e-hentai']))) {
    chosen.add('nhentai');
  }

  if (needsChapterMaterial && !explicitSources['e-hentai'] && !explicitSources.nhentai) {
    chosen.add('e-hentai');
    chosen.add('nhentai');
  }

  // 4. Only include MangaUpdates / MangaDex when explicitly linked AND still missing tags/cover/description
  if (explicitSources.mangaupdates && (!hasDescription || !hasCover)) {
    chosen.add('mangaupdates');
  }
  if (explicitSources.mangadex && !hasCover && !explicitSources.dlsite) {
    chosen.add('mangadex');
  }

  if (chosen.size === 0) {
    // Fallback to the first explicit source or DLsite
    const firstExplicit = ALL_METADATA_SOURCES.find((src) => Boolean(explicitSources[src]));
    chosen.add(firstExplicit ?? 'dlsite');
  }

  return ALL_METADATA_SOURCES.filter((src) => chosen.has(src));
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
  queryAllSources?: boolean;
}): CatalogLoadAllTarget[] {
  const {
    viewMode,
    seriesGroups,
    entries,
    alreadyLoadedIds,
    forceReload = false,
    queryAllSources = false,
  } = params;
  const targets: CatalogLoadAllTarget[] = [];

  if (viewMode === 'grouped') {
    for (const series of seriesGroups) {
      if (!forceReload && alreadyLoadedIds?.has(series.id)) continue;
      const { primaryEntry, explicitSources, extraChapterUrls } =
        extractExplicitSourcesForSeries(series);
      if (!primaryEntry) continue;

      const enabledSources = selectMinimalSourcesForTarget({
        explicitSources,
        extraChapterUrls,
        hasCover: Boolean(series.coverUrl || primaryEntry.coverUrl),
        tagCount: series.mergedTags.length,
        hasDescription: false,
        queryAllSources,
      });

      targets.push({
        targetId: series.id,
        editKey: `series:${series.id}`,
        primaryEntryId: primaryEntry.id,
        entryIds: series.chapters.map((c) => c.entryId),
        title: series.baseTitle || primaryEntry.displayTitle,
        query: primaryEntry.resolveInput || series.baseTitle || primaryEntry.displayTitle,
        artist: series.creators.artists[0] || primaryEntry.creators.artists[0],
        circle: series.creators.circle || primaryEntry.creators.circle,
        enabledSources,
        explicitSources,
        extraChapterUrls,
      });
    }
    return targets;
  }

  for (const entry of entries) {
    if (!forceReload && alreadyLoadedIds?.has(entry.id)) continue;
    const { explicitSources, extraChapterUrls } = extractExplicitSourcesForEntry(entry);
    const enabledSources = selectMinimalSourcesForTarget({
      explicitSources,
      extraChapterUrls,
      hasCover: Boolean(entry.coverUrl),
      tagCount: entry.previewTags.length,
      hasDescription: false,
      queryAllSources,
    });

    targets.push({
      targetId: entry.id,
      editKey: `entry:${entry.id}`,
      primaryEntryId: entry.id,
      entryIds: [entry.id],
      title: entry.displayTitle,
      query: entry.resolveInput || entry.displayTitle,
      artist: entry.creators.artists[0],
      circle: entry.creators.circle,
      enabledSources,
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

export type HydrationPriority = 'high' | 'low';

export interface TieredHydrationOptions<TResult> {
  concurrency?: number;
  executeTarget: (target: CatalogLoadAllTarget, signal: AbortSignal) => Promise<TResult>;
  onItemStart?: (target: CatalogLoadAllTarget, priority: HydrationPriority) => void;
  onItemDone?: (target: CatalogLoadAllTarget, result: TResult, priority: HydrationPriority) => void;
  onItemError?: (target: CatalogLoadAllTarget, message: string, priority: HydrationPriority) => void;
}

/**
 * Phase 5 Tiered Hydration Scheduler:
 * - Tier 2 (`priority: 'high'`): Viewport-visible cards and drawer-opened works preempt queued background tasks.
 * - Tier 3 (`priority: 'low'`): Optional idle background hydration that pauses on user interaction
 *   and skips already-hydrated or in-flight targets.
 */
export class TieredHydrationScheduler<TResult> {
  private readonly concurrency: number;
  private readonly executeTarget: TieredHydrationOptions<TResult>['executeTarget'];
  private readonly onItemStart?: TieredHydrationOptions<TResult>['onItemStart'];
  private readonly onItemDone?: TieredHydrationOptions<TResult>['onItemDone'];
  private readonly onItemError?: TieredHydrationOptions<TResult>['onItemError'];

  private highQueue: CatalogLoadAllTarget[] = [];
  private lowQueue: CatalogLoadAllTarget[] = [];
  private queuedIds = new Set<string>();
  private inFlightIds = new Set<string>();
  private completedIds = new Set<string>();
  private activeCount = 0;
  private backgroundPaused = false;
  private controller = new AbortController();
  private idleResolvers: Array<() => void> = [];

  constructor(options: TieredHydrationOptions<TResult>) {
    this.concurrency = Math.max(
      1,
      Math.min(MAX_LOAD_ALL_CONCURRENCY, Math.floor(options.concurrency ?? DEFAULT_LOAD_ALL_CONCURRENCY))
    );
    this.executeTarget = options.executeTarget;
    this.onItemStart = options.onItemStart;
    this.onItemDone = options.onItemDone;
    this.onItemError = options.onItemError;
  }

  public markCompleted(targetId: string): void {
    this.completedIds.add(targetId);
  }

  public isCompleted(targetId: string): boolean {
    return this.completedIds.has(targetId);
  }

  public isBackgroundPaused(): boolean {
    return this.backgroundPaused;
  }

  public pauseBackground(): void {
    this.backgroundPaused = true;
  }

  public resumeBackground(): void {
    if (!this.backgroundPaused) return;
    this.backgroundPaused = false;
    this.pump();
  }

  public enqueue(target: CatalogLoadAllTarget, priority: HydrationPriority = 'low'): boolean {
    if (this.completedIds.has(target.targetId) || this.inFlightIds.has(target.targetId)) {
      return false;
    }

    if (this.queuedIds.has(target.targetId)) {
      // Promote from low queue to high queue when a card enters viewport or opens
      if (priority === 'high') {
        const lowIdx = this.lowQueue.findIndex((t) => t.targetId === target.targetId);
        if (lowIdx >= 0) {
          const [promoted] = this.lowQueue.splice(lowIdx, 1);
          this.highQueue.push(promoted);
          this.pump();
          return true;
        }
      }
      return false;
    }

    this.queuedIds.add(target.targetId);
    if (priority === 'high') {
      this.highQueue.push(target);
    } else {
      this.lowQueue.push(target);
    }
    this.pump();
    return true;
  }

  public enqueueMany(targets: CatalogLoadAllTarget[], priority: HydrationPriority = 'low'): number {
    let added = 0;
    for (const target of targets) {
      if (this.enqueue(target, priority)) {
        added += 1;
      }
    }
    return added;
  }

  public cancelAll(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.highQueue = [];
    this.lowQueue = [];
    this.queuedIds.clear();
    this.inFlightIds.clear();
    this.activeCount = 0;
    this.resolveIdleWaiters();
  }

  public reset(): void {
    this.cancelAll();
    this.completedIds.clear();
    this.backgroundPaused = false;
  }

  public getStats(): {
    highQueued: number;
    lowQueued: number;
    inFlight: number;
    completed: number;
    backgroundPaused: boolean;
  } {
    return {
      highQueued: this.highQueue.length,
      lowQueued: this.lowQueue.length,
      inFlight: this.activeCount,
      completed: this.completedIds.size,
      backgroundPaused: this.backgroundPaused,
    };
  }

  public waitUntilIdle(): Promise<void> {
    const hasRunnable =
      this.activeCount > 0 ||
      this.highQueue.length > 0 ||
      (!this.backgroundPaused && this.lowQueue.length > 0);
    if (!hasRunnable) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private resolveIdleWaiters(): void {
    const hasRunnable =
      this.activeCount > 0 ||
      this.highQueue.length > 0 ||
      (!this.backgroundPaused && this.lowQueue.length > 0);
    if (hasRunnable) return;
    const waiters = this.idleResolvers.splice(0, this.idleResolvers.length);
    for (const resolve of waiters) resolve();
  }

  private nextTask(): { target: CatalogLoadAllTarget; priority: HydrationPriority } | null {
    if (this.highQueue.length > 0) {
      return { target: this.highQueue.shift()!, priority: 'high' };
    }
    if (!this.backgroundPaused && this.lowQueue.length > 0) {
      return { target: this.lowQueue.shift()!, priority: 'low' };
    }
    return null;
  }

  private pump(): void {
    while (this.activeCount < this.concurrency) {
      const next = this.nextTask();
      if (!next) break;
      const { target, priority } = next;
      this.queuedIds.delete(target.targetId);
      if (this.completedIds.has(target.targetId) || this.inFlightIds.has(target.targetId)) {
        continue;
      }

      this.inFlightIds.add(target.targetId);
      this.activeCount += 1;
      const runSignal = this.controller.signal;
      this.onItemStart?.(target, priority);

      void (async () => {
        try {
          const result = await this.executeTarget(target, runSignal);
          if (runSignal.aborted) return;
          this.completedIds.add(target.targetId);
          this.onItemDone?.(target, result, priority);
        } catch (err) {
          if (runSignal.aborted) return;
          const isAbortErr =
            err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message));
          if (isAbortErr) return;
          const message = err instanceof Error ? err.message : String(err);
          this.onItemError?.(target, message, priority);
        } finally {
          this.inFlightIds.delete(target.targetId);
          if (!runSignal.aborted) {
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.pump();
            this.resolveIdleWaiters();
          }
        }
      })();
    }
    this.resolveIdleWaiters();
  }
}
