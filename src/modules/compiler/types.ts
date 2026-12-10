import type {
  ArtistCatalogListing,
  BorderlineLinkCandidate,
  BundleKind,
  CatalogSourceName,
  ChapterGroupingOverrides,
  FieldConflict,
  NamespacedTags,
  SourcerResult,
} from '../../core/types.ts';

export type SpanKind =
  | 'single'
  | 'range'
  | 'compilation'
  | 'prologue'
  | 'epilogue'
  | 'extra'
  | 'omake'
  | 'unknown';

export interface ChapterSpan {
  kind: SpanKind;
  baseTitle: string;
  normalizedBaseKey: string;
  start?: number;
  end?: number;
  ongoing: boolean;
  bundleKind?: BundleKind;
  ch00Eligible: boolean;
  confidence: number;
  hasExplicitMarker: boolean;
  rawToken?: string;
  label: string;
  sortOrder: number;
}

export interface FieldValue<T> {
  value: T;
  source?: string;
  confidence?: number;
}

export interface Edition {
  editionKey: string;
  source: CatalogSourceName;
  sourceId: string;
  title: string;
  titleNative?: string;
  titleEnglish?: string;
  url: string;
  coverUrl?: string;
  releaseDate?: string;
  language: string;
  languageCode: string;
  category?: string;
  pageCount?: number;
  authors: string[];
  circle?: string;
  creatorsNormalized: string[];
  parodies: string[];
  parodiesNormalized: string[];
  tags: string[];
  namespacedTags?: NamespacedTags;
  seriesId?: string;
  seriesName?: string;
  parentGid?: string;
  firstGid?: string;
  currentGid?: string;
  expunged: boolean;
  uploader?: string;
  embeddedDlsiteIds: string[];
  identifiers: ArtistCatalogListing['identifiers'];
  nativeTitleKeys: string[];
  englishTitleKeys: string[];
  allTitleKeys: string[];
  /** Weak corroborating kana->romaji keys (never decisive on their own). */
  kanaRomajiKeys: string[];
  baseTitleKeys: string[];
  span: ChapterSpan;
  rawListing?: ArtistCatalogListing;
  rawSourcerResult?: SourcerResult;
}

export interface Work {
  id: string;
  editions: Edition[];
  span: ChapterSpan;
  primaryEdition: Edition;
  languages: string[];
  sources: CatalogSourceName[];
  displayTitle: string;
  nativeTitle?: string;
  englishTitle?: string;
  coverUrl: string | null;
  releaseDate: string | null;
  pageCount?: number;
  creators: {
    circle?: string;
    artists: string[];
  };
  category?: string;
  identifiers: ArtistCatalogListing['identifiers'];
  tags: string[];
  namespacedTags: NamespacedTags;
  conflicts: FieldConflict[];
}

export interface Bundle {
  id: string;
  editions: Edition[];
  primaryEdition: Edition;
  bundleKind: BundleKind;
  ch00Eligible: boolean;
  selectedForCh00: boolean;
  selectedCh00Languages: string[];
  languages: string[];
  sources: CatalogSourceName[];
  span: ChapterSpan;
  coveredChapterNumbers: number[];
  displayTitle: string;
  nativeTitle?: string;
  englishTitle?: string;
  coverUrl: string | null;
  releaseDate: string | null;
  pageCount?: number;
  label: string;
  spanSummary: string;
  work: Work;
}

export interface PlaceholderChapter {
  chapterNumber: number;
  chapterLabel: string;
  coveredByBundleIds: string[];
}

export interface Series {
  id: string;
  baseTitle: string;
  nativeBaseTitle?: string;
  seriesId?: string;
  works: Work[];
  bundles: Bundle[];
  placeholders: PlaceholderChapter[];
  primaryWorkId: string;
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
  conflicts: FieldConflict[];
  isMultiChapter: boolean;
  isManualGroup: boolean;
}

export interface LinkEvidenceResult {
  linked: boolean;
  cannotLink: boolean;
  score: number;
  reasons: string[];
  cannotLinkReason?: string;
}

export interface CompileCatalogOptions {
  queryCreator?: string;
  overrides?: ChapterGroupingOverrides;
}

export interface CompiledCatalog {
  editionsInputCount: number;
  editionsAfterVersionFilter: number;
  supersededDroppedCount: number;
  works: Work[];
  bundles: Bundle[];
  series: Series[];
  borderlineLinks: BorderlineLinkCandidate[];
}
