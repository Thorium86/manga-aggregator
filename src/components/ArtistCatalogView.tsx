import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  DownloadCloud,
  ExternalLink,
  FolderDown,
  GitFork,
  GitMerge,
  HardDrive,
  History,
  ImageOff,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Play,
  Redo2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Split,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistCatalogStreamEvent,
  ArtistQueueItem,
  ArtistSearchScope,
  ArtistSeriesGroup,
  ArtistSourcerSummary,
  CanonicalMetadata,
  CatalogSourceName,
  CatalogTranslationPatch,
  ChapterGroupingOverrides,
} from '../core/types';
import {
  buildSeriesCanonicalMetadata,
  groupEntriesIntoSeries,
  parseChapterDescriptor,
} from '../modules/aggregators/ChapterResolver';
import { compileCatalog } from '../modules/compiler/compileCatalog';
import { adaptCompiledCatalog } from '../modules/compiler/adapter';
import { buildMangaDotDraftFromMetadata } from '../modules/publishers/MangaDotTagMapper';
import {
  isSafeHttpUrl,
  type AcquisitionSegmentDraft,
  type ArtistHistoryEntry,
  type CatalogBatchItemState,
  type CatalogBatchState,
  type CatalogUploadRecord,
  type LocalDownloadJobState,
  type LocalDownloadWorkInput,
  type LocalStorageStatusResponse,
  type PipelineChapterDraft,
  type PipelineJobState,
  type ResolveResponse,
  type SelectiveResolveResponse,
} from '../types/api';
import { inferScanlator } from '../modules/parsers/ScanlatorInferrer';
import {
  auditCatalogEntryMissingInfo,
  auditSeriesMissingInfo,
  auditWorkbenchMissingInfo,
  MISSING_INFO_KIND_LABELS,
  type MissingInfoKind,
  type MissingInfoReport,
} from '../modules/pipeline/MissingInfoAuditor';
import {
  createDefaultSelectiveSourceConfig,
  mergeDiscoveredChapters,
  mergeDraftWithRegenerated,
  type SelectiveSourceConfig,
} from '../modules/pipeline/SelectiveRegenerator';
import {
  buildLoadAllTargetsForCatalog,
  createInitialLoadAllState,
  DEFAULT_LOAD_ALL_CONCURRENCY,
  MAX_LOAD_ALL_EXTRA_PAGES,
  mergeHydratedChaptersIntoBase,
  runCatalogLoadAllQueue,
  TieredHydrationScheduler,
  type CatalogLoadAllState,
  type CatalogLoadAllTarget,
} from '../modules/pipeline/CatalogLoadAll';
import { CatalogBatchUploadPanel } from './CatalogBatchUploadPanel';
import { CatalogSeriesCard } from './CatalogSeriesCard';
import { CatalogVirtualizedGrid } from './CatalogVirtualizedGrid';
import { CatalogLoadAllBar } from './CatalogLoadAllBar';
import { CatalogLocalDownloadBar } from './CatalogLocalDownloadBar';
import {
  MangaDotUploadWorkbench,
  type WorkbenchEditSnapshot,
} from './MangaDotUploadWorkbench';
import { MetadataSourcesPanel } from './MetadataSourcesPanel';
import { SeriesBundleStrip } from './SeriesBundleStrip';
import {
  CompilationSplitModal,
  type CompilationSplitTarget,
  type SplitDedupChoiceMap,
} from './CompilationSplitModal';
import { SeriesMergeWindowModal } from './SeriesMergeWindowModal';
import { BorderlineLinksReviewPanel } from './BorderlineLinksReviewPanel';
import { CurationHistoryPanel } from './CurationHistoryPanel';
import { SeriesUnmergeDialog } from './SeriesUnmergeDialog';
import { SeriesPreflightPanel } from './SeriesPreflightPanel';
import {
  PublishGateConfirmModal,
  type PublishGateUnverifiedItem,
} from './PublishGateConfirmModal';
import { FindRelatedSeriesPanel } from './FindRelatedSeriesPanel';
import { ChapterTableAndLanesPanel } from './ChapterTableAndLanesPanel';
import {
  ArtistQueueSidebar,
  type ActiveArtistCompletionStats,
} from './ArtistQueueSidebar';
import {
  applyBorderlineLinkDecision,
  applyMergeWindowPlan,
  buildInitialMergeLanes,
  buildMemberSetKey,
  moveChapterBetweenLanes,
  restoreDiscardedEntries,
  type MergeSeriesLane,
} from '../modules/pipeline/SeriesMergePlanner';
import {
  applyUniversalChapterSplit,
  migrateSplitsAcrossMerge,
  type SeriesSplitSourceSnapshot,
} from '../modules/pipeline/ChapterSplitManager';
import {
  applyClassificationRulesToChapters,
  computeSeriesVerificationFingerprint,
  computeUnmergeAction,
  detectProbableCompleteEditions,
  evaluateSeriesPreflight,
  findSeriesWithSameBaseTitle,
  findSimilarSeries,
  resolveSeriesStatusRecord,
  type ProbableCompleteEditionInfo,
  type ResolvedSeriesStatus,
  type SeriesPreflightReport,
  type UnmergeMode,
} from '../modules/pipeline/CurationWorkflowEngine';
import type {
  ArtistProgressRecord,
  ArtistQueueState,
  BorderlineLinkCandidate,
  BorderlineLinkDecision,
  ClassificationRule,
  CurationBackupSummary,
  CurationHistoryEntry,
  SeriesBundleItem,
  SeriesCurationState,
  SeriesStatusRecord,
  SplitProposalItem,
} from '../types/api';
import {
  SelectiveSourceRegenPanel,
  type SelectiveRegenResultPayload,
} from './SelectiveSourceRegenPanel';
import {
  inferLanguageCodeFromTitle,
  LANGUAGE_OPTIONS,
  LANGUAGE_SORT_RANK,
  normalizeLanguageCode,
} from '../modules/normalizers/LanguageCatalog';

const ARTIST_HISTORY_KEY = 'manga-metadata-hub:artist-history:v1';
const CATALOG_UPLOADS_KEY = 'manga-metadata-hub:catalog-uploads:v1';
const CATALOG_EXCLUDED_KEY = 'manga-metadata-hub:catalog-excluded:v1';
const CATALOG_AUTOLOAD_KEY = 'manga-metadata-hub:catalog-autoload:v1';
const CATALOG_STORE_LOCALLY_KEY = 'manga-metadata-hub:store-chapters-locally:v1';

const ARTIST_PRESETS: Array<{ label: string; query: string; scope: ArtistSearchScope }> = [
  { label: 'Minamoto', query: 'Minamoto', scope: 'artist' },
  { label: 'みな本', query: 'みな本', scope: 'artist' },
  { label: 'Hatake no Oniku', query: 'Hatake no Oniku', scope: 'circle' },
];

type ViewMode = 'grouped' | 'flat';
type DisplayLayout = 'grid' | 'list';
type UploadStatusFilter =
  | 'all'
  | 'ready'
  | 'needs-source'
  | 'on-mangadot'
  | 'uploaded'
  | 'excluded';
type LanguageFilter = 'all' | string;
type SortMode = 'ready' | 'missing' | 'chapters' | 'newest' | 'oldest' | 'title';

const MISSING_KIND_ORDER: MissingInfoKind[] = [
  'scanlator',
  'description',
  'source',
  'cover',
  'creators',
  'tags',
  'title',
];

const SOURCE_ORDER: CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

function formatSourceName(source: CatalogSourceName): string {
  switch (source) {
    case 'dlsite':
      return 'DLsite';
    case 'e-hentai':
      return 'E-Hentai';
    case 'mangaupdates':
      return 'MangaUpdates';
    case 'nhentai':
      return 'nhentai';
    case 'mangadex':
      return 'MangaDex';
  }
}

function formatPrimaryIdentifier(ids: ArtistCatalogEntry['identifiers']): string | null {
  if (ids.dlsiteId) return ids.dlsiteId;
  if (ids.nhentaiId) return `NH#${ids.nhentaiId}`;
  if (ids.ehGalleryId) return `EH#${ids.ehGalleryId}`;
  if (ids.mangaUpdatesId) return `MU#${ids.mangaUpdatesId}`;
  if (ids.mangaDexId) return `MD:${ids.mangaDexId.slice(0, 8)}`;
  return null;
}

function normalizeTitleRecordKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeArtistCurationKey(
  name: string,
  targetScope: ArtistSearchScope = 'artist'
): string {
  const clean = (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return 'global';
  return `${targetScope}:${clean}`;
}

interface RedoHistoryEntry {
  label: string;
  overridesAfter: ChapterGroupingOverrides;
  sessionEditsAfter?: Record<string, WorkbenchEditSnapshot>;
  selectionAfter?: {
    selectedSeriesId?: string | null;
    selectedMergeSeriesIds?: string[];
  };
}

const EMPTY_ARTIST_QUEUE: ArtistQueueState = { items: [], updatedAt: '' };

function getEntryExcludeKey(entry: ArtistCatalogEntry): string {
  if (entry.identifiers.dlsiteId) return `dl:${entry.identifiers.dlsiteId.toUpperCase()}`;
  if (entry.identifiers.nhentaiId) return `nh:${entry.identifiers.nhentaiId}`;
  if (entry.identifiers.ehGalleryId) return `eh:${entry.identifiers.ehGalleryId}`;
  if (entry.identifiers.mangaUpdatesId) return `mu:${entry.identifiers.mangaUpdatesId}`;
  if (entry.identifiers.mangaDexId) return `md:${entry.identifiers.mangaDexId}`;
  const titleKey = normalizeTitleRecordKey(entry.displayTitle || entry.nativeTitle || '');
  return titleKey ? `title:${titleKey}` : `id:${entry.id}`;
}

function normalizeLangCode(raw?: string): string {
  return normalizeLanguageCode(raw, 'en');
}

interface ResolvedUploadBadge {
  state: 'uploaded' | 'existing' | 'new' | 'unchecked';
  mangaId?: string | number;
  mangaUrl?: string;
  mangaTitle?: string;
}

function resolveUploadBadge(record: CatalogUploadRecord | undefined): ResolvedUploadBadge {
  if (!record) return { state: 'unchecked' };
  if (record.uploadedMangaId !== undefined && record.uploadedMangaId !== null) {
    return {
      state: 'uploaded',
      mangaId: record.uploadedMangaId,
      mangaUrl: record.uploadedMangaUrl || record.mangaDotMatch?.url,
      mangaTitle: record.mangaDotMatch?.title,
    };
  }
  if (record.mangaDotMatch?.id !== undefined && record.mangaDotMatch?.id !== null) {
    return {
      state: 'existing',
      mangaId: record.mangaDotMatch.id,
      mangaUrl: record.mangaDotMatch.url,
      mangaTitle: record.mangaDotMatch.title,
    };
  }
  if (record.presenceChecked) {
    return { state: 'new' };
  }
  return { state: 'unchecked' };
}

function inferChapterScanlatorForEntry(
  entry: ArtistCatalogEntry,
  selectedEditionTitle?: string,
  language?: string
) {
  const primaryTitle =
    selectedEditionTitle?.trim() ||
    entry.englishTitle?.trim() ||
    entry.displayTitle?.trim() ||
    entry.editions.find((ed) => ed.title?.trim())?.title?.trim() ||
    '';
  const secondaryTitle =
    entry.nativeTitle?.trim() && entry.nativeTitle.trim() !== primaryTitle
      ? entry.nativeTitle.trim()
      : entry.editions.find((ed) => ed.title?.trim() && ed.title.trim() !== primaryTitle)?.title;

  return inferScanlator({
    rawTitle: primaryTitle,
    altTitle: secondaryTitle,
    knownTags: entry.previewTags,
    artists: entry.creators.artists,
    circles: entry.creators.circle ? [entry.creators.circle] : [],
    language: language || entry.languages[0],
  });
}

function inferLangFromEditionTitle(title?: string): string | undefined {
  return inferLanguageCodeFromTitle(title);
}

function extractLanguageSegmentsForEntry(entry: ArtistCatalogEntry): AcquisitionSegmentDraft[] {
  const acquirable = entry.editions.filter(
    (ed) =>
      (ed.source === 'nhentai' || ed.source === 'e-hentai') &&
      Boolean(ed.url && isSafeHttpUrl(ed.url))
  );
  if (acquirable.length === 0) return [];

  const prepared = acquirable.map((ed) => {
    const lang = normalizeLangCode(
      inferLangFromEditionTitle(ed.title) || ed.language || entry.languages[0]
    );
    const inferred = inferChapterScanlatorForEntry(entry, ed.title, ed.language || lang);
    const normalizedScan = (inferred.inferredName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    let score = 0;
    if (lang === 'en') score += 40;
    else if (lang === 'ja') score += 25;
    else if (lang === 'zh' || lang === 'zh-hk') score += 15;
    if (ed.source === 'nhentai') score += 8;
    if (inferred.inferredName) score += 6;
    if (ed.pageCount && ed.pageCount > 0) score += 2;
    if (ed.coverUrl) score += 1;
    return { ed, lang, inferred, normalizedScan, score };
  });

  // Group acquirable editions by (language, scanlator) so multiple scanlators for the same chapter + language are NEVER lost
  const slotMap = new Map<string, (typeof prepared)[number]>();
  for (const item of prepared) {
    const baseKey = `${item.lang}`;
    let slotKey: string;
    if (item.normalizedScan) {
      slotKey = `${baseKey}::scan::${item.normalizedScan}`;
    } else {
      // Uncredited editions: collapse only cross-host mirrors with matching page count (or both unknown),
      // while keeping distinct galleries from the same host (different scanlators without bracket tags)
      const mirrorKey = Array.from(slotMap.entries()).find(([k, ex]) => {
        if (!k.startsWith(`${baseKey}::uncredited::`)) return false;
        if (ex.ed.source === item.ed.source) return false;
        if (ex.ed.pageCount && item.ed.pageCount && ex.ed.pageCount !== item.ed.pageCount) {
          return false;
        }
        return true;
      })?.[0];
      slotKey =
        mirrorKey ||
        `${baseKey}::uncredited::${item.ed.source}:${item.ed.sourceId.toLowerCase()}`;
    }

    const existing = slotMap.get(slotKey);
    if (!existing || item.score > existing.score) {
      slotMap.set(slotKey, item);
    }
  }

  const ordered = Array.from(slotMap.values()).sort((a, b) => {
    const langDiff = (LANGUAGE_SORT_RANK[a.lang] ?? 99) - (LANGUAGE_SORT_RANK[b.lang] ?? 99);
    if (langDiff !== 0) return langDiff;
    return b.score - a.score;
  });

  return ordered.map(({ ed, lang, inferred }) => ({
    id: `seg-${entry.id}-${ed.source}-${ed.sourceId}`,
    sourceType: ed.source === 'nhentai' ? 'nhentai' : 'e-hentai',
    sourceId: ed.sourceId,
    sourceUrl: ed.url,
    title: ed.title || entry.displayTitle,
    rawTitle: ed.title,
    coverUrl: ed.coverUrl || entry.coverUrl || undefined,
    pageCount: ed.pageCount,
    language: lang,
    inferredScanlator: inferred.inferredName,
    scanlatorSource: inferred.source,
    scanlatorCandidates: inferred.candidates,
    probeStatus: 'ready',
  }));
}

function pickBestAcquirableSegment(entry: ArtistCatalogEntry): AcquisitionSegmentDraft | null {
  return extractLanguageSegmentsForEntry(entry)[0] ?? null;
}

function buildInitialChaptersForEntry(entry: ArtistCatalogEntry): PipelineChapterDraft[] {
  const desc = parseChapterDescriptor(entry.displayTitle);
  const isCompilation = desc.chapterKind === 'compilation';
  const chapterNumber = isCompilation
    ? '00'
    : desc.chapterNumberText || (desc.chapterNumber !== undefined ? String(desc.chapterNumber) : '1');
  const chapterTitle = isCompilation ? 'COMPLETE EDITION' : entry.displayTitle;

  const languageSegments = extractLanguageSegmentsForEntry(entry);
  if (languageSegments.length > 0) {
    return languageSegments.map((segment, idx) => {
      const lang = segment.language || normalizeLangCode(entry.languages[0]);
      return {
        id:
          languageSegments.length === 1
            ? `ch-${entry.id}`
            : `ch-${entry.id}-${lang}-${idx + 1}`,
        chapterNumber,
        volume: '',
        title: chapterTitle,
        language: lang,
        scanlationGroup: segment.inferredScanlator || '',
        scanlatorSource: segment.inferredScanlator ? segment.scanlatorSource : undefined,
        scanlatorCandidates: segment.scanlatorCandidates ?? [],
        segments: [segment],
      };
    });
  }

  const fallbackLang = normalizeLangCode(entry.languages[0]);
  const inferred = inferChapterScanlatorForEntry(entry, undefined, fallbackLang);
  return [
    {
      id: `ch-${entry.id}`,
      chapterNumber,
      volume: '',
      title: chapterTitle,
      language: fallbackLang,
      scanlationGroup: inferred.inferredName || '',
      scanlatorSource: inferred.inferredName ? inferred.source : undefined,
      scanlatorCandidates: inferred.candidates,
      segments: [],
    },
  ];
}

function buildInitialChaptersForSeries(series: ArtistSeriesGroup): PipelineChapterDraft[] {
  interface CandidateRow {
    row: PipelineChapterDraft;
    sortOrder: number;
    langRank: number;
  }

  const candidateRows: CandidateRow[] = [];

  series.chapters.forEach((chapter, idx) => {
    const isCompilation =
      chapter.chapterKind === 'compilation' ||
      chapter.chapterNumber === 0 ||
      chapter.chapterNumberText === '00';

    const num = isCompilation
      ? '00'
      : chapter.chapterNumberText ||
        (chapter.chapterNumber !== undefined && chapter.chapterNumber !== null
          ? String(chapter.chapterNumber)
          : String(idx + 1));

    const title = isCompilation
      ? 'COMPLETE EDITION'
      : chapter.chapterTitle || chapter.chapterLabel || chapter.entry.displayTitle;

    const languageSegments = extractLanguageSegmentsForEntry(chapter.entry);
    if (languageSegments.length > 0) {
      languageSegments.forEach((segment, segIdx) => {
        const lang = segment.language || normalizeLangCode(chapter.entry.languages[0]);
        candidateRows.push({
          sortOrder: isCompilation ? -1 : chapter.sortOrder,
          langRank: LANGUAGE_SORT_RANK[lang] ?? 99,
          row: {
            id:
              languageSegments.length === 1
                ? `ch-${chapter.entryId}`
                : `ch-${chapter.entryId}-${lang}-${segIdx + 1}`,
            chapterNumber: num,
            volume: '',
            title,
            language: lang,
            scanlationGroup: segment.inferredScanlator || '',
            scanlatorSource: segment.inferredScanlator ? segment.scanlatorSource : undefined,
            scanlatorCandidates: segment.scanlatorCandidates ?? [],
            segments: [segment],
          },
        });
      });
    } else {
      const lang = normalizeLangCode(chapter.entry.languages[0]);
      const inferred = inferChapterScanlatorForEntry(chapter.entry, undefined, lang);
      candidateRows.push({
        sortOrder: isCompilation ? -1 : chapter.sortOrder,
        langRank: LANGUAGE_SORT_RANK[lang] ?? 99,
        row: {
          id: `ch-${chapter.entryId}`,
          chapterNumber: num,
          volume: '',
          title,
          language: lang,
          scanlationGroup: inferred.inferredName || '',
          scanlatorSource: inferred.inferredName ? inferred.source : undefined,
          scanlatorCandidates: inferred.candidates,
          segments: [],
        },
      });
    }
  });

  // Sort by chapter order (00 compilation first, then 1, 2, 3...) and by language rank (EN -> JA -> ZH -> others), sourced rows before unsourced
  candidateRows.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (a.langRank !== b.langRank) return a.langRank - b.langRank;
    return b.row.segments.length - a.row.segments.length;
  });

  // Deduplicate rows that share the exact same segment OR same (chapterNumber, language, scanlator)
  // Distinct scanlation groups for the same chapter + language are ALWAYS preserved!
  const hasSourcedForNumLang = new Set<string>();
  for (const c of candidateRows) {
    if (c.row.segments.length > 0) {
      hasSourcedForNumLang.add(`${c.row.chapterNumber}:${c.row.language}`);
    }
  }

  const seenSegmentKeys = new Set<string>();
  const seenNumLangScanSlot = new Set<string>();
  const seenUncreditedHostSlot = new Map<string, { sourceType: string; pageCount?: number }[]>();
  const deduplicated: PipelineChapterDraft[] = [];

  for (const c of candidateRows) {
    const numLangKey = `${c.row.chapterNumber}:${c.row.language}`;
    const normScan = c.row.scanlationGroup.trim().toLowerCase().replace(/\s+/g, ' ');
    const seg = c.row.segments[0];
    if (seg) {
      const segKey = `${seg.sourceType}:${seg.sourceId.toLowerCase()}`;
      if (seenSegmentKeys.has(segKey)) continue;

      if (normScan) {
        const slotKey = `${numLangKey}:scan:${normScan}`;
        if (seenNumLangScanSlot.has(slotKey)) continue;
        seenNumLangScanSlot.add(slotKey);
      } else {
        // For uncredited sourced chapters, only treat as duplicate if it's a cross-host mirror with matching page count
        const prevList = seenUncreditedHostSlot.get(numLangKey) ?? [];
        const isCrossHostMirror = prevList.some(
          (ex) =>
            ex.sourceType !== seg.sourceType &&
            (!ex.pageCount || !seg.pageCount || ex.pageCount === seg.pageCount)
        );
        if (isCrossHostMirror) continue;
        prevList.push({ sourceType: seg.sourceType, pageCount: seg.pageCount });
        seenUncreditedHostSlot.set(numLangKey, prevList);
      }

      seenSegmentKeys.add(segKey);
      deduplicated.push(c.row);
    } else {
      // Omit unsourced placeholder if a sourced row already exists for this exact (chapterNumber, language)
      if (hasSourcedForNumLang.has(numLangKey)) continue;
      const unsourcedKey = `${numLangKey}:unsourced:${normScan}`;
      if (seenNumLangScanSlot.has(unsourcedKey)) continue;
      seenNumLangScanSlot.add(unsourcedKey);
      deduplicated.push(c.row);
    }
  }

  return deduplicated;
}

interface AcquisitionCoverage {
  total: number;
  sourced: number;
  missing: number;
  ready: boolean;
}

function getSeriesCoverage(series: ArtistSeriesGroup): AcquisitionCoverage {
  const rows = buildInitialChaptersForSeries(series);
  const total = rows.length;
  const sourced = rows.filter((ch) => ch.segments.length > 0).length;
  return {
    total,
    sourced,
    missing: Math.max(0, total - sourced),
    ready: total > 0 && sourced === total,
  };
}

function getEntryCoverage(entry: ArtistCatalogEntry): AcquisitionCoverage {
  const rows = buildInitialChaptersForEntry(entry);
  const total = rows.length;
  const sourced = rows.filter((ch) => ch.segments.length > 0).length;
  return {
    total,
    sourced,
    missing: Math.max(0, total - sourced),
    ready: total > 0 && sourced === total,
  };
}

function getCoverageFromChapters(chapters: PipelineChapterDraft[]): AcquisitionCoverage {
  const total = chapters.length;
  const sourced = chapters.filter((ch) => ch.segments.length > 0).length;
  return {
    total,
    sourced,
    missing: Math.max(0, total - sourced),
    ready: total > 0 && sourced === total,
  };
}

function getCoverageFromSnapshot(snap: WorkbenchEditSnapshot): AcquisitionCoverage {
  return getCoverageFromChapters(snap.chapters);
}

