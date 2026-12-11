import type { CanonicalMetadata, InternalChapter, ParsedQuery } from '../core/types';

export interface InfoResponse {
  parser: string;
  sourcers: Array<{ name: string; priority: number }>;
  tagDictionarySize: number;
  limits: {
    maxInputLength: number;
    maxParseBatch: number;
    maxResolveBatch: number;
    maxArchiveMb: number;
  };
  translator?: {
    engine: 'local-onnx';
    model: string;
    cacheDir: string;
    ready: boolean;
    loading: boolean;
    error?: string;
  };
}

export interface ResolveResponse {
  metadata: CanonicalMetadata;
  durationMs: number;
}

export interface SelectiveResolveResponse {
  ok: boolean;
  metadata: CanonicalMetadata;
  discoveredChapters: import('../modules/pipeline/types').PipelineChapterDraft[];
  notices: string[];
  errors: Array<{ source: string; message: string }>;
  durationMs: number;
  error?: string;
}

export type {
  ExplicitSourceMap,
  SelectiveRegenerateMergeMode,
  SelectiveSourceConfig,
} from '../modules/pipeline/SelectiveRegenerator';

export interface TagMappingRow {
  native: string;
  english: string | null;
  source: 'dictionary' | 'ascii-passthrough' | 'unmapped';
}

export interface TagNormalizeResponse {
  englishTags: string[];
  nativeTags: string[];
  mappings: TagMappingRow[];
  dictionarySize: number;
}

export interface ArchiveSegmentResponse {
  filename: string;
  parsed: ParsedQuery;
  chapters: InternalChapter[];
  totalPages: number;
  entryCount: number;
  durationMs: number;
}

export interface ArchiveInspectResponse {
  filename: string;
  mode: 'inspect' | 'resolve';
  parsed?: ParsedQuery;
  metadata?: CanonicalMetadata;
  chapters: InternalChapter[];
  totalPages: number;
  durationMs: number;
}

export interface BatchParseItem {
  input: string;
  parsed: ParsedQuery;
}

export interface BatchResolveItem {
  input: string;
  metadata?: CanonicalMetadata;
  error?: string;
  durationMs: number;
}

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

export interface BatchResponse {
  mode: 'parse' | 'resolve';
  durationMs: number;
  items: Array<BatchParseItem | BatchResolveItem>;
}

export interface TestAssertionResult {
  field: string;
  expected: unknown;
  actual: unknown;
  passed: boolean;
}

export interface TestCaseResult {
  id: string;
  suite?: string;
  name: string;
  input: string;
  passed: boolean;
  durationMs: number;
  assertions: TestAssertionResult[];
}

export interface TestSuiteResponse {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  results: TestCaseResult[];
}

export interface LookupHistoryEntry {
  id: string;
  rawInput: string;
  status: CanonicalMetadata['status'];
  displayTitle: string;
  workCode?: string;
  timestamp: string;
  durationMs: number;
  metadata: CanonicalMetadata;
}

export interface MangaDotStatusResponse {
  configured: boolean;
  authMode: 'upload-token' | 'session-cookie' | 'none';
  createPath: string;
  endpointUrl: string;
  chapterUploadPath?: string;
  batchInitPath?: string;
  batchCompletePath?: string;
  chapterFileField?: string;
  allowedTagsCount: number;
  allowedTags: string[];
}

export interface MangaDotSearchMatch {
  id: number | string;
  title: string;
  year?: number | string | null;
  status?: string | null;
  url: string;
}

export interface MangaDotSearchResponse {
  ok: boolean;
  statusCode: number;
  results: MangaDotSearchMatch[];
  error?: string;
}

export interface MangaDotCreateResponse {
  ok: boolean;
  statusCode: number;
  durationMs: number;
  endpointUrl: string;
  mangaId?: string | number;
  mangaUrl?: string;
  responseBody?: unknown;
  error?: string;
}

export type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistCatalogStreamEvent,
  ArtistCatalogTimings,
  ArtistProgressRecord,
  ArtistQueueItem,
  ArtistQueueState,
  ArtistSearchScope,
  ArtistSeriesGroup,
  ArtistSourcerSummary,
  BorderlineLinkCandidate,
  BorderlineLinkDecision,
  BundleKind,
  CatalogSourceName,
  CatalogTranslationPatch,
  ChapterGroupingOverrides,
  ChapterKind,
  ChapterTypeKind,
  ClassificationRule,
  CurationBackupSummary,
  CurationHistoryEntry,
  ExternalChapter,
  FieldConflict,
  ResolvedChapterItem,
  SeriesBundleItem,
  SeriesCurationState,
  SeriesCustomizationOverride,
  SeriesPlaceholderChapter,
  SeriesStatusRecord,
} from '../core/types';

export type {
  AcquisitionProbeResult,
  AcquisitionProbeStatus,
  AcquisitionSegmentDraft,
  AcquisitionSourceType,
  CatalogBatchItemStage,
  CatalogBatchItemState,
  CatalogBatchState,
  CatalogBatchStatus,
  CatalogUploadRecord,
  ChapterSplitBackup,
  InspectSplitResponse,
  LocalDownloadActiveWorker,
  LocalDownloadJobState,
  LocalDownloadJobStatus,
  LocalDownloadLogEntry,
  LocalDownloadWorkInput,
  LocalDownloadWorkProgress,
  LocalStorageStatusResponse,
  LocalStoredChapterRecord,
  PipelineChapterDraft,
  PipelineChapterRunStage,
  PipelineChapterRunState,
  PipelineEntryStage,
  PipelineJobState,
  PipelineJobStatus,
  PipelineTargetMode,
  ScanlatorCandidate,
  ScanlatorSourceKind,
  SplitPageThumbnailItem,
  SplitProposalItem,
  SplitProposalMethod,
  SplitThumbnailsResponse,
  StageCbzResponse,
  StagedCbzChapterInfo,
} from '../modules/pipeline/types';

export interface ArtistHistoryEntry {
  query: string;
  scope: 'artist' | 'circle';
  totalEntries: number;
  detectedAliases: string[];
  timestamp: string;
  progress?: {
    total: number;
    done: number;
    excluded: number;
    flagged: number;
  };
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
