import crypto from 'node:crypto';
import type { CanonicalMetadata } from '../../core/types.ts';
import {
  buildMangaDotDraftFromMetadata,
  MANGADOT_BASE_GENRES,
  type MangaDotCreateDraft,
} from '../publishers/MangaDotTagMapper.ts';
import {
  clampChapterConcurrency,
  type PipelineOrchestrator,
} from './PipelineOrchestrator.ts';
import type {
  CatalogBatchItemState,
  CatalogBatchState,
  PipelineChapterDraft,
  PipelineJobState,
  PipelineTargetMode,
} from './types.ts';

export const DEFAULT_CATALOG_BATCH_CONCURRENCY = 8;
export const MAX_CATALOG_BATCH_CONCURRENCY = 8;
export const MAX_CATALOG_BATCH_ITEMS = 100;

const BATCH_RETENTION_MS = 60 * 60 * 1000; // 60 minutes

export interface MetadataResolverLike {
  process(rawInput: string): Promise<CanonicalMetadata>;
}

export interface CatalogBatchItemInput {
  itemId: string;
  recordKey: string;
  title: string;
  coverUrl?: string | null;
  targetMode: PipelineTargetMode;
  existingMangaId?: string;
  /** Optional ordered metadata resolve inputs (primary entry, then DLsite chapter entry) */
  resolveInputs?: string[];
  /** When true on create-new items, resolves rich DLsite-prioritized metadata before entry creation */
  hydrateMetadata?: boolean;
  /** Pre-built draft from catalog metadata (used directly or enriched after server-side resolution) */
  draft?: MangaDotCreateDraft;
  chapters: PipelineChapterDraft[];
}

export interface StartCatalogBatchRequest {
  concurrency?: number;
  /** Concurrent chapter download/upload budget per series job (default 10, max 20) */
  chapterConcurrency?: number;
  items: CatalogBatchItemInput[];
  /** Optional per-request MangaDot upload token override (kept strictly in server memory, never emitted in batch state) */
  uploadTokenOverride?: string;
  /** When true, reuse and persist locally stored chapters via LocalChapterStore */
  preferLocalStorage?: boolean;
}

interface InternalBatchItem {
  input: CatalogBatchItemInput;
  state: CatalogBatchItemState;
  cancelled: boolean;
}

interface InternalBatchRecord {
  state: CatalogBatchState;
  items: InternalBatchItem[];
  cancelled: boolean;
  createdAtMs: number;
  chapterConcurrency: number;
  uploadTokenOverride?: string;
  preferLocalStorage?: boolean;
  runPromise: Promise<CatalogBatchState>;
}

function clampConcurrency(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_CATALOG_BATCH_CONCURRENCY;
  }
  return Math.max(1, Math.min(MAX_CATALOG_BATCH_CONCURRENCY, Math.floor(raw)));
}

function isActiveItemStage(stage: CatalogBatchItemState['stage']): boolean {
  return (
    stage === 'resolving' ||
    stage === 'creating-entry' ||
    stage === 'uploading-chapters'
  );
}

