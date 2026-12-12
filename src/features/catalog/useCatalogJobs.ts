import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CatalogBatchState,
  CatalogUploadRecord,
  LocalDownloadJobState,
  LocalDownloadWorkInput,
  LocalStorageStatusResponse,
  MangaDotSearchMatch,
} from '../../types/api';
import { useWorkbench } from '../../state/WorkbenchContext';
import { normalizeTitleRecordKey } from './catalogUtils';

export interface UseCatalogJobsOptions {
  uploadToken: string;
  onUpdateUploadRecords: (
    updater: (prev: Record<string, CatalogUploadRecord>) => Record<string, CatalogUploadRecord>
  ) => void;
}

export function useCatalogJobs({ uploadToken, onUpdateUploadRecords }: UseCatalogJobsOptions) {
  const { upsertJob, pushToast, logActivity } = useWorkbench();

  const [activeBatch, setActiveBatch] = useState<CatalogBatchState | null>(null);
  const [startingBatch, setStartingBatch] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const [activeLocalDownload, setActiveLocalDownload] = useState<LocalDownloadJobState | null>(null);
  const [startingLocalDownload, setStartingLocalDownload] = useState(false);
  const [localDownloadError, setLocalDownloadError] = useState<string | null>(null);
  const [localStorageStatus, setLocalStorageStatus] = useState<LocalStorageStatusResponse | null>(
    null
  );
  const [scanningPresence, setScanningPresence] = useState(false);

  const refreshLocalStorageStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/pipeline/local-storage/status');
      if (!res.ok) return;
      const data = (await res.json()) as LocalStorageStatusResponse;
      if (data.ok) setLocalStorageStatus(data);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshLocalStorageStatus();
  }, [refreshLocalStorageStatus]);

  const syncBatchIntoUploadRecords = useCallback(
    (batch: CatalogBatchState) => {
      onUpdateUploadRecords((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const item of batch.items) {
          const key = item.recordKey || normalizeTitleRecordKey(item.title);
          if (!key) continue;
          if (item.mangaId !== undefined && item.mangaId !== null) {
            const existing = next[key];
            if (existing?.uploadedMangaId !== item.mangaId) {
              next[key] = {
                seriesId: existing?.seriesId || item.itemId,
                presenceChecked: true,
                mangaDotMatch: existing?.mangaDotMatch,
                uploadedMangaId: item.mangaId,
                uploadedMangaUrl: item.mangaUrl ?? existing?.uploadedMangaUrl,
                uploadedChaptersCount: item.chaptersUploaded,
                updatedAt: new Date().toISOString(),
              };
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    },
    [onUpdateUploadRecords]
  );

  const cancelBatch = useCallback(async (batchId: string, onlyItemId?: string) => {
    try {
      const res = await fetch(`/api/pipeline/batch/${encodeURIComponent(batchId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(onlyItemId ? { itemId: onlyItemId } : {}),
      });
      const data = (await res.json()) as { ok?: boolean; batch?: CatalogBatchState };
      if (res.ok && data.batch) setActiveBatch(data.batch);
    } catch {
      // poll will reconcile
    }
  }, []);

  const retryBatch = useCallback(
    async (batchId: string) => {
      setBatchError(null);
      try {
        const headers: Record<string, string> = {};
        if (uploadToken.trim()) headers['X-MangaDot-Upload-Token'] = uploadToken.trim();
        const res = await fetch(`/api/pipeline/batch/${encodeURIComponent(batchId)}/retry`, {
          method: 'POST',
          headers,
        });
        const data = (await res.json()) as {
          ok?: boolean;
          batch?: CatalogBatchState;
          error?: string;
        };
        if (!res.ok || !data.batch) {
          throw new Error(data.error || 'Unable to retry failed batch items.');
        }
        setActiveBatch(data.batch);
      } catch (err) {
        setBatchError(err instanceof Error ? err.message : 'Unable to retry failed batch items.');
      }
    },
    [uploadToken]
  );

  const cancelLocalDownload = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/pipeline/local-download/${encodeURIComponent(jobId)}/cancel`, {
          method: 'POST',
        });
        const data = (await res.json()) as { ok?: boolean; job?: LocalDownloadJobState };
        if (res.ok && data.job) {
          setActiveLocalDownload(data.job);
          void refreshLocalStorageStatus();
        }
      } catch {
        // ignore
      }
    },
    [refreshLocalStorageStatus]
  );

  const retryLocalDownload = useCallback(async (jobId: string) => {
    setLocalDownloadError(null);
    try {
      const res = await fetch(`/api/pipeline/local-download/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        job?: LocalDownloadJobState;
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || 'Unable to retry failed local downloads.');
      }
      setActiveLocalDownload(data.job);
    } catch (err) {
      setLocalDownloadError(err instanceof Error ? err.message : 'Unable to retry downloads.');
    }
  }, []);

  useEffect(() => {
    if (!activeBatch) return;
    const totalItems = activeBatch.items.length;
    const statusMap: Record<
      CatalogBatchState['status'],
      'running' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled'
    > = {
      running: 'running',
      completed: 'completed',
      partial: 'completed_with_errors',
      failed: 'failed',
      cancelled: 'cancelled',
    };
    upsertJob({
      id: `batch:${activeBatch.batchId}`,
      kind: 'batch',
      title: `Batch upload (${totalItems} works · ${activeBatch.concurrency}×)`,
      status: statusMap[activeBatch.status],
      completedUnits:
        activeBatch.completedCount +
        activeBatch.partialCount +
        activeBatch.failedCount +
        activeBatch.cancelledCount,
      totalUnits: Math.max(1, totalItems),
      currentStep: `${activeBatch.completedCount} done, ${activeBatch.activeCount} active, ${activeBatch.failedCount} failed`,
      startedAt: activeBatch.startedAt,
      finishedAt: activeBatch.finishedAt,
      batchItems: activeBatch.items,
      onCancel: activeBatch.status === 'running' ? () => void cancelBatch(activeBatch.batchId) : undefined,
      onCancelItem: (itemId) => void cancelBatch(activeBatch.batchId, itemId),
      onRetryFailed:
        activeBatch.status !== 'running' &&
        (activeBatch.failedCount > 0 || activeBatch.partialCount > 0)
          ? () => void retryBatch(activeBatch.batchId)
          : undefined,
    });
  }, [activeBatch, cancelBatch, retryBatch, upsertJob]);

  useEffect(() => {
    if (!activeBatch || activeBatch.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/pipeline/batch/${encodeURIComponent(activeBatch.batchId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; batch?: CatalogBatchState };
        if (data.ok && data.batch) {
          setActiveBatch(data.batch);
          syncBatchIntoUploadRecords(data.batch);
          if (data.batch.status !== 'running') {
            logActivity(
              'Batch Upload',
              `Finished: ${data.batch.completedCount}/${data.batch.items.length} succeeded`,
              data.batch.failedCount > 0 ? 'warn' : 'ok'
            );
          }
        }
      } catch {
        // transient
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeBatch, logActivity, syncBatchIntoUploadRecords]);

  useEffect(() => {
    if (!activeLocalDownload) return;
    const statusMap: Record<
      LocalDownloadJobState['status'],
      'running' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled'
    > = {
      running: 'running',
      completed: 'completed',
      partial: 'completed_with_errors',
      failed: 'failed',
      cancelled: 'cancelled',
    };
    upsertJob({
      id: `local-download:${activeLocalDownload.jobId}`,
      kind: 'local-download',
      title: `Local chapter download (${activeLocalDownload.totalChapters} ch)`,
      status: statusMap[activeLocalDownload.status],
      completedUnits:
        activeLocalDownload.completedChapters +
        activeLocalDownload.cachedChapters +
        activeLocalDownload.failedChapters,
      totalUnits: Math.max(1, activeLocalDownload.totalChapters),
      currentStep: `${activeLocalDownload.completedChapters} downloaded, ${activeLocalDownload.cachedChapters} cached, ${activeLocalDownload.failedChapters} failed`,
      startedAt: activeLocalDownload.startedAt,
      finishedAt: activeLocalDownload.finishedAt,
      localDownload: activeLocalDownload,
      onCancel:
        activeLocalDownload.status === 'running'
          ? () => void cancelLocalDownload(activeLocalDownload.jobId)
          : undefined,
      onRetryFailed:
        activeLocalDownload.status !== 'running' && activeLocalDownload.failedChapters > 0
          ? () => void retryLocalDownload(activeLocalDownload.jobId)
          : undefined,
    });
  }, [activeLocalDownload, cancelLocalDownload, retryLocalDownload, upsertJob]);

  useEffect(() => {
    if (!activeLocalDownload || activeLocalDownload.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(
          `/api/pipeline/local-download/${encodeURIComponent(activeLocalDownload.jobId)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; job?: LocalDownloadJobState };
        if (data.ok && data.job) {
          setActiveLocalDownload(data.job);
          if (data.job.status !== 'running') {
            void refreshLocalStorageStatus();
          }
        }
      } catch {
        // transient
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeLocalDownload, refreshLocalStorageStatus]);

  const startBatchUpload = useCallback(
    async (payload: {
      concurrency: number;
      chapterConcurrency: number;
      preferLocalStorage: boolean;
      items: unknown[];
    }) => {
      setBatchError(null);
      setStartingBatch(true);
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (uploadToken.trim()) headers['X-MangaDot-Upload-Token'] = uploadToken.trim();
        const res = await fetch('/api/pipeline/batch/start', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          batch?: CatalogBatchState;
          error?: string;
        };
        if (!res.ok || !data.batch) {
          throw new Error(data.error || `Batch upload failed to start (HTTP ${res.status}).`);
        }
        setActiveBatch(data.batch);
        syncBatchIntoUploadRecords(data.batch);
        pushToast(`Started batch upload for ${data.batch.items.length} works`, { tone: 'run' });
        return true;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to start concurrent batch upload.';
        setBatchError(msg);
        pushToast(msg, { tone: 'danger' });
        return false;
      } finally {
        setStartingBatch(false);
      }
    },
    [pushToast, syncBatchIntoUploadRecords, uploadToken]
  );

  const startLocalDownload = useCallback(
    async (works: LocalDownloadWorkInput[], concurrency: number) => {
      setLocalDownloadError(null);
      if (works.length === 0) {
        const msg = 'No acquirable chapters found to download locally.';
        setLocalDownloadError(msg);
        pushToast(msg, { tone: 'warn' });
        return;
      }
      setStartingLocalDownload(true);
      try {
        const res = await fetch('/api/pipeline/local-download/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            concurrency: Math.min(8, Math.max(1, concurrency)),
            items: works,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          job?: LocalDownloadJobState;
          error?: string;
        };
        if (!res.ok || !data.job) {
          throw new Error(data.error || `Local download failed to start (HTTP ${res.status}).`);
        }
        setActiveLocalDownload(data.job);
        pushToast(`Started local chapter download (${data.job.totalChapters} chapters)`, {
          tone: 'run',
        });
        if (data.job.status !== 'running') void refreshLocalStorageStatus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start local chapter download.';
        setLocalDownloadError(msg);
        pushToast(msg, { tone: 'danger' });
      } finally {
        setStartingLocalDownload(false);
      }
    },
    [pushToast, refreshLocalStorageStatus]
  );

  const clearLocalStorage = useCallback(async () => {
    setLocalDownloadError(null);
    try {
      const res = await fetch('/api/pipeline/local-storage', { method: 'DELETE' });
      if (!res.ok) throw new Error(`Failed to clear local cache (HTTP ${res.status}).`);
      await refreshLocalStorageStatus();
      pushToast('Cleared local chapter storage', { tone: 'ok' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to clear local storage.';
      setLocalDownloadError(msg);
      pushToast(msg, { tone: 'danger' });
    }
  }, [pushToast, refreshLocalStorageStatus]);

  const scanMangaDotPresence = useCallback(
    async (titles: string[]) => {
      const unique = Array.from(new Set(titles.map((t) => t.trim()).filter(Boolean)));
      if (unique.length === 0) return;
      setScanningPresence(true);
      try {
        const CHUNK_SIZE = 15;
        let foundCount = 0;
        for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
          const chunk = unique.slice(i, i + CHUNK_SIZE);
          const res = await fetch('/api/mangadot/batch-presence', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ titles: chunk }),
          });
          if (!res.ok) continue;
          const data = (await res.json()) as {
            ok?: boolean;
            results?: Record<string, MangaDotSearchMatch | null>;
          };
          if (data.ok && data.results) {
            onUpdateUploadRecords((prev) => {
              const next = { ...prev };
              for (const [title, match] of Object.entries(data.results!)) {
                const key = normalizeTitleRecordKey(title);
                if (!key) continue;
                if (match) foundCount += 1;
                next[key] = {
                  seriesId: next[key]?.seriesId || key,
                  presenceChecked: true,
                  mangaDotMatch: match,
                  uploadedMangaId: next[key]?.uploadedMangaId,
                  uploadedMangaUrl: next[key]?.uploadedMangaUrl,
                  uploadedChaptersCount: next[key]?.uploadedChaptersCount,
                  updatedAt: new Date().toISOString(),
                };
              }
              return next;
            });
          }
        }
        pushToast(`Checked ${unique.length} titles on MangaDot (${foundCount} existing)`, {
          tone: 'ok',
        });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Presence check failed.', {
          tone: 'danger',
        });
      } finally {
        setScanningPresence(false);
      }
    },
    [onUpdateUploadRecords, pushToast]
  );

  return useMemo(
    () => ({
      activeBatch,
      setActiveBatch,
      startingBatch,
      batchError,
      setBatchError,
      startBatchUpload,
      cancelBatch,
      retryBatch,
      activeLocalDownload,
      setActiveLocalDownload,
      startingLocalDownload,
      localDownloadError,
      localStorageStatus,
      refreshLocalStorageStatus,
      startLocalDownload,
      cancelLocalDownload,
      retryLocalDownload,
      clearLocalStorage,
      scanningPresence,
      scanMangaDotPresence,
    }),
    [
      activeBatch,
      startingBatch,
      batchError,
      startBatchUpload,
      cancelBatch,
      retryBatch,
      activeLocalDownload,
      startingLocalDownload,
      localDownloadError,
      localStorageStatus,
      refreshLocalStorageStatus,
      startLocalDownload,
      cancelLocalDownload,
      retryLocalDownload,
      clearLocalStorage,
      scanningPresence,
      scanMangaDotPresence,
    ]
  );
}
