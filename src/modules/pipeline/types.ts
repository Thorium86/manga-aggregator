import type {
  ScanlatorCandidate,
  ScanlatorSourceKind,
} from '../parsers/ScanlatorInferrer.ts';

export type { ScanlatorCandidate, ScanlatorSourceKind };

export type AcquisitionSourceType =
  | 'nhentai'
  | 'e-hentai'
  | 'asmhentai'
  | 'hitomi'
  | 'local-cbz';

export type AcquisitionProbeStatus = 'idle' | 'probing' | 'ready' | 'error';

export interface AcquisitionSegmentDraft {
  id: string;
  sourceType: AcquisitionSourceType;
  sourceId: string;
  sourceUrl?: string;
  cbzToken?: string;
  cbzChapterIndex?: number;
  /** Optional 1-based inclusive page range slice used when splitting a compilation gallery */
  pageRange?: {
    startPage: number;
    endPage: number;
  };
  title: string;
  rawTitle?: string;
  coverUrl?: string | null;
  pageCount?: number;
  language?: string;
  uploader?: string;
  inferredScanlator?: string;
  scanlatorSource?: ScanlatorSourceKind;
  scanlatorCandidates?: ScanlatorCandidate[];
  probeStatus: AcquisitionProbeStatus;
  probeError?: string;
}

export type SplitProposalMethod =
  | 'archive-folders'
  | 'archive-filenames'
  | 'compiler-offsets'
  | 'manual';

export interface SplitProposalItem {
  chapterNumber: string;
  title: string;
  startPage: number;
  endPage: number;
  pageCount: number;
  cbzChapterIndex?: number;
}

export interface InspectSplitResponse {
  ok: boolean;
  method: SplitProposalMethod;
  totalPages: number;
  sourceType: AcquisitionSourceType;
  sourceLabel: string;
  proposals: SplitProposalItem[];
  notes: string[];
  exceedsStandardCap: boolean;
  error?: string;
}

export interface SplitPageThumbnailItem {
  pageNumber: number;
  dataUrl?: string;
  imageUrl?: string;
  error?: string;
}

export interface SplitThumbnailsResponse {
  ok: boolean;
  sourceType?: AcquisitionSourceType;
  totalPages?: number;
  thumbnails: SplitPageThumbnailItem[];
  error?: string;
}

export interface PipelineChapterDraft {
  id: string;
  chapterNumber: string;
  volume: string;
  title: string;
  language: string;
  scanlationGroup: string;
  chapterType?: 'chapter' | 'volume' | 'extra' | 'complete';
  scanlatorSource?: ScanlatorSourceKind;
  scanlatorCandidates?: ScanlatorCandidate[];
  segments: AcquisitionSegmentDraft[];
}

export interface ChapterSplitBackup {
  id: string;
  createdAt: string;
  sourceLabel: string;
  /** Full untouched backup of the original chapter before splitting */
  originalChapter: PipelineChapterDraft;
  /** Active split child chapter IDs currently in the upload queue */
  splitChapterIds: string[];
  /** Stored proposals so the user can re-open and adjust the split later */
  proposals: SplitProposalItem[];
}

export type PipelineTargetMode = 'create-new' | 'existing-id';

export type PipelineChapterRunStage =
  | 'queued'
  | 'acquiring'
  | 'stitching'
  | 'uploading'
  | 'uploaded'
  | 'failed'
  | 'cancelled';

export interface PipelineChapterRunState {
  chapterId: string;
  chapterNumber: string;
  title: string;
  stage: PipelineChapterRunStage;
  pagesAcquired: number;
  totalPages: number;
  bytesUploaded: number;
  uploadedChapterId?: string | number;
  uploadedChapterUrl?: string;
  statusCode?: number;
  error?: string;
  durationMs?: number;
}

export type PipelineJobStatus =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type PipelineEntryStage =
  | 'pending'
  | 'creating'
  | 'created'
  | 'existing'
  | 'failed';

