import crypto from 'node:crypto';
import type { CanonicalMetadata } from '../../core/types.ts';

export type BatchResolveJobStatus =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type BatchResolveItemStatus =
  | 'queued'
  | 'resolving'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface BatchResolveJobItem {
  index: number;
  input: string;
  status: BatchResolveItemStatus;
  metadata?: CanonicalMetadata;
  error?: string;
  durationMs?: number;
}

export interface BatchResolveJobState {
  jobId: string;
  mode: 'resolve';
  status: BatchResolveJobStatus;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  cancelledItems: number;
  durationMs: number;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  items: BatchResolveJobItem[];
}

export type BatchResolverFn = (input: string) => Promise<CanonicalMetadata>;

interface InternalBatchResolveJob {
  state: BatchResolveJobState;
  abortController: AbortController;
  startedAtPerf: number;
  createdAtMs: number;
  runPromise: Promise<BatchResolveJobState>;
}

const JOB_RETENTION_MS = 60 * 60 * 1000;
const MAX_RETAINED_JOBS = 100;

export class BatchResolveManager {
  private readonly resolveFn: BatchResolverFn;
  private readonly jobs = new Map<string, InternalBatchResolveJob>();

  constructor(resolveFn: BatchResolverFn) {
    this.resolveFn = resolveFn;
  }

  private pruneJobs(): void {
    const now = Date.now();
    for (const [id, rec] of this.jobs.entries()) {
      if (rec.state.status !== 'running' && now - rec.createdAtMs > JOB_RETENTION_MS) {
        this.jobs.delete(id);
      }
    }
    if (this.jobs.size > MAX_RETAINED_JOBS) {
      for (const [id, rec] of this.jobs.entries()) {
        if (this.jobs.size <= MAX_RETAINED_JOBS) break;
        if (rec.state.status !== 'running') {
          this.jobs.delete(id);
        }
      }
    }
  }

  public startJob(inputs: string[]): BatchResolveJobState {
    this.pruneJobs();

    const jobId = crypto.randomBytes(8).toString('hex');
    const nowIso = new Date().toISOString();
    const state: BatchResolveJobState = {
      jobId,
      mode: 'resolve',
      status: 'running',
      totalItems: inputs.length,
      completedItems: 0,
      failedItems: 0,
      cancelledItems: 0,
      durationMs: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      items: inputs.map((input, index) => ({
        index,
        input,
        status: 'queued',
      })),
    };

    const abortController = new AbortController();
    const record: InternalBatchResolveJob = {
      state,
      abortController,
      startedAtPerf: performance.now(),
      createdAtMs: Date.now(),
      runPromise: Promise.resolve(state),
    };

    this.jobs.set(jobId, record);
    record.runPromise = this.executeJob(record);
    return structuredClone(state);
  }

  public getJob(jobId: string): BatchResolveJobState | null {
    this.pruneJobs();
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    if (rec.state.status === 'running') {
      rec.state.durationMs = Math.round(performance.now() - rec.startedAtPerf);
    }
    return structuredClone(rec.state);
  }

  public waitForJob(jobId: string): Promise<BatchResolveJobState | null> {
    const rec = this.jobs.get(jobId);
    if (!rec) return Promise.resolve(null);
    return rec.runPromise;
  }

  public cancelJob(jobId: string): BatchResolveJobState | null {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;

    if (rec.state.status === 'running') {
      rec.abortController.abort();
      const nowIso = new Date().toISOString();
      let cancelledCount = 0;
      for (const item of rec.state.items) {
        if (item.status === 'queued' || item.status === 'resolving') {
          item.status = 'cancelled';
          cancelledCount += 1;
        }
      }
      rec.state.cancelledItems = cancelledCount;
      rec.state.status = 'cancelled';
      rec.state.durationMs = Math.round(performance.now() - rec.startedAtPerf);
      rec.state.updatedAt = nowIso;
      rec.state.finishedAt = nowIso;
    }

    return structuredClone(rec.state);
  }

  private async executeJob(rec: InternalBatchResolveJob): Promise<BatchResolveJobState> {
    const { state, abortController } = rec;

    try {
      // Sequential live resolution respects DLsiteSourcer's polite rate limit
      for (const item of state.items) {
        if (abortController.signal.aborted) {
          if (item.status === 'queued') {
            item.status = 'cancelled';
            state.cancelledItems += 1;
          }
          continue;
        }

        item.status = 'resolving';
        state.updatedAt = new Date().toISOString();
        const itemStart = performance.now();

        const markCancelledIfNeeded = (target: BatchResolveJobItem) => {
          if (target.status !== 'cancelled') {
            target.status = 'cancelled';
            state.cancelledItems += 1;
          }
        };

        try {
          const metadata = await this.resolveFn(item.input);
          const itemDuration = Math.round(performance.now() - itemStart);

          if (abortController.signal.aborted) {
            markCancelledIfNeeded(item);
            continue;
          }

          item.status = 'completed';
          item.metadata = metadata;
          item.durationMs = itemDuration;
          state.completedItems += 1;
        } catch (err) {
          const itemDuration = Math.round(performance.now() - itemStart);
          if (abortController.signal.aborted) {
            markCancelledIfNeeded(item);
            continue;
          }

          item.status = 'failed';
          item.error = err instanceof Error ? err.message : 'Unexpected resolution error';
          item.durationMs = itemDuration;
          state.failedItems += 1;
        } finally {
          state.durationMs = Math.round(performance.now() - rec.startedAtPerf);
          state.updatedAt = new Date().toISOString();
        }
      }
    } catch (unexpectedErr) {
      // Defensive catch-all so background execution can never leak an unhandled rejection
      const message =
        unexpectedErr instanceof Error ? unexpectedErr.message : 'Batch resolution failed.';
      for (const item of state.items) {
        if (item.status === 'queued' || item.status === 'resolving') {
          item.status = 'failed';
          item.error = message;
          state.failedItems += 1;
        }
      }
    } finally {
      const nowIso = new Date().toISOString();
      state.durationMs = Math.round(performance.now() - rec.startedAtPerf);
      state.updatedAt = nowIso;
      if (!state.finishedAt) {
        state.finishedAt = nowIso;
      }

      if (abortController.signal.aborted || state.status === 'cancelled') {
        state.status = 'cancelled';
      } else if (state.failedItems === 0) {
        state.status = 'completed';
      } else if (state.completedItems > 0) {
        state.status = 'partial';
      } else {
        state.status = 'failed';
      }
    }

    return structuredClone(state);
  }
}
