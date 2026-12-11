import type { CanonicalMetadata, NamespacedTags } from '../../core/types.ts';
import { cleanSingleDisplayTitle, splitCompoundTitle } from '../normalizers/TitleNormalizer.ts';
import { sanitizeDescriptionText, sanitizeTitleText } from '../normalizers/TextSanitizer.ts';

export const MANGADOT_BASE_GENRES = ['Adult', 'Hentai', 'Doujinshi'] as const;

export const MANGADOT_STATUS_OPTIONS = ['Completed', 'Ongoing', 'Hiatus', 'Cancelled'] as const;
export type MangaDotStatusOption = (typeof MANGADOT_STATUS_OPTIONS)[number];

export const MANGADOT_COUNTRY_OPTIONS = ['JP', 'KR', 'CN', 'EN'] as const;
export type MangaDotCountryOption = (typeof MANGADOT_COUNTRY_OPTIONS)[number];

// Exact 99-tag allowlist accepted by mangadot.net
export const MANGADOT_ALLOWED_TAGS: readonly string[] = [
  'Academy',
  'Acting',
  'Adult',
  'Aliens',
  'Animals',
  'Anthology',
  'Apocalypse',
  'Avant Garde',
  'Award Winning',
  'BDSM',
  'Boys Love',
  'Bully',
  'Business',
  'Child Abuse',
  'Child Neglect',
  'Comic',
  'Crime',
  'Crossdressing',
  'Cultivation',
  'Delinquents',
  'Difficult Childhood',
  'Doujinshi',
  'Erotica',
  'Female Protagonist',
  'Femdom',
  'Fight',
  'futanari on male',
  'futunari',
  'Gender Bender',
  'Genderswap',
  'Genius MC',
  'Ghosts',
  'Girls Love',
  'Gore',
  'Gourmet',
  'Gyaru',
  'Hentai',
  'Hunters',
  'Idol',
  'Incest',
  'Loli',
  'Lolicon',
  'Mafia',
  'Magical Girls',
  'Mahou Shoujo',
  'Manga',
  'Manhua',
  'Manhwa',
  'Mature',
  'Medieval Area',
  'MILF',
  'Monster Girls',
  'Monsters',
  'Murim',
  'Myth',
  'Necromancer',
  'Ninja',
  'Nobility',
  'Office Romance',
  'Office Worker',
  'Office Workers',
  'One Shot',
  'Otome',
  'Overpowered',
  'Philosophical',
  'playboy',
  'Police',
  'Politics',
  'Post-Apocalyptic',
  'Regression',
  'Reincarnation',
  'Revenge',
  'Reverse Harem',
  'Royalty',
  'Samurai',
  'School',
  'Seinin',
  'Shota',
  'Shotacon',
  'Shoujo Ai',
  'Shounen Ai',
  'Smut',
  'Superhero',
  'Survival',
  'Suspense',
  'System',
  'Time Travel',
  'Traditional Games',
  'uncensored',
  'Vampires',
  'Video Games',
  'Villainess',
  'Virtual Reality',
  'War',
  'Workplace',
  'Wuxia',
  'Yaoi',
  'Yuri',
  'Zombies',
];

const ALLOWED_LOOKUP = new Map<string, string>(
  MANGADOT_ALLOWED_TAGS.map((tag) => [tag.toLowerCase(), tag])
);

// Navigation / site chrome noise tokens ignored during tag filtering (matches MangaDot uploader)
const IGNORED_NOISE_TAGS = new Set<string>([
  'latest',
  'bookmarks',
  'characters',
  'parodies',
  'tags',
  'tier list',
  'blacklist',
  'info',
]);

// Safe synonym / singular-plural normalizations into exact MangaDot allowlist entries
const TAG_SYNONYM_MAP: Record<string, string> = {
  'futanari': 'futunari',
  'one-shot': 'One Shot',
  'oneshot': 'One Shot',
  'magical girl': 'Magical Girls',
  'monster': 'Monsters',
  'monster girl': 'Monster Girls',
  'vampire': 'Vampires',
  'zombie': 'Zombies',
  'ghost': 'Ghosts',
  'alien': 'Aliens',
  'animal': 'Animals',
  'seinen': 'Seinin',
  'school life': 'School',
  'schoolgirl': 'School',
  'gender bender': 'Gender Bender',
  'genderswap': 'Genderswap',
  'girls love': 'Girls Love',
  'boys love': 'Boys Love',
  'reverse harem': 'Reverse Harem',
  'time travel': 'Time Travel',
  'video game': 'Video Games',
  'office lady': 'Office Worker',
  'idol': 'Idol',
  'idols': 'Idol',
  'hunter': 'Hunters',
  'delinquent': 'Delinquents',
  'medieval': 'Medieval Area',
  'post apocalyptic': 'Post-Apocalyptic',
};

