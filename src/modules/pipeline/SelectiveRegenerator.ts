import type { CatalogSourceName } from '../../core/types.ts';
import type { MangaDotCreateDraft } from '../publishers/MangaDotTagMapper.ts';
import { extractDescriptionSummary } from './MissingInfoAuditor.ts';
import type { AcquisitionSegmentDraft, PipelineChapterDraft } from './types.ts';

export const ALL_METADATA_SOURCES: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

export type SelectiveRegenerateMergeMode = 'fill-missing' | 'overwrite';

export type ExplicitSourceMap = Partial<Record<CatalogSourceName, string>>;

export interface SelectiveSourceConfig {
  enabledSources: CatalogSourceName[];
  explicitSources: ExplicitSourceMap;
  extraChapterUrls: string[];
  mergeMode: SelectiveRegenerateMergeMode;
  autoFindChapters: boolean;
}

export interface DraftMergeResult {
  draft: MangaDotCreateDraft;
  updatedFields: string[];
}

export interface ChapterMergeResult {
  chapters: PipelineChapterDraft[];
  attachedCount: number;
  addedCount: number;
  skippedDuplicates: number;
}

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

export function createDefaultSelectiveSourceConfig(
  defaults?: Partial<SelectiveSourceConfig>
): SelectiveSourceConfig {
  return {
    enabledSources:
      defaults?.enabledSources && defaults.enabledSources.length > 0
        ? [...defaults.enabledSources]
        : [...ALL_METADATA_SOURCES],
    explicitSources: defaults?.explicitSources ? { ...defaults.explicitSources } : {},
    extraChapterUrls: defaults?.extraChapterUrls ? [...defaults.extraChapterUrls] : [],
    mergeMode: defaults?.mergeMode ?? 'overwrite',
    autoFindChapters: defaults?.autoFindChapters ?? true,
  };
}

/**
 * Merges a regenerated MangaDot draft into the user's current draft according to mergeMode:
 * - 'overwrite': replaces metadata fields with regenerated values (keeping existing cover only if regenerated cover is blank).
 * - 'fill-missing': preserves non-empty user fields and fills blank fields (or untranslated CJK description summaries).
 */
export function mergeDraftWithRegenerated(
  current: MangaDotCreateDraft,
  regenerated: MangaDotCreateDraft,
  mode: SelectiveRegenerateMergeMode
): DraftMergeResult {
  const updatedFields: string[] = [];

  if (mode === 'overwrite') {
    const next: MangaDotCreateDraft = {
      ...regenerated,
      coverUrl: regenerated.coverUrl.trim() || current.coverUrl,
      scanlator: regenerated.scanlator.trim() || current.scanlator,
    };

    if (next.title !== current.title) updatedFields.push('title');
    if (next.alt_titles.join('\n') !== current.alt_titles.join('\n')) {
      updatedFields.push('alt_titles');
    }
    if (next.description !== current.description) updatedFields.push('description');
    if (next.authors !== current.authors) updatedFields.push('authors');
    if (next.artists !== current.artists) updatedFields.push('artists');
    if (next.coverUrl !== current.coverUrl) updatedFields.push('cover');
    if (next.genres.join(',') !== current.genres.join(',')) updatedFields.push('genres');
    if (next.status !== current.status) updatedFields.push('status');
    if (next.country_of_origin !== current.country_of_origin) updatedFields.push('country');
    if (next.scanlator !== current.scanlator) updatedFields.push('scanlator');
    if (next.source_url !== current.source_url) updatedFields.push('source_url');
    if (next.mangaupdates_id !== current.mangaupdates_id) updatedFields.push('mangaupdates_id');

    return { draft: next, updatedFields };
  }

  // 'fill-missing' mode — preserve all existing user edits and only fill missing/incomplete fields
  const next: MangaDotCreateDraft = {
    ...current,
    alt_titles: [...current.alt_titles],
    genres: [...current.genres],
  };

  if (!current.title.trim() && regenerated.title.trim()) {
    next.title = regenerated.title;
    updatedFields.push('title');
  }

  if (current.alt_titles.length === 0 && regenerated.alt_titles.length > 0) {
    next.alt_titles = [...regenerated.alt_titles];
    updatedFields.push('alt_titles');
  }

  const currentSummary = extractDescriptionSummary(current.description);
  const regenSummary = extractDescriptionSummary(regenerated.description);
  const currentHasCjkOnly = Boolean(currentSummary && CJK_REGEX.test(currentSummary));
  const regenHasCleanEnglish = Boolean(regenSummary && !CJK_REGEX.test(regenSummary));
  if (
    regenerated.description.trim() &&
    (!current.description.trim() ||
      (!currentSummary && Boolean(regenSummary)) ||
      (currentHasCjkOnly && regenHasCleanEnglish))
  ) {
    next.description = regenerated.description;
    updatedFields.push('description');
  }

  if (!current.authors.trim() && regenerated.authors.trim()) {
    next.authors = regenerated.authors;
    updatedFields.push('authors');
  }

  if (!current.artists.trim() && regenerated.artists.trim()) {
    next.artists = regenerated.artists;
    updatedFields.push('artists');
  }

  if (!current.coverUrl.trim() && regenerated.coverUrl.trim()) {
    next.coverUrl = regenerated.coverUrl;
    updatedFields.push('cover');
  }

  if (!current.scanlator.trim() && regenerated.scanlator.trim()) {
    next.scanlator = regenerated.scanlator;
    updatedFields.push('scanlator');
  }

  if (!current.source_url.trim() && regenerated.source_url.trim()) {
    next.source_url = regenerated.source_url;
    updatedFields.push('source_url');
  }

  if (!current.mangaupdates_id.trim() && regenerated.mangaupdates_id.trim()) {
    next.mangaupdates_id = regenerated.mangaupdates_id;
    updatedFields.push('mangaupdates_id');
  }

  if (!current.anilist_id.trim() && regenerated.anilist_id.trim()) {
    next.anilist_id = regenerated.anilist_id;
    updatedFields.push('anilist_id');
  }

  if (!current.mangabaka_id.trim() && regenerated.mangabaka_id.trim()) {
    next.mangabaka_id = regenerated.mangabaka_id;
    updatedFields.push('mangabaka_id');
  }

  if (regenerated.genres.length > 0) {
    const existingSet = new Set(current.genres.map((g) => g.toLowerCase()));
    const missingGenres = regenerated.genres.filter((g) => !existingSet.has(g.toLowerCase()));
    if (missingGenres.length > 0) {
      next.genres = [...current.genres, ...missingGenres];
      updatedFields.push('genres');
    }
  }

  return { draft: next, updatedFields };
}