function mergeHydratedDraft(
  fallbackDraft: MangaDotCreateDraft | undefined,
  resolvedMeta: CanonicalMetadata,
  fallbackCoverUrl?: string | null
): MangaDotCreateDraft {
  const { draft: resolvedDraft } = buildMangaDotDraftFromMetadata(resolvedMeta);

  const mergedGenres = Array.from(
    new Set([
      ...resolvedDraft.genres,
      ...(fallbackDraft?.genres ?? []),
    ])
  );
  if (mergedGenres.length === 0) {
    mergedGenres.push(...MANGADOT_BASE_GENRES);
  }

  const mergedAltTitles = Array.from(
    new Set(
      [
        ...(resolvedDraft.alt_titles ?? []),
        ...(fallbackDraft?.alt_titles ?? []),
      ]
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 25);

  return {
    title: resolvedDraft.title.trim() || fallbackDraft?.title.trim() || 'Untitled Work',
    description:
      resolvedDraft.description.trim() || fallbackDraft?.description.trim() || '',
    status: resolvedDraft.status || fallbackDraft?.status || 'Completed',
    country_of_origin:
      resolvedDraft.country_of_origin || fallbackDraft?.country_of_origin || 'JP',
    genres: mergedGenres,
    alt_titles: mergedAltTitles,
    authors: resolvedDraft.authors.trim() || fallbackDraft?.authors.trim() || '',
    artists: resolvedDraft.artists.trim() || fallbackDraft?.artists.trim() || '',
    anilist_id: resolvedDraft.anilist_id.trim() || fallbackDraft?.anilist_id.trim() || '',
    mangaupdates_id:
      resolvedDraft.mangaupdates_id.trim() || fallbackDraft?.mangaupdates_id.trim() || '',
    mangabaka_id:
      resolvedDraft.mangabaka_id.trim() || fallbackDraft?.mangabaka_id.trim() || '',
    source_url: resolvedDraft.source_url.trim() || fallbackDraft?.source_url.trim() || '',
    scanlator: resolvedDraft.scanlator.trim() || fallbackDraft?.scanlator.trim() || '',
    coverUrl:
      resolvedDraft.coverUrl.trim() ||
      fallbackDraft?.coverUrl.trim() ||
      fallbackCoverUrl?.trim() ||
      '',
  };
}

function syncItemFromPipelineJob(item: CatalogBatchItemState, job: PipelineJobState): void {
  item.jobId = job.jobId;
  if (job.mangaId !== undefined && job.mangaId !== null) {
    item.mangaId = job.mangaId;
  }
  if (job.mangaUrl) {
    item.mangaUrl = job.mangaUrl;
  }

  item.chaptersTotal = job.chapters.length;
  item.chaptersUploaded = job.chapters.filter((c) => c.stage === 'uploaded').length;
  item.chaptersFailed = job.chapters.filter((c) => c.stage === 'failed').length;
  item.pagesAcquired = job.chapters.reduce((sum, c) => sum + (c.pagesAcquired || 0), 0);
  item.totalPages = job.chapters.reduce((sum, c) => sum + (c.totalPages || 0), 0);

  const runningChapter = job.chapters.find(
    (c) => c.stage === 'acquiring' || c.stage === 'stitching' || c.stage === 'uploading'
  );
  if (runningChapter) {
    item.currentChapterLabel =
      runningChapter.title || `Ch. ${runningChapter.chapterNumber}`;
  } else {
    item.currentChapterLabel = undefined;
  }

  if (job.status === 'running') {
    if (job.entryStage === 'creating' || job.entryStage === 'pending') {
      item.stage = 'creating-entry';
    } else {
      item.stage = 'uploading-chapters';
    }
    return;
  }

  if (job.status === 'completed') {
    item.stage = 'completed';
    item.error = undefined;
  } else if (job.status === 'partial') {
    item.stage = 'partial';
    const firstErr = job.chapters.find((c) => c.error)?.error;
    item.error =
      firstErr || `${item.chaptersFailed} of ${item.chaptersTotal} chapters failed to upload.`;
  } else if (job.status === 'cancelled') {
    item.stage = 'cancelled';
    item.error = undefined;
  } else {
    item.stage = 'failed';
    const firstChapterErr = job.chapters.find((c) => c.error)?.error;
    item.error = job.entryError || firstChapterErr || 'MangaDot upload failed.';
  }
}

/**
 * Coordinates concurrent MangaDot uploads for Artist Catalog selections using a bounded
 * worker pool (default and cap: 8 simultaneous uploads). Each worker optionally hydrates
 * DLsite-prioritized metadata + local English translation before running a PipelineOrchestrator job.
 */
export class CatalogBatchManager {
  private orchestrator: PipelineOrchestrator;
  private resolver?: MetadataResolverLike;
  private batches = new Map<string, InternalBatchRecord>();

  constructor(orchestrator: PipelineOrchestrator, resolver?: MetadataResolverLike) {
    this.orchestrator = orchestrator;
    this.resolver = resolver;
  }

  private pruneOldBatches(): void {
    const now = Date.now();
    for (const [id, rec] of this.batches.entries()) {
      if (rec.state.status !== 'running' && now - rec.createdAtMs > BATCH_RETENTION_MS) {
        this.batches.delete(id);
      }
    }
  }

  private refreshAggregateCounts(rec: InternalBatchRecord): void {
    let activeCount = 0;
    let queuedCount = 0;
    let completedCount = 0;
    let partialCount = 0;
    let failedCount = 0;
    let cancelledCount = 0;

    for (const item of rec.items) {
      const st = item.state.stage;
      if (isActiveItemStage(st)) activeCount += 1;
      else if (st === 'queued') queuedCount += 1;
      else if (st === 'completed') completedCount += 1;
      else if (st === 'partial') partialCount += 1;
      else if (st === 'failed') failedCount += 1;
      else if (st === 'cancelled') cancelledCount += 1;
    }

    rec.state.activeCount = activeCount;
    rec.state.queuedCount = queuedCount;
    rec.state.completedCount = completedCount;
    rec.state.partialCount = partialCount;
    rec.state.failedCount = failedCount;
    rec.state.cancelledCount = cancelledCount;
    rec.state.updatedAt = new Date().toISOString();
  }

  public getBatch(batchId: string): CatalogBatchState | null {
    this.pruneOldBatches();
    const rec = this.batches.get(batchId);
    if (!rec) return null;
    this.refreshAggregateCounts(rec);
    return structuredClone(rec.state);
  }

  public waitForBatch(batchId: string): Promise<CatalogBatchState | null> {
    const rec = this.batches.get(batchId);
    if (!rec) return Promise.resolve(null);
    return rec.runPromise;
  }

  public startBatch(req: StartCatalogBatchRequest): CatalogBatchState {
    this.pruneOldBatches();

    const batchId = crypto.randomBytes(10).toString('hex');
    const concurrency = clampConcurrency(req.concurrency);
    const nowIso = new Date().toISOString();

    const internalItems: InternalBatchItem[] = req.items.map((input) => ({
      input: structuredClone(input),
      cancelled: false,
      state: {
        itemId: input.itemId,
        recordKey: input.recordKey,
        title: input.title,
        coverUrl: input.coverUrl,
        targetMode: input.targetMode,
        mangaId: input.targetMode === 'existing-id' ? input.existingMangaId : undefined,
        mangaUrl:
          input.targetMode === 'existing-id' && input.existingMangaId
            ? `https://mangadot.net/manga/${encodeURIComponent(input.existingMangaId)}`
            : undefined,
        stage: 'queued',
        chaptersTotal: input.chapters.length,
        chaptersUploaded: 0,
        chaptersFailed: 0,
        pagesAcquired: 0,
        totalPages: input.chapters.reduce(
          (sum, ch) => sum + ch.segments.reduce((s, seg) => s + (seg.pageCount || 0), 0),
          0
        ),
      },
    }));

    const state: CatalogBatchState = {
      batchId,
      status: 'running',
      concurrency,
      activeCount: 0,
      queuedCount: internalItems.length,
      completedCount: 0,
      partialCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      items: internalItems.map((i) => i.state),
      startedAt: nowIso,
      updatedAt: nowIso,
    };

    const rec: InternalBatchRecord = {
      state,
      items: internalItems,
      cancelled: false,
      createdAtMs: Date.now(),
      chapterConcurrency: clampChapterConcurrency(req.chapterConcurrency),
      uploadTokenOverride: req.uploadTokenOverride,
      preferLocalStorage: Boolean(req.preferLocalStorage),
      runPromise: Promise.resolve(structuredClone(state)),
    };
    this.batches.set(batchId, rec);

    const allIndices = internalItems.map((_, idx) => idx);
    rec.runPromise = this.executeBatchIndices(rec, allIndices);
    return structuredClone(state);
  }

  public cancelBatch(batchId: string, onlyItemId?: string): CatalogBatchState | null {
    const rec = this.batches.get(batchId);
    if (!rec) return null;

    if (onlyItemId) {
      const target = rec.items.find((i) => i.state.itemId === onlyItemId);
      if (target) {
        target.cancelled = true;
        if (target.state.jobId) {
          this.orchestrator.cancelJob(target.state.jobId);
        }
        if (target.state.stage === 'queued' || isActiveItemStage(target.state.stage)) {
          target.state.stage = 'cancelled';
          target.state.finishedAt = new Date().toISOString();
          target.state.currentChapterLabel = undefined;
        }
      }
      this.refreshAggregateCounts(rec);
      return structuredClone(rec.state);
    }

    rec.cancelled = true;
    for (const item of rec.items) {
      item.cancelled = true;
      if (item.state.jobId) {
        this.orchestrator.cancelJob(item.state.jobId);
      }
      if (item.state.stage === 'queued' || isActiveItemStage(item.state.stage)) {
        item.state.stage = 'cancelled';
        item.state.finishedAt = new Date().toISOString();
        item.state.currentChapterLabel = undefined;
      }
    }
    if (rec.state.status === 'running') {
      rec.state.status = 'cancelled';
      rec.state.finishedAt = new Date().toISOString();
    }
    this.refreshAggregateCounts(rec);
    return structuredClone(rec.state);
  }

  /**
   * Retries only failed, partial, or cancelled items in the batch concurrently (up to `concurrency`),
   * preserving already-created MangaDot entry IDs so works are never duplicated.
   */
  public retryFailedItems(
    batchId: string,
    uploadTokenOverride?: string
  ): CatalogBatchState | null {
    const rec = this.batches.get(batchId);
    if (!rec) return null;
    if (uploadTokenOverride !== undefined) {
      rec.uploadTokenOverride = uploadTokenOverride;
    }
    if (rec.state.status === 'running') {
      return structuredClone(rec.state);
    }

    const retryIndices: number[] = [];
    for (let i = 0; i < rec.items.length; i++) {
      const item = rec.items[i];
      if (
        item.state.stage === 'failed' ||
        item.state.stage === 'partial' ||
        item.state.stage === 'cancelled' ||
        item.state.stage === 'queued'
      ) {
        item.cancelled = false;
        item.state.stage = 'queued';
        item.state.error = undefined;
        item.state.finishedAt = undefined;
        item.state.durationMs = undefined;
        item.state.currentChapterLabel = undefined;
        retryIndices.push(i);
      }
    }

    if (retryIndices.length === 0) {
      return structuredClone(rec.state);
    }

    rec.cancelled = false;
    rec.state.status = 'running';
    rec.state.finishedAt = undefined;
    this.refreshAggregateCounts(rec);

    rec.runPromise = this.executeBatchIndices(rec, retryIndices);
    return structuredClone(rec.state);
  }

  private async hydrateDraftIfNeeded(
    item: InternalBatchItem
  ): Promise<MangaDotCreateDraft | undefined> {
    const { input } = item;
    if (input.targetMode === 'existing-id') return input.draft;

    const shouldHydrate =
      Boolean(input.hydrateMetadata) &&
      Boolean(this.resolver) &&
      Array.isArray(input.resolveInputs) &&
      input.resolveInputs.length > 0;

    if (!shouldHydrate || !this.resolver) {
      return input.draft;
    }

    item.state.stage = 'resolving';
    const resolveInputs = input.resolveInputs!.slice(0, 2);
    let primaryMeta: CanonicalMetadata | null = null;
    let dlsiteMeta: CanonicalMetadata | null = null;

    try {
      primaryMeta = await this.resolver.process(resolveInputs[0]);
      if (item.cancelled) return input.draft;

      const primaryHasDesc = Boolean(
        primaryMeta.description.english?.trim() || primaryMeta.description.native?.trim()
      );
      if (!primaryHasDesc && resolveInputs[1]) {
        try {
          dlsiteMeta = await this.resolver.process(resolveInputs[1]);
        } catch {
          // Soft fallback to primary metadata
        }
      }
    } catch {
      // Soft fallback to catalog-provided draft so one flaky metadata site does not block upload
      return input.draft;
    }

    if (!primaryMeta) return input.draft;

    const combinedMeta: CanonicalMetadata = dlsiteMeta
      ? {
          ...primaryMeta,
          description:
            dlsiteMeta.description.english?.trim() || dlsiteMeta.description.native?.trim()
              ? dlsiteMeta.description
              : primaryMeta.description,
          coverUrl: primaryMeta.coverUrl || dlsiteMeta.coverUrl,
          identifiers: {
            ...dlsiteMeta.identifiers,
            ...primaryMeta.identifiers,
          },
          sourceUrls: [
            ...primaryMeta.sourceUrls,
            ...dlsiteMeta.sourceUrls.filter(
              (s) => !primaryMeta!.sourceUrls.some((p) => p.url === s.url)
            ),
          ],
          taxonomies: {
            ...primaryMeta.taxonomies,
            tags: Array.from(
              new Set([...primaryMeta.taxonomies.tags, ...dlsiteMeta.taxonomies.tags])
            ),
            namespacedTags: {
              female: Array.from(
                new Set([
                  ...primaryMeta.taxonomies.namespacedTags.female,
                  ...dlsiteMeta.taxonomies.namespacedTags.female,
                ])
              ),
              male: Array.from(
                new Set([
                  ...primaryMeta.taxonomies.namespacedTags.male,
                  ...dlsiteMeta.taxonomies.namespacedTags.male,
                ])
              ),
              mixed: Array.from(
                new Set([
                  ...primaryMeta.taxonomies.namespacedTags.mixed,
                  ...dlsiteMeta.taxonomies.namespacedTags.mixed,
                ])
              ),
              other: Array.from(
                new Set([
                  ...primaryMeta.taxonomies.namespacedTags.other,
                  ...dlsiteMeta.taxonomies.namespacedTags.other,
                ])
              ),
            },
          },
        }
      : primaryMeta;

    return mergeHydratedDraft(input.draft, combinedMeta, input.coverUrl);
  }

  private async runSingleItem(rec: InternalBatchRecord, item: InternalBatchItem): Promise<void> {
    if (rec.cancelled || item.cancelled) {
      item.state.stage = 'cancelled';
      item.state.finishedAt = new Date().toISOString();
      this.refreshAggregateCounts(rec);
      return;
    }

    const startedMs = performance.now();
    item.state.startedAt = new Date().toISOString();
    item.state.error = undefined;

    const onJobUpdate = (jobState: PipelineJobState) => {
      syncItemFromPipelineJob(item.state, jobState);
      this.refreshAggregateCounts(rec);
    };

    try {
      // Idempotent retry path: if this item already has a PipelineJob with a created mangaId,
      // retry only its failed/cancelled chapters without re-creating the MangaDot entry.
      if (item.state.jobId && item.state.mangaId !== undefined) {
        const retried = this.orchestrator.retryFailedChapters(item.state.jobId, {
          onUpdate: onJobUpdate,
          uploadTokenOverride: rec.uploadTokenOverride,
        });
        if (retried) {
          syncItemFromPipelineJob(item.state, retried);
          this.refreshAggregateCounts(rec);
          const finalState = await this.orchestrator.waitForJob(retried.jobId);
          if (finalState) {
            syncItemFromPipelineJob(item.state, finalState);
          }
          item.state.durationMs = Math.round(performance.now() - startedMs);
          item.state.finishedAt = new Date().toISOString();
          this.refreshAggregateCounts(rec);
          return;
        }
      }

      // Optional server-side DLsite metadata hydration & local English translation
      let effectiveDraft = item.input.draft;
      if (item.input.targetMode === 'create-new') {
        this.refreshAggregateCounts(rec);
        effectiveDraft = await this.hydrateDraftIfNeeded(item);
        if (rec.cancelled || item.cancelled) {
          item.state.stage = 'cancelled';
          item.state.durationMs = Math.round(performance.now() - startedMs);
          item.state.finishedAt = new Date().toISOString();
          this.refreshAggregateCounts(rec);
          return;
        }
        item.input.draft = effectiveDraft;
      }

      item.state.stage =
        item.input.targetMode === 'existing-id' ? 'uploading-chapters' : 'creating-entry';
      this.refreshAggregateCounts(rec);

      const startedJob = this.orchestrator.startJob(
        {
          targetMode: item.input.targetMode,
          existingMangaId: item.input.existingMangaId,
          draft: effectiveDraft,
          chapters: item.input.chapters,
          chapterConcurrency: rec.chapterConcurrency,
          uploadTokenOverride: rec.uploadTokenOverride,
          preferLocalStorage: rec.preferLocalStorage,
          saveToLocalStorage: rec.preferLocalStorage,
        },
        { onUpdate: onJobUpdate }
      );

      item.state.jobId = startedJob.jobId;
      syncItemFromPipelineJob(item.state, startedJob);
      this.refreshAggregateCounts(rec);

      if (rec.cancelled || item.cancelled) {
        this.orchestrator.cancelJob(startedJob.jobId);
      }

      const finalJob = await this.orchestrator.waitForJob(startedJob.jobId);
      if (finalJob) {
        syncItemFromPipelineJob(item.state, finalJob);
        if (finalJob.mangaId !== undefined && finalJob.mangaId !== null) {
          item.input.targetMode = 'existing-id';
          item.input.existingMangaId = String(finalJob.mangaId);
        }
      }

      item.state.durationMs = Math.round(performance.now() - startedMs);
      item.state.finishedAt = new Date().toISOString();
      this.refreshAggregateCounts(rec);
    } catch (err) {
      item.state.durationMs = Math.round(performance.now() - startedMs);
      item.state.finishedAt = new Date().toISOString();
      if (rec.cancelled || item.cancelled) {
        item.state.stage = 'cancelled';
      } else {
        item.state.stage = 'failed';
        item.state.error = err instanceof Error ? err.message : 'Batch upload item failed.';
      }
      this.refreshAggregateCounts(rec);
    }
  }

  private async executeBatchIndices(
    rec: InternalBatchRecord,
    indices: number[]
  ): Promise<CatalogBatchState> {
    let cursor = 0;
    const workerCount = Math.min(rec.state.concurrency, indices.length);

    const worker = async () => {
      while (true) {
        if (rec.cancelled) return;
        const idxPos = cursor++;
        if (idxPos >= indices.length) return;
        const item = rec.items[indices[idxPos]];
        if (!item) continue;
        await this.runSingleItem(rec, item);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    // Mark any leftover queued items cancelled if batch was aborted
    if (rec.cancelled) {
      for (const item of rec.items) {
        if (item.state.stage === 'queued') {
          item.state.stage = 'cancelled';
          item.state.finishedAt = new Date().toISOString();
        }
      }
    }

    this.refreshAggregateCounts(rec);

    if (rec.cancelled) {
      rec.state.status = 'cancelled';
    } else if (rec.state.failedCount === 0 && rec.state.partialCount === 0) {
      rec.state.status = 'completed';
    } else if (rec.state.completedCount > 0 || rec.state.partialCount > 0) {
      rec.state.status = 'partial';
    } else {
      rec.state.status = 'failed';
    }

    rec.state.finishedAt = new Date().toISOString();
    rec.state.updatedAt = rec.state.finishedAt;
    return structuredClone(rec.state);
  }
}
