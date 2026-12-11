import crypto from 'node:crypto';
import type { MangaDotCreateDraft } from '../publishers/MangaDotTagMapper.ts';
import type {
  CoverUploadPayload,
  MangaDotChapterPagePayload,
  MangaDotClient,
} from '../publishers/MangaDotClient.ts';
import type { AcquisitionEngine } from './AcquisitionEngine.ts';
import { stitchSegmentPages } from './ChapterStitcher.ts';
import type { LocalChapterStore } from './LocalChapterStore.ts';
import type {
  PipelineChapterDraft,
  PipelineChapterRunState,
  PipelineJobState,
  PipelineTargetMode,
} from './types.ts';

export const DEFAULT_CHAPTER_CONCURRENCY = 10;
export const MAX_CHAPTER_CONCURRENCY = 20;

export function clampChapterConcurrency(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_CHAPTER_CONCURRENCY;
  }
  return Math.max(1, Math.min(MAX_CHAPTER_CONCURRENCY, Math.floor(raw)));
}

export interface StartPipelineJobRequest {
  targetMode: PipelineTargetMode;
  existingMangaId?: string;
  draft?: MangaDotCreateDraft;
  coverUpload?: CoverUploadPayload;
  chapters: PipelineChapterDraft[];
  /** Number of chapters to download/stitch/upload concurrently (default 10, max 20) */
  chapterConcurrency?: number;
  /** Optional per-request MangaDot upload token override (kept strictly in server memory, never emitted in job state) */
  uploadTokenOverride?: string;
  /** When true (or omitted), reuse locally downloaded CBZ chapters from LocalChapterStore before scraping remotely */
  preferLocalStorage?: boolean;
  /** When true, persist newly acquired chapters to LocalChapterStore so retries/re-uploads stay local */
  saveToLocalStorage?: boolean;
}

export type PipelineJobObserver = (state: PipelineJobState) => void;

interface InternalJobRecord {
  state: PipelineJobState;
  request: StartPipelineJobRequest;
  abortController: AbortController;
  createdAtMs: number;
  observers: Set<PipelineJobObserver>;
  runPromise: Promise<PipelineJobState>;
}

const JOB_RETENTION_MS = 60 * 60 * 1000; // 60 minutes

export class PipelineOrchestrator {
  private acquisition: AcquisitionEngine;
  private mangaDotClient: MangaDotClient;
  private localChapterStore?: LocalChapterStore;
  private jobs = new Map<string, InternalJobRecord>();

  constructor(
    acquisition: AcquisitionEngine,
    mangaDotClient: MangaDotClient,
    localChapterStore?: LocalChapterStore
  ) {
    this.acquisition = acquisition;
    this.mangaDotClient = mangaDotClient;
    this.localChapterStore = localChapterStore;
  }

  private pruneOldJobs(): void {
    const now = Date.now();
    for (const [id, rec] of this.jobs.entries()) {
      if (rec.state.status !== 'running' && now - rec.createdAtMs > JOB_RETENTION_MS) {
        this.jobs.delete(id);
      }
    }
  }

  private notifyObservers(rec: InternalJobRecord): void {
    if (rec.observers.size === 0) return;
    const snapshot = structuredClone(rec.state);
    for (const observer of rec.observers) {
      try {
        observer(snapshot);
      } catch {
        // Ignore observer errors so pipeline execution is unaffected
      }
    }
  }

  public getJob(jobId: string): PipelineJobState | null {
    this.pruneOldJobs();
    const rec = this.jobs.get(jobId);
    return rec ? structuredClone(rec.state) : null;
  }

  public waitForJob(jobId: string): Promise<PipelineJobState | null> {
    const rec = this.jobs.get(jobId);
    if (!rec) return Promise.resolve(null);
    return rec.runPromise;
  }

  public cancelJob(jobId: string): PipelineJobState | null {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    if (rec.state.status === 'running') {
      rec.abortController.abort();
      rec.state.status = 'cancelled';
      rec.state.updatedAt = new Date().toISOString();
      rec.state.finishedAt = rec.state.updatedAt;
      for (const ch of rec.state.chapters) {
        if (
          ch.stage === 'queued' ||
          ch.stage === 'acquiring' ||
          ch.stage === 'stitching' ||
          ch.stage === 'uploading'
        ) {
          ch.stage = 'cancelled';
        }
      }
      this.notifyObservers(rec);
    }
    return structuredClone(rec.state);
  }