function canonicalSegmentKey(seg: AcquisitionSegmentDraft): string {
  return `${seg.sourceType}:${seg.sourceId.trim().toLowerCase()}`;
}

function normalizeChapterNumberKey(raw: string): string {
  const cleaned = raw.trim().replace(/^0+(\d)/, '$1');
  const num = Number(cleaned);
  return Number.isFinite(num) && cleaned !== '' ? String(num) : cleaned.toLowerCase();
}

/**
 * Merges newly auto-discovered chapters into the user's existing chapter queue:
 * - Deduplicates against all segments already attached across existing chapters.
 * - Attaches discovered segments onto matching unsourced placeholder chapters when possible.
 * - Appends genuinely new chapters without altering existing edited rows or scanlators.
 */
export function mergeDiscoveredChapters(
  existingChapters: PipelineChapterDraft[],
  discoveredChapters: PipelineChapterDraft[]
): ChapterMergeResult {
  const nextChapters: PipelineChapterDraft[] = existingChapters.map((ch) => ({
    ...ch,
    segments: ch.segments.map((s) => ({ ...s })),
    scanlatorCandidates: ch.scanlatorCandidates ? [...ch.scanlatorCandidates] : undefined,
  }));

  const seenSegmentKeys = new Set<string>();
  for (const ch of nextChapters) {
    for (const seg of ch.segments) {
      seenSegmentKeys.add(canonicalSegmentKey(seg));
    }
  }

  let attachedCount = 0;
  let addedCount = 0;
  let skippedDuplicates = 0;

  const existingIds = new Set(nextChapters.map((c) => c.id));

  for (const incoming of discoveredChapters) {
    const freshSegments = incoming.segments.filter((seg) => {
      const key = canonicalSegmentKey(seg);
      return !seenSegmentKeys.has(key);
    });

    if (freshSegments.length === 0) {
      skippedDuplicates += 1;
      continue;
    }

    const incomingNumKey = normalizeChapterNumberKey(incoming.chapterNumber);
    const incomingLangKey = (incoming.language || 'en').trim().toLowerCase();

    // 1. Try attaching onto an existing unsourced chapter with the same chapter number (preferring matching language)
    let targetUnsourced =
      nextChapters.find(
        (ch) =>
          ch.segments.length === 0 &&
          incomingNumKey &&
          normalizeChapterNumberKey(ch.chapterNumber) === incomingNumKey &&
          (ch.language || 'en').trim().toLowerCase() === incomingLangKey
      ) ||
      nextChapters.find(
        (ch) =>
          ch.segments.length === 0 &&
          incomingNumKey &&
          normalizeChapterNumberKey(ch.chapterNumber) === incomingNumKey
      );

    // 2. If there is only 1 unsourced chapter in the queue and 1 discovered chapter, attach directly
    if (
      !targetUnsourced &&
      nextChapters.length === 1 &&
      nextChapters[0].segments.length === 0 &&
      discoveredChapters.length === 1
    ) {
      targetUnsourced = nextChapters[0];
    }

    if (targetUnsourced) {
      targetUnsourced.segments.push(...freshSegments);
      if (incoming.language) {
        targetUnsourced.language = incoming.language;
      }
      if (incoming.chapterNumber.trim() === '00') {
        targetUnsourced.chapterNumber = '00';
        targetUnsourced.title = 'COMPLETE EDITION';
      }
      if (!targetUnsourced.scanlationGroup.trim() && incoming.scanlationGroup.trim()) {
        targetUnsourced.scanlationGroup = incoming.scanlationGroup;
        targetUnsourced.scanlatorSource = incoming.scanlatorSource;
      }
      if (incoming.scanlatorCandidates?.length) {
        const merged = [...(targetUnsourced.scanlatorCandidates ?? []), ...incoming.scanlatorCandidates];
        const seenNames = new Set<string>();
        targetUnsourced.scanlatorCandidates = merged.filter((c) => {
          const k = c.name.trim().toLowerCase();
          if (!k || seenNames.has(k)) return false;
          seenNames.add(k);
          return true;
        });
      }
      if (!targetUnsourced.title.trim() && incoming.title.trim()) {
        targetUnsourced.title = incoming.title;
      }
      for (const seg of freshSegments) {
        seenSegmentKeys.add(canonicalSegmentKey(seg));
      }
      attachedCount += 1;
      continue;
    }

    // 3. Otherwise append as a new chapter row with a unique ID.
    // Multiple language editions of the same chapter share the same chapterNumber (e.g. Ch. 1 [EN] and Ch. 1 [JA], or Ch. 00 [COMPLETE EDITION]).
    let uniqueId = incoming.id || `ch-found-${Date.now().toString(36)}-${nextChapters.length + 1}`;
    let suffix = 1;
    while (existingIds.has(uniqueId)) {
      uniqueId = `${incoming.id || 'ch-found'}-${suffix++}`;
    }
    existingIds.add(uniqueId);

    const usedNumberLangScanlatorTriples = new Set(
      nextChapters
        .map((c) => {
          const numK = normalizeChapterNumberKey(c.chapterNumber);
          const langK = (c.language || 'en').trim().toLowerCase();
          const scanK = (c.scanlationGroup || '').trim().toLowerCase();
          return numK ? `${numK}:${langK}:${scanK}` : '';
        })
        .filter(Boolean)
    );

    const incomingScanKey = (incoming.scanlationGroup || '').trim().toLowerCase();
    let chapterNumber = incoming.chapterNumber.trim();
    const isCompilation00 =
      chapterNumber === '00' || incoming.title.trim().toUpperCase() === 'COMPLETE EDITION';

    if (isCompilation00) {
      chapterNumber = '00';
    } else if (!chapterNumber) {
      // Pick next sequential integer above current highest numeric chapter only when no chapter number was provided
      let maxNum = 0;
      for (const ch of nextChapters) {
        const n = Number(ch.chapterNumber);
        if (Number.isFinite(n) && n > maxNum) maxNum = Math.floor(n);
      }
      chapterNumber = String(maxNum + 1);
    } else if (
      usedNumberLangScanlatorTriples.has(
        `${normalizeChapterNumberKey(chapterNumber)}:${incomingLangKey}:${incomingScanKey}`
      )
    ) {
      // Same (chapterNumber, language, scanlator) already exists with a different gallery source:
      // keep the chapter number when a distinct scanlator or uncredited alt release is explicitly numbered,
      // only bumping when scanlator is empty and chapterNumber was a generic '1' fallback.
      if (!incomingScanKey && normalizeChapterNumberKey(chapterNumber) === '1') {
        let maxNum = 0;
        for (const ch of nextChapters) {
          const n = Number(ch.chapterNumber);
          if (Number.isFinite(n) && n > maxNum) maxNum = Math.floor(n);
        }
        chapterNumber = String(maxNum + 1);
      }
    }

    nextChapters.push({
      ...incoming,
      id: uniqueId,
      chapterNumber,
      title: isCompilation00 ? 'COMPLETE EDITION' : incoming.title,
      segments: freshSegments,
    });
    for (const seg of freshSegments) {
      seenSegmentKeys.add(canonicalSegmentKey(seg));
    }
    addedCount += 1;
  }

  return {
    chapters: nextChapters,
    attachedCount,
    addedCount,
    skippedDuplicates,
  };
}
