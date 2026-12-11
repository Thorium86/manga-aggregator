import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import type { AcquiredPageImage, AcquisitionEngine } from './AcquisitionEngine.ts';
import type { MangaDotChapterPagePayload } from '../publishers/MangaDotClient.ts';
import { buildCbzArchive, stitchSegmentPages } from './ChapterStitcher.ts';
import type {
  LocalDownloadJobState,
  LocalDownloadLogEntry,
  LocalDownloadWorkInput,
  LocalDownloadWorkProgress,
  LocalStorageStatusResponse,
  LocalStoredChapterRecord,
  PipelineChapterDraft,
} from './types.ts';

export const DEFAULT_LOCAL_DOWNLOAD_CONCURRENCY = 4;
export const MAX_LOCAL_DOWNLOAD_CONCURRENCY = 6;
export const MAX_LOCAL_DOWNLOAD_WORKS = 100;
const MAX_VERBOSE_LOGS = 150;
const JOB_RETENTION_MS = 60 * 60 * 1000;

interface LocalStoreManifest {
  version: 1;
  records: Record<string, LocalStoredChapterRecord>;
}

interface InternalDownloadJob {
  state: LocalDownloadJobState;
  items: LocalDownloadWorkInput[];
  concurrency: number;
  forceRedownload: boolean;
  abortController: AbortController;
  startedAtMs: number;
  createdAtMs: number;
  runPromise: Promise<LocalDownloadJobState>;
}

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function guessMimeFromFilename(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  return 'image/jpeg';
}

function clampLocalDownloadConcurrency(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_LOCAL_DOWNLOAD_CONCURRENCY;
  }
  return Math.max(1, Math.min(MAX_LOCAL_DOWNLOAD_CONCURRENCY, Math.floor(raw)));
}

/**
 * Computes a deterministic, filesystem-safe SHA-256 storage key for a chapter's segments
 * (including any split page ranges) so local chapters are cleanly deduplicated and retrieved.
 */
export function computeChapterStorageKey(chapter: Pick<PipelineChapterDraft, 'segments'>): string {
  const parts = (chapter.segments || []).map((seg) => {
    const srcType = (seg.sourceType || '').toLowerCase();
    const srcId = (seg.sourceId || seg.cbzToken || seg.sourceUrl || '').trim().toLowerCase();
    const range = seg.pageRange
      ? `p${seg.pageRange.startPage}-${seg.pageRange.endPage}`
      : 'full';
    const cbzIdx = seg.cbzChapterIndex ? `c${seg.cbzChapterIndex}` : 'c0';
    return `${srcType}:${srcId}:${range}:${cbzIdx}`;
  });
  return crypto
    .createHash('sha256')
    .update(parts.join('|') || 'empty')
    .digest('hex')
    .slice(0, 32);
}

function extractPagesFromCbzBuffer(cbzBuffer: Buffer): Promise<MangaDotChapterPagePayload[]> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(cbzBuffer, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        reject(openErr || new Error('Failed to open local CBZ archive.'));
        return;
      }

      const collected: Array<{ filename: string; buffer: Buffer }> = [];
      zipfile.readEntry();

      zipfile.on('entry', (entry) => {
        const entryName = entry.fileName || '';
        if (/\/$/.test(entryName) || !/\.(jpe?g|png|webp|gif|avif)$/i.test(entryName)) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            zipfile.close();
            reject(streamErr || new Error(`Failed reading ${entryName} from local CBZ.`));
            return;
          }
          const chunks: Buffer[] = [];
          readStream.on('data', (chunk: Buffer) => chunks.push(chunk));
          readStream.on('error', (err) => {
            zipfile.close();
            reject(err);
          });
          readStream.on('end', () => {
            collected.push({
              filename: path.basename(entryName),
              buffer: Buffer.concat(chunks),
            });
            zipfile.readEntry();
          });
        });
      });

      zipfile.on('error', (err) => reject(err));
      zipfile.on('end', () => {
        collected.sort((a, b) =>
          a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' })
        );
        resolve(
          collected.map((item) => ({
            filename: item.filename,
            mimeType: guessMimeFromFilename(item.filename),
            bytes: item.buffer,
          }))
        );
      });
    });
  });
}