export interface PipelineJobState {
  jobId: string;
  status: PipelineJobStatus;
  targetMode: PipelineTargetMode;
  mangaId?: string | number;
  mangaUrl?: string;
  entryTitle: string;
  entryStage: PipelineEntryStage;
  entryError?: string;
  chapters: PipelineChapterRunState[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface AcquisitionProbeResult {
  ok: boolean;
  input: string;
  sourceType?: AcquisitionSourceType;
  sourceId?: string;
  sourceUrl?: string;
  title?: string;
  rawTitle?: string;
  coverUrl?: string | null;
  pageCount?: number;
  language?: string;
  authors?: string[];
  circles?: string[];
  uploader?: string;
  tags?: string[];
  inferredScanlator?: string;
  scanlatorSource?: ScanlatorSourceKind;
  scanlatorCandidates?: ScanlatorCandidate[];
  error?: string;
}

export interface StagedCbzChapterInfo {
  cbzToken: string;
  cbzChapterIndex: number;
  chapterNumber: string;
  title: string;
  pageCount: number;
  filename: string;
  inferredScanlator?: string;
  scanlatorSource?: ScanlatorSourceKind;
  scanlatorCandidates?: ScanlatorCandidate[];
}

export interface StageCbzResponse {
  ok: boolean;
  filename: string;
  cbzToken: string;
  totalPages: number;
  chapters: StagedCbzChapterInfo[];
  error?: string;
}

export interface CatalogUploadRecord {
  seriesId: string;
  presenceChecked: boolean;
  mangaDotMatch?: {
    id: string | number;
    title: string;
    url: string;
  } | null;
  uploadedMangaId?: string | number;
  uploadedMangaUrl?: string;
  uploadedChaptersCount?: number;
  lastJobStatus?: PipelineJobStatus;
  updatedAt: string;
}

export type CatalogBatchItemStage =
  | 'queued'
  | 'resolving'
  | 'creating-entry'
  | 'uploading-chapters'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type CatalogBatchStatus =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface CatalogBatchItemState {
  itemId: string;
  recordKey: string;
  title: string;
  coverUrl?: string | null;
  targetMode: PipelineTargetMode;
  mangaId?: string | number;
  mangaUrl?: string;
  jobId?: string;
  stage: CatalogBatchItemStage;
  chaptersTotal: number;
  chaptersUploaded: number;
  chaptersFailed: number;
  currentChapterLabel?: string;
  pagesAcquired: number;
  totalPages: number;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface CatalogBatchState {
  batchId: string;
  status: CatalogBatchStatus;
  concurrency: number;
  activeCount: number;
  queuedCount: number;
  completedCount: number;
  partialCount: number;
  failedCount: number;
  cancelledCount: number;
  items: CatalogBatchItemState[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface LocalStoredChapterRecord {
  storageKey: string;
  fileName: string;
  workTitle: string;
  chapterNumber: string;
  chapterTitle: string;
  language: string;
  scanlationGroup: string;
  pageCount: number;
  sizeBytes: number;
  sourceSummary: string;
  storedAt: string;
}

export interface LocalStorageStatusResponse {
  ok: boolean;
  storageDir: string;
  chapterCount: number;
  totalBytes: number;
  storedKeys: string[];
  records: LocalStoredChapterRecord[];
  error?: string;
}

export interface LocalDownloadWorkInput {
  itemId: string;
  workTitle: string;
  chapters: PipelineChapterDraft[];
}

export interface LocalDownloadLogEntry {
  at: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface LocalDownloadActiveWorker {
  workerId: string;
  workTitle: string;
  chapterLabel: string;
  sourceLabel: string;
  stage: 'checking' | 'acquiring' | 'packing' | 'saving';
  pagesDone: number;
  pagesTotal: number;
  bytesDownloaded: number;
}

export interface LocalDownloadWorkProgress {
  itemId: string;
  workTitle: string;
  status: 'queued' | 'downloading' | 'completed' | 'partial' | 'failed' | 'cancelled';
  chaptersTotal: number;
  chaptersDone: number;
  chaptersCached: number;
  chaptersFailed: number;
  sizeBytes: number;
  error?: string;
}

export type LocalDownloadJobStatus =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface LocalDownloadJobState {
  jobId: string;
  status: LocalDownloadJobStatus;
  storageDir: string;
  concurrency: number;
  totalWorks: number;
  completedWorks: number;
  totalChapters: number;
  completedChapters: number;
  cachedChapters: number;
  failedChapters: number;
  cancelledChapters: number;
  totalPagesDownloaded: number;
  totalPagesExpected: number;
  totalBytesDownloaded: number;
  bytesPerSecond: number;
  activeWorkers: LocalDownloadActiveWorker[];
  works: LocalDownloadWorkProgress[];
  logs: LocalDownloadLogEntry[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}


