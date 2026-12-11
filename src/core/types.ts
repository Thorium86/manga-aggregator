export type CatalogSourceName =
  | 'dlsite'
  | 'e-hentai'
  | 'mangaupdates'
  | 'nhentai'
  | 'mangadex';

export interface ParsedQuery {
  rawInput: string;
  cleanTitle: string;
  workCode?: string;        // e.g., RJ298412, BJ123456, VJ001234
  ehGalleryId?: string;     // e.g., "2551234" from https://e-hentai.org/g/2551234/abcdef1234/
  ehGalleryToken?: string;  // e.g., "abcdef1234" (10-char hex token)
  mangaUpdatesId?: string;  // e.g., numeric "51239621230" or base36 slug "njeqwry"
  nhentaiId?: string;       // e.g., "500000" from https://nhentai.net/g/500000/ or nh:500000
  mangaDexId?: string;      // e.g., UUID from https://mangadex.org/title/<uuid>
  artist?: string;
  circle?: string;
  parodyHint?: string;
  event?: string;
  language?: string;
  flags: string[];          // e.g., ['Digital', 'Decensored']
}

export interface NamespacedTags {
  male: string[];
  female: string[];
  mixed: string[];
  other: string[];
}

export interface InternalChapter {
  chapterIndex: number;
  chapterNumber?: number;      // e.g., 1, 2.5
  name: string;                // e.g., "Chapter 1: The Awakening" or "Subfolder Name"
  startPage: number;           // 0-indexed page offset
  endPage: number;
  pageCount: number;
}

export interface ExternalChapter {
  id: string;
  source: 'mangadex' | 'mangaupdates';
  volume?: string;
  chapterNumber?: string;
  title?: string;
  language?: string;
  pageCount?: number;
  scanlationGroup?: string;
  publishedAt?: string;
  sourceUrl?: string;
}

export interface RelatedWork {
  relationship: 'previous' | 'subsequent' | 'series_entry' | 'spin_off';
  workCode?: string;           // e.g., "RJ301240"
  title: string;
  order?: number;              // Volume/entry number in series
  sourceUrl?: string;
}

export interface SeriesContext {
  seriesId?: string;
  seriesName?: string;
  currentOrder?: number;       // e.g., Volume 2
  totalInSeries?: number;
  chapters: InternalChapter[]; // Chapters detected inside THIS archive
  externalChapters?: ExternalChapter[]; // Indexed chapters from MangaDex / external catalogs
  relatedWorks: RelatedWork[]; // Subsequent/prior works in the broader series
}

export interface SourcerSeriesData {
  seriesId?: string;
  seriesName?: string;
  currentOrder?: number;
  totalInSeries?: number;
  externalChapters?: ExternalChapter[];
  relatedWorks: RelatedWork[];
}

export interface SourcerResult {
  sourceName: string;
  sourceUrl: string;
  confidence: number;    // 0.0 to 1.0
  identifiers: {
    dlsiteId?: string;
    ehGalleryId?: string;
    ehGalleryToken?: string;
    mangaUpdatesId?: string;
    nhentaiId?: string;
    mangaDexId?: string;
    anilistId?: string;
    [key: string]: string | number | undefined;
  };
  titleNative: string;
  titleEnglish?: string;
  altTitles?: string[];
  circle?: string;
  artists: string[];
  description: string;
  descriptionEnglish?: string;
  releaseDate?: string;
  ageRating?: string;
  publicationStatus?: string;
  originalLanguage?: string;
  coverUrl?: string;
  tags: string[];
  namespacedTags?: NamespacedTags;
  parodies?: string[];
  series?: SourcerSeriesData;
}

export interface FieldConflict {
  field: string;
  values: Array<{ source: string; value: string }>;
  reason?: string;
}

export interface SourcerExecutionRecord {
  sourceName: string;
  priority: number;
  status: 'matched' | 'unmatched' | 'skipped' | 'error' | 'rejected';
  durationMs: number;
  result?: SourcerResult;
  error?: string;
  rejectionReason?: string;
  recoveredInPass2?: boolean;
}