  public startJob(
    req: StartPipelineJobRequest,
    options?: { onUpdate?: PipelineJobObserver }
  ): PipelineJobState {
    this.pruneOldJobs();

    const jobId = crypto.randomBytes(10).toString('hex');
    const nowIso = new Date().toISOString();

    const initialChapters: PipelineChapterRunState[] = req.chapters.map((ch) => ({
      chapterId: ch.id,
      chapterNumber: ch.chapterNumber,
      title: ch.title || `Chapter ${ch.chapterNumber}`,
      stage: 'queued',
      pagesAcquired: 0,
      totalPages: ch.segments.reduce((acc, s) => acc + (s.pageCount || 0), 0),
      bytesUploaded: 0,
    }));

    const existingId = req.existingMangaId?.trim();
    const state: PipelineJobState = {
      jobId,
      status: 'running',
      targetMode: req.targetMode,
      mangaId: req.targetMode === 'existing-id' ? existingId : undefined,
      mangaUrl:
        req.targetMode === 'existing-id' && existingId
          ? `https://mangadot.net/manga/${encodeURIComponent(existingId)}`
          : undefined,
      entryTitle: req.draft?.title?.trim() || (existingId ? `Manga #${existingId}` : 'Untitled Entry'),
      entryStage: req.targetMode === 'existing-id' ? 'existing' : 'pending',
      chapters: initialChapters,
      startedAt: nowIso,
      updatedAt: nowIso,
    };

    const observers = new Set<PipelineJobObserver>();
    if (options?.onUpdate) {
      observers.add(options.onUpdate);
    }

    const rec: InternalJobRecord = {
      state,
      request: req,
      abortController: new AbortController(),
      createdAtMs: Date.now(),
      observers,
      runPromise: Promise.resolve(structuredClone(state)),
    };
    this.jobs.set(jobId, rec);

    // Run asynchronously without blocking HTTP response
    rec.runPromise = this.executeJob(rec, null);
    return structuredClone(state);
  }

  /**
   * Retries only failed/cancelled chapters on an existing job, preserving the already-created mangaId
   * so entries are never duplicated on MangaDot.
   */
  public retryFailedChapters(
    jobId: string,
    options?: { onUpdate?: PipelineJobObserver; uploadTokenOverride?: string }
  ): PipelineJobState | null {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    if (options?.onUpdate) {
      rec.observers.add(options.onUpdate);
    }
    if (options?.uploadTokenOverride !== undefined) {
      rec.request.uploadTokenOverride = options.uploadTokenOverride;
    }
    if (rec.state.status === 'running') {
      return structuredClone(rec.state);
    }

    const failedIds = new Set<string>();
    for (const ch of rec.state.chapters) {
      if (ch.stage === 'failed' || ch.stage === 'cancelled' || ch.stage === 'queued') {
        failedIds.add(ch.chapterId);
        ch.stage = 'queued';
        ch.pagesAcquired = 0;
        ch.bytesUploaded = 0;
        ch.error = undefined;
        ch.durationMs = undefined;
      }
    }

    // If entry creation itself failed, retry entry creation too
    if (rec.state.entryStage === 'failed') {
      rec.state.entryStage = 'pending';
      rec.state.entryError = undefined;
    }

    rec.abortController = new AbortController();
    rec.state.status = 'running';
    rec.state.finishedAt = undefined;
    rec.state.updatedAt = new Date().toISOString();

    rec.runPromise = this.executeJob(rec, failedIds.size > 0 ? failedIds : null);
    return structuredClone(rec.state);
  }