export class LocalChapterStore {
  private baseDir: string;
  private manifestPath: string;
  private manifest: LocalStoreManifest = { version: 1, records: {} };
  private loaded = false;
  private jobs = new Map<string, InternalDownloadJob>();

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(
      baseDir || path.join(process.cwd(), '.cache', 'local-chapters')
    );
    this.manifestPath = path.join(this.baseDir, 'index.json');
  }

  public getStorageDir(): string {
    return this.baseDir;
  }

  /**
   * Confines every disk operation strictly inside `this.baseDir` to prevent path traversal.
   */
  private resolveSafePath(fileName: string): string {
    if (
      fileName !== 'index.json' &&
      fileName !== 'index.json.tmp' &&
      !/^[a-f0-9]{16,64}\.cbz(?:\.tmp)?$/i.test(fileName)
    ) {
      throw new Error('Invalid local chapter storage filename.');
    }
    const resolved = path.resolve(this.baseDir, fileName);
    const normalizedBase = this.baseDir.endsWith(path.sep)
      ? this.baseDir
      : `${this.baseDir}${path.sep}`;
    if (!resolved.startsWith(normalizedBase)) {
      throw new Error('Blocked path traversal outside local chapter storage directory.');
    }
    return resolved;
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.manifestPath)) {
        this.manifest = { version: 1, records: {} };
        return;
      }
      const raw = fs.readFileSync(this.manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalStoreManifest>;
      if (parsed && parsed.records && typeof parsed.records === 'object') {
        const cleanRecords: Record<string, LocalStoredChapterRecord> = {};
        for (const [k, rec] of Object.entries(parsed.records)) {
          if (!rec || typeof rec !== 'object' || typeof rec.fileName !== 'string') continue;
          try {
            const full = this.resolveSafePath(rec.fileName);
            if (fs.existsSync(full)) {
              cleanRecords[k] = rec;
            }
          } catch {
            // Skip invalid/corrupt manifest entry
          }
        }
        this.manifest = { version: 1, records: cleanRecords };
      }
    } catch {
      this.manifest = { version: 1, records: {} };
    }
  }

  private persistManifest(): void {
    try {
      this.ensureDir();
      const tmpPath = this.resolveSafePath('index.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify(this.manifest, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.manifestPath);
    } catch {
      // Non-fatal manifest flush failure
    }
  }

  public getStatus(): LocalStorageStatusResponse {
    this.ensureLoaded();
    const records = Object.values(this.manifest.records);
    const totalBytes = records.reduce((sum, r) => sum + (r.sizeBytes || 0), 0);
    return {
      ok: true,
      storageDir: this.baseDir,
      chapterCount: records.length,
      totalBytes,
      storedKeys: Object.keys(this.manifest.records),
      records: records.slice(0, 200),
    };
  }

  public getStoredRecord(chapter: Pick<PipelineChapterDraft, 'segments'>): LocalStoredChapterRecord | null {
    this.ensureLoaded();
    const key = computeChapterStorageKey(chapter);
    const rec = this.manifest.records[key];
    if (!rec) return null;
    try {
      const fullPath = this.resolveSafePath(rec.fileName);
      if (!fs.existsSync(fullPath)) {
        delete this.manifest.records[key];
        this.persistManifest();
        return null;
      }
      return { ...rec };
    } catch {
      return null;
    }
  }

  public async saveChapterPages(
    chapter: PipelineChapterDraft,
    pages: MangaDotChapterPagePayload[],
    workTitle: string
  ): Promise<LocalStoredChapterRecord> {
    this.ensureLoaded();
    this.ensureDir();

    const storageKey = computeChapterStorageKey(chapter);
    const fileName = `${storageKey}.cbz`;
    const targetPath = this.resolveSafePath(fileName);
    const tmpPath = this.resolveSafePath(`${fileName}.tmp`);

    const cbzBuffer = buildCbzArchive(pages);
    await fs.promises.writeFile(tmpPath, cbzBuffer);
    await fs.promises.rename(tmpPath, targetPath);

    const sourceSummary = (chapter.segments || [])
      .map((s) => `${s.sourceType}#${s.sourceId || s.cbzToken || '?'}`)
      .join(' + ');

    const record: LocalStoredChapterRecord = {
      storageKey,
      fileName,
      workTitle: workTitle.slice(0, 200),
      chapterNumber: chapter.chapterNumber,
      chapterTitle: (chapter.title || `Chapter ${chapter.chapterNumber}`).slice(0, 200),
      language: chapter.language || 'en',
      scanlationGroup: chapter.scanlationGroup || '',
      pageCount: pages.length,
      sizeBytes: cbzBuffer.length,
      sourceSummary,
      storedAt: new Date().toISOString(),
    };

    this.manifest.records[storageKey] = record;
    this.persistManifest();
    return { ...record };
  }

  public async loadStoredChapterPages(
    chapter: Pick<PipelineChapterDraft, 'segments'>
  ): Promise<{ record: LocalStoredChapterRecord; pages: MangaDotChapterPagePayload[] } | null> {
    const rec = this.getStoredRecord(chapter);
    if (!rec) return null;
    const fullPath = this.resolveSafePath(rec.fileName);
    const cbzBuffer = await fs.promises.readFile(fullPath);
    const pages = await extractPagesFromCbzBuffer(cbzBuffer);
    if (pages.length === 0) return null;
    return { record: rec, pages };
  }

  public clearAll(): { clearedChapters: number; freedBytes: number } {
    this.ensureLoaded();
    const records = Object.values(this.manifest.records);
    let clearedChapters = 0;
    let freedBytes = 0;

    for (const rec of records) {
      try {
        const fullPath = this.resolveSafePath(rec.fileName);
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
        clearedChapters += 1;
        freedBytes += rec.sizeBytes || 0;
      } catch {
        // Ignore single-file unlink failure
      }
    }

    this.manifest = { version: 1, records: {} };
    this.persistManifest();
    return { clearedChapters, freedBytes };
  }

  private pruneOldJobs(): void {
    const now = Date.now();
    for (const [id, rec] of this.jobs.entries()) {
      if (rec.state.status !== 'running' && now - rec.createdAtMs > JOB_RETENTION_MS) {
        this.jobs.delete(id);
      }
    }
  }

  private appendLog(
    job: InternalDownloadJob,
    level: LocalDownloadLogEntry['level'],
    message: string
  ): void {
    job.state.logs.push({
      at: new Date().toISOString(),
      level,
      message,
    });
    if (job.state.logs.length > MAX_VERBOSE_LOGS) {
      job.state.logs.splice(0, job.state.logs.length - MAX_VERBOSE_LOGS);
    }
    job.state.updatedAt = new Date().toISOString();
    const elapsedSec = Math.max(0.25, (Date.now() - job.startedAtMs) / 1000);
    job.state.bytesPerSecond = Math.round(job.state.totalBytesDownloaded / elapsedSec);
  }

  public getDownloadJob(jobId: string): LocalDownloadJobState | null {
    this.pruneOldJobs();
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job.state) : null;
  }

  public waitForDownloadJob(jobId: string): Promise<LocalDownloadJobState | null> {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.resolve(null);
    return job.runPromise;
  }

  public cancelDownloadJob(jobId: string): LocalDownloadJobState | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.state.status === 'running') {
      job.abortController.abort();
      job.state.status = 'cancelled';
      job.state.finishedAt = new Date().toISOString();
      job.state.activeWorkers = [];
      this.appendLog(job, 'warn', 'Download cancelled by user.');
    }
    return structuredClone(job.state);
  }

  public startDownloadJob(
    acquisition: AcquisitionEngine,
    items: LocalDownloadWorkInput[],
    options?: { concurrency?: number; forceRedownload?: boolean }
  ): LocalDownloadJobState {
    this.pruneOldJobs();
    this.ensureLoaded();

    const jobId = crypto.randomBytes(10).toString('hex');
    const concurrency = clampLocalDownloadConcurrency(options?.concurrency);
    const forceRedownload = Boolean(options?.forceRedownload);
    const nowIso = new Date().toISOString();

    const totalChapters = items.reduce((sum, w) => sum + w.chapters.length, 0);
    const totalPagesExpected = items.reduce(
      (sum, w) =>
        sum +
        w.chapters.reduce(
          (chSum, ch) => chSum + ch.segments.reduce((segSum, s) => segSum + (s.pageCount || 0), 0),
          0
        ),
      0
    );

    const works: LocalDownloadWorkProgress[] = items.map((w) => ({
      itemId: w.itemId,
      workTitle: w.workTitle,
      status: w.chapters.length === 0 ? 'completed' : 'queued',
      chaptersTotal: w.chapters.length,
      chaptersDone: 0,
      chaptersCached: 0,
      chaptersFailed: 0,
      sizeBytes: 0,
    }));

    const state: LocalDownloadJobState = {
      jobId,
      status: 'running',
      storageDir: this.baseDir,
      concurrency,
      totalWorks: items.length,
      completedWorks: works.filter((w) => w.status === 'completed').length,
      totalChapters,
      completedChapters: 0,
      cachedChapters: 0,
      failedChapters: 0,
      cancelledChapters: 0,
      totalPagesDownloaded: 0,
      totalPagesExpected,
      totalBytesDownloaded: 0,
      bytesPerSecond: 0,
      activeWorkers: [],
      works,
      logs: [],
      startedAt: nowIso,
      updatedAt: nowIso,
    };

    const job: InternalDownloadJob = {
      state,
      items,
      concurrency,
      forceRedownload,
      abortController: new AbortController(),
      startedAtMs: Date.now(),
      createdAtMs: Date.now(),
      runPromise: Promise.resolve(structuredClone(state)),
    };

    this.appendLog(
      job,
      'info',
      `Queued ${items.length} work${items.length === 1 ? '' : 's'} (${totalChapters} chapter${totalChapters === 1 ? '' : 's'}) for local CBZ storage (${concurrency} workers).`
    );

    this.jobs.set(jobId, job);
    job.runPromise = this.executeDownloadJob(job, acquisition);
    return structuredClone(state);
  }

  public retryFailedDownloadJob(
    jobId: string,
    acquisition: AcquisitionEngine
  ): LocalDownloadJobState | null {
    const oldJob = this.jobs.get(jobId);
    if (!oldJob || oldJob.state.status === 'running') {
      return oldJob ? structuredClone(oldJob.state) : null;
    }

    const failedWorkIds = new Set(
      oldJob.state.works
        .filter((w) => w.status === 'failed' || w.status === 'partial' || w.status === 'cancelled')
        .map((w) => w.itemId)
    );
    const retryItems = oldJob.items.filter((it) => failedWorkIds.has(it.itemId));
    if (retryItems.length === 0) {
      return structuredClone(oldJob.state);
    }

    return this.startDownloadJob(acquisition, retryItems, {
      concurrency: oldJob.concurrency,
      forceRedownload: false,
    });
  }

  private async executeDownloadJob(
    job: InternalDownloadJob,
    acquisition: AcquisitionEngine
  ): Promise<LocalDownloadJobState> {
    const { state, items, abortController, forceRedownload } = job;
    const signal = abortController.signal;

    interface ChapterTask {
      workIndex: number;
      workTitle: string;
      chapter: PipelineChapterDraft;
    }

    const tasks: ChapterTask[] = [];
    items.forEach((work, workIndex) => {
      for (const chapter of work.chapters) {
        tasks.push({ workIndex, workTitle: work.workTitle, chapter });
      }
    });

    let cursor = 0;

    const updateWorkStatus = (workIndex: number) => {
      const workProg = state.works[workIndex];
      if (!workProg) return;
      const finishedCount = workProg.chaptersDone + workProg.chaptersFailed;
      if (finishedCount < workProg.chaptersTotal) {
        workProg.status = 'downloading';
      } else if (workProg.chaptersFailed === 0) {
        workProg.status = 'completed';
      } else if (workProg.chaptersDone > 0) {
        workProg.status = 'partial';
      } else {
        workProg.status = 'failed';
      }
      state.completedWorks = state.works.filter(
        (w) => w.status === 'completed' || w.status === 'partial'
      ).length;
    };

    const runWorker = async (workerIdx: number) => {
      const workerId = `w-${workerIdx + 1}`;

      while (true) {
        if (signal.aborted) break;
        const myIndex = cursor;
        cursor += 1;
        if (myIndex >= tasks.length) break;

        const task = tasks[myIndex];
        const workProg = state.works[task.workIndex];
        const ch = task.chapter;
        const chLabel = `Ch. ${ch.chapterNumber || '?'} (${(ch.language || 'en').toUpperCase()})`;
        const sourceLabel =
          ch.segments.map((s) => `${s.sourceType}#${s.sourceId || s.cbzToken || '?'}`).join('+') ||
          'no-source';

        if (workProg && workProg.status === 'queued') {
          workProg.status = 'downloading';
        }

        const setWorkerStatus = (
          stage: 'checking' | 'acquiring' | 'packing' | 'saving',
          pagesDone: number,
          pagesTotal: number,
          bytesDownloaded: number
        ) => {
          const existingIdx = state.activeWorkers.findIndex((w) => w.workerId === workerId);
          const entry = {
            workerId,
            workTitle: task.workTitle,
            chapterLabel: chLabel,
            sourceLabel,
            stage,
            pagesDone,
            pagesTotal,
            bytesDownloaded,
          };
          if (existingIdx >= 0) {
            state.activeWorkers[existingIdx] = entry;
          } else {
            state.activeWorkers.push(entry);
          }
          state.updatedAt = new Date().toISOString();
        };

        const clearWorkerStatus = () => {
          state.activeWorkers = state.activeWorkers.filter((w) => w.workerId !== workerId);
        };

        try {
          if (!ch.segments || ch.segments.length === 0) {
            throw new Error('No acquirable source attached.');
          }

          setWorkerStatus('checking', 0, ch.segments.reduce((s, x) => s + (x.pageCount || 0), 0), 0);

          // Check existing local cache unless forceRedownload
          if (!forceRedownload) {
            const existingRec = this.getStoredRecord(ch);
            if (existingRec) {
              state.completedChapters += 1;
              state.cachedChapters += 1;
              state.totalPagesDownloaded += existingRec.pageCount;
              if (workProg) {
                workProg.chaptersDone += 1;
                workProg.chaptersCached += 1;
                workProg.sizeBytes += existingRec.sizeBytes;
              }
              updateWorkStatus(task.workIndex);
              this.appendLog(
                job,
                'info',
                `[${task.workTitle}] ${chLabel}: Already stored locally (${existingRec.pageCount}p, ${formatBytesShort(existingRec.sizeBytes)}) — skipped.`
              );
              clearWorkerStatus();
              continue;
            }
          }

          this.appendLog(
            job,
            'info',
            `[${task.workTitle}] ${chLabel}: Downloading from ${sourceLabel}...`
          );

          const isCompilationCh00 = /^(?:0|00)$/.test(ch.chapterNumber.trim());
          const segmentStreams: AcquiredPageImage[][] = [];
          let pagesAcquiredSoFar = 0;
          let estimatedChapterTotal = ch.segments.reduce((s, x) => s + (x.pageCount || 0), 0);
          let lastLoggedMilestone = 0;

          for (const segment of ch.segments) {
            if (signal.aborted) throw new Error('Download cancelled.');
            const segPages = await acquisition.acquireSegmentPages(segment, {
              signal,
              isCompilationCh00,
              onProgress: (segDone, segTotal) => {
                const currentDone = pagesAcquiredSoFar + segDone;
                estimatedChapterTotal = Math.max(estimatedChapterTotal, pagesAcquiredSoFar + segTotal);
                setWorkerStatus('acquiring', currentDone, estimatedChapterTotal, 0);
                if (
                  segTotal >= 10 &&
                  currentDone - lastLoggedMilestone >= Math.max(10, Math.floor(segTotal / 3))
                ) {
                  lastLoggedMilestone = currentDone;
                  this.appendLog(
                    job,
                    'info',
                    `[${task.workTitle}] ${chLabel}: Acquired ${currentDone}/${estimatedChapterTotal} pages...`
                  );
                }
              },
            });
            segmentStreams.push(segPages);
            pagesAcquiredSoFar += segPages.length;
          }

          if (signal.aborted) throw new Error('Download cancelled.');

          setWorkerStatus('packing', pagesAcquiredSoFar, pagesAcquiredSoFar, 0);
          const stitched = stitchSegmentPages(segmentStreams, { isCompilationCh00 });

          setWorkerStatus('saving', stitched.pageCount, stitched.pageCount, stitched.totalBytes);
          const savedRec = await this.saveChapterPages(ch, stitched.pages, task.workTitle);

          state.completedChapters += 1;
          state.totalPagesDownloaded += savedRec.pageCount;
          state.totalBytesDownloaded += savedRec.sizeBytes;
          if (workProg) {
            workProg.chaptersDone += 1;
            workProg.sizeBytes += savedRec.sizeBytes;
          }
          updateWorkStatus(task.workIndex);

          this.appendLog(
            job,
            'success',
            `[${task.workTitle}] ${chLabel}: Stored locally (${savedRec.pageCount}p, ${formatBytesShort(savedRec.sizeBytes)}) → ${savedRec.fileName}`
          );
        } catch (err) {
          if (signal.aborted) {
            state.cancelledChapters += 1;
            if (workProg) {
              workProg.status = 'cancelled';
            }
          } else {
            const msg = err instanceof Error ? err.message : 'Download failed.';
            state.failedChapters += 1;
            if (workProg) {
              workProg.chaptersFailed += 1;
              workProg.error = workProg.error || msg;
            }
            updateWorkStatus(task.workIndex);
            this.appendLog(job, 'error', `[${task.workTitle}] ${chLabel}: Failed — ${msg}`);
          }
        } finally {
          clearWorkerStatus();
        }
      }
    };

    const workerCount = Math.min(job.concurrency, Math.max(1, tasks.length));
    await Promise.all(Array.from({ length: workerCount }, (_, i) => runWorker(i)));

    state.activeWorkers = [];
    state.finishedAt = new Date().toISOString();
    state.updatedAt = state.finishedAt;

    if (signal.aborted) {
      state.status = 'cancelled';
    } else if (state.failedChapters === 0) {
      state.status = 'completed';
      this.appendLog(
        job,
        'success',
        `Local download finished: ${state.completedChapters} chapter${state.completedChapters === 1 ? '' : 's'} ready (${state.cachedChapters} already cached, ${formatBytesShort(state.totalBytesDownloaded)} downloaded).`
      );
    } else if (state.completedChapters > 0) {
      state.status = 'partial';
      this.appendLog(
        job,
        'warn',
        `Local download finished with errors: ${state.completedChapters} stored, ${state.failedChapters} failed.`
      );
    } else {
      state.status = 'failed';
      this.appendLog(job, 'error', `Local download failed (${state.failedChapters} chapter error(s)).`);
    }

    return structuredClone(state);
  }
}