export interface MangaDotTagFilterResult {
  matched: string[];
  unmatched: string[];
  aliasHits: Array<{ from: string; to: string }>;
}

export interface MangaDotCreateDraft {
  title: string;
  description: string;
  status: MangaDotStatusOption;
  country_of_origin: MangaDotCountryOption;
  genres: string[];
  alt_titles: string[];
  authors: string;
  artists: string;
  anilist_id: string;
  mangaupdates_id: string;
  mangabaka_id: string;
  source_url: string;
  scanlator: string;
  coverUrl: string;
}

/**
 * Filters candidate English tags strictly against MangaDot's 99-tag allowlist.
 * When `isHentaiEntry` is true, guarantees ['Adult', 'Hentai', 'Doujinshi'] appear first.
 */
export function filterMangaDotTags(
  rawTags: string[],
  options?: { isHentaiEntry?: boolean }
): MangaDotTagFilterResult {
  const isHentaiEntry = options?.isHentaiEntry ?? true;
  const matchedSet = new Set<string>();
  const unmatchedSet = new Set<string>();
  const aliasHits: Array<{ from: string; to: string }> = [];

  if (isHentaiEntry) {
    for (const base of MANGADOT_BASE_GENRES) {
      matchedSet.add(base);
    }
  }

  for (const raw of rawTags) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (IGNORED_NOISE_TAGS.has(lower)) continue;

    const exact = ALLOWED_LOOKUP.get(lower);
    if (exact) {
      matchedSet.add(exact);
      continue;
    }

    const alias = TAG_SYNONYM_MAP[lower];
    if (alias && ALLOWED_LOOKUP.has(alias.toLowerCase())) {
      const canonical = ALLOWED_LOOKUP.get(alias.toLowerCase())!;
      if (!matchedSet.has(canonical)) {
        aliasHits.push({ from: trimmed, to: canonical });
      }
      matchedSet.add(canonical);
      continue;
    }

    unmatchedSet.add(trimmed);
  }

  // Ensure Adult, Hentai, Doujinshi always sit at positions 0..2 when present on hentai entries
  const ordered: string[] = [];
  if (isHentaiEntry) {
    for (const base of MANGADOT_BASE_GENRES) {
      ordered.push(base);
    }
  }
  for (const tag of matchedSet) {
    if (!ordered.includes(tag)) {
      ordered.push(tag);
    }
  }

  return {
    matched: ordered,
    unmatched: Array.from(unmatchedSet),
    aliasHits,
  };
}

/**
 * Validates and deduplicates an explicit user-edited list of MangaDot genres against the 99-tag allowlist.
 */
export function sanitizeAllowlistedGenres(genres: string[]): {
  valid: string[];
  invalid: string[];
} {
  const validSet = new Set<string>();
  const invalid: string[] = [];

  for (const raw of genres) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const exact = ALLOWED_LOOKUP.get(trimmed.toLowerCase());
    if (exact) {
      validSet.add(exact);
    } else {
      invalid.push(trimmed);
    }
  }

  return {
    valid: Array.from(validSet),
    invalid,
  };
}

export function createBlankMangaDotDraft(): MangaDotCreateDraft {
  return {
    title: '',
    description: '',
    status: 'Completed',
    country_of_origin: 'JP',
    genres: [...MANGADOT_BASE_GENRES],
    alt_titles: [],
    authors: '',
    artists: '',
    anilist_id: '',
    mangaupdates_id: '',
    mangabaka_id: '',
    source_url: '',
    scanlator: '',
    coverUrl: '',
  };
}

function inferMangaDotStatus(raw?: string): MangaDotStatusOption {
  if (!raw) return 'Completed';
  const lower = raw.trim().toLowerCase();
  if (lower === 'ongoing') return 'Ongoing';
  if (lower === 'hiatus') return 'Hiatus';
  if (lower === 'cancelled' || lower === 'canceled') return 'Cancelled';
  return 'Completed';
}

