import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
} from '../../core/types.ts';
import type { MangaDotCreateDraft } from '../publishers/MangaDotTagMapper.ts';
import type { PipelineChapterDraft } from './types.ts';

export type MissingInfoKind =
  | 'scanlator'
  | 'description'
  | 'source'
  | 'cover'
  | 'creators'
  | 'tags'
  | 'title';

export interface MissingInfoItem {
  kind: MissingInfoKind;
  label: string;
  detail: string;
  severity: 'error' | 'warning';
}

export interface MissingInfoReport {
  hasMissing: boolean;
  count: number;
  items: MissingInfoItem[];
  byKind: Partial<Record<MissingInfoKind, MissingInfoItem>>;
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

export const MISSING_INFO_KIND_LABELS: Record<MissingInfoKind, string> = {
  scanlator: 'Scanlator',
  description: 'Description',
  source: 'Source',
  cover: 'Cover',
  creators: 'Artist/Circle',
  tags: 'Tags',
  title: 'Title',
};

/**
 * Splits a formatted MangaDot description into its narrative summary and any
 * appended Mihon / Source footer block (`---` separator or `Source:` lines).
 */
export function extractDescriptionSummary(description: string): string {
  const trimmed = (description || '').trim();
  if (!trimmed) return '';
  const sepIdx = trimmed.indexOf('\n---\n');
  if (sepIdx !== -1) {
    return trimmed.slice(0, sepIdx).trim();
  }
  if (trimmed.startsWith('---') || /^Source:/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function buildReport(items: MissingInfoItem[]): MissingInfoReport {
  const byKind: Partial<Record<MissingInfoKind, MissingInfoItem>> = {};
  for (const item of items) {
    byKind[item.kind] = item;
  }
  return {
    hasMissing: items.length > 0,
    count: items.length,
    items,
    byKind,
  };
}

function isChapterMissingScanlator(ch: PipelineChapterDraft): boolean {
  if ((ch.language || '').toLowerCase() === 'ja') return false;
  return !ch.scanlationGroup || !ch.scanlationGroup.trim();
}

function hasValidEnglishSummary(meta: CanonicalMetadata | undefined): boolean {
  if (!meta) return false;
  const eng = meta.description?.english?.trim();
  if (eng && !CJK_CHAR_RE.test(eng)) return true;
  return false;
}

function hasDescriptionCapableSource(sources: readonly string[]): boolean {
  // MangaDex is excluded from description creation; nhentai & e-hentai do not provide synopses
  return sources.includes('dlsite') || sources.includes('mangaupdates');
}

/**
 * Audits a single Artist Catalog entry for missing metadata, scanlator, description,
 * cover, source, creators, tags, or release date.
 */
export function auditCatalogEntryMissingInfo(
  entry: ArtistCatalogEntry,
  chapters: PipelineChapterDraft[],
  resolvedMeta?: CanonicalMetadata,
  coverBroken = false
): MissingInfoReport {
  const items: MissingInfoItem[] = [];

  if (!entry.displayTitle || !entry.displayTitle.trim()) {
    items.push({
      kind: 'title',
      label: 'Title',
      detail: 'Missing entry title',
      severity: 'error',
    });
  }

  const missingSources = chapters.filter((ch) => ch.segments.length === 0).length;
  if (chapters.length === 0 || missingSources > 0) {
    items.push({
      kind: 'source',
      label: 'Source',
      detail: 'No acquirable gallery source URL',
      severity: 'error',
    });
  }

  const missingScanlators = chapters.filter(isChapterMissingScanlator).length;
  if (missingScanlators > 0) {
    items.push({
      kind: 'scanlator',
      label: 'Scanlator',
      detail: 'Scanlator could not be inferred',
      severity: 'warning',
    });
  }

  if (resolvedMeta) {
    if (!hasValidEnglishSummary(resolvedMeta)) {
      items.push({
        kind: 'description',
        label: 'Description',
        detail: resolvedMeta.description?.native?.trim()
          ? 'Description missing English translation'
          : 'No non-MangaDex description found',
        severity: 'warning',
      });
    }
  } else if (!hasDescriptionCapableSource(entry.sources)) {
    items.push({
      kind: 'description',
      label: 'Description',
      detail: 'No description source (no DLsite or MangaUpdates listing)',
      severity: 'warning',
    });
  }

  const effectiveCover = resolvedMeta?.coverUrl || entry.coverUrl;
  if (!effectiveCover || coverBroken) {
    items.push({
      kind: 'cover',
      label: 'Cover',
      detail: 'Missing cover image',
      severity: 'error',
    });
  }

  const hasCreators =
    entry.creators.artists.length > 0 ||
    Boolean(entry.creators.circle?.trim()) ||
    Boolean(resolvedMeta?.creators.artists.length) ||
    Boolean(resolvedMeta?.creators.circle?.trim());
  if (!hasCreators) {
    items.push({
      kind: 'creators',
      label: 'Artist/Circle',
      detail: 'Missing artist and circle credit',
      severity: 'warning',
    });
  }

  const tagCount = Math.max(
    entry.previewTags.length,
    resolvedMeta?.taxonomies.tags.length ?? 0
  );
  if (tagCount === 0) {
    items.push({
      kind: 'tags',
      label: 'Tags',
      detail: 'No tags indexed',
      severity: 'warning',
    });
  }

  return buildReport(items);
}

/**
 * Audits a grouped Artist Catalog series for missing information across the series
 * and all of its chapters.
 */
export function auditSeriesMissingInfo(
  series: ArtistSeriesGroup,
  chapters: PipelineChapterDraft[],
  resolvedCache: Record<string, CanonicalMetadata>,
  coverBroken = false
): MissingInfoReport {
  const items: MissingInfoItem[] = [];

  if (!series.baseTitle || !series.baseTitle.trim()) {
    items.push({
      kind: 'title',
      label: 'Title',
      detail: 'Missing series title',
      severity: 'error',
    });
  }

  const totalChapters = chapters.length;
  const missingSources = chapters.filter((ch) => ch.segments.length === 0).length;
  if (totalChapters === 0 || missingSources > 0) {
    items.push({
      kind: 'source',
      label: 'Source',
      detail:
        totalChapters <= 1
          ? 'No acquirable gallery source URL'
          : `${missingSources}/${totalChapters} chapters missing gallery source`,
      severity: 'error',
    });
  }

  const nonRawChapters = chapters.filter((ch) => (ch.language || '').toLowerCase() !== 'ja');
  const missingScanlators = nonRawChapters.filter(isChapterMissingScanlator).length;
  if (missingScanlators > 0) {
    items.push({
      kind: 'scanlator',
      label: 'Scanlator',
      detail:
        nonRawChapters.length <= 1
          ? 'Scanlator could not be inferred'
          : `${missingScanlators}/${nonRawChapters.length} chapters missing scanlator`,
      severity: 'warning',
    });
  }

  const resolvedMetas = series.chapters
    .map((c) => resolvedCache[c.entryId])
    .filter((m): m is CanonicalMetadata => Boolean(m));

  if (resolvedMetas.length > 0) {
    const anyValidSummary = resolvedMetas.some((m) => hasValidEnglishSummary(m));
    if (!anyValidSummary) {
      const hasAnyNative = resolvedMetas.some((m) => Boolean(m.description?.native?.trim()));
      items.push({
        kind: 'description',
        label: 'Description',
        detail: hasAnyNative
          ? 'Description missing English translation'
          : 'No non-MangaDex description found',
        severity: 'warning',
      });
    }
  } else if (!hasDescriptionCapableSource(series.sources)) {
    items.push({
      kind: 'description',
      label: 'Description',
      detail: 'No description source (no DLsite or MangaUpdates listing)',
      severity: 'warning',
    });
  }

  const effectiveCover =
    series.coverUrl || resolvedMetas.find((m) => m.coverUrl)?.coverUrl || null;
  if (!effectiveCover || coverBroken) {
    items.push({
      kind: 'cover',
      label: 'Cover',
      detail: 'Missing cover image',
      severity: 'error',
    });
  }

  const hasCreators =
    series.creators.artists.length > 0 ||
    Boolean(series.creators.circle?.trim()) ||
    resolvedMetas.some((m) => m.creators.artists.length > 0 || Boolean(m.creators.circle?.trim()));
  if (!hasCreators) {
    items.push({
      kind: 'creators',
      label: 'Artist/Circle',
      detail: 'Missing artist and circle credit',
      severity: 'warning',
    });
  }

  const maxTagCount = Math.max(
    series.mergedTags.length,
    ...resolvedMetas.map((m) => m.taxonomies.tags.length)
  );
  if (maxTagCount === 0) {
    items.push({
      kind: 'tags',
      label: 'Tags',
      detail: 'No tags indexed',
      severity: 'warning',
    });
  }

  return buildReport(items);
}

/**
 * Audits a single chapter row in the Upload Workbench for missing fields.
 */
export function auditChapterMissingFields(chapter: PipelineChapterDraft): MissingInfoItem[] {
  const items: MissingInfoItem[] = [];
  if (!chapter.chapterNumber || !chapter.chapterNumber.trim()) {
    items.push({
      kind: 'title',
      label: 'Ch. #',
      detail: 'Missing chapter number',
      severity: 'error',
    });
  }
  if (chapter.segments.length === 0) {
    items.push({
      kind: 'source',
      label: 'Source',
      detail: 'No acquirable gallery URL or CBZ attached',
      severity: 'error',
    });
  }
  if (isChapterMissingScanlator(chapter)) {
    items.push({
      kind: 'scanlator',
      label: 'Scanlator',
      detail: 'Scanlator not assigned',
      severity: 'warning',
    });
  }
  return items;
}

/**
 * Audits the live MangaDotUploadWorkbench draft and chapter queue for missing information.
 */
export function auditWorkbenchMissingInfo(params: {
  targetMode: 'create-new' | 'existing-id';
  existingMangaId: string;
  draft: MangaDotCreateDraft;
  chapters: PipelineChapterDraft[];
  hasLocalCover: boolean;
  coverFailed: boolean;
}): MissingInfoReport {
  const { targetMode, existingMangaId, draft, chapters, hasLocalCover, coverFailed } = params;
  const items: MissingInfoItem[] = [];

  if (targetMode === 'existing-id') {
    if (!existingMangaId.trim()) {
      items.push({
        kind: 'title',
        label: 'Manga ID',
        detail: 'Enter target MangaDot Manga ID',
        severity: 'error',
      });
    }
  } else {
    if (!draft.title.trim()) {
      items.push({
        kind: 'title',
        label: 'Title',
        detail: 'Entry title is required',
        severity: 'error',
      });
    }

    if (!hasLocalCover && (!draft.coverUrl.trim() || coverFailed)) {
      items.push({
        kind: 'cover',
        label: 'Cover',
        detail: 'Cover URL or local image upload required',
        severity: 'error',
      });
    }

    const summary = extractDescriptionSummary(draft.description);
    if (!summary) {
      items.push({
        kind: 'description',
        label: 'Description',
        detail: 'Description summary is empty',
        severity: 'warning',
      });
    } else if (CJK_CHAR_RE.test(summary)) {
      items.push({
        kind: 'description',
        label: 'Description (JP)',
        detail: 'Description still contains untranslated Japanese text',
        severity: 'warning',
      });
    }

    if (!draft.authors.trim() && !draft.artists.trim()) {
      items.push({
        kind: 'creators',
        label: 'Artist/Author',
        detail: 'Missing author and artist credits',
        severity: 'warning',
      });
    }

    if (draft.genres.length === 0) {
      items.push({
        kind: 'tags',
        label: 'Genres',
        detail: 'Select at least one allowlisted MangaDot genre',
        severity: 'error',
      });
    }
  }

  const missingSourceChapters = chapters.filter((ch) => ch.segments.length === 0).length;
  if (chapters.length === 0) {
    items.push({
      kind: 'source',
      label: 'Chapters',
      detail: 'Queue at least one chapter with a gallery URL or CBZ',
      severity: 'error',
    });
  } else if (missingSourceChapters > 0) {
    items.push({
      kind: 'source',
      label: 'Source',
      detail: `${missingSourceChapters}/${chapters.length} chapter${
        missingSourceChapters === 1 ? '' : 's'
      } missing source`,
      severity: 'error',
    });
  }

  const missingScanlatorChapters = chapters.filter(isChapterMissingScanlator).length;
  if (missingScanlatorChapters > 0) {
    items.push({
      kind: 'scanlator',
      label: 'Scanlator',
      detail: `${missingScanlatorChapters} chapter${
        missingScanlatorChapters === 1 ? '' : 's'
      } missing scanlator`,
      severity: 'warning',
    });
  }

  return buildReport(items);
}