  private async executeJob(
    rec: InternalJobRecord,
    onlyChapterIds: Set<string> | null
  ): Promise<PipelineJobState> {
    const { state, request, abortController } = rec;
    const signal = abortController.signal;

    const touch = () => {
      state.updatedAt = new Date().toISOString();
      this.notifyObservers(rec);
    };

    try {
      // Step 1: Ensure target MangaDot entry exists
      if (!state.mangaId) {
        if (request.targetMode === 'existing-id') {
          state.entryStage = 'failed';
          state.entryError = 'Target MangaDot ID is required.';
          state.status = 'failed';
          state.finishedAt = new Date().toISOString();
          touch();
          return structuredClone(state);
        }

        if (!request.draft) {
          state.entryStage = 'failed';
          state.entryError = 'MangaDot entry draft is missing.';
          state.status = 'failed';
          state.finishedAt = new Date().toISOString();
          touch();
          return structuredClone(state);
        }

        state.entryStage = 'creating';
        touch();

        const created = await this.mangaDotClient.createEntry(
          request.draft,
          request.coverUpload,
          request.uploadTokenOverride
        );
        if (signal.aborted) {
          state.status = 'cancelled';
          state.finishedAt = new Date().toISOString();
          touch();
          return structuredClone(state);
        }

        if (!created.ok || created.mangaId === undefined) {
          state.entryStage = 'failed';
          state.entryError =
            created.error ||
            `MangaDot did not return a manga ID (HTTP ${created.statusCode}).`;
          state.status = 'failed';
          state.finishedAt = new Date().toISOString();
          for (const ch of state.chapters) {
            if (ch.stage === 'queued') {
              ch.stage = 'failed';
              ch.error = 'Skipped because entry creation failed.';
            }
          }
          touch();
          return structuredClone(state);
        }

        state.mangaId = created.mangaId;
        state.mangaUrl = created.mangaUrl;
        state.entryStage = 'created';
        // Lock targetMode to existing-id for any future retries of this job
        request.targetMode = 'existing-id';
        request.existingMangaId = String(created.mangaId);
        touch();
      }

      // Step 2: Acquire, stitch, and upload chapters concurrently within the configured chapter budget
      const activeIndices: number[] = [];
      for (let idx = 0; idx < request.chapters.length; idx++) {
        const chapterDraft = request.chapters[idx];
        const chapterRun = state.chapters[idx];
        if (!chapterRun) continue;
        if (onlyChapterIds && !onlyChapterIds.has(chapterDraft.id)) continue;
        activeIndices.push(idx);
      }

      const chapterConcurrency = clampChapterConcurrency(request.chapterConcurrency);
      const workerCount = Math.min(chapterConcurrency, Math.max(1, activeIndices.length));
      let nextCursor = 0;

      const processSingleChapter = async (idx: number): Promise<void> => {
        const chapterDraft = request.chapters[idx];
        const chapterRun = state.chapters[idx];
        if (!chapterRun) return;

        if (signal.aborted) {
          chapterRun.stage = 'cancelled';
          touch();
          return;
        }

        const chapterStart = performance.now();

        try {
          if (!chapterDraft.segments || chapterDraft.segments.length === 0) {
            throw new Error('Chapter has no acquisition source attached.');
          }

          chapterRun.stage = 'acquiring';
          chapterRun.pagesAcquired = 0;
          touch();

          const isCompilationCh00 = /^(?:0|00)$/.test(chapterDraft.chapterNumber.trim());
          let uploadPages: MangaDotChapterPagePayload[] | null = null;
          let uploadTotalBytes = 0;

          // Reuse locally stored CBZ pages whenever available and preferLocalStorage !== false
          if (this.localChapterStore && request.preferLocalStorage !== false) {
            const cached = await this.localChapterStore
              .loadStoredChapterPages(chapterDraft)
              .catch(() => null);
            if (cached && cached.pages.length > 0) {
              uploadPages = cached.pages;
              uploadTotalBytes = cached.pages.reduce((sum, p) => sum + p.bytes.length, 0);
              chapterRun.totalPages = cached.pages.length;
              chapterRun.pagesAcquired = cached.pages.length;
              chapterRun.bytesUploaded = uploadTotalBytes;
              touch();
            }
          }

          if (!uploadPages) {
            const segmentStreams = [];
            let acquiredBeforeSegment = 0;

            for (const segment of chapterDraft.segments) {
              if (signal.aborted) throw new Error('Pipeline run cancelled.');

              const pages = await this.acquisition.acquireSegmentPages(segment, {
                signal,
                isCompilationCh00,
                onProgress: (segAcquired, segTotal) => {
                  chapterRun.pagesAcquired = acquiredBeforeSegment + segAcquired;
                  const estimatedTotal = Math.max(
                    chapterRun.totalPages,
                    acquiredBeforeSegment + segTotal
                  );
                  chapterRun.totalPages = estimatedTotal;
                  touch();
                },
              });
              segmentStreams.push(pages);
              acquiredBeforeSegment += pages.length;
              chapterRun.pagesAcquired = acquiredBeforeSegment;
              touch();
            }

            if (signal.aborted) throw new Error('Pipeline run cancelled.');

            // Stitch segments into continuously numbered 001..NNN chapter payload
            chapterRun.stage = 'stitching';
            touch();
            const stitched = stitchSegmentPages(segmentStreams, { isCompilationCh00 });
            uploadPages = stitched.pages;
            uploadTotalBytes = stitched.totalBytes;
            chapterRun.totalPages = stitched.pageCount;
            chapterRun.pagesAcquired = stitched.pageCount;
            chapterRun.bytesUploaded = uploadTotalBytes;
            touch();

            // Persist newly acquired chapter to LocalChapterStore when local storage mode is enabled
            if (this.localChapterStore && request.saveToLocalStorage) {
              await this.localChapterStore
                .saveChapterPages(chapterDraft, stitched.pages, state.entryTitle)
                .catch(() => undefined);
            }
          }

          // Upload directly to MangaDot chapter endpoint
          if (!uploadPages || uploadPages.length === 0) {
            throw new Error('No chapter pages available to upload.');
          }
          chapterRun.stage = 'uploading';
          touch();
          const uploadRes = await this.mangaDotClient.uploadChapter(
            {
              mangaId: state.mangaId!,
              chapterNumber: chapterDraft.chapterNumber,
              volume: chapterDraft.volume,
              title: chapterDraft.title,
              language: chapterDraft.language,
              scanlationGroup: chapterDraft.scanlationGroup,
              pages: uploadPages,
            },
            signal,
            request.uploadTokenOverride
          );

          chapterRun.statusCode = uploadRes.statusCode;
          chapterRun.durationMs = Math.round(performance.now() - chapterStart);

          if (!uploadRes.ok) {
            throw new Error(uploadRes.error || `Chapter upload failed (HTTP ${uploadRes.statusCode}).`);
          }

          chapterRun.stage = 'uploaded';
          chapterRun.uploadedChapterId = uploadRes.chapterId;
          chapterRun.uploadedChapterUrl = uploadRes.chapterUrl;
          touch();
        } catch (err) {
          chapterRun.durationMs = Math.round(performance.now() - chapterStart);
          if (signal.aborted) {
            chapterRun.stage = 'cancelled';
          } else {
            chapterRun.stage = 'failed';
            chapterRun.error =
              err instanceof Error ? err.message : 'Chapter acquisition or upload failed.';
          }
          touch();
        }
      };

      const runChapterWorker = async () => {
        while (true) {
          const slot = nextCursor;
          nextCursor += 1;
          if (slot >= activeIndices.length) break;
          await processSingleChapter(activeIndices[slot]);
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => runChapterWorker()));

      // Finalize job status
      if (signal.aborted) {
        state.status = 'cancelled';
      } else {
        const uploadedCount = state.chapters.filter((c) => c.stage === 'uploaded').length;
        const failedCount = state.chapters.filter((c) => c.stage === 'failed').length;
        if (failedCount === 0) {
          state.status = 'completed';
        } else if (uploadedCount > 0) {
          state.status = 'partial';
        } else {
          state.status = 'failed';
        }
      }
      state.finishedAt = new Date().toISOString();
      touch();
      return structuredClone(state);
    } catch (err) {
      state.status = signal.aborted ? 'cancelled' : 'failed';
      state.entryError = err instanceof Error ? err.message : 'Unexpected pipeline error.';
      state.finishedAt = new Date().toISOString();
      touch();
      return structuredClone(state);
    }
  }
}