function inferMangaDotCountry(lang?: string): MangaDotCountryOption {
  if (!lang) return 'JP';
  const lower = lang.trim().toLowerCase();
  if (lower === 'ko' || lower === 'kr' || lower.startsWith('korean')) return 'KR';
  if (lower === 'zh' || lower === 'cn' || lower.startsWith('zh-') || lower.startsWith('chinese')) {
    return 'CN';
  }
  if (lower === 'en' || lower.startsWith('english')) return 'EN';
  return 'JP';
}

/**
 * Formats the Sources block for descriptions, strictly allowing DLsite and E-Hentai only
 * (excluding nhentai, MangaDex, and other providers).
 */
export function buildAllowedSourcesBlock(
  sourceUrls: Array<{ source: string; url: string }>
): string {
  const lines: string[] = [];
  const seen = new Set<string>();

  const dlsite = sourceUrls.find((s) => s.source === 'dlsite' && s.url?.trim());
  if (dlsite) {
    const url = dlsite.url.trim();
    if (!seen.has(url)) {
      seen.add(url);
      lines.push(`- DLsite: ${url}`);
    }
  }

  const ehentai = sourceUrls.find((s) => s.source === 'e-hentai' && s.url?.trim());
  if (ehentai) {
    const url = ehentai.url.trim();
    if (!seen.has(url)) {
      seen.add(url);
      lines.push(`- E-Hentai: ${url}`);
    }
  }

  if (lines.length === 0) return '';
  return ['Sources:', ...lines].join('\n');
}

/**
 * Formats namespaced tags into a Mihon-compatible Markdown table with \n line breaks:
 * | Category | Genre |
 * | --- | --- |
 * | Female | ... |
 * | Male | ... |
 * | Mixed | ... |
 * | Other | ... |
 */
export function buildMihonNamespacedTagsTable(namespacedTags?: NamespacedTags): string {
  if (!namespacedTags) return '';

  const categories: Array<{ label: string; tags: string[] }> = [
    { label: 'Female', tags: namespacedTags.female ?? [] },
    { label: 'Male', tags: namespacedTags.male ?? [] },
    { label: 'Mixed', tags: namespacedTags.mixed ?? [] },
    { label: 'Other', tags: namespacedTags.other ?? [] },
  ];

  const rows: string[] = [];
  for (const { label, tags } of categories) {
    const cleaned = Array.from(
      new Set(
        tags
          .map((t) => String(t ?? '').trim().replace(/\|/g, '/'))
          .filter(Boolean)
      )
    );
    if (cleaned.length > 0) {
      rows.push(`| ${label} | ${cleaned.join(', ')} |`);
    }
  }

  if (rows.length === 0) return '';
  return ['| Category | Genre |', '| --- | --- |', ...rows].join('\n');
}

export interface FormattedDescriptionInput {
  description?: {
    native?: string;
    english?: string;
  };
  sourceUrls?: Array<{ source: string; url: string }>;
  taxonomies?: {
    namespacedTags?: NamespacedTags;
  };
}

/**
 * Builds the complete description containing:
 * 1. Product summary (if available, DLsite-prioritized)
 * 2. Sources block (strictly DLsite & E-Hentai only — no nhentai or MangaDex)
 * 3. Namespaced tags table in Mihon reader Markdown format
 * All line breaks are normalized to LF (\n) for proper JSON / POST serialization to mangadot.net.
 */
export function buildFormattedDescription(metadata: FormattedDescriptionInput): string {
  const rawSummary = (
    metadata.description?.english?.trim() ||
    metadata.description?.native?.trim() ||
    ''
  ).replace(/\r\n?/g, '\n');
  const summary = sanitizeDescriptionText(rawSummary);

  const sourcesBlock = buildAllowedSourcesBlock(metadata.sourceUrls ?? []);
  const tagsTable = buildMihonNamespacedTagsTable(metadata.taxonomies?.namespacedTags);

  return [summary, sourcesBlock, tagsTable]
    .filter((section) => section.length > 0)
    .join('\n\n');
}