export interface CanonicalMetadata {
  identifiers: Record<string, string | number>;
  title: {
    display: string;
    native: string;
    english?: string;
    altTitles?: string[];
    sourceName?: string;
    translatedFromNative?: boolean;
  };
  creators: {
    circle?: string;
    artists: string[];
  };
  description: {
    native: string;
    english?: string;
    formatted?: string;
    sourceName?: string;
    translatedFromNative?: boolean;
  };
  releaseDate: string | null;
  ageRating: string | null;
  publicationStatus?: string;
  originalLanguage?: string;
  coverUrl: string | null;
  taxonomies: {
    parodies: string[];
    tags: string[];                 // Merged flat English tags (all sources clumped together)
    namespacedTags: NamespacedTags; // Structured namespace buckets (male/female/mixed/other)
    nativeTags: string[];           // Raw Japanese tags
  };
  series: SeriesContext;
  sourceUrls: Array<{ source: string; url: string }>;
  sourcerResponses: SourcerExecutionRecord[];
  parseContext: ParsedQuery;
  status: 'matched' | 'partial' | 'unmatched';
  errors: Array<{ source: string; message: string }>;
  conflicts?: FieldConflict[];
  fieldProvenance?: Record<string, string>;
}

export interface IParserModule {
  name: string;
  parse(rawInput: string): ParsedQuery;
}

export interface ISourcerModule {
  name: string;
  priority: number; // Lower ranks higher during synthesis
  canHandle(query: ParsedQuery): boolean;
  resolve(query: ParsedQuery): Promise<SourcerResult | null>;
}

export interface ITranslatorModule {
  name: string;
  translateToEnglish(text: string): Promise<string | null>;
  getCachedTranslation?(text: string): string | null;
}

export type ArtistSearchScope = 'artist' | 'circle';

export interface ArtistCatalogListing {
  source: CatalogSourceName;
  sourceId: string;
  title: string;
  titleNative?: string;
  titleEnglish?: string;
  url: string;
  coverUrl?: string;
  releaseDate?: string;
  language: string;
  category?: string;
  pageCount?: number;
  authors: string[];
  circle?: string;
  parodies?: string[];
  tags: string[];
  namespacedTags?: NamespacedTags;
  seriesId?: string;
  seriesName?: string;
  parentGid?: string;
  firstGid?: string;
  currentGid?: string;
  expunged?: boolean;
  uploader?: string;
  identifiers: {
    dlsiteId?: string;
    ehGalleryId?: string;
    ehGalleryToken?: string;
    mangaUpdatesId?: string;
    nhentaiId?: string;
    mangaDexId?: string;
    anilistId?: string;
  };
}

export interface ArtistSourcerDiscovery {
  sourceName: CatalogSourceName;
  status: 'ok' | 'empty' | 'error';
  durationMs: number;
  items: ArtistCatalogListing[];
  hasMore: boolean;
  nextPage?: number;
  nextCursor?: string;
  nextOffset?: number;
  detectedCreatorId?: string;
  detectedAliases?: string[];
  error?: string;
}

export interface ArtistCatalogEntry {
  id: string;
  coreTitleKey: string;
  displayTitle: string;
  nativeTitle?: string;
  englishTitle?: string;
  titleTranslated?: boolean;
  coverUrl: string | null;
  releaseDate: string | null;
  sources: CatalogSourceName[];
  languages: string[];
  identifiers: {
    dlsiteId?: string;
    ehGalleryId?: string;
    ehGalleryToken?: string;
    mangaUpdatesId?: string;
    nhentaiId?: string;
    mangaDexId?: string;
    anilistId?: string;
  };
  creators: {
    circle?: string;
    artists: string[];
  };
  category?: string;
  pageCount?: number;
  previewTags: string[];
  previewNamespacedTags: NamespacedTags;
  editions: ArtistCatalogListing[];
  resolveInput: string;
}

export interface ArtistSourcerSummary {
  sourceName: CatalogSourceName;
  status: 'ok' | 'empty' | 'error';
  count: number;
  durationMs: number;
  hasMore: boolean;
  detectedCreatorId?: string;
  error?: string;
}

export type ChapterKind = 'compilation' | 'prologue' | 'main' | 'epilogue' | 'extra' | 'omake';

export type BundleKind = 'official-compilation' | 'ongoing-range' | 'partial-range';