function loadAutoLoadPreference(): boolean {
  try {
    const raw = localStorage.getItem(CATALOG_AUTOLOAD_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

function getSeriesEditKey(seriesId: string): string {
  return `series:${seriesId}`;
}

function getEntryEditKey(entryId: string): string {
  return `entry:${entryId}`;
}

const EMPTY_OVERRIDES: ChapterGroupingOverrides = {
  forcedMerges: [],
  forcedSplits: [],
};

export interface ArtistSearchRequest {
  query: string;
  scope: ArtistSearchScope;
  nonce: number;
}

interface ArtistCatalogViewProps {
  externalRequest: ArtistSearchRequest | null;
  uploadToken?: string;
  onUploadTokenChange?: (token: string) => void;
}

function loadArtistHistory(): ArtistHistoryEntry[] {
  try {
    const raw = localStorage.getItem(ARTIST_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
  } catch {
    return [];
  }
}

function loadUploadRecords(): Record<string, CatalogUploadRecord> {
  try {
    const raw = localStorage.getItem(CATALOG_UPLOADS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, CatalogUploadRecord>)
      : {};
  } catch {
    return {};
  }
}

function loadExcludedUploads(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(CATALOG_EXCLUDED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function mergePaginatedEntries(
  existing: ArtistCatalogEntry[],
  incoming: ArtistCatalogEntry[]
): ArtistCatalogEntry[] {
  const byId = new Map<string, ArtistCatalogEntry>();
  const byCoreKey = new Map<string, ArtistCatalogEntry>();
  const ordered: ArtistCatalogEntry[] = [];

  for (const entry of existing) {
    byId.set(entry.id, entry);
    if (entry.coreTitleKey) byCoreKey.set(entry.coreTitleKey, entry);
    ordered.push(entry);
  }

  for (const next of incoming) {
    const existingMatch =
      byId.get(next.id) || (next.coreTitleKey ? byCoreKey.get(next.coreTitleKey) : undefined);

    if (!existingMatch) {
      byId.set(next.id, next);
      if (next.coreTitleKey) byCoreKey.set(next.coreTitleKey, next);
      ordered.push(next);
      continue;
    }

    const mergedEditions = [...existingMatch.editions];
    for (const ed of next.editions) {
      if (!mergedEditions.some((e) => e.source === ed.source && e.sourceId === ed.sourceId)) {
        mergedEditions.push(ed);
      }
    }

    const mergedSources = Array.from(
      new Set<CatalogSourceName>([...existingMatch.sources, ...next.sources])
    ).sort((a, b) => SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b));

    const mergedLanguages = Array.from(
      new Set([...existingMatch.languages, ...next.languages])
    );

    const mergedTags = Array.from(
      new Set([...existingMatch.previewTags, ...next.previewTags])
    );

    const existingIsCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(
      existingMatch.displayTitle
    );
    const nextIsCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(next.displayTitle);
    const preferNextTitle = existingIsCjk && !nextIsCjk;

    const updated: ArtistCatalogEntry = {
      ...existingMatch,
      displayTitle: preferNextTitle ? next.displayTitle : existingMatch.displayTitle,
      nativeTitle:
        existingMatch.nativeTitle ||
        next.nativeTitle ||
        (preferNextTitle ? existingMatch.displayTitle : undefined),
      englishTitle: preferNextTitle
        ? next.englishTitle || next.displayTitle
        : existingMatch.englishTitle || next.englishTitle,
      titleTranslated: preferNextTitle ? next.titleTranslated : existingMatch.titleTranslated,
      coverUrl: existingMatch.coverUrl || next.coverUrl,
      releaseDate: existingMatch.releaseDate || next.releaseDate,
      sources: mergedSources,
      languages: mergedLanguages,
      identifiers: {
        ...next.identifiers,
        ...existingMatch.identifiers,
      },
      previewTags: mergedTags,
      editions: mergedEditions,
    };

    const idx = ordered.findIndex((item) => item.id === existingMatch.id);
    if (idx !== -1) {
      ordered[idx] = updated;
    }
    byId.set(updated.id, updated);
    if (updated.coreTitleKey) byCoreKey.set(updated.coreTitleKey, updated);
  }

  return ordered;
}

function buildFallbackMetadata(entry: ArtistCatalogEntry): CanonicalMetadata {
  return {
    identifiers: {
      ...(entry.identifiers.dlsiteId ? { dlsiteId: entry.identifiers.dlsiteId } : {}),
      ...(entry.identifiers.ehGalleryId ? { ehGalleryId: entry.identifiers.ehGalleryId } : {}),
      ...(entry.identifiers.ehGalleryToken
        ? { ehGalleryToken: entry.identifiers.ehGalleryToken }
        : {}),
      ...(entry.identifiers.mangaUpdatesId
        ? { mangaUpdatesId: entry.identifiers.mangaUpdatesId }
        : {}),
      ...(entry.identifiers.nhentaiId ? { nhentaiId: entry.identifiers.nhentaiId } : {}),
      ...(entry.identifiers.mangaDexId ? { mangaDexId: entry.identifiers.mangaDexId } : {}),
      ...(entry.identifiers.anilistId ? { anilistId: entry.identifiers.anilistId } : {}),
    },
    title: {
      display: entry.displayTitle,
      native: entry.nativeTitle || entry.displayTitle,
      english: entry.englishTitle,
      translatedFromNative: entry.titleTranslated,
    },
    creators: {
      circle: entry.creators.circle,
      artists: entry.creators.artists,
    },
    description: {
      native: '',
    },
    releaseDate: entry.releaseDate,
    ageRating: entry.category && /^non-h$/i.test(entry.category) ? 'All Ages' : 'R18',
    coverUrl: entry.coverUrl,
    taxonomies: {
      parodies: [],
      tags: entry.previewTags,
      namespacedTags: entry.previewNamespacedTags,
      nativeTags: [],
    },
    series: {
      chapters: [],
      relatedWorks: [],
    },
    sourceUrls: entry.editions.map((ed) => ({ source: ed.source, url: ed.url })),
    sourcerResponses: [],
    parseContext: {
      rawInput: entry.resolveInput,
      cleanTitle: entry.displayTitle,
      artist: entry.creators.artists[0],
      circle: entry.creators.circle,
      workCode: entry.identifiers.dlsiteId,
      ehGalleryId: entry.identifiers.ehGalleryId,
      ehGalleryToken: entry.identifiers.ehGalleryToken,
      mangaUpdatesId: entry.identifiers.mangaUpdatesId,
      nhentaiId: entry.identifiers.nhentaiId,
      mangaDexId: entry.identifiers.mangaDexId,
      flags: [],
    },
    status: 'matched',
    errors: [],
  };
}

function formatDateRange(start: string | null, end: string | null): string | null {
  if (!start && !end) return null;
  if (!start) return end;
  if (!end || start === end) return start;
  const startYear = start.slice(0, 4);
  const endYear = end.slice(0, 4);
  if (startYear === endYear) return start;
  return `${startYear}–${endYear}`;
}

export function ArtistCatalogView({
  externalRequest,
  uploadToken,
  onUploadTokenChange,
}: ArtistCatalogViewProps) {
  const [queryInput, setQueryInput] = useState('Minamoto');
  const [scope, setScope] = useState<ArtistSearchScope>('artist');
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<ArtistCatalogResponse | null>(null);
  const [artistHistory, setArtistHistory] = useState<ArtistHistoryEntry[]>(loadArtistHistory);

  // MangaDot upload records, upload exclusions & batch presence scanning
  const [uploadRecords, setUploadRecords] =
    useState<Record<string, CatalogUploadRecord>>(loadUploadRecords);
  const [excludedUploads, setExcludedUploads] =
    useState<Record<string, boolean>>(loadExcludedUploads);
  const [scanningPresence, setScanningPresence] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  // View mode, layout, filters, sort & manual grouping overrides
  const [viewMode, setViewMode] = useState<ViewMode>('grouped');
  const [displayLayout, setDisplayLayout] = useState<DisplayLayout>('grid');
  const [uploadFilter, setUploadFilter] = useState<UploadStatusFilter>('all');
  const [showMissingOnly, setShowMissingOnly] = useState(false);
  const [missingKindFilter, setMissingKindFilter] = useState<'all' | MissingInfoKind>('all');
  const [languageFilter, setLanguageFilter] = useState<LanguageFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('ready');
  const [filterText, setFilterText] = useState('');
  const [overrides, setOverrides] = useState<ChapterGroupingOverrides>(EMPTY_OVERRIDES);

  // Slide-over MangaDot upload drawer & selection state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'upload' | 'chapters' | 'sources'>('upload');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  const [showChapterSplitPanel, setShowChapterSplitPanel] = useState(false);
  const [mergeSelectMode, setMergeSelectMode] = useState(false);
  const [selectedMergeSeriesIds, setSelectedMergeSeriesIds] = useState<string[]>([]);
  const [mergeWindowOpen, setMergeWindowOpen] = useState(false);

  // Persistent curation workflow state: statuses, per-artist undo/redo history, rules, queue, backups
  const [curationStatusFilter, setCurationStatusFilter] = useState<
    'all' | SeriesCurationState | 'stale'
  >('all');
  const [seriesStatuses, setSeriesStatuses] = useState<Record<string, SeriesStatusRecord>>({});
  const [artistHistoryByKey, setArtistHistoryByKey] = useState<
    Record<string, CurationHistoryEntry[]>
  >({});
  const [redoStackByKey, setRedoStackByKey] = useState<Record<string, RedoHistoryEntry[]>>({});
  const [classificationRules, setClassificationRules] = useState<ClassificationRule[]>([]);
  const [artistQueue, setArtistQueue] = useState<ArtistQueueState>(EMPTY_ARTIST_QUEUE);
  const [artistProgressByKey, setArtistProgressByKey] = useState<
    Record<string, ArtistProgressRecord>
  >({});
  const [curationBackups, setCurationBackups] = useState<CurationBackupSummary[]>([]);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [unmergeTargetSeries, setUnmergeTargetSeries] = useState<ArtistSeriesGroup | null>(null);
  const [postMergeToast, setPostMergeToast] = useState<{
    label: string;
    historyEntryId: string;
  } | null>(null);
  const [publishGatePending, setPublishGatePending] = useState<{
    targetIds: string[];
    doneIds: string[];
    unverifiedItems: PublishGateUnverifiedItem[];
  } | null>(null);
  const [prefetchedArtistName, setPrefetchedArtistName] = useState<string | null>(null);
  const [prefetchingArtistName, setPrefetchingArtistName] = useState<string | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);

  // Marquee box-select for grouped grid
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);

  // Concurrent MangaDot batch upload state (default: 8 simultaneous works, 10 chapters/work)
  const [batchSelectMode, setBatchSelectMode] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [batchConcurrency, setBatchConcurrency] = useState<number>(8);
  const [chapterConcurrency, setChapterConcurrency] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('mmh_chapter_concurrency'));
      if (Number.isFinite(saved) && saved >= 1 && saved <= 20) return Math.floor(saved);
    } catch {
      // ignore
    }
    return 10;
  });
  const [batchHydrateMetadata, setBatchHydrateMetadata] = useState<boolean>(true);
  const [activeBatch, setActiveBatch] = useState<CatalogBatchState | null>(null);
  const [startingBatch, setStartingBatch] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Local chapter download & persistent disk storage for upload reuse
  const [storeLocallyForUpload, setStoreLocallyForUpload] = useState<boolean>(() => {
    try {
      return localStorage.getItem(CATALOG_STORE_LOCALLY_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [localStorageStatus, setLocalStorageStatus] = useState<LocalStorageStatusResponse | null>(
    null
  );
  const [activeLocalDownload, setActiveLocalDownload] = useState<LocalDownloadJobState | null>(
    null
  );
  const [startingLocalDownload, setStartingLocalDownload] = useState(false);
  const [localDownloadError, setLocalDownloadError] = useState<string | null>(null);

  const [resolvedCache, setResolvedCache] = useState<Record<string, ResolveResponse>>({});
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveErrors, setResolveErrors] = useState<Record<string, string>>({});
  const [failedCovers, setFailedCovers] = useState<Record<string, boolean>>({});

  // Pure in-memory session edits (preserved across entry/tab switches, cleared on page reload or new search)
  const [sessionEdits, setSessionEdits] = useState<Record<string, WorkbenchEditSnapshot>>({});
  const [editRevisions, setEditRevisions] = useState<Record<string, number>>({});
  const [sourceConfigs, setSourceConfigs] = useState<Record<string, SelectiveSourceConfig>>({});
  const [showRegenPanel, setShowRegenPanel] = useState(false);
  const [regenNoticeByKey, setRegenNoticeByKey] = useState<Record<string, string>>({});

  // Load All metadata + chapter material state (tiered viewport + background hydration)
  const [autoLoadOnSearch, setAutoLoadOnSearch] = useState<boolean>(loadAutoLoadPreference);
  const [loadAllState, setLoadAllState] = useState<CatalogLoadAllState>(createInitialLoadAllState);
  const [hydratedChaptersByKey, setHydratedChaptersByKey] = useState<
    Record<string, PipelineChapterDraft[]>
  >({});
  const loadAllAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const tieredSchedulerRef = useRef<TieredHydrationScheduler<SelectiveResolveResponse> | null>(
    null
  );
  const sessionEditsRef = useRef(sessionEdits);
  sessionEditsRef.current = sessionEdits;
  const hydratedChaptersRef = useRef(hydratedChaptersByKey);
  hydratedChaptersRef.current = hydratedChaptersByKey;
  const resolvedCacheRef = useRef(resolvedCache);
  resolvedCacheRef.current = resolvedCache;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;

  const deferredFilterText = useDeferredValue(filterText);

  const lastHandledNonce = useRef<number>(0);

  useEffect(() => {
    try {
      localStorage.setItem('mmh_chapter_concurrency', String(chapterConcurrency));
    } catch {
      // ignore
    }
  }, [chapterConcurrency]);

  // Pause low-priority background Tier 3 hydration while drawer is open so active work gets full bandwidth
  useEffect(() => {
    if (drawerOpen) {
      tieredSchedulerRef.current?.pauseBackground();
    } else {
      tieredSchedulerRef.current?.resumeBackground();
    }
  }, [drawerOpen]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      loadAllAbortRef.current?.abort();
      tieredSchedulerRef.current?.cancelAll();
    };
  }, []);

  const toggleAutoLoadOnSearch = () => {
    setAutoLoadOnSearch((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CATALOG_AUTOLOAD_KEY, String(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const toggleStoreLocallyForUpload = () => {
    setStoreLocallyForUpload((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CATALOG_STORE_LOCALLY_KEY, String(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const refreshLocalStorageStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/pipeline/local-storage/status');
      if (!res.ok) return;
      const data = (await res.json()) as LocalStorageStatusResponse;
      setLocalStorageStatus(data);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshLocalStorageStatus();
  }, [refreshLocalStorageStatus]);

  useEffect(() => {
    if (!activeLocalDownload || activeLocalDownload.status !== 'running') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/pipeline/local-download/${encodeURIComponent(activeLocalDownload.jobId)}`
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { ok?: boolean; job?: LocalDownloadJobState };
        if (data.job && !cancelled) {
          setActiveLocalDownload(data.job);
          if (data.job.status !== 'running') {
            void refreshLocalStorageStatus();
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeLocalDownload?.jobId, activeLocalDownload?.status, refreshLocalStorageStatus]);

  const getSeriesChapters = (series: ArtistSeriesGroup): PipelineChapterDraft[] => {
    const key = getSeriesEditKey(series.id);
    const base = hydratedChaptersByKey[key] ?? buildInitialChaptersForSeries(series);
    if (classificationRules.length === 0) return base;
    const artistKey = normalizeArtistCurationKey(catalog?.query || queryInput, catalog?.scope ?? scope);
    const applied = applyClassificationRulesToChapters(base, classificationRules, artistKey);
    return applied.appliedCount > 0 ? applied.chapters : base;
  };

  const getEntryChapters = (entry: ArtistCatalogEntry): PipelineChapterDraft[] => {
    const key = getEntryEditKey(entry.id);
    return hydratedChaptersByKey[key] ?? buildInitialChaptersForEntry(entry);
  };

  const getEffectiveSeriesCoverage = (series: ArtistSeriesGroup): AcquisitionCoverage => {
    const key = getSeriesEditKey(series.id);
    const saved = sessionEdits[key];
    if (saved?.isDirty) return getCoverageFromSnapshot(saved);
    const hydrated = hydratedChaptersByKey[key];
    if (hydrated) return getCoverageFromChapters(hydrated);
    return getSeriesCoverage(series);
  };

  const getEffectiveEntryCoverage = (entry: ArtistCatalogEntry): AcquisitionCoverage => {
    const key = getEntryEditKey(entry.id);
    const saved = sessionEdits[key];
    if (saved?.isDirty) return getCoverageFromSnapshot(saved);
    const hydrated = hydratedChaptersByKey[key];
    if (hydrated) return getCoverageFromChapters(hydrated);
    return getEntryCoverage(entry);
  };

  const getEffectiveSeriesTitle = (series: ArtistSeriesGroup): string => {
    const saved = sessionEdits[getSeriesEditKey(series.id)];
    if (saved?.isDirty && saved.draft.title.trim()) return saved.draft.title.trim();
    const primaryMeta = resolvedCache[series.primaryChapterId]?.metadata;
    if (primaryMeta && !series.isMultiChapter) {
      const resolvedTitle = primaryMeta.title.english || primaryMeta.title.display;
      if (resolvedTitle?.trim()) return resolvedTitle.trim();
    }
    return series.baseTitle;
  };

  const getEffectiveEntryTitle = (entry: ArtistCatalogEntry): string => {
    const saved = sessionEdits[getEntryEditKey(entry.id)];
    if (saved?.isDirty && saved.draft.title.trim()) return saved.draft.title.trim();
    const resolvedTitle =
      resolvedCache[entry.id]?.metadata.title.english ||
      resolvedCache[entry.id]?.metadata.title.display;
    return resolvedTitle?.trim() || entry.displayTitle;
  };

  const getEffectiveSeriesCover = (series: ArtistSeriesGroup): string | null | undefined => {
    const saved = sessionEdits[getSeriesEditKey(series.id)];
    if (saved?.isDirty) {
      if (saved.localCover?.previewUrl) return saved.localCover.previewUrl;
      if (saved.draft.coverUrl.trim()) return saved.draft.coverUrl.trim();
    }
    return series.coverUrl || resolvedCache[series.primaryChapterId]?.metadata.coverUrl || null;
  };

  const getEffectiveEntryCover = (entry: ArtistCatalogEntry): string | null | undefined => {
    const saved = sessionEdits[getEntryEditKey(entry.id)];
    if (saved?.isDirty) {
      if (saved.localCover?.previewUrl) return saved.localCover.previewUrl;
      if (saved.draft.coverUrl.trim()) return saved.draft.coverUrl.trim();
    }
    return entry.coverUrl || resolvedCache[entry.id]?.metadata.coverUrl || null;
  };

  const handleSnapshotChange = (editKey: string, snapshot: WorkbenchEditSnapshot) => {
    setSessionEdits((prev) => ({
      ...prev,
      [editKey]: snapshot,
    }));
    // Automatically move untouched 'todo' series to 'in_progress' on first edit
    if (snapshot.isDirty && editKey.startsWith('series:')) {
      const sid = editKey.slice('series:'.length);
      const targetSeries = seriesGroups.find((g) => g.id === sid);
      if (targetSeries) {
        const memberIds = targetSeries.chapters.map((c) => c.entryId);
        const memberKey = buildMemberSetKey(memberIds);
        const existing = seriesStatuses[memberKey];
        if (!existing || existing.status === 'todo') {
          const nextRec: SeriesStatusRecord = {
            memberIds,
            status: 'in_progress',
            updatedAt: new Date().toISOString(),
          };
          setSeriesStatuses((prev) => ({ ...prev, [memberKey]: nextRec }));
          persistCurationPatch({ seriesStatuses: { [memberKey]: nextRec } });
        }
      }
    }
  };

  const handleResetEntryEdits = (editKey: string) => {
    setSessionEdits((prev) => {
      if (!(editKey in prev)) return prev;
      const next = { ...prev };
      delete next[editKey];
      return next;
    });
    setRegenNoticeByKey((prev) => {
      if (!(editKey in prev)) return prev;
      const next = { ...prev };
      delete next[editKey];
      return next;
    });
    setEditRevisions((prev) => ({
      ...prev,
      [editKey]: (prev[editKey] ?? 0) + 1,
    }));
  };

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const persistArtistHistory = (next: ArtistHistoryEntry[]) => {
    setArtistHistory(next);
    try {
      localStorage.setItem(ARTIST_HISTORY_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const updateUploadRecords = (
    updater: (prev: Record<string, CatalogUploadRecord>) => Record<string, CatalogUploadRecord>
  ) => {
    setUploadRecords((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(CATALOG_UPLOADS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const updateExcludedUploads = (
    updater: (prev: Record<string, boolean>) => Record<string, boolean>
  ) => {
    setExcludedUploads((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(CATALOG_EXCLUDED_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const isEntryExcluded = (entry: ArtistCatalogEntry): boolean =>
    Boolean(excludedUploads[getEntryExcludeKey(entry)]);

  const isSeriesExcluded = (series: ArtistSeriesGroup): boolean =>
    series.chapters.length > 0 && series.chapters.every((ch) => isEntryExcluded(ch.entry));

  const handleToggleExcludeEntry = (entry: ArtistCatalogEntry) => {
    const key = getEntryExcludeKey(entry);
    const willExclude = !excludedUploads[key];
    updateExcludedUploads((prev) => {
      const next = { ...prev };
      if (willExclude) {
        next[key] = true;
      } else {
        delete next[key];
      }
      return next;
    });
    if (willExclude) {
      setSelectedBatchIds((prev) => prev.filter((id) => id !== entry.id));
    }
  };

  const handleToggleExcludeSeries = (series: ArtistSeriesGroup) => {
    const keys = series.chapters.map((ch) => getEntryExcludeKey(ch.entry));
    if (keys.length === 0) return;
    const willExclude = !isSeriesExcluded(series);
    updateExcludedUploads((prev) => {
      const next = { ...prev };
      for (const key of keys) {
        if (willExclude) {
          next[key] = true;
        } else {
          delete next[key];
        }
      }
      return next;
    });
    if (willExclude) {
      setSelectedBatchIds((prev) => prev.filter((id) => id !== series.id));
    }
  };

  const getRecordForTitle = (title: string): CatalogUploadRecord | undefined => {
    const key = normalizeTitleRecordKey(title);
    return key ? uploadRecords[key] : undefined;
  };

  const [overridesEditedLocally, setOverridesEditedLocally] = useState(false);
  const [showBorderlineReview, setShowBorderlineReview] = useState(false);
  const [bundleSplitContext, setBundleSplitContext] = useState<{
    bundle: SeriesBundleItem;
    target: CompilationSplitTarget;
  } | null>(null);

  const refreshCurationBackups = useCallback(async () => {
    try {
      const res = await fetch('/api/curation/backups');
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; backups?: CurationBackupSummary[] };
      if (data.ok && Array.isArray(data.backups)) {
        setCurationBackups(data.backups);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const hydrateCurationState = useCallback(async () => {
    try {
      const res = await fetch('/api/curation/state');
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        registry?: {
          seriesStatuses?: Record<string, SeriesStatusRecord>;
          artistHistory?: Record<string, CurationHistoryEntry[]>;
          classificationRules?: ClassificationRule[];
          artistQueue?: ArtistQueueState;
          artistProgress?: Record<string, ArtistProgressRecord>;
        };
        backups?: CurationBackupSummary[];
      };
      if (!data.ok || !data.registry) return;
      const reg = data.registry;
      if (reg.seriesStatuses) setSeriesStatuses(reg.seriesStatuses);
      if (reg.artistHistory) setArtistHistoryByKey(reg.artistHistory);
      if (Array.isArray(reg.classificationRules)) setClassificationRules(reg.classificationRules);
      if (reg.artistQueue) setArtistQueue(reg.artistQueue);
      if (reg.artistProgress) setArtistProgressByKey(reg.artistProgress);
      if (Array.isArray(data.backups)) setCurationBackups(data.backups);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void hydrateCurationState();
    void refreshCurationBackups();
  }, [hydrateCurationState, refreshCurationBackups]);

  const persistCurationPatch = useCallback(
    (patch: {
      artist?: string;
      scope?: ArtistSearchScope;
      artistKey?: string;
      overrides?: ChapterGroupingOverrides;
      scopedEntryIds?: string[];
      seriesStatuses?: Record<string, SeriesStatusRecord>;
      scopedStatusKeys?: string[];
      historyForArtist?: CurationHistoryEntry[];
      classificationRules?: ClassificationRule[];
      artistQueue?: ArtistQueueState;
      artistProgressEntry?: ArtistProgressRecord;
    }) => {
      fetch('/api/curation/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
        .then((res) => {
          if (res.ok) void refreshCurationBackups();
        })
        .catch(() => {
          // Non-fatal if disk persistence fails
        });
    },
    [refreshCurationBackups]
  );

  const persistArtistOverridesToDisk = (
    artistQuery: string,
    nextOverrides: ChapterGroupingOverrides,
    scopedEntryIds?: string[]
  ) => {
    if (!artistQuery.trim()) return;
    const effectiveScope =
      scopedEntryIds ?? (catalog ? catalog.entries.map((entry) => entry.id) : undefined);
    persistCurationPatch({
      artist: artistQuery.trim(),
      scope: catalog?.scope ?? scope,
      overrides: nextOverrides,
      ...(effectiveScope && effectiveScope.length > 0 ? { scopedEntryIds: effectiveScope } : {}),
    });
  };

  const seriesGroups = useMemo<ArtistSeriesGroup[]>(() => {
    if (!catalog) return [];
    if (!overridesEditedLocally && catalog.seriesGroups && catalog.seriesGroups.length > 0) {
      return catalog.seriesGroups;
    }
    return groupEntriesIntoSeries(catalog.entries, overrides);
  }, [catalog, overrides, overridesEditedLocally]);

  const borderlineLinks = useMemo<BorderlineLinkCandidate[]>(() => {
    const raw = catalog?.borderlineLinks ?? [];
    const decisions = overrides.borderlineDecisions ?? {};
    return raw.map((cand) => {
      const dec = decisions[cand.id];
      if (!dec) return cand;
      return {
        ...cand,
        status: dec,
        actionTaken: dec === 'confirmed' ? 'auto-merged' : 'kept-separate',
      };
    });
  }, [catalog?.borderlineLinks, overrides.borderlineDecisions]);

  const pendingBorderlineCount = useMemo(
    () => borderlineLinks.filter((c) => c.status === 'pending').length,
    [borderlineLinks]
  );

  const discardedEntryCount = overrides.discardedEntryIds?.length ?? 0;

  const hasManualOverrides =
    overrides.forcedMerges.length > 0 ||
    overrides.forcedSplits.length > 0 ||
    discardedEntryCount > 0 ||
    Boolean(
      overrides.seriesCustomizations && Object.keys(overrides.seriesCustomizations).length > 0
    ) ||
    Boolean(
      overrides.borderlineDecisions && Object.keys(overrides.borderlineDecisions).length > 0
    );

  const applyTranslationPatches = useCallback((patches: CatalogTranslationPatch[]) => {
    if (patches.length === 0) return;
    const byEntryId = new Map(patches.map((p) => [p.entryId, p]));
    startTransition(() => {
      setCatalog((prev) => {
        if (!prev) return prev;
        let changed = false;
        const nextEntries = prev.entries.map((entry) => {
          const patch = byEntryId.get(entry.id);
          if (!patch) return entry;
          changed = true;
          return {
            ...entry,
            nativeTitle: patch.nativeTitle,
            displayTitle: patch.displayTitle,
            englishTitle: patch.displayTitle,
            titleTranslated: true,
          };
        });
        const nextSeries = prev.seriesGroups.map((series) => {
          let seriesChanged = false;
          const nextChapters = series.chapters.map((ch) => {
            const patch = byEntryId.get(ch.entryId);
            if (!patch) return ch;
            seriesChanged = true;
            return {
              ...ch,
              entry: {
                ...ch.entry,
                nativeTitle: patch.nativeTitle,
                displayTitle: patch.displayTitle,
                englishTitle: patch.displayTitle,
                titleTranslated: true,
              },
            };
          });
          const primaryPatch = byEntryId.get(series.primaryChapterId);
          if (!seriesChanged && !primaryPatch) return series;
          changed = true;
          return {
            ...series,
            chapters: nextChapters,
            ...(primaryPatch && primaryPatch.seriesId
              ? {
                  nativeBaseTitle: series.nativeBaseTitle || series.baseTitle,
                  baseTitle: primaryPatch.displayTitle,
                  titleTranslated: true,
                }
              : {}),
          };
        });
        if (!changed) return prev;
        return {
          ...prev,
          entries: nextEntries,
          seriesGroups: nextSeries,
        };
      });
    });
  }, []);

  const ensureTieredHydrationScheduler = useCallback(() => {
    if (tieredSchedulerRef.current) return tieredSchedulerRef.current;

    const scheduler = new TieredHydrationScheduler<SelectiveResolveResponse>({
      concurrency: DEFAULT_LOAD_ALL_CONCURRENCY,
      executeTarget: async (target: CatalogLoadAllTarget, signal: AbortSignal) => {
        const res = await fetch('/api/resolve/selective', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            query: target.query,
            artist: target.artist,
            circle: target.circle,
            enabledSources: target.enabledSources,
            explicitSources: target.explicitSources,
            autoFindChapters: true,
            extraChapterUrls: target.extraChapterUrls,
          }),
        });
        const data = (await res.json()) as SelectiveResolveResponse;
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `Hydration failed (HTTP ${res.status})`);
        }
        return data;
      },
      onItemStart: (target) => {
        setLoadAllState((prev) => ({
          ...prev,
          phase: prev.phase === 'idle' ? 'hydrating' : prev.phase,
          activeTitles: Array.from(new Set([...prev.activeTitles, target.title])).slice(0, 4),
          itemStatusById: {
            ...prev.itemStatusById,
            [target.targetId]: 'loading',
          },
        }));
      },
      onItemDone: (target, data) => {
        setResolvedCache((prev) => ({
          ...prev,
          [target.primaryEntryId]: {
            metadata: data.metadata,
            durationMs: data.durationMs,
          },
        }));
        setResolveErrors((prev) => {
          if (!(target.primaryEntryId in prev)) return prev;
          const next = { ...prev };
          delete next[target.primaryEntryId];
          return next;
        });

        const discoveredChapters = data.discoveredChapters ?? [];
        const currentCatalog = catalogRef.current;
        const seriesMatch = currentCatalog?.seriesGroups.find((s) => s.id === target.targetId);
        const entryMatch = currentCatalog?.entries.find((e) => e.id === target.targetId);
        const baseChapters =
          hydratedChaptersRef.current[target.editKey] ??
          (seriesMatch
            ? buildInitialChaptersForSeries(seriesMatch)
            : entryMatch
              ? buildInitialChaptersForEntry(entryMatch)
              : []);

        const mergedMaterial = mergeHydratedChaptersIntoBase(baseChapters, discoveredChapters);
        const pulledDelta =
          mergedMaterial.attachedCount + mergedMaterial.addedCount + mergedMaterial.enrichedCount;

        setHydratedChaptersByKey((prev) => ({
          ...prev,
          [target.editKey]: mergedMaterial.chapters,
        }));

        const existingEdit = sessionEditsRef.current[target.editKey];
        if (existingEdit?.isDirty) {
          const regenDraft = buildMangaDotDraftFromMetadata(data.metadata).draft;
          const draftMerge = mergeDraftWithRegenerated(
            existingEdit.draft,
            regenDraft,
            'fill-missing'
          );
          const editChapterMerge = mergeHydratedChaptersIntoBase(
            existingEdit.chapters,
            discoveredChapters
          );
          if (
            draftMerge.updatedFields.length > 0 ||
            editChapterMerge.attachedCount > 0 ||
            editChapterMerge.addedCount > 0 ||
            editChapterMerge.enrichedCount > 0
          ) {
            setSessionEdits((prev) => ({
              ...prev,
              [target.editKey]: {
                ...existingEdit,
                draft: draftMerge.draft,
                chapters: editChapterMerge.chapters,
              },
            }));
            setEditRevisions((prev) => ({
              ...prev,
              [target.editKey]: (prev[target.editKey] ?? 0) + 1,
            }));
          }
        }

        setLoadAllState((prev) => {
          const nextCompleted = prev.completedTargets + 1;
          const remainingActive = prev.activeTitles.filter((t) => t !== target.title);
          const stats = scheduler.getStats();
          const allDone =
            stats.inFlight <= 1 && stats.highQueued === 0 && stats.lowQueued === 0;
          return {
            ...prev,
            phase: allDone && prev.phase === 'hydrating' ? 'completed' : prev.phase,
            completedTargets: nextCompleted,
            chaptersPulled:
              prev.chaptersPulled +
              (pulledDelta > 0 ? pulledDelta : discoveredChapters.length),
            activeTitles: remainingActive,
            itemStatusById: {
              ...prev.itemStatusById,
              [target.targetId]: 'loaded',
            },
          };
        });
      },
      onItemError: (target, message) => {
        setResolveErrors((prev) => ({
          ...prev,
          [target.primaryEntryId]: message,
        }));
        setLoadAllState((prev) => ({
          ...prev,
          failedTargets: prev.failedTargets + 1,
          activeTitles: prev.activeTitles.filter((t) => t !== target.title),
          itemStatusById: {
            ...prev.itemStatusById,
            [target.targetId]: 'error',
          },
          itemErrorById: {
            ...prev.itemErrorById,
            [target.targetId]: message,
          },
        }));
      },
    });

    tieredSchedulerRef.current = scheduler;
    return scheduler;
  }, []);

  const handleSeriesEnterViewport = useCallback(
    (series: ArtistSeriesGroup) => {
      if (!autoLoadOnSearch) return;
      const editKey = getSeriesEditKey(series.id);
      if (resolvedCacheRef.current[series.primaryChapterId] && hydratedChaptersRef.current[editKey]) {
        return;
      }
      const targets = buildLoadAllTargetsForCatalog({
        viewMode: 'grouped',
        seriesGroups: [series],
        entries: [],
      });
      if (targets.length === 0) return;
      const scheduler = ensureTieredHydrationScheduler();
      scheduler.enqueue(targets[0], 'high');
    },
    [autoLoadOnSearch, ensureTieredHydrationScheduler]
  );

  const runArtistSearch = async (
    targetQuery: string,
    targetScope: ArtistSearchScope,
    options?: { forceRefresh?: boolean }
  ) => {
    const clean = targetQuery.trim();
    if (clean.length < 2) {
      setSearchError('Enter at least 2 characters for an artist or circle name.');
      return;
    }

    // Cancel any in-flight search stream or Load All run for the previous artist
    searchAbortRef.current?.abort();
    const searchController = new AbortController();
    searchAbortRef.current = searchController;

    loadAllAbortRef.current?.abort();
    loadAllAbortRef.current = null;
    tieredSchedulerRef.current?.reset();
    setLoadAllState(createInitialLoadAllState());
    setHydratedChaptersByKey({});

    setQueryInput(clean);
    setScope(targetScope);
    setSearching(true);
    setSearchError(null);
    setScanError(null);
    setUploadFilter('all');
    setShowMissingOnly(false);
    setMissingKindFilter('all');
    setLanguageFilter('all');
    setFilterText('');
    setOverrides(EMPTY_OVERRIDES);
    setMergeSelectMode(false);
    setSelectedMergeSeriesIds([]);
    setBatchSelectMode(false);
    setSelectedBatchIds([]);
    setBatchError(null);
    setDrawerOpen(false);
    setSelectedId(null);
    setSelectedSeriesId(null);
    setShowChapterSplitPanel(false);
    setShowRegenPanel(false);
    setSessionEdits({});
    setEditRevisions({});
    setSourceConfigs({});
    setRegenNoticeByKey({});

    // Sync shared disk curation registry in parallel with search stream
    let loadedDiskOverrides: ChapterGroupingOverrides = EMPTY_OVERRIDES;
    const overridesPromise = fetch(`/api/artist/overrides?artist=${encodeURIComponent(clean)}`, {
      signal: searchController.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((ovData) => {
        if (ovData?.ok && ovData.overrides) {
          loadedDiskOverrides = ovData.overrides as ChapterGroupingOverrides;
          setOverrides(loadedDiskOverrides);
          if (
            (loadedDiskOverrides.discardedEntryIds &&
              loadedDiskOverrides.discardedEntryIds.length > 0) ||
            (loadedDiskOverrides.seriesCustomizations &&
              Object.keys(loadedDiskOverrides.seriesCustomizations).length > 0)
          ) {
            setOverridesEditedLocally(true);
          }
        }
      })
      .catch(() => {
        // ignore
      });

    const finalizeCatalogPayload = (payload: ArtistCatalogResponse, scheduleTier3: boolean) => {
      setCatalog(payload);
      setOverridesEditedLocally(false);
      setShowBorderlineReview(
        Boolean(payload.borderlineLinks?.some((c) => c.status === 'pending'))
      );
      if (payload.entries.length > 0) {
        setSelectedId((prev) => prev ?? payload.entries[0].id);
      }

      const initialGroups =
        payload.seriesGroups && payload.seriesGroups.length > 0
          ? payload.seriesGroups
          : groupEntriesIntoSeries(payload.entries, loadedDiskOverrides);
      if (initialGroups.length > 0) {
        const isResumingSameArtist =
          artistQueue.activeArtistName &&
          normalizeArtistCurationKey(artistQueue.activeArtistName) ===
            normalizeArtistCurationKey(clean) &&
          Boolean(artistQueue.lastSeriesKey);
        const resumedGroup = isResumingSameArtist
          ? initialGroups.find(
              (g) => buildMemberSetKey(g.chapters.map((c) => c.entryId)) === artistQueue.lastSeriesKey
            )
          : undefined;
        setSelectedSeriesId((prev) => prev ?? resumedGroup?.id ?? initialGroups[0].id);
      }

      const histEntry: ArtistHistoryEntry = {
        query: clean,
        scope: targetScope,
        totalEntries: payload.totalEntries,
        detectedAliases: payload.detectedAliases,
        timestamp: new Date().toISOString(),
      };
      const nextHistory = [
        histEntry,
        ...artistHistory.filter(
          (h) => !(h.query.toLowerCase() === clean.toLowerCase() && h.scope === targetScope)
        ),
      ].slice(0, 10);
      persistArtistHistory(nextHistory);

      // Phase 5 Tier 3: Schedule low-priority idle background hydration after viewport cards (Tier 2)
      if (scheduleTier3 && autoLoadOnSearch && payload.entries.length > 0) {
        const targets = buildLoadAllTargetsForCatalog({
          viewMode,
          seriesGroups: initialGroups,
          entries: payload.entries,
        });
        if (targets.length > 0) {
          const scheduler = ensureTieredHydrationScheduler();
          setLoadAllState((prev) => ({
            ...prev,
            phase: 'hydrating',
            totalTargets: Math.max(prev.totalTargets, targets.length),
          }));
          // Enqueue first 6 visible-top items at high priority, rest at low idle priority
          scheduler.enqueueMany(targets.slice(0, 6), 'high');
          const enqueueRest = () => {
            if (!searchController.signal.aborted) {
              scheduler.enqueueMany(targets.slice(6), 'low');
            }
          };
          if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
            (
              window as unknown as {
                requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void;
              }
            ).requestIdleCallback(enqueueRest, { timeout: 1200 });
          } else {
            setTimeout(enqueueRest, 350);
          }
        }
      }
    };

    try {
      const res = await fetch('/api/artist/works/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: searchController.signal,
        body: JSON.stringify({
          query: clean,
          scope: targetScope,
          forceRefresh: Boolean(options?.forceRefresh),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Artist search failed with status ${res.status}`);
      }

      if (!res.body) {
        // Fallback for environments without ReadableStream
        const fallbackRes = await fetch('/api/artist/works', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: searchController.signal,
          body: JSON.stringify({ query: clean, scope: targetScope }),
        });
        const data = await fallbackRes.json();
        if (!fallbackRes.ok) {
          throw new Error(data.error || `Artist search failed with status ${fallbackRes.status}`);
        }
        finalizeCatalogPayload(data as ArtistCatalogResponse, true);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let receivedAuthoritative = false;
      const streamedListings: ArtistCatalogListing[] = [];
      const streamedSourcers = new Map<CatalogSourceName, ArtistSourcerSummary>();

      const handleStreamEvent = (event: ArtistCatalogStreamEvent) => {
        if (searchController.signal.aborted) return;

        if (event.type === 'snapshot') {
          setSearching(false);
          finalizeCatalogPayload(event.catalog, !event.stale);
          if (!event.stale) {
            receivedAuthoritative = true;
          }
          return;
        }

        if (event.type === 'listings') {
          streamedSourcers.set(event.source, event.sourcerSummary);
          if (event.items.length > 0) {
            streamedListings.push(...event.items);
          }
          // Render progressive preview immediately as soon as the first sourcer returns titles/covers
          if (!receivedAuthoritative && streamedListings.length > 0) {
            const compiled = compileCatalog(streamedListings, {
              queryCreator: clean,
              overrides: loadedDiskOverrides,
            });
            const { entries, seriesGroups: previewSeries, borderlineLinks } = adaptCompiledCatalog(
              compiled,
              clean
            );
            setSearching(false);
            startTransition(() => {
              setCatalog({
                query: clean,
                scope: targetScope,
                detectedAliases: [],
                entries,
                totalEntries: entries.length,
                seriesGroups: previewSeries,
                borderlineLinks,
                totalSeriesGroups: previewSeries.length,
                sourcers: Array.from(streamedSourcers.values()),
                hasMore: Array.from(streamedSourcers.values()).some((s) => s.hasMore),
                nextCursors: {},
                durationMs: event.elapsedMs,
              });
            });
          }
          return;
        }

        if (event.type === 'compiled') {
          receivedAuthoritative = true;
          setSearching(false);
          finalizeCatalogPayload(event.catalog, true);
          return;
        }

        if (event.type === 'translations') {
          applyTranslationPatches(event.patches);
          return;
        }

        if (event.type === 'done') {
          setCatalog((prev) =>
            prev
              ? {
                  ...prev,
                  durationMs: event.durationMs,
                  timings: event.timings,
                }
              : prev
          );
          return;
        }

        if (event.type === 'error') {
          setSearchError(event.message);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx >= 0) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) {
            try {
              const parsed = JSON.parse(line) as ArtistCatalogStreamEvent;
              handleStreamEvent(parsed);
            } catch {
              // Ignore malformed partial chunk
            }
          }
          newlineIdx = buffer.indexOf('\n');
        }
      }

      if (buffer.trim()) {
        try {
          handleStreamEvent(JSON.parse(buffer.trim()) as ArtistCatalogStreamEvent);
        } catch {
          // ignore
        }
      }
      await overridesPromise;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setSearchError(err instanceof Error ? err.message : 'Unable to search artist catalog.');
    } finally {
      if (searchAbortRef.current === searchController) {
        setSearching(false);
      }
    }
  };

  useEffect(() => {
    if (externalRequest && externalRequest.nonce !== lastHandledNonce.current) {
      lastHandledNonce.current = externalRequest.nonce;
      runArtistSearch(externalRequest.query, externalRequest.scope);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalRequest]);

  const fetchNextCatalogPage = async (
    currentCatalog: ArtistCatalogResponse,
    activeOverrides: ChapterGroupingOverrides,
    signal?: AbortSignal
  ): Promise<ArtistCatalogResponse> => {
    const dlsiteSummary = currentCatalog.sourcers.find((s) => s.sourceName === 'dlsite');
    const muSummary = currentCatalog.sourcers.find((s) => s.sourceName === 'mangaupdates');
    const mdSummary = currentCatalog.sourcers.find((s) => s.sourceName === 'mangadex');

    const res = await fetch('/api/artist/works', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        query: currentCatalog.query,
        scope: currentCatalog.scope,
        isLoadMore: true,
        dlsitePage: currentCatalog.nextCursors.dlsitePage,
        ehNext: currentCatalog.nextCursors.ehNext,
        nhPage: currentCatalog.nextCursors.nhPage,
        mdOffset: currentCatalog.nextCursors.mdOffset,
        dlsiteCreatorId: dlsiteSummary?.detectedCreatorId,
        muAuthorId: muSummary?.detectedCreatorId,
        mdAuthorId: mdSummary?.detectedCreatorId,
        aliases: currentCatalog.detectedAliases,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Pagination failed with status ${res.status}`);
    }

    const nextPage = data as ArtistCatalogResponse;
    const mergedEntries = mergePaginatedEntries(currentCatalog.entries, nextPage.entries);
    const mergedAliases = Array.from(
      new Set([...currentCatalog.detectedAliases, ...nextPage.detectedAliases])
    );
    const nextBySource = new Map(nextPage.sourcers.map((s) => [s.sourceName, s]));
    const mergedSourcers = currentCatalog.sourcers.map((prevSrc) => {
      const nextSrc = nextBySource.get(prevSrc.sourceName);
      if (!nextSrc) {
        return { ...prevSrc, hasMore: false };
      }
      nextBySource.delete(prevSrc.sourceName);
      return {
        ...nextSrc,
        count: prevSrc.count + nextSrc.count,
        durationMs: prevSrc.durationMs + nextSrc.durationMs,
        detectedCreatorId: nextSrc.detectedCreatorId || prevSrc.detectedCreatorId,
      };
    });
    for (const extraSrc of nextBySource.values()) {
      mergedSourcers.push(extraSrc);
    }
    const nextSeries = groupEntriesIntoSeries(mergedEntries, activeOverrides);
    const borderlineById = new Map<string, BorderlineLinkCandidate>();
    for (const cand of currentCatalog.borderlineLinks ?? []) {
      borderlineById.set(cand.id, cand);
    }
    for (const cand of nextPage.borderlineLinks ?? []) {
      if (!borderlineById.has(cand.id)) {
        borderlineById.set(cand.id, cand);
      }
    }

    return {
      ...currentCatalog,
      detectedAliases: mergedAliases,
      entries: mergedEntries,
      totalEntries: mergedEntries.length,
      seriesGroups: nextSeries,
      borderlineLinks: Array.from(borderlineById.values()),
      totalSeriesGroups: nextSeries.length,
      sourcers: mergedSourcers,
      hasMore: nextPage.hasMore,
      nextCursors: nextPage.nextCursors,
      durationMs: currentCatalog.durationMs + nextPage.durationMs,
    };
  };

  const handleLoadMore = async () => {
    if (!catalog || !catalog.hasMore || loadingMore) return;
    setLoadingMore(true);
    setSearchError(null);

    try {
      const mergedCatalog = await fetchNextCatalogPage(catalog, overrides);
      setCatalog(mergedCatalog);
      if (autoLoadOnSearch) {
        const nextGroups =
          mergedCatalog.seriesGroups && mergedCatalog.seriesGroups.length > 0
            ? mergedCatalog.seriesGroups
            : groupEntriesIntoSeries(mergedCatalog.entries, overrides);
        void runLoadAll({
          fetchRemainingPages: false,
          forceReload: false,
          overrideCatalog: mergedCatalog,
          overrideSeriesGroups: nextGroups,
          overrideViewMode: viewMode,
        });
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to load additional pages.');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleStopLoadAll = () => {
    loadAllAbortRef.current?.abort();
    loadAllAbortRef.current = null;
    tieredSchedulerRef.current?.cancelAll();
    setLoadAllState((prev) => ({
      ...prev,
      phase: prev.phase === 'idle' ? 'idle' : 'cancelled',
      activeTitles: [],
    }));
  };

  const runLoadAll = async (options?: {
    fetchRemainingPages?: boolean;
    forceReload?: boolean;
    onlyTargetIds?: Set<string>;
    overrideCatalog?: ArtistCatalogResponse;
    overrideSeriesGroups?: ArtistSeriesGroup[];
    overrideViewMode?: ViewMode;
  }) => {
    let workingCatalog = options?.overrideCatalog ?? catalog;
    if (!workingCatalog) return;

    const targetViewMode = options?.overrideViewMode ?? viewMode;
    const fetchRemainingPages = options?.fetchRemainingPages === true;
    const forceReload = options?.forceReload === true;

    loadAllAbortRef.current?.abort();
    tieredSchedulerRef.current?.cancelAll();
    const controller = new AbortController();
    loadAllAbortRef.current = controller;

    let pagesFetched = 0;
    let workingSeriesGroups =
      options?.overrideSeriesGroups ??
      (!overridesEditedLocally && workingCatalog.seriesGroups && workingCatalog.seriesGroups.length > 0
        ? workingCatalog.seriesGroups
        : groupEntriesIntoSeries(workingCatalog.entries, overrides));

    // Stage 1: Optionally pull every remaining paginated catalog page first
    if (fetchRemainingPages && workingCatalog.hasMore) {
      setLoadAllState((prev) => ({
        ...createInitialLoadAllState(),
        phase: 'paging',
        pagesFetched: 0,
        itemStatusById: forceReload ? {} : prev.itemStatusById,
      }));
      setLoadingMore(true);

      try {
        while (
          workingCatalog.hasMore &&
          pagesFetched < MAX_LOAD_ALL_EXTRA_PAGES &&
          !controller.signal.aborted
        ) {
          const prevCount = workingCatalog.entries.length;
          const nextMerged = await fetchNextCatalogPage(
            workingCatalog,
            overrides,
            controller.signal
          );
          pagesFetched += 1;
          workingCatalog = nextMerged;
          workingSeriesGroups =
            nextMerged.seriesGroups && nextMerged.seriesGroups.length > 0
              ? nextMerged.seriesGroups
              : groupEntriesIntoSeries(nextMerged.entries, overrides);
          setCatalog(workingCatalog);
          setLoadAllState((prev) => ({
            ...prev,
            phase: 'paging',
            pagesFetched,
          }));
          if (nextMerged.entries.length <= prevCount) {
            break;
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadAllState((prev) => ({
            ...prev,
            errorSummary:
              err instanceof Error
                ? `Pagination paused early: ${err.message}`
                : 'Pagination paused early.',
          }));
        }
      } finally {
        setLoadingMore(false);
      }

      if (controller.signal.aborted) {
        setLoadAllState((prev) => ({ ...prev, phase: 'cancelled', activeTitles: [] }));
        return;
      }
    }

    // Build hydration + material pull targets
    const alreadyLoadedIds = new Set<string>();
    if (!forceReload && !options?.onlyTargetIds) {
      if (targetViewMode === 'grouped') {
        for (const s of workingSeriesGroups) {
          const key = getSeriesEditKey(s.id);
          if (resolvedCacheRef.current[s.primaryChapterId] && hydratedChaptersRef.current[key]) {
            alreadyLoadedIds.add(s.id);
          }
        }
      } else {
        for (const e of workingCatalog.entries) {
          const key = getEntryEditKey(e.id);
          if (resolvedCacheRef.current[e.id] && hydratedChaptersRef.current[key]) {
            alreadyLoadedIds.add(e.id);
          }
        }
      }
    }

    let targets = buildLoadAllTargetsForCatalog({
      viewMode: targetViewMode,
      seriesGroups: workingSeriesGroups,
      entries: workingCatalog.entries,
      alreadyLoadedIds,
      forceReload: forceReload || Boolean(options?.onlyTargetIds),
    });

    if (options?.onlyTargetIds && options.onlyTargetIds.size > 0) {
      targets = targets.filter((t) => options.onlyTargetIds!.has(t.targetId));
    }

    if (targets.length === 0) {
      setLoadAllState((prev) => ({
        ...prev,
        phase: 'completed',
        pagesFetched,
        activeTitles: [],
        errorSummary: undefined,
      }));
      return;
    }

    const seriesById = new Map(workingSeriesGroups.map((s) => [s.id, s]));
    const entryById = new Map(workingCatalog.entries.map((e) => [e.id, e]));

    setLoadAllState((prev) => {
      const nextStatus: Record<string, 'queued' | 'loading' | 'loaded' | 'error'> = forceReload
        ? {}
        : { ...prev.itemStatusById };
      const nextErrors: Record<string, string> = forceReload ? {} : { ...prev.itemErrorById };
      for (const t of targets) {
        nextStatus[t.targetId] = 'queued';
        delete nextErrors[t.targetId];
      }
      return {
        phase: 'hydrating',
        pagesFetched,
        totalTargets: targets.length,
        completedTargets: 0,
        failedTargets: 0,
        chaptersPulled: 0,
        activeTitles: [],
        itemStatusById: nextStatus,
        itemErrorById: nextErrors,
        errorSummary: undefined,
      };
    });

    const outcome = await runCatalogLoadAllQueue<SelectiveResolveResponse>({
      targets,
      concurrency: DEFAULT_LOAD_ALL_CONCURRENCY,
      signal: controller.signal,
      executeTarget: async (target: CatalogLoadAllTarget, signal: AbortSignal) => {
        const res = await fetch('/api/resolve/selective', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            query: target.query,
            artist: target.artist,
            circle: target.circle,
            enabledSources: target.enabledSources,
            explicitSources: target.explicitSources,
            autoFindChapters: true,
            extraChapterUrls: target.extraChapterUrls,
          }),
        });
        const data = (await res.json()) as SelectiveResolveResponse;
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `Hydration failed (HTTP ${res.status})`);
        }
        return data;
      },
      onItemStart: (target) => {
        setLoadAllState((prev) => ({
          ...prev,
          activeTitles: Array.from(new Set([...prev.activeTitles, target.title])).slice(0, 4),
          itemStatusById: {
            ...prev.itemStatusById,
            [target.targetId]: 'loading',
          },
        }));
      },
      onItemDone: (target, data) => {
        // 1. Cache full 5-source canonical metadata on the primary entry
        setResolvedCache((prev) => ({
          ...prev,
          [target.primaryEntryId]: {
            metadata: data.metadata,
            durationMs: data.durationMs,
          },
        }));
        setResolveErrors((prev) => {
          if (!(target.primaryEntryId in prev)) return prev;
          const next = { ...prev };
          delete next[target.primaryEntryId];
          return next;
        });

        // 2. Merge pulled chapter material into hydratedChaptersByKey without marking as manually edited
        const discoveredChapters = data.discoveredChapters ?? [];
        const baseChapters =
          hydratedChaptersRef.current[target.editKey] ??
          (targetViewMode === 'grouped'
            ? seriesById.has(target.targetId)
              ? buildInitialChaptersForSeries(seriesById.get(target.targetId)!)
              : []
            : entryById.has(target.targetId)
              ? buildInitialChaptersForEntry(entryById.get(target.targetId)!)
              : []);

        const mergedMaterial = mergeHydratedChaptersIntoBase(baseChapters, discoveredChapters);
        const pulledDelta =
          mergedMaterial.attachedCount + mergedMaterial.addedCount + mergedMaterial.enrichedCount;

        setHydratedChaptersByKey((prev) => ({
          ...prev,
          [target.editKey]: mergedMaterial.chapters,
        }));

        // 3. If the user already manually edited this entry, non-destructively fill only missing fields & chapters
        const existingEdit = sessionEditsRef.current[target.editKey];
        if (existingEdit?.isDirty) {
          const regenDraft = buildMangaDotDraftFromMetadata(data.metadata).draft;
          const draftMerge = mergeDraftWithRegenerated(
            existingEdit.draft,
            regenDraft,
            'fill-missing'
          );
          const editChapterMerge = mergeHydratedChaptersIntoBase(
            existingEdit.chapters,
            discoveredChapters
          );
          if (
            draftMerge.updatedFields.length > 0 ||
            editChapterMerge.attachedCount > 0 ||
            editChapterMerge.addedCount > 0 ||
            editChapterMerge.enrichedCount > 0
          ) {
            setSessionEdits((prev) => ({
              ...prev,
              [target.editKey]: {
                ...existingEdit,
                draft: draftMerge.draft,
                chapters: editChapterMerge.chapters,
              },
            }));
            setEditRevisions((prev) => ({
              ...prev,
              [target.editKey]: (prev[target.editKey] ?? 0) + 1,
            }));
          }
        }

        setLoadAllState((prev) => ({
          ...prev,
          completedTargets: prev.completedTargets + 1,
          chaptersPulled:
            prev.chaptersPulled +
            (pulledDelta > 0 ? pulledDelta : discoveredChapters.length),
          activeTitles: prev.activeTitles.filter((t) => t !== target.title),
          itemStatusById: {
            ...prev.itemStatusById,
            [target.targetId]: 'loaded',
          },
        }));
      },
      onItemError: (target, message) => {
        setResolveErrors((prev) => ({
          ...prev,
          [target.primaryEntryId]: message,
        }));
        setLoadAllState((prev) => ({
          ...prev,
          failedTargets: prev.failedTargets + 1,
          activeTitles: prev.activeTitles.filter((t) => t !== target.title),
          itemStatusById: {
            ...prev.itemStatusById,
            [target.targetId]: 'error',
          },
          itemErrorById: {
            ...prev.itemErrorById,
            [target.targetId]: message,
          },
        }));
      },
    });

    if (loadAllAbortRef.current === controller) {
      loadAllAbortRef.current = null;
    }

    setLoadAllState((prev) => ({
      ...prev,
      phase: outcome.cancelled ? 'cancelled' : 'completed',
      activeTitles: [],
    }));
  };

  const handleRetryFailedLoadAll = () => {
    const failedIds = new Set(
      Object.entries(loadAllState.itemStatusById)
        .filter(([, status]) => status === 'error')
        .map(([id]) => id)
    );
    if (failedIds.size === 0) return;
    void runLoadAll({
      fetchRemainingPages: false,
      forceReload: true,
      onlyTargetIds: failedIds,
    });
  };

  const resolveEntryDeep = async (entry: ArtistCatalogEntry, force = false) => {
    if (!force && resolvedCache[entry.id]) return;
    setResolvingId(entry.id);
    setResolveErrors((prev) => {
      const copy = { ...prev };
      delete copy[entry.id];
      return copy;
    });

    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: entry.resolveInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Metadata resolve failed (${res.status})`);
      }
      setResolvedCache((prev) => ({
        ...prev,
        [entry.id]: data as ResolveResponse,
      }));
    } catch (err) {
      setResolveErrors((prev) => ({
        ...prev,
        [entry.id]: err instanceof Error ? err.message : 'Deep resolution failed.',
      }));
    } finally {
      setResolvingId((prev) => (prev === entry.id ? null : prev));
    }
  };

  // Batch-scan visible works against MangaDot to classify New vs On MangaDot #ID
  const handleScanMangaDotPresence = async () => {
    if (!catalog || scanningPresence) return;

    const rawTargets =
      viewMode === 'grouped'
        ? seriesGroups.map((s) => ({
            id: normalizeTitleRecordKey(s.baseTitle),
            title: s.baseTitle,
          }))
        : catalog.entries.map((e) => ({
            id: normalizeTitleRecordKey(e.displayTitle),
            title: e.displayTitle,
          }));

    const dedupedTargets: Array<{ id: string; title: string }> = [];
    const seen = new Set<string>();
    for (const item of rawTargets) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      dedupedTargets.push(item);
    }

    if (dedupedTargets.length === 0) return;

    setScanningPresence(true);
    setScanError(null);
    setScanProgress({ done: 0, total: dedupedTargets.length });

    try {
      const CHUNK_SIZE = 15;
      let done = 0;

      for (let i = 0; i < dedupedTargets.length; i += CHUNK_SIZE) {
        const chunk = dedupedTargets.slice(i, i + CHUNK_SIZE);
        const res = await fetch('/api/mangadot/batch-presence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: chunk }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          matches?: Record<string, { id: string | number; title: string; url: string } | null>;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `MangaDot presence scan failed (${res.status})`);
        }

        const matches = data.matches || {};
        const now = new Date().toISOString();

        updateUploadRecords((prev) => {
          const next = { ...prev };
          for (const item of chunk) {
            const match = matches[item.id] ?? null;
            const existing = next[item.id];
            next[item.id] = {
              seriesId: item.id,
              presenceChecked: true,
              mangaDotMatch: match,
              uploadedMangaId: existing?.uploadedMangaId,
              uploadedMangaUrl: existing?.uploadedMangaUrl,
              uploadedChaptersCount: existing?.uploadedChaptersCount,
              lastJobStatus: existing?.lastJobStatus,
              updatedAt: now,
            };
          }
          return next;
        });

        done += chunk.length;
        setScanProgress({ done, total: dedupedTargets.length });
      }
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'Unable to scan MangaDot presence right now.'
      );
    } finally {
      setScanningPresence(false);
    }
  };

  const migrateSessionSplitsForGroups = (
    nextGroups: ArtistSeriesGroup[],
    sourceSeriesIds?: Set<string>
  ) => {
    const snapshots: SeriesSplitSourceSnapshot[] = [];
    for (const [editKey, snap] of Object.entries(sessionEdits)) {
      if (!editKey.startsWith('series:')) continue;
      if (!snap.splitBackups || snap.splitBackups.length === 0) continue;
      const sid = editKey.slice('series:'.length);
      if (sourceSeriesIds && sourceSeriesIds.size > 0 && !sourceSeriesIds.has(sid)) {
        // Still include any split snapshot whose entryId now appears in a newly formed group
      }
      snapshots.push({
        seriesId: sid,
        chapters: snap.chapters,
        splitBackups: snap.splitBackups,
      });
    }
    if (snapshots.length === 0) return;

    const nextGroupIds = new Set(nextGroups.map((g) => g.id));
    const updates: Record<string, WorkbenchEditSnapshot> = {};

    for (const group of nextGroups) {
      const includedEntryIds = new Set(group.chapters.map((c) => c.entryId));
      const baseChapters = buildInitialChaptersForSeries(group);
      const migrated = migrateSplitsAcrossMerge({
        baseMergedChapters: baseChapters,
        sourceSnapshots: snapshots,
        includedEntryIds,
      });

      if (migrated.migratedBackupCount > 0) {
        const editKey = getSeriesEditKey(group.id);
        const existingSnap = sessionEdits[editKey];
        const fallbackDraft = buildMangaDotDraftFromMetadata(
          buildSeriesCanonicalMetadata(group, resolvedCache)
        ).draft;
        const mergedDraft = existingSnap
          ? {
              ...existingSnap.draft,
              title: group.baseTitle || existingSnap.draft.title,
              coverUrl: group.coverUrl || existingSnap.draft.coverUrl,
            }
          : fallbackDraft;

        updates[editKey] = {
          draft: mergedDraft,
          chapters: migrated.chapters,
          splitBackups: migrated.splitBackups,
          localCover: existingSnap?.localCover ?? null,
          targetMode: existingSnap?.targetMode ?? 'create-new',
          existingMangaId: existingSnap?.existingMangaId ?? '',
          isDirty: true,
        };
      }
    }

    if (Object.keys(updates).length > 0) {
      setSessionEdits((prev) => {
        const next = { ...prev };
        // Remove stale merged-away series keys whose splits were migrated into a new group
        for (const sid of sourceSeriesIds ?? []) {
          if (!nextGroupIds.has(sid)) {
            delete next[getSeriesEditKey(sid)];
          }
        }
        return { ...next, ...updates };
      });
      setEditRevisions((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(updates)) {
          next[key] = (next[key] ?? 0) + 1;
        }
        return next;
      });
    }
  };

  const splitCountByEntryId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [editKey, snap] of Object.entries(sessionEdits)) {
      if (!editKey.startsWith('series:') || !snap.splitBackups?.length) continue;
      for (const backup of snap.splitBackups) {
        const origId = backup.originalChapter.id;
        // Match against entries in current catalog
        if (catalog) {
          for (const entry of catalog.entries) {
            if (origId === `ch-${entry.id}` || origId.startsWith(`ch-${entry.id}-`)) {
              counts[entry.id] = (counts[entry.id] ?? 0) + backup.splitChapterIds.length;
            }
          }
        }
      }
    }
    return counts;
  }, [sessionEdits, catalog]);

  const currentArtistKey = useMemo(
    () => normalizeArtistCurationKey(catalog?.query || queryInput, catalog?.scope ?? scope),
    [catalog?.query, catalog?.scope, queryInput, scope]
  );

  const currentArtistHistory = useMemo(
    () => artistHistoryByKey[currentArtistKey] ?? [],
    [artistHistoryByKey, currentArtistKey]
  );

  const currentRedoStack = useMemo(
    () => redoStackByKey[currentArtistKey] ?? [],
    [redoStackByKey, currentArtistKey]
  );

  /**
   * Single choke point for all grouping & curation mutations:
   * - Snapshots previous overrides, sessionEdits (including page splits), and selection into per-artist history (cap 50)
   * - Clears redo stack on new commit
   * - Migrates page splits across newly formed groups
   * - Marks affected untouched series as 'in_progress'
   * - Atomically persists overrides + history entry + statuses to server v3 store with rolling backups
   * - Shows post-action undo toast bar for merge/split/unmerge feedback
   */
  const commitCuration = (
    label: string,
    producer: () => {
      nextOverrides: ChapterGroupingOverrides;
      affectedOldSeriesIds?: Set<string>;
      affectedMemberIds?: string[];
      scopedEntryIds?: string[];
      clearHydratedSeriesIds?: string[];
      restoredSessionEdits?: Record<string, WorkbenchEditSnapshot>;
      nextSelectedSeriesId?: string | null;
      mergedCount?: number;
      targetTitle?: string;
      showToast?: boolean;
      resetMergeSelection?: boolean;
    } | null
  ) => {
    if (!catalog) return null;
    const result = producer();
    if (!result) return null;

    const artistKey = normalizeArtistCurationKey(catalog.query, catalog.scope);
    const historyEntry: CurationHistoryEntry = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      label,
      overridesBefore: structuredClone(overrides),
      sessionEditsBefore: Object.keys(sessionEdits).length > 0 ? structuredClone(sessionEdits) : undefined,
      selectionBefore: {
        selectedSeriesId,
        selectedMergeSeriesIds: selectedMergeSeriesIds.length > 0 ? [...selectedMergeSeriesIds] : undefined,
      },
      affectedMemberIds: result.affectedMemberIds,
      mergedCount: result.mergedCount,
      targetTitle: result.targetTitle,
    };

    const nextGroups = groupEntriesIntoSeries(catalog.entries, result.nextOverrides);

    if (result.clearHydratedSeriesIds && result.clearHydratedSeriesIds.length > 0) {
      setHydratedChaptersByKey((prev) => {
        const next = { ...prev };
        for (const sid of result.clearHydratedSeriesIds!) {
          delete next[getSeriesEditKey(sid)];
        }
        return next;
      });
    }

    if (result.restoredSessionEdits) {
      setSessionEdits(result.restoredSessionEdits);
      setEditRevisions((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(result.restoredSessionEdits!)) {
          next[k] = (next[k] ?? 0) + 1;
        }
        return next;
      });
    } else {
      migrateSessionSplitsForGroups(nextGroups, result.affectedOldSeriesIds);
    }

    setOverrides(result.nextOverrides);
    setOverridesEditedLocally(true);

    // Update per-artist history (cap 50) & clear redo stack
    setArtistHistoryByKey((prev) => {
      const existing = prev[artistKey] ?? [];
      const updated = [...existing, historyEntry].slice(-50);
      return { ...prev, [artistKey]: updated };
    });
    setRedoStackByKey((prev) => ({ ...prev, [artistKey]: [] }));

    // Automatically mark newly touched 'todo' series as 'in_progress'
    const statusUpdates: Record<string, SeriesStatusRecord> = {};
    if (result.affectedMemberIds && result.affectedMemberIds.length > 0) {
      const affectedSet = new Set(result.affectedMemberIds);
      const now = new Date().toISOString();
      for (const g of nextGroups) {
        if (!g.chapters.some((c) => affectedSet.has(c.entryId))) continue;
        const memberIds = g.chapters.map((c) => c.entryId);
        const memberKey = buildMemberSetKey(memberIds);
        const existing = seriesStatuses[memberKey];
        if (!existing || existing.status === 'todo') {
          statusUpdates[memberKey] = {
            memberIds,
            status: 'in_progress',
            updatedAt: now,
          };
        }
      }
      if (Object.keys(statusUpdates).length > 0) {
        setSeriesStatuses((prev) => ({ ...prev, ...statusUpdates }));
      }
    }

    const effectiveScope =
      result.scopedEntryIds ?? catalog.entries.map((entry) => entry.id);

    const nextHistoryList = [...(artistHistoryByKey[artistKey] ?? []), historyEntry].slice(-50);
    persistCurationPatch({
      artist: catalog.query.trim(),
      scope: catalog.scope,
      artistKey,
      overrides: result.nextOverrides,
      scopedEntryIds: effectiveScope,
      historyForArtist: nextHistoryList,
      ...(Object.keys(statusUpdates).length > 0 ? { seriesStatuses: statusUpdates } : {}),
    });

    if (result.resetMergeSelection) {
      setMergeWindowOpen(false);
      setMergeSelectMode(false);
      setSelectedMergeSeriesIds([]);
    }
    if (result.nextSelectedSeriesId !== undefined) {
      setSelectedSeriesId(result.nextSelectedSeriesId);
    }
    if (result.showToast !== false) {
      setPostMergeToast({ label, historyEntryId: historyEntry.id });
    }
    return { nextGroups, historyEntry };
  };

  const handleUndo = useCallback(() => {
    if (!catalog) return;
    const artistKey = normalizeArtistCurationKey(catalog.query, catalog.scope);
    const history = artistHistoryByKey[artistKey] ?? [];
    if (history.length === 0) return;

    const latest = history[history.length - 1];
    const remainingHistory = history.slice(0, -1);

    const redoEntry: RedoHistoryEntry = {
      label: latest.label,
      overridesAfter: structuredClone(overrides),
      sessionEditsAfter: Object.keys(sessionEdits).length > 0 ? structuredClone(sessionEdits) : undefined,
      selectionAfter: {
        selectedSeriesId,
        selectedMergeSeriesIds: [...selectedMergeSeriesIds],
      },
    };

    setOverrides(latest.overridesBefore);
    setOverridesEditedLocally(true);
    setSessionEdits(
      (latest.sessionEditsBefore as Record<string, WorkbenchEditSnapshot> | undefined) ?? {}
    );
    setEditRevisions((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(prev)) next[k] = (next[k] ?? 0) + 1;
      return next;
    });
    if (latest.selectionBefore?.selectedSeriesId !== undefined) {
      setSelectedSeriesId(latest.selectionBefore.selectedSeriesId);
    }
    setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: remainingHistory }));
    setRedoStackByKey((prev) => ({
      ...prev,
      [artistKey]: [...(prev[artistKey] ?? []), redoEntry].slice(-50),
    }));
    setPostMergeToast(null);

    persistCurationPatch({
      artist: catalog.query.trim(),
      scope: catalog.scope,
      artistKey,
      overrides: latest.overridesBefore,
      scopedEntryIds: catalog.entries.map((e) => e.id),
      historyForArtist: remainingHistory,
    });
  }, [
    catalog,
    artistHistoryByKey,
    overrides,
    sessionEdits,
    selectedSeriesId,
    selectedMergeSeriesIds,
    persistCurationPatch,
  ]);

  const handleRedo = useCallback(() => {
    if (!catalog) return;
    const artistKey = normalizeArtistCurationKey(catalog.query, catalog.scope);
    const redoStack = redoStackByKey[artistKey] ?? [];
    if (redoStack.length === 0) return;

    const latestRedo = redoStack[redoStack.length - 1];
    const remainingRedo = redoStack.slice(0, -1);

    const restoredHistEntry: CurationHistoryEntry = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      label: latestRedo.label,
      overridesBefore: structuredClone(overrides),
      sessionEditsBefore: Object.keys(sessionEdits).length > 0 ? structuredClone(sessionEdits) : undefined,
      selectionBefore: {
        selectedSeriesId,
        selectedMergeSeriesIds: [...selectedMergeSeriesIds],
      },
    };

    setOverrides(latestRedo.overridesAfter);
    setOverridesEditedLocally(true);
    setSessionEdits(latestRedo.sessionEditsAfter ?? {});
    setEditRevisions((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(prev)) next[k] = (next[k] ?? 0) + 1;
      return next;
    });
    if (latestRedo.selectionAfter?.selectedSeriesId !== undefined) {
      setSelectedSeriesId(latestRedo.selectionAfter.selectedSeriesId);
    }

    const nextHistory = [...(artistHistoryByKey[artistKey] ?? []), restoredHistEntry].slice(-50);
    setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: nextHistory }));
    setRedoStackByKey((prev) => ({ ...prev, [artistKey]: remainingRedo }));
    setPostMergeToast({ label: `Redid: ${latestRedo.label}`, historyEntryId: restoredHistEntry.id });

    persistCurationPatch({
      artist: catalog.query.trim(),
      scope: catalog.scope,
      artistKey,
      overrides: latestRedo.overridesAfter,
      scopedEntryIds: catalog.entries.map((e) => e.id),
      historyForArtist: nextHistory,
    });
  }, [
    catalog,
    redoStackByKey,
    artistHistoryByKey,
    overrides,
    sessionEdits,
    selectedSeriesId,
    selectedMergeSeriesIds,
    persistCurationPatch,
  ]);

  // Global keyboard Undo/Redo shortcuts when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (currentArtistHistory.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if (
        (e.key.toLowerCase() === 'z' && e.shiftKey) ||
        e.key.toLowerCase() === 'y'
      ) {
        if (currentRedoStack.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentArtistHistory.length, currentRedoStack.length, handleUndo, handleRedo]);

  // Auto-dismiss post-merge toast after 9 seconds
  useEffect(() => {
    if (!postMergeToast) return;
    const timer = window.setTimeout(() => setPostMergeToast(null), 9000);
    return () => window.clearTimeout(timer);
  }, [postMergeToast]);

  const handleRestoreBeforeHistory = (entryId: string) => {
    if (!catalog) return;
    const artistKey = normalizeArtistCurationKey(catalog.query, catalog.scope);
    const history = artistHistoryByKey[artistKey] ?? [];
    const idx = history.findIndex((h) => h.id === entryId);
    if (idx < 0) return;

    const target = history[idx];
    const remainingHistory = history.slice(0, idx);

    setOverrides(target.overridesBefore);
    setOverridesEditedLocally(true);
    setSessionEdits(
      (target.sessionEditsBefore as Record<string, WorkbenchEditSnapshot> | undefined) ?? {}
    );
    setEditRevisions((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(prev)) next[k] = (next[k] ?? 0) + 1;
      return next;
    });
    if (target.selectionBefore?.selectedSeriesId !== undefined) {
      setSelectedSeriesId(target.selectionBefore.selectedSeriesId);
    }
    setArtistHistoryByKey((prev) => ({ ...prev, [artistKey]: remainingHistory }));
    setRedoStackByKey((prev) => ({ ...prev, [artistKey]: [] }));
    setPostMergeToast(null);

    persistCurationPatch({
      artist: catalog.query.trim(),
      scope: catalog.scope,
      artistKey,
      overrides: target.overridesBefore,
      scopedEntryIds: catalog.entries.map((e) => e.id),
      historyForArtist: remainingHistory,
    });
  };

  const handleRestoreDiskBackup = async (filename: string) => {
    setRestoringBackup(true);
    try {
      const res = await fetch('/api/curation/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename }),
      });
      if (!res.ok) return;
      await hydrateCurationState();
      await refreshCurationBackups();
      if (catalog?.query) {
        const ovRes = await fetch(
          `/api/artist/overrides?artist=${encodeURIComponent(catalog.query)}`
        );
        if (ovRes.ok) {
          const ovData = (await ovRes.json()) as {
            ok?: boolean;
            overrides?: ChapterGroupingOverrides;
          };
          if (ovData.ok && ovData.overrides) {
            setOverrides(ovData.overrides);
            setOverridesEditedLocally(true);
          }
        }
      }
    } finally {
      setRestoringBackup(false);
    }
  };

  const handleUnmergeSeries = (series: ArtistSeriesGroup, mode: UnmergeMode) => {
    if (!catalog) return;
    const modeLabel =
      mode === 'restore-snapshot'
        ? `Restored previous grouping for "${series.baseTitle}"`
        : mode === 'return-auto'
          ? `Returned "${series.baseTitle}" to automatic grouping`
          : `Separated "${series.baseTitle}" into ${series.chapters.length} individual works`;

    commitCuration(modeLabel, () => {
      const computed = computeUnmergeAction(overrides, series, mode, currentArtistHistory);
      return {
        nextOverrides: computed.nextOverrides,
        affectedOldSeriesIds: new Set([series.id]),
        affectedMemberIds: series.chapters.map((c) => c.entryId),
        clearHydratedSeriesIds: [series.id],
        restoredSessionEdits: computed.restoredSessionEdits as
          | Record<string, WorkbenchEditSnapshot>
          | undefined,
        resetMergeSelection: true,
      };
    });
    setUnmergeTargetSeries(null);
  };

  const handleMergeEntryIds = (
    entryIdsToCombine: string[],
    customLabel?: string,
    openDrawerAfter = true
  ) => {
    if (!catalog) return;
    const uniqueIncoming = Array.from(new Set(entryIdsToCombine));
    if (uniqueIncoming.length < 2) return;

    const incomingSet = new Set(uniqueIncoming);
    const touchedSeries = seriesGroups.filter((g) =>
      g.chapters.some((c) => incomingSet.has(c.entryId))
    );
    const affectedOldSeriesIds = new Set(touchedSeries.map((g) => g.id));
    const mergedBucket = new Set<string>(uniqueIncoming);
    const remainingGroups: string[][] = [];

    for (const existingGroup of overrides.forcedMerges) {
      const overlaps = existingGroup.some((id) => incomingSet.has(id));
      if (overlaps) {
        existingGroup.forEach((id) => mergedBucket.add(id));
      } else {
        remainingGroups.push(existingGroup);
      }
    }

    const combinedArray = Array.from(mergedBucket);
    const nextOverrides: ChapterGroupingOverrides = {
      ...overrides,
      forcedMerges: [...remainingGroups, combinedArray],
      forcedSplits: overrides.forcedSplits.filter((id) => !mergedBucket.has(id)),
    };

    const previewGroups = groupEntriesIntoSeries(catalog.entries, nextOverrides);
    const createdSeries = previewGroups.find((g) =>
      g.chapters.some((ch) => mergedBucket.has(ch.entryId))
    );
    const targetTitle = createdSeries?.baseTitle || touchedSeries[0]?.baseTitle || 'Series';
    const label =
      customLabel ||
      `Merged ${Math.max(2, touchedSeries.length)} series into "${targetTitle}"`;

    commitCuration(label, () => ({
      nextOverrides,
      affectedOldSeriesIds,
      affectedMemberIds: combinedArray,
      clearHydratedSeriesIds: Array.from(affectedOldSeriesIds),
      nextSelectedSeriesId: createdSeries?.id,
      mergedCount: Math.max(2, touchedSeries.length),
      targetTitle,
      resetMergeSelection: true,
    }));

    if (createdSeries && openDrawerAfter) {
      setDrawerOpen(true);
    }
  };

  const handleMergeSelectedRows = () => {
    if (selectedMergeSeriesIds.length < 2) return;
    setMergeWindowOpen(true);
  };

  const handleCoverMergeClick = (series: ArtistSeriesGroup) => {
    setBatchSelectMode(false);
    setSelectedBatchIds([]);
    if (!mergeSelectMode) {
      setMergeSelectMode(true);
      setSelectedMergeSeriesIds([series.id]);
      return;
    }
    setSelectedMergeSeriesIds((prev) =>
      prev.includes(series.id) ? prev.filter((id) => id !== series.id) : [...prev, series.id]
    );
  };

  const handleSelectSimilar = (series: ArtistSeriesGroup) => {
    const similar = findSimilarSeries(series, seriesGroups, 12);
    const ids = [series.id, ...similar.map((s) => s.series.id)];
    setBatchSelectMode(false);
    setSelectedBatchIds([]);
    setMergeSelectMode(true);
    setSelectedMergeSeriesIds(Array.from(new Set(ids)));
  };

  const handleSelectSameBaseTitle = (series: ArtistSeriesGroup) => {
    const matching = findSeriesWithSameBaseTitle(series, seriesGroups);
    const ids = matching.map((s) => s.id);
    setBatchSelectMode(false);
    setSelectedBatchIds([]);
    setMergeSelectMode(true);
    setSelectedMergeSeriesIds(Array.from(new Set(ids)));
  };

  const handleDragMergeDrop = (sourceSeriesId: string, targetSeriesId: string) => {
    if (sourceSeriesId === targetSeriesId) return;
    const src = seriesGroups.find((g) => g.id === sourceSeriesId);
    const dst = seriesGroups.find((g) => g.id === targetSeriesId);
    if (!src || !dst) return;
    const combined = [...dst.chapters.map((c) => c.entryId), ...src.chapters.map((c) => c.entryId)];
    handleMergeEntryIds(
      combined,
      `Merged "${src.baseTitle}" into "${dst.baseTitle}"`,
      false
    );
  };

  const handlePullRelatedSeries = (
    currentSeries: ArtistSeriesGroup,
    candidateSeries: ArtistSeriesGroup
  ) => {
    const combined = [
      ...currentSeries.chapters.map((c) => c.entryId),
      ...candidateSeries.chapters.map((c) => c.entryId),
    ];
    handleMergeEntryIds(
      combined,
      `Pulled "${candidateSeries.baseTitle}" into "${currentSeries.baseTitle}"`,
      true
    );
  };

  const handleApplyMergeWindow = (lanes: MergeSeriesLane[]) => {
    if (!catalog) return;
    const keptLanes = lanes.filter((l) => l.disposition !== 'delete' && l.chapters.length > 0);
    const targetTitle = keptLanes[0]?.customTitle || keptLanes[0]?.baseTitle || 'Series';
    const label =
      keptLanes.length === 1
        ? `Merged ${lanes.length} series into "${targetTitle}"`
        : `Reorganized ${lanes.length} series in Merge Studio`;

    commitCuration(label, () => {
      const { nextOverrides, primaryAnchorEntryId } = applyMergeWindowPlan(overrides, lanes);
      const previewGroups = groupEntriesIntoSeries(catalog.entries, nextOverrides);
      const keptSeries = primaryAnchorEntryId
        ? previewGroups.find((g) => g.chapters.some((ch) => ch.entryId === primaryAnchorEntryId))
        : undefined;
      return {
        nextOverrides,
        affectedOldSeriesIds: new Set(lanes.map((l) => l.id)),
        affectedMemberIds: lanes.flatMap((l) => l.chapters.map((c) => c.entryId)),
        clearHydratedSeriesIds: lanes.map((l) => l.id),
        nextSelectedSeriesId: keptSeries?.id,
        mergedCount: lanes.length,
        targetTitle,
        resetMergeSelection: true,
      };
    });
  };

  const handleRestoreDiscarded = () => {
    if (!catalog || discardedEntryCount === 0) return;
    commitCuration(`Restored ${discardedEntryCount} discarded chapter(s)`, () => ({
      nextOverrides: restoreDiscardedEntries(overrides),
      affectedMemberIds: overrides.discardedEntryIds,
    }));
  };

  const handleSplitChapter = (entryId: string) => {
    if (!catalog) return;
    const currentSeries = seriesGroups.find((g) => g.id === selectedSeriesId);
    const splitCh = currentSeries?.chapters.find((c) => c.entryId === entryId);
    const chLabel = splitCh?.chapterLabel || splitCh?.entry.displayTitle || 'chapter';
    const siblingEntryId = currentSeries?.chapters.find((c) => c.entryId !== entryId)?.entryId;

    commitCuration(`Split "${chLabel}" out into standalone series`, () => {
      const nextForcedMerges = overrides.forcedMerges
        .map((group) => group.filter((id) => id !== entryId))
        .filter((group) => group.length >= 2);
      const nextForcedSplits = Array.from(new Set([...overrides.forcedSplits, entryId]));
      const nextOverrides: ChapterGroupingOverrides = {
        ...overrides,
        forcedMerges: nextForcedMerges,
        forcedSplits: nextForcedSplits,
      };
      const previewGroups = groupEntriesIntoSeries(catalog.entries, nextOverrides);
      const parentGroup = siblingEntryId
        ? previewGroups.find((g) => g.chapters.some((c) => c.entryId === siblingEntryId))
        : undefined;
      const splitGroup = previewGroups.find((g) => g.chapters.some((c) => c.entryId === entryId));
      return {
        nextOverrides,
        affectedOldSeriesIds: currentSeries ? new Set([currentSeries.id]) : undefined,
        affectedMemberIds: currentSeries ? currentSeries.chapters.map((c) => c.entryId) : [entryId],
        nextSelectedSeriesId: parentGroup?.id ?? splitGroup?.id,
      };
    });
  };

  const handleBorderlineDecision = (
    candidate: BorderlineLinkCandidate,
    decision: BorderlineLinkDecision
  ) => {
    if (!catalog) return;
    const affectedOldSeriesIds = new Set(
      seriesGroups
        .filter((g) =>
          g.chapters.some(
            (c) => c.entryId === candidate.leftEntryId || c.entryId === candidate.rightEntryId
          )
        )
        .map((g) => g.id)
    );
    const label =
      decision === 'confirmed'
        ? `Confirmed link: "${candidate.leftTitle}" + "${candidate.rightTitle}"`
        : `Kept separate: "${candidate.leftTitle}" / "${candidate.rightTitle}"`;

    commitCuration(label, () => ({
      nextOverrides: applyBorderlineLinkDecision(overrides, candidate, decision),
      affectedOldSeriesIds,
      affectedMemberIds: [candidate.leftEntryId, candidate.rightEntryId],
      scopedEntryIds: Array.from(
        new Set([
          ...catalog.entries.map((e) => e.id),
          candidate.leftEntryId,
          candidate.rightEntryId,
        ])
      ),
    }));
  };

  const handleBulkAcceptBorderlineAbove = (minScore: number) => {
    if (!catalog) return;
    const qualifying = borderlineLinks.filter(
      (c) => c.status === 'pending' && c.score >= minScore
    );
    if (qualifying.length === 0) return;

    commitCuration(
      `Accepted ${qualifying.length} link suggestion${qualifying.length === 1 ? '' : 's'} (≥ ${Math.round(minScore * 100)}%)`,
      () => {
        let workingOverrides = overrides;
        const touchedMemberIds = new Set<string>();
        for (const cand of qualifying) {
          workingOverrides = applyBorderlineLinkDecision(workingOverrides, cand, 'confirmed');
          touchedMemberIds.add(cand.leftEntryId);
          touchedMemberIds.add(cand.rightEntryId);
        }
        const affectedOldSeriesIds = new Set(
          seriesGroups
            .filter((g) => g.chapters.some((c) => touchedMemberIds.has(c.entryId)))
            .map((g) => g.id)
        );
        return {
          nextOverrides: workingOverrides,
          affectedOldSeriesIds,
          affectedMemberIds: Array.from(touchedMemberIds),
          clearHydratedSeriesIds: Array.from(affectedOldSeriesIds),
          mergedCount: qualifying.length,
        };
      }
    );
  };

  const handleBulkRejectBorderline = (candidatesToReject: BorderlineLinkCandidate[]) => {
    if (!catalog || candidatesToReject.length === 0) return;
    commitCuration(
      `Rejected ${candidatesToReject.length} link suggestion${candidatesToReject.length === 1 ? '' : 's'}`,
      () => {
        let workingOverrides = overrides;
        const touchedMemberIds = new Set<string>();
        for (const cand of candidatesToReject) {
          workingOverrides = applyBorderlineLinkDecision(workingOverrides, cand, 'rejected');
          touchedMemberIds.add(cand.leftEntryId);
          touchedMemberIds.add(cand.rightEntryId);
        }
        return {
          nextOverrides: workingOverrides,
          affectedMemberIds: Array.from(touchedMemberIds),
        };
      }
    );
  };

  const canOpenBorderlineInMergeWindow = (candidate: BorderlineLinkCandidate): boolean => {
    const leftSeries = seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === candidate.leftEntryId)
    );
    const rightSeries = seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === candidate.rightEntryId)
    );
    return Boolean(leftSeries && rightSeries && leftSeries.id !== rightSeries.id);
  };

  const handleOpenBorderlineInMergeWindow = (candidate: BorderlineLinkCandidate) => {
    const leftSeries = seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === candidate.leftEntryId)
    );
    const rightSeries = seriesGroups.find((g) =>
      g.chapters.some((c) => c.entryId === candidate.rightEntryId)
    );
    if (!leftSeries || !rightSeries || leftSeries.id === rightSeries.id) return;
    setSelectedMergeSeriesIds([leftSeries.id, rightSeries.id]);
    setMergeSelectMode(true);
    setMergeWindowOpen(true);
  };

  const handleBorderlineMoveChapter = (
    entryId: string,
    sourceSeriesId: string,
    targetSeriesId: string
  ) => {
    if (!catalog || sourceSeriesId === targetSeriesId) return;
    const sourceSeries = seriesGroups.find((g) => g.id === sourceSeriesId);
    const targetSeries = seriesGroups.find((g) => g.id === targetSeriesId);
    if (!sourceSeries || !targetSeries) return;

    commitCuration(`Moved chapter into "${targetSeries.baseTitle}"`, () => {
      const { lanes } = buildInitialMergeLanes([sourceSeries, targetSeries]);
      const movedLanes = moveChapterBetweenLanes(lanes, entryId, sourceSeries.id, targetSeries.id).map(
        (lane) =>
          lane.id === sourceSeries.id && lane.chapters.length === 0
            ? { ...lane, disposition: 'delete' as const }
            : lane
      );
      const { nextOverrides } = applyMergeWindowPlan(overrides, movedLanes);
      return {
        nextOverrides,
        affectedOldSeriesIds: new Set([sourceSeriesId, targetSeriesId]),
        affectedMemberIds: [
          ...sourceSeries.chapters.map((c) => c.entryId),
          ...targetSeries.chapters.map((c) => c.entryId),
        ],
        clearHydratedSeriesIds: [sourceSeriesId, targetSeriesId],
      };
    });
  };

  const handleBorderlineMergeWholeSeries = (
    leftSeriesId: string,
    rightSeriesId: string,
    candidate: BorderlineLinkCandidate
  ) => {
    if (!catalog) return;
    const leftSeries = seriesGroups.find((g) => g.id === leftSeriesId);
    const rightSeries = seriesGroups.find((g) => g.id === rightSeriesId);
    const combinedIds = Array.from(
      new Set([
        ...(leftSeries?.chapters.map((c) => c.entryId) ?? []),
        ...(rightSeries?.chapters.map((c) => c.entryId) ?? []),
        candidate.leftEntryId,
        candidate.rightEntryId,
      ])
    );
    if (combinedIds.length < 2) {
      handleBorderlineDecision(candidate, 'confirmed');
      return;
    }

    const targetTitle = leftSeries?.baseTitle || rightSeries?.baseTitle || 'Series';
    commitCuration(`Merged 2 series into "${targetTitle}"`, () => {
      const incomingSet = new Set(combinedIds);
      const mergedBucket = new Set<string>(combinedIds);
      const remainingGroups: string[][] = [];
      for (const existingGroup of overrides.forcedMerges) {
        if (existingGroup.some((id) => incomingSet.has(id))) {
          existingGroup.forEach((id) => mergedBucket.add(id));
        } else {
          remainingGroups.push(existingGroup);
        }
      }

      const baseOverrides: ChapterGroupingOverrides = {
        ...overrides,
        forcedMerges: [...remainingGroups, Array.from(mergedBucket)],
        forcedSplits: overrides.forcedSplits.filter((id) => !mergedBucket.has(id)),
      };
      const nextOverrides = applyBorderlineLinkDecision(baseOverrides, candidate, 'confirmed');
      return {
        nextOverrides,
        affectedOldSeriesIds: new Set([leftSeriesId, rightSeriesId]),
        affectedMemberIds: Array.from(mergedBucket),
        clearHydratedSeriesIds: [leftSeriesId, rightSeriesId],
        mergedCount: 2,
        targetTitle,
      };
    });
  };

  const handleResetOverrides = () => {
    if (!catalog) return;
    const currentAnchorId =
      seriesGroups.find((g) => g.id === selectedSeriesId)?.primaryChapterId || selectedId;

    commitCuration('Reset all manual grouping overrides', () => {
      const autoGroups = groupEntriesIntoSeries(catalog.entries, EMPTY_OVERRIDES);
      const matching = currentAnchorId
        ? autoGroups.find((g) => g.chapters.some((c) => c.entryId === currentAnchorId))
        : autoGroups[0];
      return {
        nextOverrides: EMPTY_OVERRIDES,
        scopedEntryIds: catalog.entries.map((entry) => entry.id),
        nextSelectedSeriesId: matching?.id ?? autoGroups[0]?.id ?? null,
        resetMergeSelection: true,
      };
    });
  };

  const handleSwitchViewMode = (nextMode: ViewMode) => {
    if (nextMode === viewMode) return;
    setMergeSelectMode(false);
    setSelectedMergeSeriesIds([]);
    setBatchSelectMode(false);
    setSelectedBatchIds([]);
    if (nextMode === 'flat') {
      const currentSeries = seriesGroups.find((g) => g.id === selectedSeriesId);
      const targetFlatId = currentSeries?.primaryChapterId || selectedId;
      if (targetFlatId) setSelectedId(targetFlatId);
      setSortMode((prev) => (prev === 'chapters' ? 'ready' : prev));
    } else {
      const parentSeries = selectedId
        ? seriesGroups.find((g) => g.chapters.some((c) => c.entryId === selectedId))
        : seriesGroups[0];
      if (parentSeries) {
        setSelectedSeriesId(parentSeries.id);
      }
    }
    setViewMode(nextMode);
  };

  const handleToggleBatchSelection = (id: string) => {
    setSelectedBatchIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectEntry = (entry: ArtistCatalogEntry) => {
    if (batchSelectMode) {
      if (isEntryExcluded(entry)) return;
      handleToggleBatchSelection(entry.id);
      return;
    }
    setSelectedId(entry.id);
    setDrawerTab('upload');
    setShowChapterSplitPanel(false);
    setShowRegenPanel(false);
    setDrawerOpen(true);
    if (!resolvedCache[entry.id]) {
      resolveEntryDeep(entry);
    }
  };

  const handleSelectSeries = (series: ArtistSeriesGroup) => {
    if (mergeSelectMode) {
      setSelectedMergeSeriesIds((prev) =>
        prev.includes(series.id) ? prev.filter((id) => id !== series.id) : [...prev, series.id]
      );
      return;
    }
    if (batchSelectMode) {
      if (isSeriesExcluded(series)) return;
      handleToggleBatchSelection(series.id);
      return;
    }
    setSelectedSeriesId(series.id);
    setDrawerTab('upload');
    setShowChapterSplitPanel(false);
    setShowRegenPanel(false);
    setDrawerOpen(true);
    // Persist mid-artist resume cursor so reopening resumes on this series
    if (catalog) {
      const memberKey = buildMemberSetKey(series.chapters.map((c) => c.entryId));
      updateArtistQueue({
        ...artistQueue,
        activeArtistName: catalog.query,
        lastSeriesKey: memberKey,
      });
    }
  };

  const selectedEntry = useMemo(() => {
    if (!catalog || !selectedId) return null;
    return catalog.entries.find((e) => e.id === selectedId) ?? null;
  }, [catalog, selectedId]);

  const selectedSeries = useMemo(() => {
    if (seriesGroups.length === 0) return null;
    return seriesGroups.find((g) => g.id === selectedSeriesId) ?? seriesGroups[0] ?? null;
  }, [seriesGroups, selectedSeriesId]);

  // Auto-hydrate DLsite-prioritized metadata whenever the upload drawer opens
  const activeAutoResolveTarget = useMemo<ArtistCatalogEntry | null>(() => {
    if (!drawerOpen) return null;
    if (viewMode === 'flat') return selectedEntry;
    if (!selectedSeries) return null;

    const primaryEntry =
      selectedSeries.chapters.find((c) => c.entryId === selectedSeries.primaryChapterId)?.entry ??
      selectedSeries.chapters[0]?.entry ??
      null;

    if (!primaryEntry) return null;

    const primaryCached = resolvedCache[primaryEntry.id]?.metadata;
    if (!primaryCached && !resolveErrors[primaryEntry.id]) {
      return primaryEntry;
    }

    const primaryHasDlsiteDesc = Boolean(
      primaryCached &&
        (primaryCached.description.english?.trim() || primaryCached.description.native?.trim()) &&
        (primaryCached.sourcerResponses?.some(
          (r) =>
            r.sourceName === 'dlsite' &&
            r.status === 'matched' &&
            Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
        ) ||
          (!primaryCached.sourcerResponses &&
            (primaryCached.identifiers.dlsiteId ||
              primaryCached.sourceUrls.some((s) => s.source === 'dlsite'))))
    );

    if (!primaryHasDlsiteDesc) {
      const dlsiteChapterEntry = selectedSeries.chapters.find(
        (c) =>
          c.entryId !== primaryEntry.id &&
          (c.entry.sources.includes('dlsite') || Boolean(c.entry.identifiers.dlsiteId)) &&
          !resolvedCache[c.entryId] &&
          !resolveErrors[c.entryId]
      )?.entry;
      if (dlsiteChapterEntry) return dlsiteChapterEntry;
    }

    return primaryEntry;
  }, [drawerOpen, viewMode, selectedEntry, selectedSeries, resolvedCache, resolveErrors]);

  useEffect(() => {
    if (
      activeAutoResolveTarget &&
      !resolvedCache[activeAutoResolveTarget.id] &&
      resolvingId !== activeAutoResolveTarget.id &&
      !resolveErrors[activeAutoResolveTarget.id]
    ) {
      resolveEntryDeep(activeAutoResolveTarget);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAutoResolveTarget?.id, drawerOpen]);

  const resolvedMetaById = useMemo(() => {
    const map: Record<string, CanonicalMetadata> = {};
    for (const [id, res] of Object.entries(resolvedCache)) {
      if (res?.metadata) map[id] = res.metadata;
    }
    return map;
  }, [resolvedCache]);

  const entryMissingById = useMemo(() => {
    const map = new Map<string, MissingInfoReport>();
    if (!catalog) return map;
    for (const entry of catalog.entries) {
      const editKey = getEntryEditKey(entry.id);
      const saved = sessionEdits[editKey];
      if (saved?.isDirty) {
        map.set(
          entry.id,
          auditWorkbenchMissingInfo({
            targetMode: saved.targetMode,
            existingMangaId: saved.existingMangaId,
            draft: saved.draft,
            chapters: saved.chapters,
            hasLocalCover: Boolean(saved.localCover),
            coverFailed: Boolean(failedCovers[entry.id]) && !saved.localCover,
          })
        );
      } else {
        const chapters = hydratedChaptersByKey[editKey] ?? buildInitialChaptersForEntry(entry);
        map.set(
          entry.id,
          auditCatalogEntryMissingInfo(
            entry,
            chapters,
            resolvedMetaById[entry.id],
            Boolean(failedCovers[entry.id])
          )
        );
      }
    }
    return map;
  }, [catalog, resolvedMetaById, failedCovers, sessionEdits, hydratedChaptersByKey]);

  const seriesMissingById = useMemo(() => {
    const map = new Map<string, MissingInfoReport>();
    for (const series of seriesGroups) {
      const editKey = getSeriesEditKey(series.id);
      const saved = sessionEdits[editKey];
      if (saved?.isDirty) {
        map.set(
          series.id,
          auditWorkbenchMissingInfo({
            targetMode: saved.targetMode,
            existingMangaId: saved.existingMangaId,
            draft: saved.draft,
            chapters: saved.chapters,
            hasLocalCover: Boolean(saved.localCover),
            coverFailed: Boolean(failedCovers[series.id]) && !saved.localCover,
          })
        );
      } else {
        const chapters = hydratedChaptersByKey[editKey] ?? buildInitialChaptersForSeries(series);
        map.set(
          series.id,
          auditSeriesMissingInfo(
            series,
            chapters,
            resolvedMetaById,
            Boolean(failedCovers[series.id])
          )
        );
      }
    }
    return map;
  }, [seriesGroups, resolvedMetaById, failedCovers, sessionEdits, hydratedChaptersByKey]);

  const matchesUploadFilter = (
    coverage: AcquisitionCoverage,
    badge: ResolvedUploadBadge,
    excluded: boolean
  ): boolean => {
    switch (uploadFilter) {
      case 'all':
        return true;
      case 'ready':
        return !excluded && coverage.ready && badge.state !== 'uploaded';
      case 'needs-source':
        return !excluded && coverage.missing > 0;
      case 'on-mangadot':
        return badge.state === 'existing' || badge.state === 'uploaded';
      case 'uploaded':
        return badge.state === 'uploaded';
      case 'excluded':
        return excluded;
    }
  };

  const matchesMissingFilter = (report: MissingInfoReport | undefined): boolean => {
    if (!showMissingOnly) return true;
    if (!report || !report.hasMissing) return false;
    if (missingKindFilter === 'all') return true;
    return Boolean(report.byKind[missingKindFilter]);
  };

  const filteredEntries = useMemo(() => {
    if (!catalog) return [];
    const q = deferredFilterText.trim().toLowerCase();

    const list = catalog.entries.filter((entry) => {
      const coverage = getEffectiveEntryCoverage(entry);
      const effectiveTitle = getEffectiveEntryTitle(entry);
      const badge = resolveUploadBadge(getRecordForTitle(entry.displayTitle));
      const excluded = isEntryExcluded(entry);
      if (!matchesUploadFilter(coverage, badge, excluded)) return false;
      if (!matchesMissingFilter(entryMissingById.get(entry.id))) return false;

      if (languageFilter !== 'all') {
        const targetCode = normalizeLangCode(languageFilter);
        const matchesLang = entry.languages.some(
          (l) => l === languageFilter || normalizeLangCode(l) === targetCode
        );
        if (!matchesLang) return false;
      }

      if (q) {
        const hay = [
          effectiveTitle,
          entry.displayTitle,
          entry.nativeTitle,
          entry.englishTitle,
          entry.identifiers.dlsiteId,
          entry.identifiers.ehGalleryId,
          entry.identifiers.mangaUpdatesId,
          entry.identifiers.nhentaiId,
          entry.identifiers.mangaDexId,
          entry.creators.circle,
          ...entry.creators.artists,
          ...entry.previewTags,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      const aTitle = getEffectiveEntryTitle(a);
      const bTitle = getEffectiveEntryTitle(b);
      if (sortMode === 'missing') {
        const aMiss = entryMissingById.get(a.id)?.count ?? 0;
        const bMiss = entryMissingById.get(b.id)?.count ?? 0;
        if (bMiss !== aMiss) return bMiss - aMiss;
        return aTitle.localeCompare(bTitle);
      }
      if (sortMode === 'title') {
        return aTitle.localeCompare(bTitle);
      }
      if (sortMode === 'newest') {
        return (
          (b.releaseDate || '').localeCompare(a.releaseDate || '') ||
          aTitle.localeCompare(bTitle)
        );
      }
      if (sortMode === 'oldest') {
        const aDate = a.releaseDate || '9999-99-99';
        const bDate = b.releaseDate || '9999-99-99';
        return aDate.localeCompare(bDate) || aTitle.localeCompare(bTitle);
      }
      const aCov = getEffectiveEntryCoverage(a).ready ? 1 : 0;
      const bCov = getEffectiveEntryCoverage(b).ready ? 1 : 0;
      if (bCov !== aCov) return bCov - aCov;
      return (
        (b.releaseDate || '').localeCompare(a.releaseDate || '') ||
        aTitle.localeCompare(bTitle)
      );
    });

    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    catalog,
    uploadFilter,
    showMissingOnly,
    missingKindFilter,
    entryMissingById,
    uploadRecords,
    excludedUploads,
    languageFilter,
    deferredFilterText,
    sortMode,
    sessionEdits,
  ]);

  // Per-series verification fingerprint, status (with staleness), probable complete editions, and 7-point preflight
  const seriesVerificationById = useMemo(() => {
    const map = new Map<
      string,
      {
        memberKey: string;
        fingerprint: string;
        statusInfo: ResolvedSeriesStatus;
        preflight: SeriesPreflightReport;
        probableCompleteEditions: ProbableCompleteEditionInfo[];
        isProbableCompleteEdition: boolean;
      }
    >();
    for (const series of seriesGroups) {
      const editKey = getSeriesEditKey(series.id);
      const saved = sessionEdits[editKey];
      const chapters = saved?.isDirty ? saved.chapters : getSeriesChapters(series);
      const splitBackups = saved?.splitBackups ?? [];
      const fingerprint = computeSeriesVerificationFingerprint(series, chapters, splitBackups);
      const excluded = isSeriesExcluded(series);
      const statusInfo = resolveSeriesStatusRecord(
        series,
        seriesStatuses,
        fingerprint,
        excluded
      );
      const intentionalIds = statusInfo.record?.intentionalCompleteEditionIds ?? [];
      const probableCompleteEditions = detectProbableCompleteEditions(
        series,
        chapters,
        splitBackups,
        intentionalIds
      );
      const preflight = evaluateSeriesPreflight({
        series,
        chapters,
        effectiveTitle: getEffectiveSeriesTitle(series),
        effectiveCoverUrl: getEffectiveSeriesCover(series),
        hasLocalCover: Boolean(saved?.localCover),
        missingReport: seriesMissingById.get(series.id),
        borderlineLinks,
        splitBackups,
        intentionalCompleteEditionIds: intentionalIds,
      });
      map.set(series.id, {
        memberKey: statusInfo.memberKey,
        fingerprint,
        statusInfo,
        preflight,
        probableCompleteEditions,
        isProbableCompleteEdition: probableCompleteEditions.some(
          (ce) => !ce.isSplit && !ce.isMarkedIntentional
        ),
      });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    seriesGroups,
    sessionEdits,
    hydratedChaptersByKey,
    seriesStatuses,
    excludedUploads,
    seriesMissingById,
    borderlineLinks,
    classificationRules,
    resolvedCache,
  ]);

  const artistCompletionStats = useMemo<ActiveArtistCompletionStats | null>(() => {
    if (!catalog || seriesGroups.length === 0) return null;
    let done = 0;
    let excluded = 0;
    let flagged = 0;
    let chaptersReady = 0;
    for (const series of seriesGroups) {
      const info = seriesVerificationById.get(series.id);
      const state = info?.statusInfo.state ?? 'todo';
      const isStale = Boolean(info?.statusInfo.isStale);
      if (state === 'excluded') {
        excluded += 1;
      } else if (state === 'done' && !isStale) {
        done += 1;
        chaptersReady += getEffectiveSeriesCoverage(series).sourced;
      } else if (state === 'needs_attention') {
        flagged += 1;
      }
    }
    const activeTotal = seriesGroups.length - excluded;
    return {
      total: seriesGroups.length,
      done,
      excluded,
      flagged,
      chaptersReady,
      allFinished: activeTotal > 0 && done >= activeTotal,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, seriesGroups, seriesVerificationById, sessionEdits, hydratedChaptersByKey]);

  // Persist artist progress ratio so artist history list shows checkmarks/progress across reloads
  useEffect(() => {
    if (!catalog || !artistCompletionStats || !currentArtistKey) return;
    const prev = artistProgressByKey[currentArtistKey];
    if (
      prev &&
      prev.total === artistCompletionStats.total &&
      prev.done === artistCompletionStats.done &&
      prev.excluded === artistCompletionStats.excluded &&
      prev.flagged === artistCompletionStats.flagged
    ) {
      return;
    }
    const nextRecord: ArtistProgressRecord = {
      query: catalog.query,
      scope: catalog.scope,
      total: artistCompletionStats.total,
      done: artistCompletionStats.done,
      excluded: artistCompletionStats.excluded,
      flagged: artistCompletionStats.flagged,
      updatedAt: new Date().toISOString(),
    };
    setArtistProgressByKey((p) => ({ ...p, [currentArtistKey]: nextRecord }));
    const timer = window.setTimeout(() => {
      persistCurationPatch({ artistProgressEntry: nextRecord });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [catalog, artistCompletionStats, currentArtistKey, artistProgressByKey, persistCurationPatch]);

  // Background prefetch of next artist in the queue once the current artist catalog settles
  useEffect(() => {
    if (!catalog || searching) return;
    const nextQueued = artistQueue.items.find(
      (item) =>
        item.status !== 'completed' &&
        normalizeArtistCurationKey(item.artistName, item.scope) !== currentArtistKey
    );
    if (!nextQueued) return;
    if (
      prefetchedArtistName &&
      normalizeArtistCurationKey(prefetchedArtistName, nextQueued.scope) ===
        normalizeArtistCurationKey(nextQueued.artistName, nextQueued.scope)
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      prefetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      prefetchAbortRef.current = ctrl;
      setPrefetchingArtistName(nextQueued.artistName);
      fetch('/api/artist/works', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          query: nextQueued.artistName,
          scope: nextQueued.scope,
          forceRefresh: false,
        }),
      })
        .then((res) => {
          if (res.ok && !ctrl.signal.aborted) {
            setPrefetchedArtistName(nextQueued.artistName);
          }
        })
        .catch(() => {
          // Non-fatal background prefetch error
        })
        .finally(() => {
          setPrefetchingArtistName((curr) =>
            curr === nextQueued.artistName ? null : curr
          );
        });
    }, 1500);

    return () => {
      window.clearTimeout(timer);
    };
  }, [catalog, searching, artistQueue.items, currentArtistKey, prefetchedArtistName]);

  const handleSetSeriesStatus = (
    series: ArtistSeriesGroup,
    nextState: SeriesCurationState,
    options?: { note?: string; acknowledgedChecks?: string[] }
  ) => {
    const info = seriesVerificationById.get(series.id);
    const memberIds = series.chapters.map((c) => c.entryId);
    const memberKey = info?.memberKey ?? buildMemberSetKey(memberIds);
    const prevRec = info?.statusInfo.record;

    if (nextState === 'excluded') {
      if (!isSeriesExcluded(series)) handleToggleExcludeSeries(series);
    } else if (isSeriesExcluded(series)) {
      handleToggleExcludeSeries(series);
    }

    const nextRec: SeriesStatusRecord = {
      memberIds,
      status: nextState,
      note: options?.note !== undefined ? options.note : prevRec?.note,
      verifiedFingerprint:
        nextState === 'done'
          ? info?.fingerprint ?? computeSeriesVerificationFingerprint(series, getSeriesChapters(series))
          : prevRec?.verifiedFingerprint,
      acknowledgedChecks:
        nextState === 'done'
          ? options?.acknowledgedChecks
          : prevRec?.acknowledgedChecks,
      intentionalCompleteEditionIds: prevRec?.intentionalCompleteEditionIds,
      updatedAt: new Date().toISOString(),
    };

    setSeriesStatuses((prev) => ({ ...prev, [memberKey]: nextRec }));
    persistCurationPatch({ seriesStatuses: { [memberKey]: nextRec } });
  };

  const handleMarkCompleteEditionsIntentional = (series: ArtistSeriesGroup) => {
    const info = seriesVerificationById.get(series.id);
    if (!info) return;
    const memberIds = series.chapters.map((c) => c.entryId);
    const memberKey = info.memberKey;
    const prevRec = info.statusInfo.record;
    const idsToMark = info.probableCompleteEditions.flatMap((ce) =>
      [ce.entryId, ce.chapterId].filter((v): v is string => Boolean(v))
    );
    const nextIntentional = Array.from(
      new Set([...(prevRec?.intentionalCompleteEditionIds ?? []), ...idsToMark])
    );
    const nextRec: SeriesStatusRecord = {
      memberIds,
      status: prevRec?.status && prevRec.status !== 'todo' ? prevRec.status : 'in_progress',
      note: prevRec?.note,
      verifiedFingerprint: prevRec?.verifiedFingerprint,
      acknowledgedChecks: prevRec?.acknowledgedChecks,
      intentionalCompleteEditionIds: nextIntentional,
      updatedAt: new Date().toISOString(),
    };
    setSeriesStatuses((prev) => ({ ...prev, [memberKey]: nextRec }));
    persistCurationPatch({ seriesStatuses: { [memberKey]: nextRec } });
  };

  const handleDoneAndNext = (series: ArtistSeriesGroup, acknowledgedChecks?: string[]) => {
    handleSetSeriesStatus(series, 'done', { acknowledgedChecks });
    const list = filteredSeriesGroups.length > 0 ? filteredSeriesGroups : seriesGroups;
    const currentIdx = list.findIndex((s) => s.id === series.id);
    const candidates = [
      ...list.slice(currentIdx + 1),
      ...list.slice(0, Math.max(0, currentIdx)),
    ];
    const nextUndone = candidates.find((s) => {
      if (s.id === series.id) return false;
      const v = seriesVerificationById.get(s.id);
      const st = v?.statusInfo.state ?? 'todo';
      return st !== 'excluded' && (st !== 'done' || Boolean(v?.statusInfo.isStale));
    });
    if (nextUndone) {
      setSelectedSeriesId(nextUndone.id);
      setShowChapterSplitPanel(false);
      setShowRegenPanel(false);
    } else {
      setDrawerOpen(false);
    }
  };

  const handleStepDrawerSeries = (delta: -1 | 1) => {
    const list = filteredSeriesGroups.length > 0 ? filteredSeriesGroups : seriesGroups;
    if (list.length === 0 || !selectedSeriesId) return;
    const idx = list.findIndex((s) => s.id === selectedSeriesId);
    if (idx < 0) return;
    const nextIdx = (idx + delta + list.length) % list.length;
    setSelectedSeriesId(list[nextIdx].id);
    setShowChapterSplitPanel(false);
    setShowRegenPanel(false);
  };

  const handleSaveClassificationRules = (nextRules: ClassificationRule[]) => {
    setClassificationRules(nextRules);
    persistCurationPatch({ classificationRules: nextRules });
  };

  const handleUpdateChaptersFromTable = (
    nextChapters: PipelineChapterDraft[],
    actionLabel: string
  ) => {
    if (!activeDrawerData) return;
    const editKey = activeDrawerData.editKey;
    const baseSnapshot: WorkbenchEditSnapshot = activeDrawerData.savedSnapshot ?? {
      draft: buildMangaDotDraftFromMetadata(activeDrawerData.metadata).draft,
      targetMode:
        activeDrawerData.badge.mangaId !== undefined ? 'existing-id' : 'create-new',
      existingMangaId:
        activeDrawerData.badge.mangaId !== undefined
          ? String(activeDrawerData.badge.mangaId)
          : '',
      chapters: activeDrawerData.chapters,
      splitBackups: [],
      localCover: null,
      isDirty: true,
    };
    handleSnapshotChange(editKey, {
      ...baseSnapshot,
      chapters: nextChapters,
      isDirty: true,
    });
    setEditRevisions((prev) => ({ ...prev, [editKey]: (prev[editKey] ?? 0) + 1 }));
    setRegenNoticeByKey((prev) => ({ ...prev, [editKey]: actionLabel }));
  };

  const handleSelectTitleFromPicker = (nextTitle: string) => {
    if (!activeDrawerData || !nextTitle.trim()) return;
    const editKey = activeDrawerData.editKey;
    const baseSnapshot: WorkbenchEditSnapshot = activeDrawerData.savedSnapshot ?? {
      draft: buildMangaDotDraftFromMetadata(activeDrawerData.metadata).draft,
      targetMode:
        activeDrawerData.badge.mangaId !== undefined ? 'existing-id' : 'create-new',
      existingMangaId:
        activeDrawerData.badge.mangaId !== undefined
          ? String(activeDrawerData.badge.mangaId)
          : '',
      chapters: activeDrawerData.chapters,
      splitBackups: [],
      localCover: null,
      isDirty: true,
    };
    handleSnapshotChange(editKey, {
      ...baseSnapshot,
      draft: { ...baseSnapshot.draft, title: nextTitle.trim() },
      isDirty: true,
    });
    setEditRevisions((prev) => ({ ...prev, [editKey]: (prev[editKey] ?? 0) + 1 }));
  };

  const handleSelectCoverFromPicker = (nextCoverUrl: string) => {
    if (!activeDrawerData || !nextCoverUrl.trim()) return;
    const editKey = activeDrawerData.editKey;
    const baseSnapshot: WorkbenchEditSnapshot = activeDrawerData.savedSnapshot ?? {
      draft: buildMangaDotDraftFromMetadata(activeDrawerData.metadata).draft,
      targetMode:
        activeDrawerData.badge.mangaId !== undefined ? 'existing-id' : 'create-new',
      existingMangaId:
        activeDrawerData.badge.mangaId !== undefined
          ? String(activeDrawerData.badge.mangaId)
          : '',
      chapters: activeDrawerData.chapters,
      splitBackups: [],
      localCover: null,
      isDirty: true,
    };
    handleSnapshotChange(editKey, {
      ...baseSnapshot,
      draft: { ...baseSnapshot.draft, coverUrl: nextCoverUrl.trim() },
      localCover: null,
      isDirty: true,
    });
    setEditRevisions((prev) => ({ ...prev, [editKey]: (prev[editKey] ?? 0) + 1 }));
  };

  // Artist Queue handlers
  const updateArtistQueue = (nextQueue: ArtistQueueState) => {
    setArtistQueue(nextQueue);
    persistCurationPatch({ artistQueue: nextQueue });
  };

  const handleAddQueueArtists = (names: string[], targetScope: ArtistSearchScope) => {
    const existingKeys = new Set(
      artistQueue.items.map((i) => normalizeArtistCurationKey(i.artistName, i.scope))
    );
    const now = new Date().toISOString();
    const added: ArtistQueueItem[] = names
      .map((n) => n.trim())
      .filter((n) => n.length >= 2 && !existingKeys.has(normalizeArtistCurationKey(n, targetScope)))
      .map((n) => {
        existingKeys.add(normalizeArtistCurationKey(n, targetScope));
        return {
          artistName: n,
          scope: targetScope,
          status: 'queued' as const,
        };
      });
    if (added.length === 0) return;
    updateArtistQueue({
      ...artistQueue,
      items: [...artistQueue.items, ...added],
      updatedAt: now,
    });
  };

  const handleSelectQueueArtist = (artistName: string, targetScope: ArtistSearchScope) => {
    const targetKey = normalizeArtistCurationKey(artistName, targetScope);
    const nextItems: ArtistQueueItem[] = artistQueue.items.map((item) =>
      normalizeArtistCurationKey(item.artistName, item.scope) === targetKey
        ? { ...item, status: item.status === 'completed' ? ('completed' as const) : ('active' as const) }
        : item
    );
    updateArtistQueue({
      ...artistQueue,
      activeArtistName: artistName,
      items: nextItems,
      updatedAt: new Date().toISOString(),
    });
    void runArtistSearch(artistName, targetScope);
  };

  const handleRemoveQueueArtist = (artistName: string) => {
    const targetLower = artistName.trim().toLowerCase();
    updateArtistQueue({
      ...artistQueue,
      items: artistQueue.items.filter(
        (i) => i.artistName.trim().toLowerCase() !== targetLower
      ),
      updatedAt: new Date().toISOString(),
    });
  };

  const handleClearCompletedQueue = () => {
    updateArtistQueue({
      ...artistQueue,
      items: artistQueue.items.filter((i) => i.status !== 'completed'),
      updatedAt: new Date().toISOString(),
    });
  };

  const handleMarkArtistCompleteAndNext = () => {
    const activeName = catalog?.query || queryInput;
    const activeScope = catalog?.scope ?? scope;
    const activeKey = normalizeArtistCurationKey(activeName, activeScope);
    const now = new Date().toISOString();

    let foundInQueue = false;
    const nextItems: ArtistQueueItem[] = artistQueue.items.map((item) => {
      if (normalizeArtistCurationKey(item.artistName, item.scope) === activeKey) {
        foundInQueue = true;
        return {
          ...item,
          status: 'completed' as const,
          completedAt: now,
          ...(artistCompletionStats
            ? {
                stats: {
                  total: artistCompletionStats.total,
                  done: artistCompletionStats.done,
                  excluded: artistCompletionStats.excluded,
                  flagged: artistCompletionStats.flagged,
                  chaptersReady: artistCompletionStats.chaptersReady,
                },
              }
            : {}),
        };
      }
      return item;
    });
    if (!foundInQueue && activeName.trim()) {
      nextItems.push({
        artistName: activeName.trim(),
        scope: activeScope,
        status: 'completed',
        completedAt: now,
      });
    }

    const nextPending = nextItems.find(
      (i) =>
        i.status !== 'completed' &&
        normalizeArtistCurationKey(i.artistName, i.scope) !== activeKey
    );

    if (artistCompletionStats && activeKey) {
      const progressRec: ArtistProgressRecord = {
        query: activeName.trim(),
        scope: activeScope,
        total: artistCompletionStats.total,
        done: artistCompletionStats.done,
        excluded: artistCompletionStats.excluded,
        flagged: artistCompletionStats.flagged,
        updatedAt: now,
      };
      setArtistProgressByKey((p) => ({ ...p, [activeKey]: progressRec }));
      persistCurationPatch({ artistProgressEntry: progressRec });
    }

    updateArtistQueue({
      items: nextItems,
      activeArtistName: nextPending?.artistName,
      lastSeriesKey: undefined,
      updatedAt: now,
    });

    if (nextPending) {
      void runArtistSearch(nextPending.artistName, nextPending.scope);
    }
  };

  // Marquee box-select handlers for grouped series grid (Shift+drag or drag while in mergeSelectMode)
  const handleGridMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode !== 'grouped' || displayLayout !== 'grid') return;
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button, input, a, select')) return;
    if (!e.shiftKey && !mergeSelectMode) return;
    const container = gridContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setMarqueeRect({ startX: x, startY: y, currentX: x, currentY: y });
  };

  const handleGridMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!marqueeRect) return;
    const container = gridContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    setMarqueeRect((prev) =>
      prev
        ? {
            ...prev,
            currentX: e.clientX - rect.left,
            currentY: e.clientY - rect.top,
          }
        : null
    );
  };

  const handleGridMouseUp = () => {
    if (!marqueeRect) return;
    const container = gridContainerRef.current;
    const minW = Math.abs(marqueeRect.currentX - marqueeRect.startX);
    const minH = Math.abs(marqueeRect.currentY - marqueeRect.startY);
    if (container && (minW > 12 || minH > 12)) {
      const containerRect = container.getBoundingClientRect();
      const left = containerRect.left + Math.min(marqueeRect.startX, marqueeRect.currentX);
      const right = containerRect.left + Math.max(marqueeRect.startX, marqueeRect.currentX);
      const top = containerRect.top + Math.min(marqueeRect.startY, marqueeRect.currentY);
      const bottom = containerRect.top + Math.max(marqueeRect.startY, marqueeRect.currentY);

      const hitIds: string[] = [];
      const nodes = container.querySelectorAll<HTMLElement>('[data-series-id]');
      nodes.forEach((node) => {
        const r = node.getBoundingClientRect();
        const intersects = !(r.right < left || r.left > right || r.bottom < top || r.top > bottom);
        if (intersects) {
          const sid = node.dataset.seriesId;
          if (sid) hitIds.push(sid);
        }
      });

      if (hitIds.length > 0) {
        setBatchSelectMode(false);
        setSelectedBatchIds([]);
        setMergeSelectMode(true);
        setSelectedMergeSeriesIds((prev) => Array.from(new Set([...prev, ...hitIds])));
      }
    }
    setMarqueeRect(null);
  };

  const filteredSeriesGroups = useMemo(() => {
    const q = deferredFilterText.trim().toLowerCase();

    const list = seriesGroups.filter((series) => {
      const coverage = getEffectiveSeriesCoverage(series);
      const effectiveTitle = getEffectiveSeriesTitle(series);
      const badge = resolveUploadBadge(getRecordForTitle(series.baseTitle));
      const excluded = isSeriesExcluded(series);
      if (!matchesUploadFilter(coverage, badge, excluded)) return false;
      if (!matchesMissingFilter(seriesMissingById.get(series.id))) return false;

      if (curationStatusFilter !== 'all') {
        const ver = seriesVerificationById.get(series.id);
        const st = ver?.statusInfo.state ?? 'todo';
        const isStale = Boolean(ver?.statusInfo.isStale);
        if (curationStatusFilter === 'stale') {
          if (!isStale) return false;
        } else if (curationStatusFilter === 'done') {
          if (st !== 'done' || isStale) return false;
        } else if (st !== curationStatusFilter) {
          return false;
        }
      }

      if (languageFilter !== 'all') {
        const targetCode = normalizeLangCode(languageFilter);
        const matchesLang = series.languages.some(
          (l) => l === languageFilter || normalizeLangCode(l) === targetCode
        );
        if (!matchesLang) return false;
      }

      if (q) {
        const hay = [
          effectiveTitle,
          series.baseTitle,
          series.nativeBaseTitle,
          series.creators.circle,
          ...series.creators.artists,
          ...series.mergedTags,
          ...series.chapters.flatMap((c) => [
            c.entry.displayTitle,
            c.entry.nativeTitle,
            c.entry.identifiers.dlsiteId,
            c.entry.identifiers.ehGalleryId,
            c.entry.identifiers.mangaUpdatesId,
            c.entry.identifiers.nhentaiId,
            c.entry.identifiers.mangaDexId,
          ]),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      const aTitle = getEffectiveSeriesTitle(a);
      const bTitle = getEffectiveSeriesTitle(b);
      if (sortMode === 'missing') {
        const aMiss = seriesMissingById.get(a.id)?.count ?? 0;
        const bMiss = seriesMissingById.get(b.id)?.count ?? 0;
        if (bMiss !== aMiss) return bMiss - aMiss;
        return aTitle.localeCompare(bTitle);
      }
      if (sortMode === 'title') {
        return aTitle.localeCompare(bTitle);
      }
      if (sortMode === 'chapters') {
        const aCh = getEffectiveSeriesCoverage(a).total;
        const bCh = getEffectiveSeriesCoverage(b).total;
        const chDiff = bCh - aCh;
        if (chDiff !== 0) return chDiff;
        return (
          (b.latestReleaseDate || b.releaseDate || '').localeCompare(
            a.latestReleaseDate || a.releaseDate || ''
          ) || aTitle.localeCompare(bTitle)
        );
      }
      if (sortMode === 'newest') {
        return (
          (b.latestReleaseDate || b.releaseDate || '').localeCompare(
            a.latestReleaseDate || a.releaseDate || ''
          ) || aTitle.localeCompare(bTitle)
        );
      }
      if (sortMode === 'oldest') {
        const aDate = a.releaseDate || '9999-99-99';
        const bDate = b.releaseDate || '9999-99-99';
        return aDate.localeCompare(bDate) || aTitle.localeCompare(bTitle);
      }
      const aCov = getEffectiveSeriesCoverage(a);
      const bCov = getEffectiveSeriesCoverage(b);
      const aScore = aCov.ready ? 2 : aCov.sourced > 0 ? 1 : 0;
      const bScore = bCov.ready ? 2 : bCov.sourced > 0 ? 1 : 0;
      if (bScore !== aScore) return bScore - aScore;
      return (
        bCov.total - aCov.total ||
        (b.latestReleaseDate || b.releaseDate || '').localeCompare(
          a.latestReleaseDate || a.releaseDate || ''
        ) ||
        aTitle.localeCompare(bTitle)
      );
    });

    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    seriesGroups,
    uploadFilter,
    showMissingOnly,
    missingKindFilter,
    seriesMissingById,
    uploadRecords,
    excludedUploads,
    languageFilter,
    deferredFilterText,
    sortMode,
    sessionEdits,
    curationStatusFilter,
    seriesVerificationById,
  ]);

  const catalogMetrics = useMemo(() => {
    const emptyKindCounts: Record<MissingInfoKind, number> = {
      scanlator: 0,
      description: 0,
      source: 0,
      cover: 0,
      creators: 0,
      tags: 0,
      title: 0,
    };

    if (!catalog) {
      return {
        totalItems: 0,
        multiChapterCount: 0,
        readyCount: 0,
        needsSourceCount: 0,
        excludedCount: 0,
        missingInfoCount: 0,
        missingKindCounts: emptyKindCounts,
        onMangaDotCount: 0,
        uploadedCount: 0,
      };
    }

    const items =
      viewMode === 'grouped'
        ? seriesGroups.map((s) => ({
            title: s.baseTitle,
            coverage: getEffectiveSeriesCoverage(s),
            missing: seriesMissingById.get(s.id),
            excluded: isSeriesExcluded(s),
            multi: s.isMultiChapter || getEffectiveSeriesCoverage(s).total > 1,
          }))
        : catalog.entries.map((e) => ({
            title: e.displayTitle,
            coverage: getEffectiveEntryCoverage(e),
            missing: entryMissingById.get(e.id),
            excluded: isEntryExcluded(e),
            multi: getEffectiveEntryCoverage(e).total > 1,
          }));

    let readyCount = 0;
    let needsSourceCount = 0;
    let excludedCount = 0;
    let missingInfoCount = 0;
    let onMangaDotCount = 0;
    let uploadedCount = 0;
    let multiChapterCount = 0;
    const missingKindCounts: Record<MissingInfoKind, number> = { ...emptyKindCounts };

    for (const item of items) {
      if (item.multi) multiChapterCount += 1;
      if (item.excluded) excludedCount += 1;
      const badge = resolveUploadBadge(getRecordForTitle(item.title));
      if (badge.state === 'uploaded') {
        uploadedCount += 1;
        onMangaDotCount += 1;
      } else if (badge.state === 'existing') {
        onMangaDotCount += 1;
      }
      if (!item.excluded && item.coverage.ready && badge.state !== 'uploaded') readyCount += 1;
      if (!item.excluded && item.coverage.missing > 0) needsSourceCount += 1;
      if (item.missing?.hasMissing) {
        missingInfoCount += 1;
        for (const m of item.missing.items) {
          missingKindCounts[m.kind] += 1;
        }
      }
    }

    return {
      totalItems: items.length,
      multiChapterCount,
      readyCount,
      needsSourceCount,
      excludedCount,
      missingInfoCount,
      missingKindCounts,
      onMangaDotCount,
      uploadedCount,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    catalog,
    viewMode,
    seriesGroups,
    seriesMissingById,
    entryMissingById,
    uploadRecords,
    excludedUploads,
    sessionEdits,
    hydratedChaptersByKey,
    resolvedCache,
  ]);

  // Active drawer target data for MangaDotUploadWorkbench
  const activeDrawerData = useMemo(() => {
    if (!drawerOpen) return null;

    if (viewMode === 'grouped' && selectedSeries) {
      const metadata = buildSeriesCanonicalMetadata(selectedSeries, resolvedCache);
      const editKey = getSeriesEditKey(selectedSeries.id);
      const chapters = getSeriesChapters(selectedSeries);
      const savedSnapshot = sessionEdits[editKey] ?? null;
      const isDirty = Boolean(savedSnapshot?.isDirty);
      const recordKey = normalizeTitleRecordKey(selectedSeries.baseTitle);
      const badge = resolveUploadBadge(recordKey ? uploadRecords[recordKey] : undefined);
      const defaultTitle =
        metadata.title.english || metadata.title.display || selectedSeries.baseTitle;
      return {
        editKey,
        savedSnapshot,
        isDirty,
        title: (isDirty && savedSnapshot?.draft.title.trim()) || defaultTitle,
        subtitle:
          selectedSeries.creators.circle ||
          selectedSeries.creators.artists.join(', ') ||
          'Unknown creator',
        artistHint: selectedSeries.creators.artists[0],
        circleHint: selectedSeries.creators.circle,
        recordKey,
        badge,
        metadata,
        chapters,
        effectiveChapters: isDirty && savedSnapshot ? savedSnapshot.chapters : chapters,
        missingReport: seriesMissingById.get(selectedSeries.id),
        excluded: isSeriesExcluded(selectedSeries),
        series: selectedSeries,
        primaryEntry:
          selectedSeries.chapters.find((c) => c.entryId === selectedSeries.primaryChapterId)
            ?.entry ?? selectedSeries.chapters[0]?.entry ?? null,
      };
    }

    if (viewMode === 'flat' && selectedEntry) {
      const metadata =
        resolvedCache[selectedEntry.id]?.metadata ?? buildFallbackMetadata(selectedEntry);
      const editKey = getEntryEditKey(selectedEntry.id);
      const chapters = getEntryChapters(selectedEntry);
      const savedSnapshot = sessionEdits[editKey] ?? null;
      const isDirty = Boolean(savedSnapshot?.isDirty);
      const recordKey = normalizeTitleRecordKey(selectedEntry.displayTitle);
      const badge = resolveUploadBadge(recordKey ? uploadRecords[recordKey] : undefined);
      const defaultTitle =
        metadata.title.english || metadata.title.display || selectedEntry.displayTitle;
      return {
        editKey,
        savedSnapshot,
        isDirty,
        title: (isDirty && savedSnapshot?.draft.title.trim()) || defaultTitle,
        subtitle:
          selectedEntry.creators.circle ||
          selectedEntry.creators.artists.join(', ') ||
          'Unknown creator',
        artistHint: selectedEntry.creators.artists[0],
        circleHint: selectedEntry.creators.circle,
        recordKey,
        badge,
        metadata,
        chapters,
        effectiveChapters: isDirty && savedSnapshot ? savedSnapshot.chapters : chapters,
        missingReport: entryMissingById.get(selectedEntry.id),
        excluded: isEntryExcluded(selectedEntry),
        series: null,
        primaryEntry: selectedEntry,
      };
    }

    return null;
  }, [
    drawerOpen,
    viewMode,
    selectedSeries,
    selectedEntry,
    resolvedCache,
    uploadRecords,
    excludedUploads,
    seriesMissingById,
    entryMissingById,
    sessionEdits,
    hydratedChaptersByKey,
  ]);

  const handleApplySelectiveRegen = (result: SelectiveRegenResultPayload) => {
    if (!activeDrawerData) return;
    const { editKey, savedSnapshot, metadata, chapters, badge, primaryEntry } = activeDrawerData;

    // Cache the regenerated canonical metadata so Metadata Sources tab updates immediately
    if (primaryEntry) {
      setResolvedCache((prev) => ({
        ...prev,
        [primaryEntry.id]: {
          metadata: result.metadata,
          durationMs: result.durationMs,
        },
      }));
    }

    // Determine current base draft & chapters (from saved session edits or initial metadata)
    let baseDraft = savedSnapshot?.draft;
    if (!baseDraft) {
      const built = buildMangaDotDraftFromMetadata(metadata).draft;
      if (!built.scanlator.trim()) {
        const inferred = chapters.find((c) => c.scanlationGroup.trim())?.scanlationGroup;
        if (inferred) built.scanlator = inferred;
      }
      baseDraft = built;
    }
    const baseChapters = savedSnapshot?.chapters ?? chapters;

    const regeneratedDraft = buildMangaDotDraftFromMetadata(result.metadata).draft;
    const draftMerge = mergeDraftWithRegenerated(baseDraft, regeneratedDraft, result.mergeMode);
    const chapterMerge = result.autoFindChapters
      ? mergeDiscoveredChapters(baseChapters, result.discoveredChapters)
      : {
          chapters: baseChapters,
          attachedCount: 0,
          addedCount: 0,
          skippedDuplicates: 0,
        };

    const nextDraft = { ...draftMerge.draft };
    if (!nextDraft.scanlator.trim()) {
      const inferred = chapterMerge.chapters.find((c) => c.scanlationGroup.trim())?.scanlationGroup;
      if (inferred) nextDraft.scanlator = inferred;
    }

    const nextSnapshot: WorkbenchEditSnapshot = {
      draft: nextDraft,
      targetMode:
        savedSnapshot?.targetMode ?? (badge.mangaId !== undefined ? 'existing-id' : 'create-new'),
      existingMangaId:
        savedSnapshot?.existingMangaId ??
        (badge.mangaId !== undefined ? String(badge.mangaId) : ''),
      chapters: chapterMerge.chapters,
      localCover: savedSnapshot?.localCover ?? null,
      isDirty: true,
    };

    setSessionEdits((prev) => ({
      ...prev,
      [editKey]: nextSnapshot,
    }));
    setEditRevisions((prev) => ({
      ...prev,
      [editKey]: (prev[editKey] ?? 0) + 1,
    }));

    const matchedCount = result.metadata.sourcerResponses.filter(
      (r) => r.status === 'matched'
    ).length;
    const summaryParts: string[] = [
      `Matched ${matchedCount}/${result.enabledSources.length} source${result.enabledSources.length === 1 ? '' : 's'}`,
      draftMerge.updatedFields.length > 0
        ? `updated ${draftMerge.updatedFields.length} field${draftMerge.updatedFields.length === 1 ? '' : 's'} (${result.mergeMode === 'fill-missing' ? 'fill missing' : 'overwrite'})`
        : 'metadata unchanged',
    ];
    if (result.autoFindChapters) {
      const chParts: string[] = [];
      if (chapterMerge.attachedCount > 0) chParts.push(`attached ${chapterMerge.attachedCount}`);
      if (chapterMerge.addedCount > 0) chParts.push(`added ${chapterMerge.addedCount}`);
      if (chParts.length > 0) {
        summaryParts.push(`chapters: ${chParts.join(', ')}`);
      } else if (chapterMerge.skippedDuplicates > 0) {
        summaryParts.push('all found chapters already linked');
      } else {
        summaryParts.push('no new chapters found');
      }
    }

    setRegenNoticeByKey((prev) => ({
      ...prev,
      [editKey]: summaryParts.join(' · '),
    }));
    setShowRegenPanel(false);
  };

  const handleDrawerJobUpdate = (job: PipelineJobState) => {
    if (!activeDrawerData?.recordKey) return;
    const key = activeDrawerData.recordKey;
    const now = new Date().toISOString();

    if (job.mangaId !== undefined && job.mangaId !== null) {
      const uploadedChapters = job.chapters.filter((ch) => ch.stage === 'uploaded').length;
      const isUploaded =
        job.status === 'completed' || (job.status === 'partial' && uploadedChapters > 0);
      const resolvedUrl =
        job.mangaUrl || `https://mangadot.net/manga/${encodeURIComponent(String(job.mangaId))}`;

      updateUploadRecords((prev) => {
        const existing = prev[key];
        return {
          ...prev,
          [key]: {
            seriesId: key,
            presenceChecked: true,
            mangaDotMatch: existing?.mangaDotMatch ?? {
              id: job.mangaId!,
              title: activeDrawerData.title,
              url: resolvedUrl,
            },
            uploadedMangaId: isUploaded ? job.mangaId : existing?.uploadedMangaId,
            uploadedMangaUrl: isUploaded ? resolvedUrl : existing?.uploadedMangaUrl,
            uploadedChaptersCount: isUploaded ? uploadedChapters : existing?.uploadedChaptersCount,
            lastJobStatus: job.status,
            updatedAt: now,
          },
        };
      });
    }
  };

  const syncBatchIntoUploadRecords = (batch: CatalogBatchState) => {
    const itemsWithManga = batch.items.filter(
      (item) => item.recordKey && item.mangaId !== undefined && item.mangaId !== null
    );
    if (itemsWithManga.length === 0) return;

    const now = new Date().toISOString();
    updateUploadRecords((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of itemsWithManga) {
        const key = item.recordKey;
        const existing = next[key];
        const isUploaded =
          item.stage === 'completed' ||
          (item.stage === 'partial' && item.chaptersUploaded > 0);
        const resolvedUrl =
          item.mangaUrl ||
          `https://mangadot.net/manga/${encodeURIComponent(String(item.mangaId))}`;
        const mappedStatus: PipelineJobState['status'] =
          item.stage === 'completed'
            ? 'completed'
            : item.stage === 'partial'
              ? 'partial'
              : item.stage === 'failed'
                ? 'failed'
                : item.stage === 'cancelled'
                  ? 'cancelled'
                  : 'running';

        if (
          existing?.uploadedMangaId === (isUploaded ? item.mangaId : existing?.uploadedMangaId) &&
          existing?.uploadedChaptersCount ===
            (isUploaded ? item.chaptersUploaded : existing?.uploadedChaptersCount) &&
          existing?.lastJobStatus === mappedStatus &&
          existing?.mangaDotMatch?.id === item.mangaId
        ) {
          continue;
        }

        changed = true;
        next[key] = {
          seriesId: key,
          presenceChecked: true,
          mangaDotMatch: existing?.mangaDotMatch ?? {
            id: item.mangaId!,
            title: item.title,
            url: resolvedUrl,
          },
          uploadedMangaId: isUploaded ? item.mangaId : existing?.uploadedMangaId,
          uploadedMangaUrl: isUploaded ? resolvedUrl : existing?.uploadedMangaUrl,
          uploadedChaptersCount: isUploaded
            ? item.chaptersUploaded
            : existing?.uploadedChaptersCount,
          lastJobStatus: mappedStatus,
          updatedAt: now,
        };
      }
      return changed ? next : prev;
    });
  };

  useEffect(() => {
    if (!activeBatch || activeBatch.status !== 'running') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/pipeline/batch/${encodeURIComponent(activeBatch.batchId)}`
        );
        const data = (await res.json()) as { ok?: boolean; batch?: CatalogBatchState };
        if (!cancelled && res.ok && data.batch) {
          setActiveBatch(data.batch);
          syncBatchIntoUploadRecords(data.batch);
        }
      } catch {
        // Retry on next polling tick
      }
    };
    const timer = window.setInterval(poll, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBatch?.batchId, activeBatch?.status]);

  const batchItemById = useMemo(() => {
    const map = new Map<string, CatalogBatchItemState>();
    if (!activeBatch) return map;
    for (const item of activeBatch.items) {
      map.set(item.itemId, item);
    }
    return map;
  }, [activeBatch]);

  const visibleReadyBatchIds = useMemo(() => {
    if (viewMode === 'grouped') {
      return filteredSeriesGroups
        .filter((s) => {
          if (isSeriesExcluded(s)) return false;
          const cov = getEffectiveSeriesCoverage(s);
          const badge = resolveUploadBadge(getRecordForTitle(s.baseTitle));
          return cov.sourced > 0 && badge.state !== 'uploaded';
        })
        .map((s) => s.id);
    }
    return filteredEntries
      .filter((e) => {
        if (isEntryExcluded(e)) return false;
        const cov = getEffectiveEntryCoverage(e);
        const badge = resolveUploadBadge(getRecordForTitle(e.displayTitle));
        return cov.sourced > 0 && badge.state !== 'uploaded';
      })
      .map((e) => e.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, filteredSeriesGroups, filteredEntries, uploadRecords, excludedUploads, sessionEdits]);

  const visibleSourcedBatchIds = useMemo(() => {
    if (viewMode === 'grouped') {
      return filteredSeriesGroups
        .filter((s) => !isSeriesExcluded(s) && getEffectiveSeriesCoverage(s).sourced > 0)
        .map((s) => s.id);
    }
    return filteredEntries
      .filter((e) => !isEntryExcluded(e) && getEffectiveEntryCoverage(e).sourced > 0)
      .map((e) => e.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, filteredSeriesGroups, filteredEntries, excludedUploads, sessionEdits]);

  const visibleDoneNotUploadedBatchIds = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    return filteredSeriesGroups
      .filter((s) => {
        if (isSeriesExcluded(s)) return false;
        const cov = getEffectiveSeriesCoverage(s);
        const badge = resolveUploadBadge(getRecordForTitle(s.baseTitle));
        const ver = seriesVerificationById.get(s.id);
        return (
          cov.sourced > 0 &&
          badge.state !== 'uploaded' &&
          ver?.statusInfo.state === 'done' &&
          !ver?.statusInfo.isStale
        );
      })
      .map((s) => s.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewMode,
    filteredSeriesGroups,
    uploadRecords,
    excludedUploads,
    sessionEdits,
    seriesVerificationById,
  ]);

  const handleStartBatchUpload = async (
    overrideIds?: string[],
    options?: { bypassPublishGate?: boolean }
  ) => {
    if (!catalog || startingBatch) return;
    const targetIds = overrideIds ?? selectedBatchIds;
    if (targetIds.length === 0) {
      setBatchError('Select at least one work with a gallery source to upload.');
      return;
    }

    // Publish Gate: warn with explicit confirmation if any selected series is not verified Done (or is stale)
    if (viewMode === 'grouped' && !options?.bypassPublishGate) {
      const unverifiedItems: PublishGateUnverifiedItem[] = [];
      const doneIds: string[] = [];
      for (const id of targetIds) {
        const series = seriesGroups.find((g) => g.id === id);
        if (!series || isSeriesExcluded(series)) continue;
        const ver = seriesVerificationById.get(series.id);
        const st = ver?.statusInfo.state ?? 'todo';
        const isStale = Boolean(ver?.statusInfo.isStale);
        if (st === 'done' && !isStale) {
          doneIds.push(id);
        } else {
          unverifiedItems.push({
            id: series.id,
            title: getEffectiveSeriesTitle(series),
            state: st,
            isStale,
            reason: isStale
              ? 'Series changed since last Done verification'
              : st === 'needs_attention'
                ? ver?.statusInfo.record?.note || 'Flagged as Needs attention'
                : ver?.preflight.failingChecks.length
                  ? `${ver.preflight.failingChecks.length} preflight check(s) failing`
                  : `Currently marked ${st.replace('_', ' ')}`,
          });
        }
      }
      if (unverifiedItems.length > 0) {
        setPublishGatePending({
          targetIds,
          doneIds,
          unverifiedItems,
        });
        return;
      }
    }

    setBatchError(null);
    const payloadItems: Array<Record<string, unknown>> = [];
    let skippedUnsourced = 0;
    let skippedExcluded = 0;

    for (const id of targetIds) {
      if (viewMode === 'grouped') {
        const series = seriesGroups.find((g) => g.id === id);
        if (!series) continue;
        if (isSeriesExcluded(series)) {
          skippedExcluded += 1;
          continue;
        }
        const seriesEditKey = getSeriesEditKey(series.id);
        const savedEdit = sessionEdits[seriesEditKey];
        const isEdited = Boolean(savedEdit?.isDirty);
        const excludedChapterIds = new Set(
          series.chapters.filter((ch) => isEntryExcluded(ch.entry)).map((ch) => `ch-${ch.entryId}`)
        );
        const rawChapters =
          isEdited && savedEdit
            ? savedEdit.chapters
            : hydratedChaptersByKey[seriesEditKey] ?? buildInitialChaptersForSeries(series);
        const sourcedChapters = rawChapters.filter(
          (ch) => ch.segments.length > 0 && !excludedChapterIds.has(ch.id)
        );
        if (sourcedChapters.length === 0) {
          skippedUnsourced += 1;
          continue;
        }
        const recordKey = normalizeTitleRecordKey(series.baseTitle);
        const badge = resolveUploadBadge(recordKey ? uploadRecords[recordKey] : undefined);
        const metadata = buildSeriesCanonicalMetadata(series, resolvedCache);
        const draft = isEdited && savedEdit ? { ...savedEdit.draft } : buildMangaDotDraftFromMetadata(metadata).draft;
        if (!draft.scanlator.trim()) {
          const inferred = sourcedChapters.find((c) => c.scanlationGroup.trim())?.scanlationGroup;
          if (inferred) draft.scanlator = inferred;
        }
        if (!draft.coverUrl.trim() && series.coverUrl) {
          draft.coverUrl = series.coverUrl;
        }

        const primaryEntry =
          series.chapters.find((c) => c.entryId === series.primaryChapterId)?.entry ??
          series.chapters[0]?.entry;
        const dlsiteEntry = series.chapters.find(
          (c) =>
            c.entryId !== primaryEntry?.id &&
            (c.entry.sources.includes('dlsite') || Boolean(c.entry.identifiers.dlsiteId))
        )?.entry;
        const resolveInputs = [primaryEntry?.resolveInput, dlsiteEntry?.resolveInput].filter(
          (v): v is string => Boolean(v && v.trim())
        );
        const alreadyHydrated = Boolean(primaryEntry && resolvedCache[primaryEntry.id]);

        const effectiveTargetMode =
          isEdited && savedEdit
            ? savedEdit.targetMode
            : badge.mangaId !== undefined
              ? 'existing-id'
              : 'create-new';
        const effectiveExistingId =
          isEdited && savedEdit && savedEdit.targetMode === 'existing-id'
            ? savedEdit.existingMangaId.trim() || (badge.mangaId !== undefined ? String(badge.mangaId) : undefined)
            : badge.mangaId !== undefined
              ? String(badge.mangaId)
              : undefined;

        payloadItems.push({
          itemId: series.id,
          recordKey,
          title: draft.title.trim() || series.baseTitle,
          coverUrl: savedEdit?.localCover?.previewUrl || draft.coverUrl.trim() || series.coverUrl || null,
          targetMode: effectiveTargetMode,
          existingMangaId: effectiveTargetMode === 'existing-id' ? effectiveExistingId : undefined,
          resolveInputs,
          hydrateMetadata: !isEdited && batchHydrateMetadata && !alreadyHydrated,
          draft: effectiveTargetMode === 'existing-id' ? undefined : draft,
          coverUpload:
            effectiveTargetMode !== 'existing-id' && savedEdit?.localCover
              ? {
                  filename: savedEdit.localCover.filename,
                  mimeType: savedEdit.localCover.mimeType,
                  dataBase64: savedEdit.localCover.dataBase64,
                }
              : undefined,
          chapters: sourcedChapters,
        });
      } else {
        const entry = catalog.entries.find((e) => e.id === id);
        if (!entry) continue;
        if (isEntryExcluded(entry)) {
          skippedExcluded += 1;
          continue;
        }
        const entryEditKey = getEntryEditKey(entry.id);
        const savedEdit = sessionEdits[entryEditKey];
        const isEdited = Boolean(savedEdit?.isDirty);
        const rawChapters =
          isEdited && savedEdit
            ? savedEdit.chapters
            : hydratedChaptersByKey[entryEditKey] ?? buildInitialChaptersForEntry(entry);
        const sourcedChapters = rawChapters.filter((ch) => ch.segments.length > 0);
        if (sourcedChapters.length === 0) {
          skippedUnsourced += 1;
          continue;
        }
        const recordKey = normalizeTitleRecordKey(entry.displayTitle);
        const badge = resolveUploadBadge(recordKey ? uploadRecords[recordKey] : undefined);
        const metadata = resolvedCache[entry.id]?.metadata ?? buildFallbackMetadata(entry);
        const draft = isEdited && savedEdit ? { ...savedEdit.draft } : buildMangaDotDraftFromMetadata(metadata).draft;
        if (!draft.scanlator.trim() && sourcedChapters[0]?.scanlationGroup.trim()) {
          draft.scanlator = sourcedChapters[0].scanlationGroup.trim();
        }
        if (!draft.coverUrl.trim() && entry.coverUrl) {
          draft.coverUrl = entry.coverUrl;
        }

        const effectiveTargetMode =
          isEdited && savedEdit
            ? savedEdit.targetMode
            : badge.mangaId !== undefined
              ? 'existing-id'
              : 'create-new';
        const effectiveExistingId =
          isEdited && savedEdit && savedEdit.targetMode === 'existing-id'
            ? savedEdit.existingMangaId.trim() || (badge.mangaId !== undefined ? String(badge.mangaId) : undefined)
            : badge.mangaId !== undefined
              ? String(badge.mangaId)
              : undefined;

        payloadItems.push({
          itemId: entry.id,
          recordKey,
          title: draft.title.trim() || entry.displayTitle,
          coverUrl: savedEdit?.localCover?.previewUrl || draft.coverUrl.trim() || entry.coverUrl || null,
          targetMode: effectiveTargetMode,
          existingMangaId: effectiveTargetMode === 'existing-id' ? effectiveExistingId : undefined,
          resolveInputs: entry.resolveInput ? [entry.resolveInput] : [],
          hydrateMetadata: !isEdited && batchHydrateMetadata && !resolvedCache[entry.id],
          draft: effectiveTargetMode === 'existing-id' ? undefined : draft,
          coverUpload:
            effectiveTargetMode !== 'existing-id' && savedEdit?.localCover
              ? {
                  filename: savedEdit.localCover.filename,
                  mimeType: savedEdit.localCover.mimeType,
                  dataBase64: savedEdit.localCover.dataBase64,
                }
              : undefined,
          chapters: sourcedChapters,
        });
      }
    }

    if (payloadItems.length === 0) {
      setBatchError(
        skippedExcluded > 0 && skippedUnsourced === 0
          ? 'All selected works are excluded from MangaDot upload.'
          : skippedUnsourced > 0
            ? 'None of the selected works have an acquirable nhentai or E-Hentai gallery source attached.'
            : 'No valid works selected for batch upload.'
      );
      return;
    }

    if (payloadItems.length > 100) {
      setBatchError('Select up to 100 works per batch upload.');
      return;
    }

    setStartingBatch(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const trimmedToken = uploadToken?.trim();
      if (trimmedToken) {
        headers['X-MangaDot-Upload-Token'] = trimmedToken;
      }
      const res = await fetch('/api/pipeline/batch/start', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          concurrency: batchConcurrency,
          chapterConcurrency,
          preferLocalStorage: storeLocallyForUpload,
          items: payloadItems,
        }),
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
      setBatchSelectMode(false);
      setSelectedBatchIds([]);
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : 'Unable to start concurrent batch upload.'
      );
    } finally {
      setStartingBatch(false);
    }
  };

  const handleCancelBatch = async (onlyItemId?: string) => {
    if (!activeBatch) return;
    try {
      const res = await fetch(
        `/api/pipeline/batch/${encodeURIComponent(activeBatch.batchId)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(onlyItemId ? { itemId: onlyItemId } : {}),
        }
      );
      const data = (await res.json()) as { ok?: boolean; batch?: CatalogBatchState };
      if (res.ok && data.batch) {
        setActiveBatch(data.batch);
      }
    } catch {
      // Ignore transient cancel failure; poll loop will reconcile
    }
  };

  const handleRetryBatch = async () => {
    if (!activeBatch) return;
    setBatchError(null);
    try {
      const headers: Record<string, string> = {};
      const trimmedToken = uploadToken?.trim();
      if (trimmedToken) {
        headers['X-MangaDot-Upload-Token'] = trimmedToken;
      }
      const res = await fetch(
        `/api/pipeline/batch/${encodeURIComponent(activeBatch.batchId)}/retry`,
        { method: 'POST', headers }
      );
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
  };

  const buildLocalDownloadWorks = (targetIds?: string[]): LocalDownloadWorkInput[] => {
    if (!catalog) return [];
    const works: LocalDownloadWorkInput[] = [];
    const seen = new Set<string>();

    if (viewMode === 'grouped') {
      const sourceGroups = targetIds
        ? targetIds
            .map((id) => seriesGroups.find((g) => g.id === id))
            .filter((g): g is ArtistSeriesGroup => Boolean(g))
        : filteredSeriesGroups;

      for (const series of sourceGroups) {
        if (seen.has(series.id) || isSeriesExcluded(series)) continue;
        seen.add(series.id);
        const editKey = getSeriesEditKey(series.id);
        const savedEdit = sessionEdits[editKey];
        const rawChapters =
          savedEdit?.isDirty && savedEdit.chapters ? savedEdit.chapters : getSeriesChapters(series);
        const chapters = rawChapters.filter((ch) =>
          ch.segments.some(
            (seg) => Boolean(seg.sourceUrl?.trim()) || Boolean(seg.cbzToken?.trim())
          )
        );
        if (chapters.length === 0) continue;
        works.push({
          itemId: series.id,
          workTitle: getEffectiveSeriesTitle(series),
          chapters,
        });
      }
    } else {
      const sourceEntries = targetIds
        ? targetIds
            .map((id) => catalog.entries.find((e) => e.id === id))
            .filter((e): e is ArtistCatalogEntry => Boolean(e))
        : filteredEntries;

      for (const entry of sourceEntries) {
        if (seen.has(entry.id) || isEntryExcluded(entry)) continue;
        seen.add(entry.id);
        const editKey = getEntryEditKey(entry.id);
        const savedEdit = sessionEdits[editKey];
        const rawChapters =
          savedEdit?.isDirty && savedEdit.chapters ? savedEdit.chapters : getEntryChapters(entry);
        const chapters = rawChapters.filter((ch) =>
          ch.segments.some(
            (seg) => Boolean(seg.sourceUrl?.trim()) || Boolean(seg.cbzToken?.trim())
          )
        );
        if (chapters.length === 0) continue;
        works.push({
          itemId: entry.id,
          workTitle: getEffectiveEntryTitle(entry),
          chapters,
        });
      }
    }

    return works.slice(0, 100);
  };

  const handleStartLocalDownload = async (explicitWorks?: LocalDownloadWorkInput[]) => {
    setLocalDownloadError(null);
    const works =
      explicitWorks ??
      buildLocalDownloadWorks(
        batchSelectMode && selectedBatchIds.length > 0 ? selectedBatchIds : undefined
      );

    if (works.length === 0) {
      setLocalDownloadError(
        'No non-excluded works have an acquirable chapter source (nhentai, E-Hentai, Hitomi, ASMHentai, or local CBZ) to download locally.'
      );
      return;
    }

    setStartingLocalDownload(true);
    try {
      const res = await fetch('/api/pipeline/local-download/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          concurrency: Math.min(8, Math.max(1, chapterConcurrency)),
          items: works,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        job?: LocalDownloadJobState;
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || `Local chapter download failed to start (HTTP ${res.status}).`);
      }
      setActiveLocalDownload(data.job);
      if (data.job.status !== 'running') {
        void refreshLocalStorageStatus();
      }
    } catch (err) {
      setLocalDownloadError(
        err instanceof Error ? err.message : 'Unable to start local chapter download.'
      );
    } finally {
      setStartingLocalDownload(false);
    }
  };

  const handleCancelLocalDownload = async () => {
    if (!activeLocalDownload) return;
    try {
      const res = await fetch(
        `/api/pipeline/local-download/${encodeURIComponent(activeLocalDownload.jobId)}/cancel`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { ok?: boolean; job?: LocalDownloadJobState };
      if (res.ok && data.job) {
        setActiveLocalDownload(data.job);
        void refreshLocalStorageStatus();
      }
    } catch {
      // Ignore transient failure
    }
  };

  const handleRetryLocalDownload = async () => {
    if (!activeLocalDownload) return;
    setLocalDownloadError(null);
    try {
      const res = await fetch(
        `/api/pipeline/local-download/${encodeURIComponent(activeLocalDownload.jobId)}/retry`,
        { method: 'POST' }
      );
      const data = (await res.json()) as {
        ok?: boolean;
        job?: LocalDownloadJobState;
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || 'Unable to retry failed local chapter downloads.');
      }
      setActiveLocalDownload(data.job);
    } catch (err) {
      setLocalDownloadError(
        err instanceof Error ? err.message : 'Unable to retry failed local chapter downloads.'
      );
    }
  };

  const handleClearLocalStorage = async () => {
    setLocalDownloadError(null);
    try {
      const res = await fetch('/api/pipeline/local-storage', { method: 'DELETE' });
      if (!res.ok) {
        throw new Error(`Failed to clear local chapter cache (HTTP ${res.status}).`);
      }
      await refreshLocalStorageStatus();
    } catch (err) {
      setLocalDownloadError(
        err instanceof Error ? err.message : 'Unable to clear local chapter storage.'
      );
    }
  };

  const handleInspectBatchItem = (itemId: string) => {
    setBatchSelectMode(false);
    if (viewMode === 'grouped') {
      const grp = seriesGroups.find((g) => g.id === itemId);
      if (grp) {
        setSelectedSeriesId(grp.id);
        setDrawerTab('upload');
        setDrawerOpen(true);
      }
    } else if (catalog) {
      const entry = catalog.entries.find((e) => e.id === itemId);
      if (entry) {
        setSelectedId(entry.id);
        setDrawerTab('upload');
        setDrawerOpen(true);
        if (!resolvedCache[entry.id]) {
          resolveEntryDeep(entry);
        }
      }
    }
  };

  const dlsiteSummary = catalog?.sourcers.find((s) => s.sourceName === 'dlsite');
  const ehSummary = catalog?.sourcers.find((s) => s.sourceName === 'e-hentai');
  const nhSummary = catalog?.sourcers.find((s) => s.sourceName === 'nhentai');
  const muSummary = catalog?.sourcers.find((s) => s.sourceName === 'mangaupdates');
  const mdSummary = catalog?.sourcers.find((s) => s.sourceName === 'mangadex');
  const sourcerErrors = catalog?.sourcers.filter((s) => s.status === 'error') ?? [];

  const activeHydrating = Boolean(
    activeDrawerData?.primaryEntry && resolvingId === activeDrawerData.primaryEntry.id
  );

  return (
    <div className="space-y-4">
      {/* Compact Artist Search Header */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] whitespace-nowrap">
              Artist Catalog · MangaDot Uploader
            </h1>
            {catalog && artistCompletionStats && (
              <span
                title={`${artistCompletionStats.done} verified done, ${artistCompletionStats.excluded} excluded, ${artistCompletionStats.flagged} flagged, ${artistCompletionStats.chaptersReady} chapters ready`}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                  artistCompletionStats.allFinished
                    ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/70'
                    : 'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#262C3D]'
                }`}
              >
                <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {artistCompletionStats.done}/{artistCompletionStats.total} done
                </span>
              </span>
            )}
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden sm:inline">
              ·
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:block">
              Discover creator works, scan MangaDot presence, wire chapter sources, and publish entries directly
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Creator search scope"
              className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md"
            >
              <button
                type="button"
                onClick={() => setScope('artist')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scope === 'artist'
                    ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Artist
              </button>
              <button
                type="button"
                onClick={() => setScope('circle')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scope === 'circle'
                    ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Circle
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {ARTIST_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => runArtistSearch(preset.query, preset.scope)}
                  className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200/80 dark:border-[#262C3D] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runArtistSearch(queryInput, scope);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder="Enter artist or circle name (e.g. Minamoto, みな本, Hatake no Oniku)..."
            aria-label="Artist or circle name"
            className="flex-1 h-9 px-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6] transition-colors"
          />
          <label
            title="Automatically resolve full 5-source metadata and pull chapter material for every entry whenever an artist catalog loads"
            className="h-9 px-3 inline-flex items-center gap-2 bg-slate-50 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#262C3D] rounded-md text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none whitespace-nowrap shrink-0"
          >
            <input
              type="checkbox"
              checked={autoLoadOnSearch}
              onChange={toggleAutoLoadOnSearch}
              className="w-3.5 h-3.5 accent-[#2563EB] cursor-pointer"
            />
            <span>Auto-load all</span>
          </label>
          <button
            type="submit"
            disabled={searching || queryInput.trim().length < 2}
            className="h-9 px-4 inline-flex items-center justify-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-300 dark:disabled:bg-[#222736] disabled:text-slate-500 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            {searching ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Searching Sources</span>
              </>
            ) : (
              <>
                <Search className="w-3.5 h-3.5" />
                <span>Load Artist Works</span>
              </>
            )}
          </button>
        </form>

        {artistHistory.length > 0 && (
          <div className="pt-2 border-t border-slate-100 dark:border-[#1E2330] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500 font-medium">
                <Clock className="w-3 h-3" />
                <span>Recent:</span>
              </span>
              {artistHistory.slice(0, 8).map((item) => {
                const prog = artistProgressByKey[normalizeArtistCurationKey(item.query, item.scope)];
                const isComplete = Boolean(
                  prog &&
                    prog.total > 0 &&
                    prog.done >= Math.max(1, prog.total - prog.excluded)
                );
                return (
                  <button
                    key={`${item.scope}-${item.query}`}
                    type="button"
                    onClick={() => runArtistSearch(item.query, item.scope)}
                    className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 hover:text-[#2563EB] dark:hover:text-[#60A5FA] hover:underline transition-colors cursor-pointer tabular-nums"
                  >
                    {isComplete && (
                      <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                    <span>{item.query}</span>
                    <span className="text-slate-400 dark:text-slate-500">
                      {prog && prog.total > 0
                        ? `(${prog.done}/${prog.total})`
                        : `(${item.totalEntries})`}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => persistArtistHistory([])}
              className="inline-flex items-center gap-1 text-slate-400 hover:text-[#DC2626] dark:hover:text-[#EF4444] transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          </div>
        )}

        {searchError && (
          <div
            role="alert"
            className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#FCA5A5] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{searchError}</span>
          </div>
        )}
      </section>

      {/* Artist Queue, Background Prefetch & Artist Completion Banner */}
      <ArtistQueueSidebar
        queue={artistQueue}
        activeArtistName={catalog?.query || queryInput}
        activeScope={scope}
        activeStats={artistCompletionStats}
        prefetchedArtistName={prefetchedArtistName}
        prefetchingArtistName={prefetchingArtistName}
        onAddArtists={handleAddQueueArtists}
        onSelectArtist={handleSelectQueueArtist}
        onRemoveArtist={handleRemoveQueueArtist}
        onClearCompleted={handleClearCompletedQueue}
        onMarkArtistCompleteAndNext={handleMarkArtistCompleteAndNext}
      />

      {/* MangaDot Upload Readiness Metrics Strip */}
      {catalog && (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <MetricCell
            label={viewMode === 'grouped' ? 'Series Queue' : 'Works Queue'}
            value={String(catalogMetrics.totalItems)}
            subtext={
              viewMode === 'grouped'
                ? `${catalogMetrics.multiChapterCount} multi-chapter · ${catalog.totalEntries} raw entries`
                : `${catalog.durationMs} ms discovery`
            }
          />
          <MetricCell
            label="Ready to Upload"
            value={String(catalogMetrics.readyCount)}
            subtext={`${catalogMetrics.missingInfoCount} missing info · ${catalogMetrics.needsSourceCount} missing source${catalogMetrics.excludedCount > 0 ? ` · ${catalogMetrics.excludedCount} excluded` : ''}`}
          />
          <MetricCell
            label="MangaDot Status"
            value={`${catalogMetrics.onMangaDotCount} matched`}
            subtext={`${catalogMetrics.uploadedCount} uploaded via pipeline`}
          />
          <MetricCell
            label="Catalog Sources"
            value={`nH ${nhSummary?.count ?? 0} · EH ${ehSummary?.count ?? 0}`}
            subtext={`DLsite ${dlsiteSummary?.count ?? 0} · MU ${muSummary?.count ?? 0} · MD ${mdSummary?.count ?? 0}`}
          />
        </section>
      )}

      {/* Partial Sourcer Error or Presence Scan Error Notice */}
      {(sourcerErrors.length > 0 || scanError) && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-lg px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-300 space-y-1">
          {scanError && (
            <div>
              <span className="font-semibold">MangaDot Scan:</span> {scanError}
            </div>
          )}
          {sourcerErrors.map((err) => (
            <div key={err.sourceName}>
              <span className="font-semibold">{formatSourceName(err.sourceName)}:</span>{' '}
              {err.error || 'Unable to query upstream source.'}
            </div>
          ))}
        </div>
      )}

      {/* Loading Cover Grid Skeleton */}
      {searching && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
          {Array.from({ length: 10 }).map((_, i) => (
            <div
              key={i}
              className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg overflow-hidden animate-pulse"
            >
              <div className="aspect-[3/4] bg-slate-200 dark:bg-[#1A1F2D]" />
              <div className="p-2.5 space-y-1.5">
                <div className="h-3.5 w-5/6 bg-slate-200 dark:bg-[#1A1F2D] rounded" />
                <div className="h-3 w-1/2 bg-slate-100 dark:bg-[#181C27] rounded" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty Initial State */}
      {!searching && !catalog && (
        <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-12 text-center space-y-2.5">
          <p className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9]">
            Load an artist or circle to start uploading to MangaDot
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            Every work automatically wires discovered nhentai &amp; E-Hentai galleries into chapters.
            Click any cover to review DLsite-prioritized metadata, attach missing sources or CBZ files,
            and publish straight to MangaDot.
          </p>
          <button
            type="button"
            onClick={() => runArtistSearch('Minamoto', 'artist')}
            className="mt-2 h-8 px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            Load Sample Artist (Minamoto)
          </button>
        </section>
      )}

      {/* Populated Cover-First MangaDot Upload Workbench */}
      {!searching && catalog && (
        <div className="space-y-4">
          {/* Upload Triage & Filter Toolbar */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-3.5 space-y-2.5">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {/* Grouped vs Flat Toggle */}
                <div
                  role="group"
                  aria-label="Catalog grouping mode"
                  className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md"
                >
                  <button
                    type="button"
                    onClick={() => handleSwitchViewMode('grouped')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      viewMode === 'grouped'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Grouped</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchViewMode('flat')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      viewMode === 'flat'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    <span>Flat</span>
                  </button>
                </div>

                {/* Upload Readiness & Presence Filter */}
                <div
                  role="group"
                  aria-label="Filter by MangaDot upload status"
                  className="inline-flex flex-wrap items-center p-0.5 bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md"
                >
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'ready', label: 'Ready' },
                      { id: 'needs-source', label: 'Needs Source' },
                      { id: 'on-mangadot', label: 'On MangaDot' },
                      { id: 'uploaded', label: 'Uploaded' },
                      {
                        id: 'excluded',
                        label:
                          catalogMetrics.excludedCount > 0
                            ? `Excluded (${catalogMetrics.excludedCount})`
                            : 'Excluded',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setUploadFilter(opt.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        uploadFilter === opt.id
                          ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Dedicated Missing Information Filter Button */}
                <button
                  type="button"
                  aria-pressed={showMissingOnly}
                  onClick={() => {
                    setShowMissingOnly((prev) => {
                      const next = !prev;
                      if (next) {
                        setUploadFilter('all');
                      } else {
                        setMissingKindFilter('all');
                      }
                      return next;
                    });
                  }}
                  className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                    showMissingOnly
                      ? 'bg-[#D97706] border-[#D97706] text-white hover:bg-[#B45309]'
                      : catalogMetrics.missingInfoCount > 0
                        ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800/70 text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/55'
                        : 'bg-slate-50 dark:bg-[#181C27] border-slate-200 dark:border-[#262C3D] text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#222736]'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Missing Info ({catalogMetrics.missingInfoCount})</span>
                </button>

                {/* Load All Metadata & Chapter Material Action */}
                <button
                  type="button"
                  onClick={() => {
                    if (loadAllState.phase === 'paging' || loadAllState.phase === 'hydrating') {
                      handleStopLoadAll();
                    } else {
                      void runLoadAll({
                        fetchRemainingPages: catalog.hasMore,
                        forceReload: false,
                      });
                    }
                  }}
                  disabled={catalogMetrics.totalItems === 0}
                  title="Load remaining catalog pages, hydrate full 5-source metadata, and pull chapter material for every entry"
                  className={`h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    loadAllState.phase === 'paging' || loadAllState.phase === 'hydrating'
                      ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/35 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/55'
                      : 'border-emerald-500/40 dark:border-emerald-500/40 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50'
                  }`}
                >
                  {loadAllState.phase === 'paging' || loadAllState.phase === 'hydrating' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="tabular-nums">
                        {loadAllState.phase === 'paging'
                          ? `Paging (${loadAllState.pagesFetched}) · Stop`
                          : `Loading ${loadAllState.completedTargets}/${loadAllState.totalTargets} · Stop`}
                      </span>
                    </>
                  ) : (
                    <>
                      <DownloadCloud className="w-3.5 h-3.5" />
                      <span>{catalog.hasMore ? 'Load All (+Pages)' : 'Load All'}</span>
                    </>
                  )}
                </button>

                {/* Scan MangaDot Presence Action */}
                <button
                  type="button"
                  onClick={handleScanMangaDotPresence}
                  disabled={scanningPresence || catalogMetrics.totalItems === 0}
                  className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-[#2563EB]/40 dark:border-[#3B82F6]/40 bg-blue-50/70 dark:bg-blue-950/30 text-[#1D4ED8] dark:text-[#93C5FD] hover:bg-blue-100 dark:hover:bg-blue-950/50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  {scanningPresence ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="tabular-nums">
                        Scanning {scanProgress ? `${scanProgress.done}/${scanProgress.total}` : '...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <ScanSearch className="w-3.5 h-3.5" />
                      <span>Scan MangaDot Presence</span>
                    </>
                  )}
                </button>

                {/* Store Locally Toggle */}
                <label
                  title="When enabled, uploading chapters will automatically save acquired CBZs locally and reuse locally stored CBZs on upload"
                  className={`h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer select-none ${
                    storeLocallyForUpload
                      ? 'border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={storeLocallyForUpload}
                    onChange={toggleStoreLocallyForUpload}
                    className="rounded border-slate-300 dark:border-slate-600 accent-emerald-600"
                  />
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  <span>Store locally for upload</span>
                  {localStorageStatus && localStorageStatus.chapterCount > 0 && (
                    <span className="font-mono text-[10px] tabular-nums opacity-80">
                      ({localStorageStatus.chapterCount})
                    </span>
                  )}
                </label>

                {/* Download Chapters Locally Action */}
                <button
                  type="button"
                  onClick={() => void handleStartLocalDownload()}
                  disabled={
                    startingLocalDownload ||
                    activeLocalDownload?.status === 'running' ||
                    catalogMetrics.totalItems === 0
                  }
                  title="Download and store all visible (or batch-selected) chapters locally as CBZ archives for fast offline-backed upload"
                  className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-indigo-400/50 dark:border-indigo-500/40 bg-indigo-50/80 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
                >
                  {startingLocalDownload || activeLocalDownload?.status === 'running' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="tabular-nums">
                        {activeLocalDownload
                          ? `Downloading ${activeLocalDownload.completedChapters}/${activeLocalDownload.totalChapters}`
                          : 'Starting...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <FolderDown className="w-3.5 h-3.5" />
                      <span>
                        {batchSelectMode && selectedBatchIds.length > 0
                          ? `Download ${selectedBatchIds.length} Locally`
                          : 'Download Locally'}
                      </span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by language"
                  value={languageFilter}
                  onChange={(e) => setLanguageFilter(e.target.value as LanguageFilter)}
                  className="h-8 px-2.5 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB]"
                >
                  <option value="all">All Languages ({LANGUAGE_OPTIONS.length})</option>
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.fullName} ({opt.label})
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Sort works"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  className="h-8 px-2.5 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB]"
                >
                  <option value="ready">Sort: Upload Ready</option>
                  <option value="missing">Sort: Most Missing Info</option>
                  {viewMode === 'grouped' && <option value="chapters">Sort: Most Chapters</option>}
                  <option value="newest">Sort: Newest</option>
                  <option value="oldest">Sort: Oldest</option>
                  <option value="title">Sort: Title A–Z</option>
                </select>

                <div
                  role="group"
                  aria-label="Display layout"
                  className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md"
                >
                  <button
                    type="button"
                    onClick={() => setDisplayLayout('grid')}
                    aria-label="Cover grid layout"
                    className={`p-1.5 rounded transition-colors cursor-pointer ${
                      displayLayout === 'grid'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDisplayLayout('list')}
                    aria-label="Compact list layout"
                    className={`p-1.5 rounded transition-colors cursor-pointer ${
                      displayLayout === 'list'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Missing Information Breakdown Sub-Filter Bar */}
            {showMissingOnly && (
              <div className="pt-2 border-t border-slate-100 dark:border-[#1E2330] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div
                  role="group"
                  aria-label="Filter by missing field"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#B45309] dark:text-[#FBBF24] mr-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Filter missing field:</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setMissingKindFilter('all')}
                    className={`h-7 px-2.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                      missingKindFilter === 'all'
                        ? 'bg-[#D97706] border-[#D97706] text-white'
                        : 'bg-slate-50 dark:bg-[#181C27] border-slate-200 dark:border-[#262C3D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736]'
                    }`}
                  >
                    Any Missing ({catalogMetrics.missingInfoCount})
                  </button>
                  {MISSING_KIND_ORDER.filter((k) => catalogMetrics.missingKindCounts[k] > 0).map(
                    (kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setMissingKindFilter(kind)}
                        className={`h-7 px-2.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                          missingKindFilter === kind
                            ? 'bg-[#D97706] border-[#D97706] text-white'
                            : 'bg-slate-50 dark:bg-[#181C27] border-slate-200 dark:border-[#262C3D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736]'
                        }`}
                      >
                        {MISSING_INFO_KIND_LABELS[kind]} ({catalogMetrics.missingKindCounts[kind]})
                      </button>
                    )
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setShowMissingOnly(false);
                    setMissingKindFilter('all');
                  }}
                  className="h-7 px-2 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                >
                  Show All
                </button>
              </div>
            )}

            {/* Secondary Row: Text Filter + Series Merge Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-[#1E2330]">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter by title, RJ code, nhentai ID, tag..."
                  className="w-full h-8 pl-8 pr-7 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 focus:outline-none focus:border-[#2563EB]"
                />
                {filterText && (
                  <button
                    type="button"
                    onClick={() => setFilterText('')}
                    aria-label="Clear filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                  Showing{' '}
                  <strong className="text-slate-900 dark:text-slate-100 font-semibold">
                    {viewMode === 'grouped' ? filteredSeriesGroups.length : filteredEntries.length}
                  </strong>{' '}
                  {viewMode === 'grouped' ? 'series' : 'works'}
                </span>

                <button
                  type="button"
                  onClick={() => {
                    const next = !batchSelectMode;
                    setBatchSelectMode(next);
                    setSelectedBatchIds([]);
                    setBatchError(null);
                    if (next) {
                      setMergeSelectMode(false);
                      setSelectedMergeSeriesIds([]);
                    }
                  }}
                  className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                    batchSelectMode
                      ? 'bg-[#2563EB] border-[#2563EB] text-white'
                      : 'bg-blue-50/70 dark:bg-blue-950/30 border-[#2563EB]/40 dark:border-[#3B82F6]/40 text-[#1D4ED8] dark:text-[#93C5FD] hover:bg-blue-100 dark:hover:bg-blue-950/50'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{batchSelectMode ? 'Cancel Batch' : 'Batch Upload (8x)'}</span>
                </button>

                {!batchSelectMode && visibleReadyBatchIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleStartBatchUpload(visibleReadyBatchIds.slice(0, 100))}
                    disabled={startingBatch || activeBatch?.status === 'running'}
                    className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed tabular-nums"
                  >
                    {startingBatch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3 h-3" />
                    )}
                    <span>
                      Upload Ready ({Math.min(visibleReadyBatchIds.length, 100)})
                    </span>
                  </button>
                )}

                {viewMode === 'grouped' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !mergeSelectMode;
                        setMergeSelectMode(next);
                        setSelectedMergeSeriesIds([]);
                        if (next) {
                          setBatchSelectMode(false);
                          setSelectedBatchIds([]);
                        }
                      }}
                      className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        mergeSelectMode
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-slate-50 dark:bg-[#181C27] border-slate-200 dark:border-[#262C3D] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736]'
                      }`}
                    >
                      <GitMerge className="w-3.5 h-3.5" />
                      <span>{mergeSelectMode ? 'Cancel Merge' : 'Merge Series'}</span>
                    </button>

                    {mergeSelectMode && selectedMergeSeriesIds.length >= 2 && (
                      <button
                        type="button"
                        onClick={handleMergeSelectedRows}
                        className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap cursor-pointer tabular-nums"
                      >
                        <GitMerge className="w-3.5 h-3.5" />
                        <span>Open Merge Window ({selectedMergeSeriesIds.length})</span>
                      </button>
                    )}

                    {borderlineLinks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowBorderlineReview((prev) => !prev)}
                        title="Review uncertain automatic merges and near-match series links"
                        className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                          showBorderlineReview
                            ? 'bg-amber-600 border-amber-600 text-white'
                            : pendingBorderlineCount > 0
                              ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/55'
                              : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1E2330]'
                        }`}
                      >
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>
                          Review Links ({pendingBorderlineCount > 0 ? pendingBorderlineCount : borderlineLinks.length})
                        </span>
                      </button>
                    )}

                    {discardedEntryCount > 0 && (
                      <button
                        type="button"
                        onClick={handleRestoreDiscarded}
                        title="Restore chapters discarded when deleting series in the Merge Window"
                        className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/55 transition-colors whitespace-nowrap cursor-pointer tabular-nums"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Restore {discardedEntryCount} Discarded</span>
                      </button>
                    )}

                    {hasManualOverrides && (
                      <button
                        type="button"
                        onClick={handleResetOverrides}
                        className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset Grouping</span>
                      </button>
                    )}

                    {/* Undo / Redo / History Controls */}
                    <div className="inline-flex items-center gap-1 pl-1 border-l border-slate-200 dark:border-[#262C3D]">
                      <button
                        type="button"
                        onClick={handleUndo}
                        disabled={currentArtistHistory.length === 0}
                        title={
                          currentArtistHistory.length > 0
                            ? `Undo: ${currentArtistHistory[currentArtistHistory.length - 1].label} (Ctrl+Z)`
                            : 'Nothing to undo'
                        }
                        className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>Undo</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleRedo}
                        disabled={currentRedoStack.length === 0}
                        title={
                          currentRedoStack.length > 0
                            ? `Redo: ${currentRedoStack[currentRedoStack.length - 1].label} (Ctrl+Shift+Z)`
                            : 'Nothing to redo'
                        }
                        className="h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Redo2 className="w-3.5 h-3.5" />
                        <span>Redo</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowHistoryPanel((prev) => !prev)}
                        title="View curation action history and rolling disk backups"
                        className={`h-7 px-2 inline-flex items-center gap-1 text-xs font-medium rounded border transition-colors cursor-pointer tabular-nums ${
                          showHistoryPanel
                            ? 'bg-[#2563EB] border-[#2563EB] text-white'
                            : 'border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#151924] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E2330]'
                        }`}
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>History ({currentArtistHistory.length})</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Verification Status Filter Row (Grouped View) */}
            {viewMode === 'grouped' && (
              <div className="pt-2 border-t border-slate-100 dark:border-[#1E2330] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div
                  role="group"
                  aria-label="Filter by curation verification state"
                  className="inline-flex flex-wrap items-center gap-1"
                >
                  <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 mr-1">
                    Verification:
                  </span>
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'todo', label: 'Todo' },
                      { id: 'in_progress', label: 'In progress' },
                      { id: 'needs_attention', label: 'Needs attention' },
                      { id: 'done', label: 'Done' },
                      { id: 'stale', label: 'Changed since verified' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCurationStatusFilter(opt.id)}
                      className={`h-6 px-2 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                        curationStatusFilter === opt.id
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-slate-50 dark:bg-[#181C27] border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-400 dark:text-slate-500 hidden md:inline">
                  Tip: Drag any card onto another to merge, or Shift+drag to box-select cards
                </span>
              </div>
            )}

            {/* Active Merge Selection Bar */}
            {mergeSelectMode && viewMode === 'grouped' && (
              <div className="pt-2.5 border-t border-slate-100 dark:border-[#1E2330] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <GitMerge className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
                  <span className="font-semibold text-slate-900 dark:text-[#F1F5F9] tabular-nums">
                    {selectedMergeSeriesIds.length} series selected for merge
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {selectedMergeSeriesIds.length < 2
                      ? 'Click or box-drag at least one more series card to open the docked Merge Studio.'
                      : 'Ready — open the docked Merge Studio to reorganize chapters, pick covers, and choose kept vs. deleted series.'}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMergeSelectMode(false);
                      setSelectedMergeSeriesIds([]);
                    }}
                    className="h-7 px-2.5 rounded border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202E] cursor-pointer whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={selectedMergeSeriesIds.length < 2}
                    onClick={handleMergeSelectedRows}
                    className="h-7 px-3 inline-flex items-center gap-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    <span>Open Merge Studio ({selectedMergeSeriesIds.length})</span>
                  </button>
                </div>
              </div>
            )}

            {/* Concurrent Batch Selection Bar */}
            {batchSelectMode && (
              <div className="pt-2.5 border-t border-slate-100 dark:border-[#1E2330] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                    {selectedBatchIds.length} selected
                  </span>
                  {viewMode === 'grouped' && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedBatchIds(visibleDoneNotUploadedBatchIds.slice(0, 100))
                      }
                      disabled={visibleDoneNotUploadedBatchIds.length === 0}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-emerald-400/60 dark:border-emerald-700/70 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/55 disabled:opacity-40 cursor-pointer tabular-nums font-medium"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>All Done &amp; Not Uploaded ({visibleDoneNotUploadedBatchIds.length})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedBatchIds(visibleReadyBatchIds.slice(0, 100))}
                    disabled={visibleReadyBatchIds.length === 0}
                    className="h-7 px-2.5 rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736] disabled:opacity-40 cursor-pointer tabular-nums"
                  >
                    Select Ready ({visibleReadyBatchIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedBatchIds(visibleSourcedBatchIds.slice(0, 100))}
                    disabled={visibleSourcedBatchIds.length === 0}
                    className="h-7 px-2.5 rounded border border-slate-200 dark:border-[#262C3D] bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222736] disabled:opacity-40 cursor-pointer tabular-nums"
                  >
                    Select All Sourced ({visibleSourcedBatchIds.length})
                  </button>
                  {selectedBatchIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedBatchIds([])}
                      className="h-7 px-2 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={batchHydrateMetadata}
                      onChange={(e) => setBatchHydrateMetadata(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 accent-[#2563EB]"
                    />
                    <span>Hydrate DLsite metadata</span>
                  </label>

                  <select
                    aria-label="Concurrent upload slots"
                    value={batchConcurrency}
                    onChange={(e) => setBatchConcurrency(Number(e.target.value) || 8)}
                    className="h-7 px-2 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB] tabular-nums"
                  >
                    <option value={8}>8 works at once</option>
                    <option value={6}>6 works at once</option>
                    <option value={4}>4 works at once</option>
                    <option value={2}>2 works at once</option>
                    <option value={1}>1 work at a time</option>
                  </select>

                  <select
                    aria-label="Concurrent chapter download budget"
                    title="Maximum chapters downloaded concurrently per work"
                    value={chapterConcurrency}
                    onChange={(e) => setChapterConcurrency(Number(e.target.value) || 10)}
                    className="h-7 px-2 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB] tabular-nums"
                  >
                    <option value={1}>1 ch/work</option>
                    <option value={2}>2 ch/work</option>
                    <option value={4}>4 ch/work</option>
                    <option value={6}>6 ch/work</option>
                    <option value={8}>8 ch/work</option>
                    <option value={10}>10 ch/work (default)</option>
                    <option value={15}>15 ch/work</option>
                    <option value={20}>20 ch/work</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => handleStartBatchUpload()}
                    disabled={
                      startingBatch ||
                      selectedBatchIds.length === 0 ||
                      activeBatch?.status === 'running'
                    }
                    className="h-7 px-3 inline-flex items-center gap-1.5 font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 dark:disabled:bg-[#222736] disabled:text-slate-500 text-white transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed tabular-nums"
                  >
                    {startingBatch ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Starting...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-3.5 h-3.5" />
                        <span>
                          Upload {selectedBatchIds.length} Work
                          {selectedBatchIds.length === 1 ? '' : 's'} ({batchConcurrency}x)
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {batchError && (
              <div
                role="alert"
                className="flex items-start justify-between gap-2 text-xs text-[#DC2626] dark:text-[#FCA5A5] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{batchError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setBatchError(null)}
                  aria-label="Dismiss batch error"
                  className="text-red-400 hover:text-red-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </section>

          {/* Live Load All Progress Bar */}
          <CatalogLoadAllBar
            state={loadAllState}
            hasMorePages={catalog.hasMore}
            onStop={handleStopLoadAll}
            onRetryFailed={handleRetryFailedLoadAll}
            onReloadAll={() =>
              void runLoadAll({
                fetchRemainingPages: catalog.hasMore,
                forceReload: true,
              })
            }
            onDismiss={() => setLoadAllState(createInitialLoadAllState())}
          />

          {/* Local Download Error Notice */}
          {localDownloadError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 text-xs text-[#DC2626] dark:text-[#FCA5A5] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg px-3.5 py-2.5"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{localDownloadError}</span>
              </div>
              <button
                type="button"
                onClick={() => setLocalDownloadError(null)}
                aria-label="Dismiss local download error"
                className="text-red-400 hover:text-red-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Verbose Local Chapter Download Progress Bar & Storage Summary */}
          <CatalogLocalDownloadBar
            job={activeLocalDownload}
            storageStatus={localStorageStatus}
            storeLocallyForUpload={storeLocallyForUpload}
            onCancel={() => void handleCancelLocalDownload()}
            onRetryFailed={() => void handleRetryLocalDownload()}
            onClearStorage={() => void handleClearLocalStorage()}
            onDismiss={() => setActiveLocalDownload(null)}
          />

          {/* Live Concurrent Batch Upload Queue */}
          {activeBatch && (
            <CatalogBatchUploadPanel
              batch={activeBatch}
              onCancelAll={() => handleCancelBatch()}
              onCancelItem={(itemId) => handleCancelBatch(itemId)}
              onRetryFailed={handleRetryBatch}
              onDismiss={() => setActiveBatch(null)}
              onInspectItem={handleInspectBatchItem}
            />
          )}

          {/* Per-Artist Curation Action History & Rolling Backups Panel */}
          {showHistoryPanel && (
            <CurationHistoryPanel
              artistLabel={catalog.query}
              history={currentArtistHistory}
              backups={curationBackups}
              restoringBackup={restoringBackup}
              onRestoreBefore={handleRestoreBeforeHistory}
              onRestoreBackup={(filename) => void handleRestoreDiskBackup(filename)}
              onClose={() => setShowHistoryPanel(false)}
            />
          )}

          {/* Ranked Suggestions Inbox (Borderline Links Review Queue) */}
          {showBorderlineReview && borderlineLinks.length > 0 && (
            <BorderlineLinksReviewPanel
              candidates={borderlineLinks}
              seriesGroups={seriesGroups}
              entriesById={new Map(catalog.entries.map((e) => [e.id, e]))}
              onDecide={handleBorderlineDecision}
              onBulkAcceptAbove={handleBulkAcceptBorderlineAbove}
              onBulkReject={handleBulkRejectBorderline}
              onMoveChapterToSeries={handleBorderlineMoveChapter}
              onMergeWholeSeries={handleBorderlineMergeWholeSeries}
              onOpenInMergeWindow={handleOpenBorderlineInMergeWindow}
              canOpenInMergeWindow={canOpenBorderlineInMergeWindow}
              onClose={() => setShowBorderlineReview(false)}
            />
          )}

          {/* Results Grid or List */}
          {viewMode === 'grouped' ? (
            filteredSeriesGroups.length === 0 ? (
              <EmptyFilterState
                onReset={() => {
                  setUploadFilter('all');
                  setCurationStatusFilter('all');
                  setShowMissingOnly(false);
                  setMissingKindFilter('all');
                  setLanguageFilter('all');
                  setFilterText('');
                }}
              />
            ) : displayLayout === 'grid' ? (
              <div
                ref={gridContainerRef}
                onMouseDown={handleGridMouseDown}
                onMouseMove={handleGridMouseMove}
                onMouseUp={handleGridMouseUp}
                onMouseLeave={handleGridMouseUp}
                className="relative select-none"
              >
                <CatalogVirtualizedGrid
                  items={filteredSeriesGroups}
                  getKey={(series) => series.id}
                  renderItem={(series) => {
                    const savedEdit = sessionEdits[getSeriesEditKey(series.id)];
                    const isEdited = Boolean(savedEdit?.isDirty);
                    const displayTitle = getEffectiveSeriesTitle(series);
                    const displayCover = getEffectiveSeriesCover(series);
                    const coverage = getEffectiveSeriesCoverage(series);
                    const effectiveRows =
                      isEdited && savedEdit ? savedEdit.chapters : getSeriesChapters(series);
                    const loadStatus = loadAllState.itemStatusById[series.id];
                    const uniqueChapterNumbers = Array.from(
                      new Set(effectiveRows.map((r) => r.chapterNumber.trim() || '1'))
                    );
                    const uniqueLanguages = Array.from(
                      new Set(effectiveRows.map((r) => normalizeLangCode(r.language).toUpperCase()))
                    );
                    const hasCompilation00 =
                      effectiveRows.some(
                        (r) =>
                          r.chapterNumber.trim() === '00' ||
                          r.title.trim().toUpperCase() === 'COMPLETE EDITION'
                      ) || series.chapters.some((c) => c.chapterKind === 'compilation');
                    const chapterCount = uniqueChapterNumbers.length;
                    const missingReport = seriesMissingById.get(series.id);
                    const badge = resolveUploadBadge(getRecordForTitle(series.baseTitle));
                    const batchItem = batchItemById.get(series.id);
                    const isExcluded = isSeriesExcluded(series);
                    const isMergeSelected = selectedMergeSeriesIds.includes(series.id);
                    const isBatchSelected = selectedBatchIds.includes(series.id);
                    const isActive = drawerOpen && selectedSeriesId === series.id;
                    const dateLabel = formatDateRange(series.releaseDate, series.latestReleaseDate);
                    const verInfo = seriesVerificationById.get(series.id);

                    return (
                      <CatalogSeriesCard
                        series={series}
                        displayTitle={displayTitle}
                        displayCover={displayCover}
                        dateLabel={dateLabel}
                        coverage={coverage}
                        chapterCount={chapterCount}
                        uniqueLanguages={uniqueLanguages}
                        hasCompilation00={hasCompilation00}
                        isProbableCompleteEdition={verInfo?.isProbableCompleteEdition}
                        curationState={verInfo?.statusInfo.state}
                        isDoneStale={verInfo?.statusInfo.isStale}
                        curationNote={verInfo?.statusInfo.record?.note}
                        isEdited={isEdited}
                        loadStatus={loadStatus}
                        missingReport={missingReport}
                        badge={badge}
                        batchItem={batchItem}
                        isExcluded={isExcluded}
                        isMergeSelected={isMergeSelected}
                        isBatchSelected={isBatchSelected}
                        isActive={isActive}
                        mergeSelectMode={mergeSelectMode}
                        batchSelectMode={batchSelectMode}
                        onSelect={handleSelectSeries}
                        onCoverMergeClick={handleCoverMergeClick}
                        onToggleExclude={handleToggleExcludeSeries}
                        onEnterViewport={handleSeriesEnterViewport}
                        onSelectSimilar={handleSelectSimilar}
                        onSelectSameBaseTitle={handleSelectSameBaseTitle}
                        onRequestUnmerge={(target) => setUnmergeTargetSeries(target)}
                        onDragMergeDrop={handleDragMergeDrop}
                      />
                    );
                  }}
                />
                {marqueeRect && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute z-30 border-2 border-[#2563EB] bg-[#2563EB]/15 rounded-xs"
                    style={{
                      left: Math.min(marqueeRect.startX, marqueeRect.currentX),
                      top: Math.min(marqueeRect.startY, marqueeRect.currentY),
                      width: Math.abs(marqueeRect.currentX - marqueeRect.startX),
                      height: Math.abs(marqueeRect.currentY - marqueeRect.startY),
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg divide-y divide-slate-100 dark:divide-[#1E2330]">
                {filteredSeriesGroups.map((series) => {
                  const savedEdit = sessionEdits[getSeriesEditKey(series.id)];
                  const isEdited = Boolean(savedEdit?.isDirty);
                  const displayTitle = getEffectiveSeriesTitle(series);
                  const displayCover = getEffectiveSeriesCover(series);
                  const coverage = getEffectiveSeriesCoverage(series);
                  const effectiveRows =
                    isEdited && savedEdit ? savedEdit.chapters : getSeriesChapters(series);
                  const uniqueChapterNumbers = Array.from(
                    new Set(effectiveRows.map((r) => r.chapterNumber.trim() || '1'))
                  );
                  const uniqueLanguages = Array.from(
                    new Set(effectiveRows.map((r) => normalizeLangCode(r.language).toUpperCase()))
                  );
                  const hasCompilation00 =
                    effectiveRows.some(
                      (r) =>
                        r.chapterNumber.trim() === '00' ||
                        r.title.trim().toUpperCase() === 'COMPLETE EDITION'
                    ) || series.chapters.some((c) => c.chapterKind === 'compilation');
                  const chapterCount = uniqueChapterNumbers.length;
                  const missingReport = seriesMissingById.get(series.id);
                  const badge = resolveUploadBadge(getRecordForTitle(series.baseTitle));
                  const batchItem = batchItemById.get(series.id);
                  const isExcluded = isSeriesExcluded(series);
                  const isMergeSelected = selectedMergeSeriesIds.includes(series.id);
                  const isBatchSelected = selectedBatchIds.includes(series.id);
                  const coverBroken = failedCovers[series.id] && !savedEdit?.localCover;

                  return (
                    <div
                      key={series.id}
                      onClick={() => handleSelectSeries(series)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectSeries(series);
                        }
                      }}
                      className={`p-3 flex items-center gap-3 hover:bg-slate-50 dark:hover:bg-[#171B26] transition-colors cursor-pointer ${
                        isMergeSelected || isBatchSelected
                          ? 'bg-blue-50/50 dark:bg-blue-950/20'
                          : isExcluded
                            ? 'bg-rose-50/35 dark:bg-rose-950/15'
                            : ''
                      }`}
                    >
                      {(mergeSelectMode || batchSelectMode) && (
                        <div
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            isMergeSelected || isBatchSelected
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : isExcluded && batchSelectMode
                                ? 'border-rose-400/70 text-rose-500'
                                : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {isMergeSelected || isBatchSelected ? (
                            <Check className="w-3 h-3" />
                          ) : isExcluded && batchSelectMode ? (
                            <Ban className="w-2.5 h-2.5" />
                          ) : null}
                        </div>
                      )}
                      <div className="relative w-10 h-14 rounded overflow-hidden bg-slate-100 dark:bg-[#0D1017] shrink-0 group/listcover">
                        {displayCover && !coverBroken ? (
                          <img
                            src={displayCover}
                            alt={displayTitle}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedCovers((prev) => ({ ...prev, [series.id]: true }))
                            }
                            className={`w-full h-full object-cover ${
                              isExcluded ? 'opacity-50 grayscale-[55%]' : ''
                            }`}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-slate-400">
                            <ImageOff className="w-4 h-4" />
                          </div>
                        )}
                        <button
                          type="button"
                          aria-pressed={isMergeSelected}
                          aria-label={`Select ${displayTitle} for merge`}
                          title={isMergeSelected ? 'Selected for merge' : 'Select for Merge Window'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCoverMergeClick(series);
                          }}
                          className={`absolute bottom-0.5 right-0.5 p-1 rounded border transition-opacity cursor-pointer ${
                            isMergeSelected
                              ? 'bg-[#2563EB] text-white border-blue-300 opacity-100'
                              : 'bg-slate-950/80 text-white border-white/25 opacity-0 group-hover/listcover:opacity-100 focus:opacity-100'
                          }`}
                        >
                          <GitMerge className="w-2.5 h-2.5" />
                        </button>
                      </div>

                      <div className={`min-w-0 flex-1 ${isExcluded ? 'opacity-75' : ''}`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
                            {displayTitle}
                          </p>
                          {hasCompilation00 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-purple-50 dark:bg-purple-950/45 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/70 rounded shrink-0">
                              00 · Complete Edition
                            </span>
                          )}
                          {isEdited && (
                            <span className="text-[10px] font-semibold text-[#2563EB] dark:text-[#60A5FA] shrink-0">
                              Edited
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          <span>
                            {chapterCount} chapter{chapterCount === 1 ? '' : 's'}
                            {uniqueLanguages.length > 0 ? ` (${uniqueLanguages.join('/')})` : ''}
                          </span>
                          <span
                            className={
                              coverage.ready
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-amber-700 dark:text-amber-400 font-medium'
                            }
                          >
                            {coverage.sourced}/{coverage.total} sourced
                          </span>
                          {missingReport?.hasMissing && (
                            <span
                              title={missingReport.items
                                .map((i) => `${i.label}: ${i.detail}`)
                                .join('\n')}
                              className="inline-flex items-center gap-1 text-[#B45309] dark:text-[#FBBF24] font-medium"
                            >
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>
                                Missing: {missingReport.items.map((i) => i.label).join(' · ')}
                              </span>
                            </span>
                          )}
                          {badge.mangaId !== undefined && (
                            <span
                              className={
                                badge.state === 'uploaded'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                  : 'text-[#2563EB] dark:text-[#60A5FA] font-semibold'
                              }
                            >
                              {badge.state === 'uploaded'
                                ? `Uploaded #${badge.mangaId}`
                                : `On MangaDot #${badge.mangaId}`}
                            </span>
                          )}
                        </div>
                      </div>

                      {batchItem && <CardBatchBadge item={batchItem} />}

                      <button
                        type="button"
                        aria-pressed={isExcluded}
                        aria-label={
                          isExcluded
                            ? `Include ${series.baseTitle} in MangaDot upload`
                            : `Exclude ${series.baseTitle} from MangaDot upload`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleExcludeSeries(series);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.stopPropagation();
                          }
                        }}
                        className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isExcluded
                            ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600'
                            : 'bg-slate-50 dark:bg-[#181C27] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-rose-50 dark:hover:bg-rose-950/35 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-900/60'
                        }`}
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>{isExcluded ? 'Excluded' : 'Exclude'}</span>
                      </button>

                      {!isExcluded && (
                        <span className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900/50 rounded-md whitespace-nowrap shrink-0">
                          <Upload className="w-3.5 h-3.5" />
                          <span>{badge.mangaId !== undefined ? 'Add Chapters' : 'Upload'}</span>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredEntries.length === 0 ? (
            <EmptyFilterState
              onReset={() => {
                setUploadFilter('all');
                setShowMissingOnly(false);
                setMissingKindFilter('all');
                setLanguageFilter('all');
                setFilterText('');
              }}
            />
          ) : displayLayout === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {filteredEntries.map((entry) => {
                const savedEdit = sessionEdits[getEntryEditKey(entry.id)];
                const isEdited = Boolean(savedEdit?.isDirty);
                const displayTitle = getEffectiveEntryTitle(entry);
                const displayCover = getEffectiveEntryCover(entry);
                const coverage = getEffectiveEntryCoverage(entry);
                const loadStatus = loadAllState.itemStatusById[entry.id];
                const missingReport = entryMissingById.get(entry.id);
                const badge = resolveUploadBadge(getRecordForTitle(entry.displayTitle));
                const batchItem = batchItemById.get(entry.id);
                const isExcluded = isEntryExcluded(entry);
                const isBatchSelected = selectedBatchIds.includes(entry.id);
                const isActive = drawerOpen && selectedId === entry.id;
                const coverBroken = failedCovers[entry.id] && !savedEdit?.localCover;
                const primaryId = formatPrimaryIdentifier(entry.identifiers);

                return (
                  <article
                    key={entry.id}
                    onClick={() => handleSelectEntry(entry)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectEntry(entry);
                      }
                    }}
                    className={`group flex flex-col bg-white dark:bg-[#12151E] border rounded-lg overflow-hidden transition-colors cursor-pointer ${
                      isBatchSelected || isActive
                        ? 'border-[#2563EB] dark:border-[#3B82F6] ring-1 ring-[#2563EB]/40'
                        : isExcluded
                          ? 'border-rose-300/80 dark:border-rose-900/60 bg-slate-50/70 dark:bg-[#10131B]'
                          : 'border-slate-200 dark:border-[#242938] hover:border-slate-300 dark:hover:border-[#343C52]'
                    }`}
                  >
                    <div className="relative aspect-[3/4] bg-slate-100 dark:bg-[#0D1017] overflow-hidden">
                      {displayCover && !coverBroken ? (
                        <img
                          src={displayCover}
                          alt={displayTitle}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedCovers((prev) => ({ ...prev, [entry.id]: true }))
                          }
                          className={`w-full h-full object-cover transition-all duration-200 ${
                            isExcluded
                              ? 'opacity-50 grayscale-[55%]'
                              : 'group-hover:scale-[1.02]'
                          }`}
                        />
                      ) : (
                        <div
                          className={`w-full h-full flex flex-col items-center justify-center gap-1.5 text-slate-400 dark:text-slate-600 p-4 text-center ${
                            isExcluded ? 'opacity-50' : ''
                          }`}
                        >
                          <ImageOff className="w-6 h-6" />
                          <span className="text-[11px]">No cover preview</span>
                        </div>
                      )}

                      {isExcluded && (
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-slate-950/35 pointer-events-none"
                        />
                      )}

                      {batchSelectMode && (
                        <div
                          className={`absolute top-2 left-2 w-5 h-5 rounded flex items-center justify-center border ${
                            isBatchSelected
                              ? 'bg-[#2563EB] border-[#2563EB] text-white'
                              : isExcluded
                                ? 'bg-rose-950/75 border-rose-400/50 text-rose-300'
                                : 'bg-black/60 border-white/60 text-transparent'
                          }`}
                        >
                          {isExcluded && !isBatchSelected ? (
                            <Ban className="w-3 h-3" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                        </div>
                      )}

                      <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
                        {batchItem && <CardBatchBadge item={batchItem} />}
                        {badge.state === 'uploaded' && badge.mangaId !== undefined && (
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-600/95 text-white rounded tabular-nums">
                            Uploaded #{badge.mangaId}
                          </span>
                        )}
                        {badge.state === 'existing' && badge.mangaId !== undefined && (
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-[#2563EB]/95 text-white rounded tabular-nums">
                            On MangaDot #{badge.mangaId}
                          </span>
                        )}
                        {isEdited && savedEdit && savedEdit.chapters.length > 1 && (
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-950/80 text-slate-100 rounded tabular-nums">
                            {savedEdit.chapters.length} ch
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        aria-pressed={isExcluded}
                        aria-label={
                          isExcluded
                            ? `Include ${displayTitle} in MangaDot upload`
                            : `Exclude ${displayTitle} from MangaDot upload`
                        }
                        title={
                          isExcluded
                            ? 'Excluded from MangaDot upload — click to include again'
                            : 'Exclude from MangaDot upload'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleExcludeEntry(entry);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.stopPropagation();
                          }
                        }}
                        className={`absolute bottom-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded border backdrop-blur-[2px] transition-colors cursor-pointer ${
                          isExcluded
                            ? 'bg-rose-600/95 hover:bg-rose-700 text-white border-rose-400/60 shadow-xs'
                            : 'bg-slate-950/75 hover:bg-rose-600/95 text-slate-100 hover:text-white border-white/20 hover:border-rose-400/60 opacity-90 group-hover:opacity-100'
                        }`}
                      >
                        <Ban className="w-3 h-3 shrink-0" />
                        <span>{isExcluded ? 'Excluded' : 'Exclude'}</span>
                      </button>
                    </div>

                    <div
                      className={`p-2.5 flex-1 flex flex-col justify-between gap-2 ${
                        isExcluded ? 'opacity-75' : ''
                      }`}
                    >
                      <div className="space-y-1">
                        <h2 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] line-clamp-2 leading-snug group-hover:text-[#2563EB] dark:group-hover:text-[#60A5FA] transition-colors">
                          {displayTitle}
                        </h2>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
                          {coverage.ready ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>
                                {coverage.total > 1
                                  ? `${coverage.sourced}/${coverage.total} sourced`
                                  : 'Gallery sourced'}
                              </span>
                            </span>
                          ) : coverage.sourced > 0 ? (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>
                                {coverage.sourced}/{coverage.total} sourced
                              </span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                              <AlertTriangle className="w-3 h-3 shrink-0 text-amber-500" />
                              <span>Needs source URL</span>
                            </span>
                          )}
                          {isEdited && (
                            <span className="text-[10px] font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                              · Edited
                            </span>
                          )}
                          {loadStatus === 'loading' && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#2563EB] dark:text-[#60A5FA]">
                              <Loader2 className="w-2.5 h-2.5 animate-spin" />
                              <span>Loading</span>
                            </span>
                          )}
                          {loadStatus === 'loaded' && (
                            <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                              · Loaded
                            </span>
                          )}
                        </div>
                        {missingReport?.hasMissing && (
                          <div
                            title={missingReport.items
                              .map((i) => `${i.label}: ${i.detail}`)
                              .join('\n')}
                            className="flex items-start gap-1 text-[11px] leading-snug text-[#B45309] dark:text-[#FBBF24]"
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                            <span className="line-clamp-2">
                              Missing: {missingReport.items.map((i) => i.label).join(' · ')}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="pt-1.5 border-t border-slate-100 dark:border-[#1E2330] flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-500 dark:text-slate-400 truncate font-mono text-[10px]">
                          {primaryId || entry.releaseDate || '—'}
                        </span>
                        {isExcluded ? (
                          <span className="inline-flex items-center gap-1 font-medium text-rose-600 dark:text-rose-400 whitespace-nowrap shrink-0">
                            <Ban className="w-3 h-3" />
                            <span>Excluded</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-[#2563EB] dark:text-[#60A5FA] whitespace-nowrap shrink-0">
                            <Upload className="w-3 h-3" />
                            <span>{badge.mangaId !== undefined ? 'Add Ch.' : 'Upload'}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg divide-y divide-slate-100 dark:divide-[#1E2330]">
              {filteredEntries.map((entry) => {
                const savedEdit = sessionEdits[getEntryEditKey(entry.id)];
                const isEdited = Boolean(savedEdit?.isDirty);
                const displayTitle = getEffectiveEntryTitle(entry);
                const displayCover = getEffectiveEntryCover(entry);
                const coverage = getEffectiveEntryCoverage(entry);
                const missingReport = entryMissingById.get(entry.id);
                const badge = resolveUploadBadge(getRecordForTitle(entry.displayTitle));
                const batchItem = batchItemById.get(entry.id);
                const isExcluded = isEntryExcluded(entry);
                const isBatchSelected = selectedBatchIds.includes(entry.id);
                const coverBroken = failedCovers[entry.id] && !savedEdit?.localCover;

                return (
                  <div
                    key={entry.id}
                    onClick={() => handleSelectEntry(entry)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectEntry(entry);
                      }
                    }}
                    className={`p-3 flex items-center gap-3 hover:bg-slate-50 dark:hover:bg-[#171B26] transition-colors cursor-pointer ${
                      isBatchSelected
                        ? 'bg-blue-50/50 dark:bg-blue-950/20'
                        : isExcluded
                          ? 'bg-rose-50/35 dark:bg-rose-950/15'
                          : ''
                    }`}
                  >
                    {batchSelectMode && (
                      <div
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                          isBatchSelected
                            ? 'bg-[#2563EB] border-[#2563EB] text-white'
                            : isExcluded
                              ? 'border-rose-400/70 text-rose-500'
                              : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {isBatchSelected ? (
                          <Check className="w-3 h-3" />
                        ) : isExcluded ? (
                          <Ban className="w-2.5 h-2.5" />
                        ) : null}
                      </div>
                    )}

                    <div className="relative w-10 h-14 rounded overflow-hidden bg-slate-100 dark:bg-[#0D1017] shrink-0">
                      {displayCover && !coverBroken ? (
                        <img
                          src={displayCover}
                          alt={displayTitle}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedCovers((prev) => ({ ...prev, [entry.id]: true }))
                          }
                          className={`w-full h-full object-cover ${
                            isExcluded ? 'opacity-50 grayscale-[55%]' : ''
                          }`}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-400">
                          <ImageOff className="w-4 h-4" />
                        </div>
                      )}
                    </div>

                    <div className={`min-w-0 flex-1 ${isExcluded ? 'opacity-75' : ''}`}>
                      <div className="flex items-center gap-2 min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
                          {displayTitle}
                        </p>
                        {isEdited && (
                          <span className="text-[10px] font-semibold text-[#2563EB] dark:text-[#60A5FA] shrink-0">
                            Edited
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span
                          className={
                            coverage.ready
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : 'text-amber-700 dark:text-amber-400 font-medium'
                          }
                        >
                          {coverage.total > 1
                            ? `${coverage.sourced}/${coverage.total} sourced`
                            : coverage.ready
                              ? 'Gallery sourced'
                              : 'Needs source URL'}
                        </span>
                        {missingReport?.hasMissing && (
                          <span
                            title={missingReport.items
                              .map((i) => `${i.label}: ${i.detail}`)
                              .join('\n')}
                            className="inline-flex items-center gap-1 text-[#B45309] dark:text-[#FBBF24] font-medium"
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>
                              Missing: {missingReport.items.map((i) => i.label).join(' · ')}
                            </span>
                          </span>
                        )}
                        {entry.releaseDate && (
                          <span className="tabular-nums">{entry.releaseDate}</span>
                        )}
                        {badge.mangaId !== undefined && (
                          <span
                            className={
                              badge.state === 'uploaded'
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold tabular-nums'
                                : 'text-[#2563EB] dark:text-[#60A5FA] font-semibold tabular-nums'
                            }
                          >
                            {badge.state === 'uploaded'
                              ? `Uploaded #${badge.mangaId}`
                              : `On MangaDot #${badge.mangaId}`}
                          </span>
                        )}
                      </div>
                    </div>

                    {batchItem && <CardBatchBadge item={batchItem} />}

                    <button
                      type="button"
                      aria-pressed={isExcluded}
                      aria-label={
                        isExcluded
                          ? `Include ${entry.displayTitle} in MangaDot upload`
                          : `Exclude ${entry.displayTitle} from MangaDot upload`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleExcludeEntry(entry);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.stopPropagation();
                        }
                      }}
                      className={`h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isExcluded
                          ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600'
                          : 'bg-slate-50 dark:bg-[#181C27] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-rose-50 dark:hover:bg-rose-950/35 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-900/60'
                      }`}
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>{isExcluded ? 'Excluded' : 'Exclude'}</span>
                    </button>

                    {!isExcluded && (
                      <span className="h-7 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900/50 rounded-md whitespace-nowrap shrink-0">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{badge.mangaId !== undefined ? 'Add Chapter' : 'Upload'}</span>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination Footer */}
          {catalog.hasMore && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore}
                className="h-9 px-5 inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#12151E] hover:bg-slate-50 dark:hover:bg-[#181C27] border border-slate-300 dark:border-[#2A3042] rounded-md transition-colors cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading More Works...</span>
                  </>
                ) : (
                  <span>Load More Catalog Works</span>
                )}
              </button>
              <button
                type="button"
                onClick={() =>
                  void runLoadAll({
                    fetchRemainingPages: true,
                    forceReload: false,
                  })
                }
                disabled={
                  loadingMore ||
                  loadAllState.phase === 'paging' ||
                  loadAllState.phase === 'hydrating'
                }
                className="h-9 px-5 inline-flex items-center gap-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                <span>Load All Remaining Pages &amp; Material</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Slide-Over MangaDot Upload Drawer */}
      {drawerOpen && activeDrawerData && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={`Upload ${activeDrawerData.title} to MangaDot`}
        >
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />

          <aside className="relative z-10 w-full max-w-4xl h-full bg-[#F6F7F9] dark:bg-[#0B0D12] border-l border-slate-200 dark:border-[#242938] flex flex-col shadow-2xl">
            {/* Drawer Header */}
            <div className="shrink-0 bg-white dark:bg-[#12151E] border-b border-slate-200 dark:border-[#242938] px-4 sm:px-5 py-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] truncate">
                      {activeDrawerData.title}
                    </h2>
                    {activeDrawerData.badge.mangaId !== undefined && (
                      <a
                        href={
                          activeDrawerData.badge.mangaUrl &&
                          isSafeHttpUrl(activeDrawerData.badge.mangaUrl)
                            ? activeDrawerData.badge.mangaUrl
                            : undefined
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded tabular-nums ${
                          activeDrawerData.badge.state === 'uploaded'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/60'
                            : 'bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-[#93C5FD] border border-blue-200 dark:border-blue-900/60'
                        }`}
                      >
                        <span>
                          {activeDrawerData.badge.state === 'uploaded'
                            ? `Uploaded #${activeDrawerData.badge.mangaId}`
                            : `On MangaDot #${activeDrawerData.badge.mangaId}`}
                        </span>
                        {activeDrawerData.badge.mangaUrl &&
                          isSafeHttpUrl(activeDrawerData.badge.mangaUrl) && (
                            <ExternalLink className="w-3 h-3" />
                          )}
                      </a>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className="truncate">{activeDrawerData.subtitle}</span>
                    {activeDrawerData.isDirty && (
                      <span className="inline-flex items-center gap-2 text-[11px]">
                        <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                          Edited in session
                        </span>
                        <button
                          type="button"
                          onClick={() => handleResetEntryEdits(activeDrawerData.editKey)}
                          className="text-slate-500 dark:text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline cursor-pointer"
                        >
                          Reset edits
                        </button>
                      </span>
                    )}
                    {activeHydrating && (
                      <span className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA]">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Hydrating DLsite metadata...</span>
                      </span>
                    )}
                    {activeDrawerData.missingReport?.hasMissing && (
                      <span
                        title={activeDrawerData.missingReport.items
                          .map((i) => `${i.label}: ${i.detail}`)
                          .join('\n')}
                        className="inline-flex items-center gap-1 text-[#B45309] dark:text-[#FBBF24] font-medium"
                      >
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          Missing:{' '}
                          {activeDrawerData.missingReport.items.map((i) => i.label).join(' · ')}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const chapters = (
                        activeDrawerData.savedSnapshot?.chapters ?? activeDrawerData.chapters
                      ).filter((ch) =>
                        ch.segments.some(
                          (seg) => Boolean(seg.sourceUrl?.trim()) || Boolean(seg.cbzToken?.trim())
                        )
                      );
                      void handleStartLocalDownload([
                        {
                          itemId: activeDrawerData.editKey,
                          workTitle: activeDrawerData.title,
                          chapters,
                        },
                      ]);
                    }}
                    disabled={startingLocalDownload || activeLocalDownload?.status === 'running'}
                    title="Download and store all chapters of this work locally for upload"
                    className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <FolderDown className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Download Locally</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={showRegenPanel}
                    onClick={() => setShowRegenPanel((prev) => !prev)}
                    className={`h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                      showRegenPanel
                        ? 'bg-[#2563EB] dark:bg-[#3B82F6] text-white border-[#2563EB] dark:border-[#3B82F6]'
                        : 'bg-blue-50/70 dark:bg-[#192338] text-[#1D4ED8] dark:text-[#93C5FD] border-blue-200 dark:border-[#2A3B5E] hover:bg-blue-100 dark:hover:bg-[#1F2C47]'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Select Sources</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={activeDrawerData.excluded}
                    onClick={() => {
                      if (activeDrawerData.series) {
                        handleToggleExcludeSeries(activeDrawerData.series);
                      } else if (activeDrawerData.primaryEntry) {
                        handleToggleExcludeEntry(activeDrawerData.primaryEntry);
                      }
                    }}
                    className={`h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                      activeDrawerData.excluded
                        ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600'
                        : 'bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-rose-50 dark:hover:bg-rose-950/35 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 dark:hover:border-rose-900/60'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">
                      {activeDrawerData.excluded ? 'Excluded from Upload' : 'Exclude Upload'}
                    </span>
                  </button>

                  {activeDrawerData.series && activeDrawerData.series.chapters.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setUnmergeTargetSeries(activeDrawerData.series)}
                        title="Unmerge this series (restore snapshot, return to auto, or separate all)"
                        className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-slate-100 dark:hover:bg-[#222736] transition-colors cursor-pointer"
                      >
                        <GitFork className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Unmerge</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowChapterSplitPanel((prev) => !prev)}
                        className={`h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          showChapterSplitPanel
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                            : 'bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-slate-100 dark:hover:bg-[#222736]'
                        }`}
                      >
                        <Split className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Split Grouping</span>
                      </button>
                    </>
                  )}

                  {activeDrawerData.primaryEntry && (
                    <button
                      type="button"
                      onClick={() =>
                        activeDrawerData.primaryEntry &&
                        resolveEntryDeep(activeDrawerData.primaryEntry, true)
                      }
                      disabled={activeHydrating}
                      title="Re-fetch DLsite and catalog metadata"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181C27] cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${activeHydrating ? 'animate-spin' : ''}`} />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    aria-label="Close MangaDot upload drawer"
                    className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#181C27] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Drawer Detail Tab Switcher */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-[#1E2330]">
                <div
                  role="tablist"
                  aria-label="Detail view sections"
                  className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === 'upload'}
                    onClick={() => setDrawerTab('upload')}
                    className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      drawerTab === 'upload'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    MangaDot Upload
                  </button>
                  {activeDrawerData.series && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerTab === 'chapters'}
                      onClick={() => setDrawerTab('chapters')}
                      className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                        drawerTab === 'chapters'
                          ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Chapter Table &amp; Lanes ({activeDrawerData.effectiveChapters.length})
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === 'sources'}
                    onClick={() => setDrawerTab('sources')}
                    className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                      drawerTab === 'sources'
                        ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    Metadata Sources (
                    {activeDrawerData.metadata.sourcerResponses.filter((r) => r.status === 'matched')
                      .length || activeDrawerData.metadata.sourceUrls.length}
                    )
                  </button>
                </div>

                <span className="text-[11px] text-slate-400 dark:text-slate-500 hidden sm:inline tabular-nums">
                  {activeDrawerData.effectiveChapters.length} chapter
                  {activeDrawerData.effectiveChapters.length === 1 ? '' : 's'}
                </span>
              </div>

              {/* Optional Selective Source Regeneration Panel */}
              {showRegenPanel && (
                <SelectiveSourceRegenPanel
                  entryTitle={activeDrawerData.title}
                  artistHint={activeDrawerData.artistHint}
                  circleHint={activeDrawerData.circleHint}
                  metadata={activeDrawerData.metadata}
                  isDirty={activeDrawerData.isDirty}
                  config={
                    sourceConfigs[activeDrawerData.editKey] ??
                    createDefaultSelectiveSourceConfig({
                      mergeMode: activeDrawerData.isDirty ? 'fill-missing' : 'overwrite',
                    })
                  }
                  onConfigChange={(nextConfig) =>
                    setSourceConfigs((prev) => ({
                      ...prev,
                      [activeDrawerData.editKey]: nextConfig,
                    }))
                  }
                  onApplyRegenerated={handleApplySelectiveRegen}
                  onClose={() => setShowRegenPanel(false)}
                />
              )}

              {/* Optional Series Grouping Split Panel */}
              {showChapterSplitPanel &&
                activeDrawerData.series &&
                activeDrawerData.series.chapters.length > 1 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-[#1E2330] space-y-1.5">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Split any mis-grouped catalog entry into its own standalone MangaDot entry:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {activeDrawerData.series.chapters.map((ch) => (
                        <button
                          key={ch.entryId}
                          type="button"
                          onClick={() => handleSplitChapter(ch.entryId)}
                          className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] bg-slate-50 dark:bg-[#181C27] hover:bg-red-50 dark:hover:bg-red-950/30 border border-slate-200 dark:border-[#262C3D] hover:border-red-300 dark:hover:border-red-900/60 text-slate-700 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-300 rounded transition-colors cursor-pointer"
                        >
                          <Split className="w-3 h-3" />
                          <span className="max-w-[200px] truncate">
                            {ch.chapterLabel || ch.entry.displayTitle}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
            </div>

            {/* Drawer Body — keep MangaDotUploadWorkbench mounted across tab switches to preserve state */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Preflight Check, Find Related Series & Chapter Covers — limited to MangaDot Upload tab */}
              {drawerTab === 'upload' && (
                <>
                  {/* 7-Point Automatic Preflight Verification & "Done & Next" Stepper */}
                  {activeDrawerData.series && (() => {
                    const ver = seriesVerificationById.get(activeDrawerData.series.id);
                    if (!ver) return null;
                    const activeList =
                      filteredSeriesGroups.length > 0 ? filteredSeriesGroups : seriesGroups;
                    const currentIdx = Math.max(
                      0,
                      activeList.findIndex((s) => s.id === activeDrawerData.series!.id)
                    );
                    const hasNextUndone = activeList.some((s) => {
                      if (s.id === activeDrawerData.series!.id) return false;
                      const v = seriesVerificationById.get(s.id);
                      const st = v?.statusInfo.state ?? 'todo';
                      return st !== 'excluded' && (st !== 'done' || Boolean(v?.statusInfo.isStale));
                    });
                    return (
                      <SeriesPreflightPanel
                        seriesIndex={currentIdx}
                        totalSeriesCount={activeList.length}
                        statusInfo={ver.statusInfo}
                        preflight={ver.preflight}
                        hasNextUndone={hasNextUndone}
                        onStepPrev={() => handleStepDrawerSeries(-1)}
                        onStepNext={() => handleStepDrawerSeries(1)}
                        onSetState={(nextState, opts) =>
                          handleSetSeriesStatus(activeDrawerData.series!, nextState, opts)
                        }
                        onDoneAndNext={(acks) => handleDoneAndNext(activeDrawerData.series!, acks)}
                        onMarkAllCompleteEditionsIntentional={
                          ver.isProbableCompleteEdition
                            ? () => handleMarkCompleteEditionsIntentional(activeDrawerData.series!)
                            : undefined
                        }
                      />
                    );
                  })()}

                  {/* Find Related Series — pull ranked candidates directly into this series */}
                  {activeDrawerData.series && (
                    <FindRelatedSeriesPanel
                      currentSeries={activeDrawerData.series}
                      allSeries={seriesGroups}
                      onPullSeriesIntoCurrent={(candidate) =>
                        handlePullRelatedSeries(activeDrawerData.series!, candidate)
                      }
                    />
                  )}

                  {/* Chapter Cover Art / First Page Strip */}
                  {activeDrawerData.effectiveChapters.length > 0 && (
                    <section
                      aria-label="Chapter cover art gallery"
                      className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
                          Chapter Covers &amp; First Pages
                        </h3>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {activeDrawerData.effectiveChapters.length} chapter
                          {activeDrawerData.effectiveChapters.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="flex items-start gap-2.5 overflow-x-auto pb-1">
                        {activeDrawerData.effectiveChapters.map((ch, idx) => {
                          const segCover = ch.segments.find(
                            (s) => s.coverUrl && isSafeHttpUrl(s.coverUrl)
                          )?.coverUrl;
                          const seriesMatchCover = activeDrawerData.series?.chapters.find(
                            (sc) => ch.id === `ch-${sc.entryId}` || ch.id.startsWith(`ch-${sc.entryId}-`)
                          )?.entry.coverUrl;
                          const thumbUrl =
                            segCover ||
                            (seriesMatchCover && isSafeHttpUrl(seriesMatchCover)
                              ? seriesMatchCover
                              : null) ||
                            (activeDrawerData.metadata.coverUrl &&
                            isSafeHttpUrl(activeDrawerData.metadata.coverUrl)
                              ? activeDrawerData.metadata.coverUrl
                              : null);
                          const pageTotal = ch.segments.reduce(
                            (sum, s) => sum + (s.pageCount || 0),
                            0
                          );

                          return (
                            <div
                              key={`${ch.id}-${idx}`}
                              className="w-24 shrink-0 space-y-1"
                              title={`Ch. ${ch.chapterNumber} · ${ch.title}`}
                            >
                              <div className="relative aspect-[3/4] w-24 rounded-md overflow-hidden border border-slate-200 dark:border-[#242938] bg-slate-100 dark:bg-[#0D1017] flex items-center justify-center">
                                {thumbUrl ? (
                                  <img
                                    src={thumbUrl}
                                    alt={`Ch. ${ch.chapterNumber} cover`}
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <ImageOff className="w-5 h-5 text-slate-400 dark:text-slate-600" />
                                )}
                                <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono font-semibold text-white tabular-nums">
                                  Ch. {ch.chapterNumber || idx + 1}
                                </span>
                                <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/75 text-[9px] font-mono uppercase text-slate-100">
                                  {ch.language || 'en'}
                                </span>
                              </div>
                              <p className="text-[10px] font-medium text-slate-800 dark:text-slate-200 truncate">
                                {ch.title || `Chapter ${ch.chapterNumber || idx + 1}`}
                              </p>
                              <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                {pageTotal > 0 ? `${pageTotal}p` : 'No page count'}
                                {ch.scanlationGroup ? ` · ${ch.scanlationGroup}` : ''}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}

              {regenNoticeByKey[activeDrawerData.editKey] && (
                <div className="flex items-center justify-between gap-2 text-xs text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/60 rounded-md px-3.5 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="truncate">
                      {regenNoticeByKey[activeDrawerData.editKey]}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss regeneration summary"
                    onClick={() =>
                      setRegenNoticeByKey((prev) => {
                        const next = { ...prev };
                        delete next[activeDrawerData.editKey];
                        return next;
                      })
                    }
                    className="text-emerald-600/70 hover:text-emerald-900 dark:text-emerald-300/70 dark:hover:text-emerald-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {activeDrawerData.excluded && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-md px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <Ban className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
                    <span>
                      This work is marked <strong>Excluded</strong> and will be skipped during
                      Artist Catalog batch uploads to MangaDot.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (activeDrawerData.series) {
                        handleToggleExcludeSeries(activeDrawerData.series);
                      } else if (activeDrawerData.primaryEntry) {
                        handleToggleExcludeEntry(activeDrawerData.primaryEntry);
                      }
                    }}
                    className="h-7 px-2.5 text-xs font-medium rounded bg-white dark:bg-[#181C27] border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 cursor-pointer whitespace-nowrap"
                  >
                    Include Again
                  </button>
                </div>
              )}

              {activeDrawerData.series &&
                ((activeDrawerData.series.bundles && activeDrawerData.series.bundles.length > 0) ||
                  (activeDrawerData.series.placeholders &&
                    activeDrawerData.series.placeholders.length > 0) ||
                  (activeDrawerData.series.conflicts &&
                    activeDrawerData.series.conflicts.length > 0)) && (
                  <SeriesBundleStrip
                    bundles={activeDrawerData.series.bundles}
                    placeholders={activeDrawerData.series.placeholders}
                    conflicts={activeDrawerData.series.conflicts}
                    onInspectSplit={(bundle) => {
                      const acqEd =
                        bundle.entry.editions.find(
                          (ed) =>
                            (ed.source === 'e-hentai' || ed.source === 'nhentai') &&
                            ed.language === 'English'
                        ) ||
                        bundle.entry.editions.find(
                          (ed) => ed.source === 'e-hentai' || ed.source === 'nhentai'
                        );
                      const siblingCounts = activeDrawerData.series!.chapters
                        .filter(
                          (c) =>
                            c.chapterKind === 'main' &&
                            typeof c.entry.pageCount === 'number' &&
                            c.entry.pageCount > 0
                        )
                        .map((c) => ({
                          chapterNumber:
                            c.chapterNumber !== undefined ? String(c.chapterNumber) : '1',
                          title: c.entry.displayTitle,
                          pageCount: c.entry.pageCount!,
                        }));
                      const existingStandalone = activeDrawerData.effectiveChapters.filter(
                        (ch) => !/^(?:0|00)$/.test(ch.chapterNumber.trim()) && ch.chapterType !== 'complete'
                      );
                      setBundleSplitContext({
                        bundle,
                        target: {
                          label: bundle.entry.displayTitle,
                          sourceUrl: acqEd?.url,
                          totalPagesHint: acqEd?.pageCount ?? bundle.entry.pageCount,
                          sourceTypeHint: acqEd?.source === 'nhentai' ? 'nhentai' : 'e-hentai',
                          seriesChapterPageCounts:
                            siblingCounts.length >= 2 ? siblingCounts : undefined,
                          existingStandaloneChapters: existingStandalone,
                        },
                      });
                    }}
                  />
                )}

              <div className={drawerTab === 'upload' ? '' : 'hidden'}>
                <MangaDotUploadWorkbench
                  variant="drawer"
                  contextKey={activeDrawerData.editKey}
                  initialMetadata={activeDrawerData.metadata}
                  initialChapters={activeDrawerData.chapters}
                  initialSnapshot={activeDrawerData.savedSnapshot}
                  snapshotRevision={editRevisions[activeDrawerData.editKey] ?? 0}
                  onSnapshotChange={handleSnapshotChange}
                  initialExistingMatch={
                    activeDrawerData.badge.mangaId !== undefined
                      ? {
                          id: activeDrawerData.badge.mangaId,
                          title: activeDrawerData.badge.mangaTitle || activeDrawerData.title,
                          url: activeDrawerData.badge.mangaUrl || '',
                        }
                      : null
                  }
                  uploadToken={uploadToken}
                  onUploadTokenChange={onUploadTokenChange}
                  preferLocalStorage={storeLocallyForUpload}
                  onJobUpdate={handleDrawerJobUpdate}
                />
              </div>

              {drawerTab === 'chapters' && activeDrawerData.series && (
                <ChapterTableAndLanesPanel
                  series={activeDrawerData.series}
                  artistKey={currentArtistKey}
                  chapters={activeDrawerData.effectiveChapters}
                  currentTitle={activeDrawerData.title}
                  currentCoverUrl={
                    activeDrawerData.savedSnapshot?.draft.coverUrl ||
                    activeDrawerData.metadata.coverUrl ||
                    activeDrawerData.series.coverUrl ||
                    ''
                  }
                  rules={classificationRules}
                  onChangeChapters={handleUpdateChaptersFromTable}
                  onSelectTitle={handleSelectTitleFromPicker}
                  onSelectCover={handleSelectCoverFromPicker}
                  onSaveRules={handleSaveClassificationRules}
                />
              )}

              <CompilationSplitModal
                target={bundleSplitContext?.target ?? null}
                onClose={() => setBundleSplitContext(null)}
                onMarkIntentionalCompilation={
                  activeDrawerData.series
                    ? () => {
                        handleMarkCompleteEditionsIntentional(activeDrawerData.series!);
                        setBundleSplitContext(null);
                      }
                    : undefined
                }
                onApproveSplit={(
                  proposals: SplitProposalItem[],
                  _inspection,
                  dedupChoices?: SplitDedupChoiceMap
                ) => {
                  if (!bundleSplitContext || !activeDrawerData) return;
                  const { bundle } = bundleSplitContext;
                  const acqEd =
                    bundle.entry.editions.find(
                      (ed) =>
                        (ed.source === 'e-hentai' || ed.source === 'nhentai') &&
                        ed.language === 'English'
                    ) ||
                    bundle.entry.editions.find(
                      (ed) => ed.source === 'e-hentai' || ed.source === 'nhentai'
                    );
                  const langCode =
                    acqEd?.language === 'Japanese'
                      ? 'ja'
                      : acqEd?.language === 'Chinese'
                        ? 'zh'
                        : acqEd?.language === 'Korean'
                          ? 'ko'
                          : 'en';

                  const editKey = activeDrawerData.editKey;
                  const baseSnapshot: WorkbenchEditSnapshot = activeDrawerData.savedSnapshot ?? {
                    draft: buildMangaDotDraftFromMetadata(activeDrawerData.metadata).draft,
                    targetMode:
                      activeDrawerData.badge.mangaId !== undefined ? 'existing-id' : 'create-new',
                    existingMangaId:
                      activeDrawerData.badge.mangaId !== undefined
                        ? String(activeDrawerData.badge.mangaId)
                        : '',
                    chapters: activeDrawerData.chapters,
                    splitBackups: [],
                    localCover: null,
                    isDirty: true,
                  };

                  // Find the matching Ch. 00 chapter or synthesize a clean source chapter backup
                  const matchingCh00 = baseSnapshot.chapters.find(
                    (c) =>
                      /^(?:0|00)$/.test(c.chapterNumber.trim()) &&
                      c.segments.some((s) => acqEd && s.sourceUrl === acqEd.url)
                  );
                  const sourceChapter: PipelineChapterDraft = matchingCh00 ?? {
                    id: `bundle-origin-${bundle.entryId}`,
                    chapterNumber: '00',
                    volume: '',
                    title: 'COMPLETE EDITION',
                    language: langCode,
                    scanlationGroup: '',
                    segments: acqEd
                      ? [
                          {
                            id: `seg-origin-${bundle.entryId}`,
                            sourceType: acqEd.source === 'nhentai' ? 'nhentai' : 'e-hentai',
                            sourceId: acqEd.sourceId,
                            sourceUrl: acqEd.url,
                            title: acqEd.title,
                            coverUrl: acqEd.coverUrl ?? null,
                            pageCount: acqEd.pageCount ?? bundle.entry.pageCount,
                            language: acqEd.language,
                            probeStatus: 'ready',
                          },
                        ]
                      : [],
                  };

                  // Filter proposals if the user chose 'standalone' for any conflicting chapter numbers
                  const filteredProposals = dedupChoices
                    ? proposals.filter((p) => dedupChoices[p.chapterNumber.trim()] !== 'standalone')
                    : proposals;

                  // Remove existing standalone chapters where the user chose 'split'
                  const preFilteredChapters = dedupChoices
                    ? baseSnapshot.chapters.filter((ch) => {
                        if (ch.id === sourceChapter.id) return true;
                        const num = ch.chapterNumber.trim();
                        return dedupChoices[num] !== 'split';
                      })
                    : baseSnapshot.chapters;

                  const applied = applyUniversalChapterSplit({
                    chapters: preFilteredChapters,
                    splitBackups: baseSnapshot.splitBackups ?? [],
                    sourceChapter,
                    proposals: filteredProposals.length > 0 ? filteredProposals : proposals,
                    sourceLabel: bundle.entry.displayTitle,
                  });

                  handleSnapshotChange(editKey, {
                    ...baseSnapshot,
                    chapters: applied.chapters,
                    splitBackups: applied.splitBackups,
                    isDirty: true,
                  });
                  setEditRevisions((prev) => ({ ...prev, [editKey]: (prev[editKey] ?? 0) + 1 }));
                  setBundleSplitContext(null);
                  setDrawerTab('upload');
                }}
              />

              {drawerTab === 'sources' && (
                <MetadataSourcesPanel
                  metadata={activeDrawerData.metadata}
                  series={activeDrawerData.series}
                  primaryEntry={activeDrawerData.primaryEntry}
                  chapters={activeDrawerData.effectiveChapters}
                  isHydrating={activeHydrating}
                  resolveError={
                    activeDrawerData.primaryEntry
                      ? resolveErrors[activeDrawerData.primaryEntry.id]
                      : undefined
                  }
                  onRefreshMetadata={
                    activeDrawerData.primaryEntry
                      ? () =>
                          activeDrawerData.primaryEntry &&
                          resolveEntryDeep(activeDrawerData.primaryEntry, true)
                      : undefined
                  }
                  onOpenSelectiveRegen={() => setShowRegenPanel(true)}
                />
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Docked Side Panel / Modal Merge Studio */}
      {mergeWindowOpen && (
        <SeriesMergeWindowModal
          selectedSeries={selectedMergeSeriesIds
            .map((id) => seriesGroups.find((g) => g.id === id))
            .filter((g): g is ArtistSeriesGroup => Boolean(g))}
          resolvedCovers={Object.fromEntries(
            Object.entries(resolvedCache).map(([id, rec]) => [id, rec.metadata.coverUrl])
          )}
          splitCountByEntryId={splitCountByEntryId}
          defaultDocked={true}
          onClose={() => setMergeWindowOpen(false)}
          onApply={handleApplyMergeWindow}
        />
      )}

      {/* Series Unmerge Dialog (3 choices: restore snapshot, return auto, separate all) */}
      <SeriesUnmergeDialog
        series={unmergeTargetSeries}
        hasMatchingSnapshot={Boolean(
          unmergeTargetSeries &&
            currentArtistHistory.some((h) => {
              const memberSet = new Set(unmergeTargetSeries.chapters.map((c) => c.entryId));
              return (
                h.affectedMemberIds?.some((id) => memberSet.has(id)) ||
                h.overridesBefore.forcedMerges.some((g) => g.some((id) => memberSet.has(id)))
              );
            })
        )}
        snapshotLabel={
          unmergeTargetSeries
            ? [...currentArtistHistory].reverse().find((h) => {
                const memberSet = new Set(unmergeTargetSeries.chapters.map((c) => c.entryId));
                return (
                  h.affectedMemberIds?.some((id) => memberSet.has(id)) ||
                  h.overridesBefore.forcedMerges.some((g) => g.some((id) => memberSet.has(id)))
                );
              })?.label
            : undefined
        }
        onUnmerge={handleUnmergeSeries}
        onClose={() => setUnmergeTargetSeries(null)}
      />

      {/* Publish Gate Confirmation Modal (warns when uploading non-Done or stale series) */}
      <PublishGateConfirmModal
        open={Boolean(publishGatePending)}
        totalRequested={publishGatePending?.targetIds.length ?? 0}
        doneVerifiedCount={publishGatePending?.doneIds.length ?? 0}
        unverifiedItems={publishGatePending?.unverifiedItems ?? []}
        onProceedAll={() => {
          const ids = publishGatePending?.targetIds;
          setPublishGatePending(null);
          if (ids && ids.length > 0) {
            void handleStartBatchUpload(ids, { bypassPublishGate: true });
          }
        }}
        onProceedOnlyDone={() => {
          const ids = publishGatePending?.doneIds;
          setPublishGatePending(null);
          if (ids && ids.length > 0) {
            void handleStartBatchUpload(ids, { bypassPublishGate: true });
          }
        }}
        onCancel={() => setPublishGatePending(null)}
      />

      {/* Post-Merge / Curation Action Feedback Toast with Instant Undo */}
      {postMergeToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 max-w-xl w-[calc(100%-2rem)] flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-[#1E2436] text-white border border-slate-700 dark:border-[#333C56] shadow-2xl text-xs"
        >
          <span className="truncate font-medium">{postMergeToast.label}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleUndo}
              className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Undo2 className="w-3 h-3" />
              <span>Undo</span>
            </button>
            <button
              type="button"
              onClick={() => setPostMergeToast(null)}
              aria-label="Dismiss notification"
              className="p-1 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  subtext,
}: {
  label: string;
  value: string;
  subtext: string;
}) {
  return (
    <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg px-3.5 py-2.5">
      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">
        {label}
      </p>
      <p className="mt-0.5 text-base font-semibold text-slate-900 dark:text-[#F1F5F9] truncate tabular-nums">
        {value}
      </p>
      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
        {subtext}
      </p>
    </div>
  );
}

function EmptyFilterState({ onReset }: { onReset: () => void }) {
  return (
    <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-10 text-center space-y-2">
      <p className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9]">
        No works match the current upload filter
      </p>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Try clearing the status filter, language filter, or search query.
      </p>
      <button
        type="button"
        onClick={onReset}
        className="mt-1 h-8 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors cursor-pointer"
      >
        Reset Filters
      </button>
    </div>
  );
}

function CardBatchBadge({ item }: { item: CatalogBatchItemState }) {
  if (item.stage === 'completed') return null;
  if (item.stage === 'queued') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-900/90 text-slate-100 rounded tabular-nums whitespace-nowrap">
        Queued
      </span>
    );
  }
  if (
    item.stage === 'resolving' ||
    item.stage === 'creating-entry' ||
    item.stage === 'uploading-chapters'
  ) {
    const label =
      item.stage === 'resolving'
        ? 'Hydrating...'
        : item.stage === 'creating-entry'
          ? 'Creating...'
          : `Uploading ${item.chaptersUploaded}/${item.chaptersTotal}`;
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-[#2563EB]/95 text-white rounded tabular-nums whitespace-nowrap">
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        <span>{label}</span>
      </span>
    );
  }
  if (item.stage === 'failed') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-[#DC2626]/95 text-white rounded whitespace-nowrap">
        Upload Failed
      </span>
    );
  }
  if (item.stage === 'partial') {
    return (
      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-600/95 text-white rounded tabular-nums whitespace-nowrap">
        Partial {item.chaptersUploaded}/{item.chaptersTotal}
      </span>
    );
  }
  return null;
}