export function buildMangaDotDraftFromMetadata(metadata: CanonicalMetadata): {
  draft: MangaDotCreateDraft;
  tagReport: MangaDotTagFilterResult;
} {
  const isNonHentai = Boolean(
    metadata.ageRating && /^(all ages|r15|general|safe|suggestive)$/i.test(metadata.ageRating.trim())
  );
  const isHentaiEntry = !isNonHentai;

  const tagReport = filterMangaDotTags(metadata.taxonomies.tags, { isHentaiEntry });

  const rawPrimaryTitle =
    metadata.title.english?.trim() ||
    metadata.title.display?.trim() ||
    metadata.parseContext.cleanTitle?.trim() ||
    '';
  const primaryTitle = rawPrimaryTitle ? sanitizeTitleText(cleanSingleDisplayTitle(rawPrimaryTitle)) : '';

  const seenAlt = new Set<string>(primaryTitle ? [primaryTitle.toLowerCase()] : []);
  const altTitles: string[] = [];
  const pushAlt = (candidate?: string | null, allowCompoundSplit = true) => {
    const trimmed = candidate ? sanitizeTitleText(candidate) : '';
    if (!trimmed || altTitles.length >= 25) return;

    const pieces =
      allowCompoundSplit && /[\n|｜]|\/\/|／／/.test(trimmed)
        ? splitCompoundTitle(trimmed).map((v) => v.text)
        : [trimmed];

    for (const piece of pieces) {
      if (altTitles.length >= 25) break;
      const clean = sanitizeTitleText(piece);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenAlt.has(key)) continue;
      seenAlt.add(key);
      altTitles.push(clean);
    }
  };

  pushAlt(metadata.title.native);
  pushAlt(metadata.title.english);
  pushAlt(metadata.title.display);
  pushAlt(metadata.parseContext.cleanTitle);
  for (const alt of metadata.title.altTitles ?? []) {
    if (altTitles.length >= 25) break;
    pushAlt(alt);
  }

  const artistsList = metadata.creators.artists.filter((a) => a.trim().length > 0);
  const artistsJoined =
    artistsList.length > 0 ? artistsList.join(', ') : metadata.creators.circle?.trim() || '';

  const description = buildFormattedDescription(metadata);

  const preferredSource =
    metadata.sourceUrls.find((s) => s.source === 'dlsite') ??
    metadata.sourceUrls.find((s) => s.source === 'e-hentai') ??
    metadata.sourceUrls.find((s) => s.source === 'mangaupdates');
  const sourceUrl = preferredSource?.url || '';

  const draft: MangaDotCreateDraft = {
    title: primaryTitle,
    description,
    status: inferMangaDotStatus(metadata.publicationStatus),
    country_of_origin: inferMangaDotCountry(metadata.originalLanguage),
    genres: tagReport.matched,
    alt_titles: altTitles,
    authors: artistsJoined,
    artists: artistsJoined,
    anilist_id: metadata.identifiers.anilistId ? String(metadata.identifiers.anilistId).trim() : '',
    mangaupdates_id: metadata.identifiers.mangaUpdatesId
      ? String(metadata.identifiers.mangaUpdatesId).trim()
      : '',
    mangabaka_id: '',
    source_url: sourceUrl,
    scanlator: '',
    coverUrl: metadata.coverUrl || '',
  };

  return { draft, tagReport };
}

/**
 * Serializes the exact multipart/form-data fields expected by mangadot.net's create endpoint.
 * Normalizes description line endings strictly to LF (\n) for proper JSON and Mihon rendering.
 */
export function buildMangaDotFormFields(draft: MangaDotCreateDraft): Record<string, string> {
  const fields: Record<string, string> = {
    title: draft.title.trim(),
    description: draft.description.replace(/\r\n?/g, '\n').trim(),
    status: draft.status,
    country_of_origin: draft.country_of_origin,
    genres: JSON.stringify(draft.genres),
    alt_titles: JSON.stringify(draft.alt_titles.map((t) => t.trim()).filter(Boolean)),
    authors: draft.authors.trim(),
    artists: draft.artists.trim(),
    source_url: draft.source_url.trim(),
  };

  if (draft.scanlator.trim()) {
    fields.scanlator = draft.scanlator.trim();
  }
  if (draft.anilist_id.trim()) {
    fields.anilist_id = draft.anilist_id.trim();
  }
  if (draft.mangaupdates_id.trim()) {
    fields.mangaupdates_id = draft.mangaupdates_id.trim();
  }
  if (draft.mangabaka_id.trim()) {
    fields.mangabaka_id = draft.mangabaka_id.trim();
  }

  return fields;
}