export interface ParsedChapterDescriptor {
  baseTitle: string;
  normalizedBaseKey: string;
  chapterKind: ChapterKind;
  chapterNumber?: number;
  chapterNumberText?: string;
  chapterTitle?: string;
  chapterLabel: string;
  sortOrder: number;
  hasExplicitMarker: boolean;
  rangeStart?: number;
  rangeEnd?: number;
  ongoing?: boolean;
  bundleKind?: BundleKind;
  ch00Eligible?: boolean;
  confidence?: number;
}

export interface ResolvedChapterItem {
  entryId: string;
  entry: ArtistCatalogEntry;
  chapterKind: ChapterKind;
  chapterNumber?: number;
  chapterNumberText?: string;
  chapterTitle?: string;
  chapterLabel: string;
  sortOrder: number;
  isPrimary: boolean;
  rangeStart?: number;
  rangeEnd?: number;
  ongoing?: boolean;
  bundleKind?: BundleKind;
  ch00Eligible?: boolean;
  selectedForCh00?: boolean;
}

export interface SeriesBundleItem {
  entryId: string;
  entry: ArtistCatalogEntry;
  bundleKind: BundleKind;
  ch00Eligible: boolean;
  selectedForCh00: boolean;
  languages: string[];
  selectedCh00Languages: string[];
  rangeStart?: number;
  rangeEnd?: number;
  ongoing?: boolean;
  coveredChapterNumbers: number[];
  label: string;
  spanSummary: string;
}

export interface SeriesPlaceholderChapter {
  chapterNumber: number;
  chapterLabel: string;
  coveredByBundleIds: string[];
}

export interface SeriesCustomizationOverride {
  /** Member entry IDs associated with this customization (survives anchor reordering/discarding) */
  memberIds?: string[];
  title?: string;
  /** Explicitly selected cover URL (only persisted when user picks a concrete non-empty cover) */
  coverUrl?: string;
  chapterOrder?: string[];
  chapterNumbers?: Record<string, string>;
  updatedAt?: string;
}

export type BorderlineLinkDecision = 'confirmed' | 'rejected';

export interface BorderlineLinkCandidate {
  /** Stable pair key derived from sorted canonical member IDs */
  id: string;
  kind: 'same-work' | 'same-series';
  leftEntryId: string;
  rightEntryId: string;
  leftTitle: string;
  rightTitle: string;
  leftCoverUrl: string | null;
  rightCoverUrl: string | null;
  leftSources: CatalogSourceName[];
  rightSources: CatalogSourceName[];
  score: number;
  actionTaken: 'auto-merged' | 'kept-separate';
  reasons: string[];
  status: 'pending' | BorderlineLinkDecision;
}

export type ChapterTypeKind = 'chapter' | 'volume' | 'extra' | 'complete';

export type SeriesCurationState =
  | 'todo'
  | 'in_progress'
  | 'needs_attention'
  | 'done'
  | 'excluded';

export interface SeriesStatusRecord {
  /** Member entry IDs associated with this series (mirrors seriesCustomizations.memberIds) */
  memberIds: string[];
  status: SeriesCurationState;
  /** Optional freeform note used especially for 'needs_attention' */
  note?: string;
  /** Content fingerprint at the moment the curator marked this series 'done' */
  verifiedFingerprint?: string;
  /** Preflight check IDs explicitly acknowledged via "Done anyway" */
  acknowledgedChecks?: string[];
  /** Entry/chapter IDs explicitly marked as intentional complete editions */
  intentionalCompleteEditionIds?: string[];
  updatedAt: string;
}

export interface CurationHistoryEntry {
  id: string;
  timestamp: string;
  label: string;
  overridesBefore: ChapterGroupingOverrides;
  /** Compact serializable sessionEdits snapshot before the action */
  sessionEditsBefore?: Record<string, unknown>;
  selectionBefore?: {
    selectedSeriesId?: string | null;
    selectedMergeSeriesIds?: string[];
  };
  /** Optional metadata for post-merge feedback & unmerge lookup */
  affectedMemberIds?: string[];
  mergedCount?: number;
  targetTitle?: string;
}

