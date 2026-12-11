import type {
  ArtistCatalogEntry,
  ArtistQueueState,
  ArtistSearchScope,
  ArtistSeriesGroup,
  CatalogSourceName,
  ChapterGroupingOverrides,
} from '../../core/types';
import { parseChapterDescriptor } from '../../modules/aggregators/ChapterResolver';
import {
  inferLanguageCodeFromTitle,
  LANGUAGE_SORT_RANK,
  normalizeLanguageCode,
} from '../../modules/normalizers/LanguageCatalog';
import { inferScanlator } from '../../modules/parsers/ScanlatorInferrer';
import type { MissingInfoKind } from '../../modules/pipeline/MissingInfoAuditor';
import {
  isSafeHttpUrl,
  type AcquisitionSegmentDraft,
  type CatalogUploadRecord,
  type PipelineChapterDraft,
} from '../../types/api';
import type { WorkbenchEditSnapshot } from '../../components/MangaDotUploadWorkbench';

export const CATALOG_UPLOADS_KEY = 'manga-metadata-hub:catalog-uploads:v1';
export const CATALOG_EXCLUDED_KEY = 'manga-metadata-hub:catalog-excluded:v1';
export const CATALOG_AUTOLOAD_KEY = 'manga-metadata-hub:catalog-autoload:v1';
export const CATALOG_STORE_LOCALLY_KEY = 'manga-metadata-hub:store-chapters-locally:v1';

export const ARTIST_PRESETS: Array<{ label: string; query: string; scope: ArtistSearchScope }> = [
  { label: 'Minamoto', query: 'Minamoto', scope: 'artist' },
  { label: 'みな本', query: 'みな本', scope: 'artist' },
  { label: 'Hatake no Oniku', query: 'Hatake no Oniku', scope: 'circle' },
];

export type CatalogViewMode = 'grouped' | 'flat';
export type CatalogDisplayLayout = 'table' | 'grid' | 'compact';
export type UploadStatusFilter =
  | 'all'
  | 'ready'
  | 'needs-source'
  | 'on-mangadot'
  | 'uploaded'
  | 'excluded';
export type SortMode = 'ready' | 'missing' | 'chapters' | 'newest' | 'oldest' | 'title';
export type CurationFilterMode = 'all' | 'todo' | 'in_progress' | 'needs_attention' | 'done' | 'stale';

export const MISSING_KIND_ORDER: MissingInfoKind[] = [
  'scanlator',
  'description',
  'source',
  'cover',
  'creators',
  'tags',
  'title',
];

export const SOURCE_ORDER: CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

export const EMPTY_ARTIST_QUEUE: ArtistQueueState = { items: [], updatedAt: '' };

export const EMPTY_OVERRIDES: ChapterGroupingOverrides = {
  forcedMerges: [],
  forcedSplits: [],
};

export interface RedoHistoryEntry {
  label: string;
  overridesAfter: ChapterGroupingOverrides;
  sessionEditsAfter?: Record<string, WorkbenchEditSnapshot>;
  selectionAfter?: {
    selectedSeriesId?: string | null;
    selectedMergeSeriesIds?: string[];
  };
}

export interface ResolvedUploadBadge {
  state: 'uploaded' | 'existing' | 'new' | 'unchecked';
  mangaId?: string | number;
  mangaUrl?: string;
  mangaTitle?: string;
}

export interface AcquisitionCoverage {
  total: number;
  sourced: number;
  missing: number;
  ready: boolean;
}

export function formatSourceName(source: CatalogSourceName): string {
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

export function formatPrimaryIdentifier(ids: ArtistCatalogEntry['identifiers']): string | null {
  if (ids.dlsiteId) return ids.dlsiteId;
  if (ids.nhentaiId) return `NH#${ids.nhentaiId}`;
  if (ids.ehGalleryId) return `EH#${ids.ehGalleryId}`;
  if (ids.mangaUpdatesId) return `MU#${ids.mangaUpdatesId}`;
  if (ids.mangaDexId) return `MD:${ids.mangaDexId.slice(0, 8)}`;
  return null;
}

export function normalizeTitleRecordKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function normalizeArtistCurationKey(
  name: string,
  targetScope: ArtistSearchScope = 'artist'
): string {
  const clean = (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return 'global';
  return `${targetScope}:${clean}`;
}

export function getEntryExcludeKey(entry: ArtistCatalogEntry): string {
  if (entry.identifiers.dlsiteId) return `dl:${entry.identifiers.dlsiteId.toUpperCase()}`;
  if (entry.identifiers.nhentaiId) return `nh:${entry.identifiers.nhentaiId}`;
  if (entry.identifiers.ehGalleryId) return `eh:${entry.identifiers.ehGalleryId}`;
  if (entry.identifiers.mangaUpdatesId) return `mu:${entry.identifiers.mangaUpdatesId}`;
  if (entry.identifiers.mangaDexId) return `md:${entry.identifiers.mangaDexId}`;
  const titleKey = normalizeTitleRecordKey(entry.displayTitle || entry.nativeTitle || '');
  return titleKey ? `title:${titleKey}` : `id:${entry.id}`;
}

export function normalizeLangCode(raw?: string): string {
  return normalizeLanguageCode(raw, 'en');
}

export function resolveUploadBadge(record: CatalogUploadRecord | undefined): ResolvedUploadBadge {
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
  if (record.presenceChecked) return { state: 'new' };
  return { state: 'unchecked' };
}

export function inferChapterScanlatorForEntry(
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

export function extractLanguageSegmentsForEntry(entry: ArtistCatalogEntry): AcquisitionSegmentDraft[] {
  const acquirable = entry.editions.filter(
    (ed) =>
      (ed.source === 'nhentai' || ed.source === 'e-hentai') &&
      Boolean(ed.url && isSafeHttpUrl(ed.url))
  );
  if (acquirable.length === 0) return [];

  const prepared = acquirable.map((ed) => {
    const lang = normalizeLangCode(
      inferLanguageCodeFromTitle(ed.title) || ed.language || entry.languages[0]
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

  // Group acquirable editions by (language, scanlator) so multiple scanlators are NEVER lost
  const slotMap = new Map<string, (typeof prepared)[number]>();
  for (const item of prepared) {
    const baseKey = `${item.lang}`;
    let slotKey: string;
    if (item.normalizedScan) {
      slotKey = `${baseKey}::scan::${item.normalizedScan}`;
    } else {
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
    if (!existing || item.score > existing.score) slotMap.set(slotKey, item);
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

export function buildInitialChaptersForEntry(entry: ArtistCatalogEntry): PipelineChapterDraft[] {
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

export function buildInitialChaptersForSeries(series: ArtistSeriesGroup): PipelineChapterDraft[] {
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

  candidateRows.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (a.langRank !== b.langRank) return a.langRank - b.langRank;
    return b.row.segments.length - a.row.segments.length;
  });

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
      if (hasSourcedForNumLang.has(numLangKey)) continue;
      const unsourcedKey = `${numLangKey}:unsourced:${normScan}`;
      if (seenNumLangScanSlot.has(unsourcedKey)) continue;
      seenNumLangScanSlot.add(unsourcedKey);
      deduplicated.push(c.row);
    }
  }

  return deduplicated;
}

export function getCoverageFromChapters(chapters: PipelineChapterDraft[]): AcquisitionCoverage {
  const total = chapters.length;
  const sourced = chapters.filter((ch) => ch.segments.length > 0).length;
  return {
    total,
    sourced,
    missing: Math.max(0, total - sourced),
    ready: total > 0 && sourced === total,
  };
}

export function getSeriesCoverage(series: ArtistSeriesGroup): AcquisitionCoverage {
  return getCoverageFromChapters(buildInitialChaptersForSeries(series));
}

export function getEntryCoverage(entry: ArtistCatalogEntry): AcquisitionCoverage {
  return getCoverageFromChapters(buildInitialChaptersForEntry(entry));
}

export function getSeriesEditKey(seriesId: string): string {
  return `series:${seriesId}`;
}

export function getEntryEditKey(entryId: string): string {
  return `entry:${entryId}`;
}

export function loadAutoLoadPreference(): boolean {
  try {
    const raw = localStorage.getItem(CATALOG_AUTOLOAD_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function loadStoreLocallyPreference(): boolean {
  try {
    return localStorage.getItem(CATALOG_STORE_LOCALLY_KEY) === 'true';
  } catch {
    return false;
  }
}

export function loadCatalogUploadRecords(): Record<string, CatalogUploadRecord> {
  try {
    const raw = localStorage.getItem(CATALOG_UPLOADS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, CatalogUploadRecord>) : {};
  } catch {
    return {};
  }
}

export function saveCatalogUploadRecords(records: Record<string, CatalogUploadRecord>): void {
  try {
    localStorage.setItem(CATALOG_UPLOADS_KEY, JSON.stringify(records));
  } catch {
    // Ignore quota errors
  }
}

export function loadExcludedKeys(): string[] {
  try {
    const raw = localStorage.getItem(CATALOG_EXCLUDED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveExcludedKeys(keys: string[]): void {
  try {
    localStorage.setItem(CATALOG_EXCLUDED_KEY, JSON.stringify(keys));
  } catch {
    // Ignore quota errors
  }
}