export interface ClassificationRule {
  id: string;
  scope: 'global' | 'artist';
  artistKey?: string;
  matchField: 'title' | 'source' | 'scanlator';
  operator: 'contains' | 'regex' | 'equals';
  pattern: string;
  actions: {
    language?: string;
    scanlator?: string;
    chapterType?: ChapterTypeKind;
  };
  enabled: boolean;
  createdAt: string;
}

export interface ArtistQueueItem {
  artistName: string;
  scope: ArtistSearchScope;
  status: 'queued' | 'active' | 'completed';
  stats?: {
    total: number;
    done: number;
    excluded: number;
    flagged: number;
    chaptersReady: number;
  };
  completedAt?: string;
}

export interface ArtistQueueState {
  items: ArtistQueueItem[];
  activeArtistName?: string;
  lastSeriesKey?: string;
  lastFilter?: string;
  updatedAt: string;
}

export interface ArtistProgressRecord {
  query: string;
  scope: ArtistSearchScope;
  total: number;
  done: number;
  excluded: number;
  flagged: number;
  updatedAt: string;
}

export interface CurationBackupSummary {
  filename: string;
  createdAt: string;
  sizeBytes: number;
}

export interface ChapterGroupingOverrides {
  forcedMerges: string[][];
  forcedSplits: string[];
  discardedEntryIds?: string[];
  seriesCustomizations?: Record<string, SeriesCustomizationOverride>;
  borderlineDecisions?: Record<string, BorderlineLinkDecision>;
}

export interface ArtistSeriesGroup {
  id: string;
  baseTitle: string;
  nativeBaseTitle?: string;
  titleTranslated?: boolean;
  coverUrl: string | null;
  releaseDate: string | null;
  latestReleaseDate: string | null;
  sources: CatalogSourceName[];
  languages: string[];
  creators: {
    circle?: string;
    artists: string[];
  };
  category?: string;
  totalPages?: number;
  mergedTags: string[];
  mergedNamespacedTags: NamespacedTags;
  chapters: ResolvedChapterItem[];
  bundles?: SeriesBundleItem[];
  placeholders?: SeriesPlaceholderChapter[];
  conflicts?: FieldConflict[];
  primaryChapterId: string;
  isMultiChapter: boolean;
  isManualGroup: boolean;
}

export interface ArtistCatalogTimings {
  sourcers: Partial<Record<CatalogSourceName, number>>;
  aliasBridgeMs: number;
  dlsiteRecoveryMs: number;
  compileMs: number;
  translateMs: number;
  totalMs: number;
  cacheHit: boolean;
  staleSnapshotServed?: boolean;
  aliasBridgeHit?: boolean;
}

export interface CatalogTranslationPatch {
  entryId: string;
  displayTitle: string;
  nativeTitle: string;
  seriesId?: string;
}

export type ArtistCatalogStreamEvent =
  | {
      type: 'snapshot';
      catalog: ArtistCatalogResponse;
      stale: boolean;
      elapsedMs: number;
    }
  | {
      type: 'listings';
      source: CatalogSourceName;
      items: ArtistCatalogListing[];
      sourcerSummary: ArtistSourcerSummary;
      durationMs: number;
      elapsedMs: number;
    }
  | {
      type: 'compiled';
      catalog: ArtistCatalogResponse;
      elapsedMs: number;
    }
  | {
      type: 'translations';
      patches: CatalogTranslationPatch[];
      elapsedMs: number;
    }
  | {
      type: 'done';
      timings: ArtistCatalogTimings;
      durationMs: number;
    }
  | {
      type: 'error';
      message: string;
    };

export interface ArtistCatalogResponse {
  query: string;
  scope: ArtistSearchScope;
  detectedAliases: string[];
  entries: ArtistCatalogEntry[];
  seriesGroups: ArtistSeriesGroup[];
  borderlineLinks?: BorderlineLinkCandidate[];
  totalEntries: number;
  totalSeriesGroups: number;
  sourcers: ArtistSourcerSummary[];
  hasMore: boolean;
  nextCursors: {
    dlsitePage?: number;
    ehNext?: string;
    muPage?: number;
    nhPage?: number;
    mdOffset?: number;
  };
  durationMs: number;
  timings?: ArtistCatalogTimings;
}
