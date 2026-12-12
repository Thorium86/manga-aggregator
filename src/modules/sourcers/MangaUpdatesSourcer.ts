import type {
  ArtistCatalogListing,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ISourcerModule,
  ParsedQuery,
  RelatedWork,
  SourcerResult,
} from '../../core/types.ts';
import {
  sharedUnifiedHttpClient,
  type UnifiedHttpClient,
} from '../http/UnifiedHttpClient.ts';

import {
  sanitizeDescriptionText,
} from '../normalizers/TextSanitizer.ts';

export interface MangaUpdatesSourcerOptions {
  minDelayMs?: number;
  timeoutMs?: number;
  userAgent?: string;
  httpClient?: UnifiedHttpClient;
}

interface MuSearchHit {
  record?: {
    series_id?: number;
    title?: string;
    url?: string;
    description?: string;
    year?: string;
    type?: string;
    genres?: Array<{ genre?: string }>;
    image?: { url?: { original?: string; thumb?: string } };
  };
  hit_title?: string;
}

interface MuSeriesDetail {
  series_id: number;
  title: string;
  url?: string;
  associated?: Array<{ title?: string }>;
  description?: string;
  image?: { url?: { original?: string; thumb?: string } };
  type?: string;
  year?: string;
  genres?: Array<{ genre?: string }>;
  categories?: Array<{ category?: string; votes?: number; votes_plus?: number; votes_minus?: number }>;
  status?: string;
  completed?: boolean;
  authors?: Array<{ name?: string; author_id?: number; type?: string }>;
  related_series?: Array<{
    relation_type?: string;
    related_series_id?: number;
    related_series_name?: string;
  }>;
}

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;
const MU_API_BASE = 'https://api.mangaupdates.com/v1';

function normalizeCompare(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreMangaUpdatesTitle(target: string, candidate: string): number {
  const a = normalizeCompare(target);
  const b = normalizeCompare(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen >= 5 && minLen / maxLen >= 0.55 && (b.includes(a) || a.includes(b))) {
    return 0.86;
  }

  const tokensA = new Set(a.split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(b.split(' ').filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let hits = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) hits++;
  }
  return hits / Math.max(tokensA.size, tokensB.size);
}

/**
 * Decodes a MangaUpdates base36 URL slug (e.g. "njeqwry") into its numeric series_id string.
 */
export function decodeMangaUpdatesId(idOrSlug: string): string | null {
  const clean = idOrSlug.trim();
  if (/^\d{1,16}$/.test(clean)) return clean;
  if (!/^[a-z0-9]{4,14}$/i.test(clean)) return null;

  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let acc = 0n;
  for (const ch of clean.toLowerCase()) {
    const val = alphabet.indexOf(ch);
    if (val === -1) return null;
    acc = acc * 36n + BigInt(val);
  }
  return acc > 0n ? acc.toString() : null;
}

/**
 * Strips lightweight HTML / BBCode formatting from MangaUpdates descriptions into clean prose.
 */
export function cleanMangaUpdatesDescription(raw?: string | null): string {
  if (!raw) return '';
  const stripped = raw
    .replace(/\[url=[^\]]*\](.*?)\[\/url\]/gi, '$1')
    .replace(/\[\/?(?:b|i|u|s|spoiler|url|quote)\]/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return sanitizeDescriptionText(stripped);
}

function mapPublicationStatus(detail: MuSeriesDetail): string | undefined {
  if (detail.completed === true) return 'Completed';
  const raw = (detail.status || '').toLowerCase();
  if (raw.includes('complete')) return 'Completed';
  if (raw.includes('hiatus')) return 'Hiatus';
  if (raw.includes('cancel') || raw.includes('discontinued') || raw.includes('axed')) {
    return 'Cancelled';
  }
  if (raw.includes('ongoing')) return 'Ongoing';
  return undefined;
}

function mapOriginalLanguage(type?: string): string | undefined {
  const lower = (type || '').toLowerCase();
  if (lower.includes('manhwa')) return 'ko';
  if (lower.includes('manhua')) return 'zh';
  if (lower.includes('oel') || lower.includes('english')) return 'en';
  if (lower.includes('manga') || lower.includes('doujinshi') || lower.includes('novel')) {
    return 'ja';
  }
  return undefined;
}

export class MangaUpdatesSourcer implements ISourcerModule {
  public name = 'mangaupdates';
  public priority = 3;

  public static decodeMangaUpdatesId = decodeMangaUpdatesId;
  public static cleanMangaUpdatesDescription = cleanMangaUpdatesDescription;

  private httpClient: UnifiedHttpClient;
  private minDelayMs: number;
  private timeoutMs: number;
  private headers: Record<string, string>;

  constructor(options?: MangaUpdatesSourcerOptions) {
    this.minDelayMs = options?.minDelayMs ?? 600;
    this.timeoutMs = options?.timeoutMs ?? 12000;
    this.httpClient = options?.httpClient ?? sharedUnifiedHttpClient;
    this.headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': options?.userAgent ?? 'MangaMetadataHub/1.0',
    };
  }

  private async requestJson<T = Record<string, unknown>>(
    method: 'GET' | 'POST',
    pathStr: string,
    operation: string,
    body?: unknown
  ): Promise<T> {
    const url = `${MU_API_BASE}${pathStr}`;
    const res = await this.httpClient.requestText(url, {
      source: this.name,
      operation,
      method,
      headers: this.headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      timeoutMs: this.timeoutMs,
      limiterPolicy: { minDelayMs: this.minDelayMs },
      ...(method === 'GET' ? { coalesceKey: `mangaupdates:${url}` } : {}),
    });
    if (!res.ok) {
      const err = new Error(`MangaUpdates HTTP ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return JSON.parse(res.text) as T;
  }

  public canHandle(query: ParsedQuery): boolean {
    if (query.mangaUpdatesId) return true;
    return Boolean(query.cleanTitle && query.cleanTitle.trim().length >= 2);
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    if (query.mangaUpdatesId) {
      const numericId = decodeMangaUpdatesId(query.mangaUpdatesId);
      if (!numericId) return null;
      const detail = await this.fetchSeriesDetail(numericId);
      return detail ? MangaUpdatesSourcer.mapDetailToResult(detail, 1.0) : null;
    }

    const searchTitle = query.cleanTitle.trim();
    if (searchTitle.length < 2) return null;

    const searchData = await this.requestJson<{ results?: MuSearchHit[] }>(
      'POST',
      '/series/search',
      'series-search',
      {
        search: searchTitle,
        stype: 'title',
        perpage: 10,
      }
    );

    const hits: MuSearchHit[] = Array.isArray(searchData?.results) ? searchData.results : [];
    if (hits.length === 0) return null;

    let bestHit: MuSearchHit | null = null;
    let bestScore = 0;

    for (const hit of hits) {
      const rec = hit.record;
      if (!rec?.series_id || !rec.title) continue;

      const titleScore = scoreMangaUpdatesTitle(searchTitle, rec.title);
      const aliasScore = hit.hit_title ? scoreMangaUpdatesTitle(searchTitle, hit.hit_title) : 0;
      const score = Math.max(titleScore, aliasScore);

      if (score > bestScore) {
        bestScore = score;
        bestHit = hit;
      }
    }

    if (!bestHit?.record?.series_id || bestScore < 0.65) {
      return null;
    }

    const detail = await this.fetchSeriesDetail(String(bestHit.record.series_id));
    if (!detail) return null;

    // If caller provided an artist hint, verify or boost confidence when artists align
    let finalConfidence = Math.min(0.95, Math.max(0.68, bestScore));
    if (query.artist && detail.authors && detail.authors.length > 0) {
      const qArtist = normalizeCompare(query.artist);
      const artistMatched = detail.authors.some(
        (a) => a.name && normalizeCompare(a.name).includes(qArtist)
      );
      if (artistMatched) {
        finalConfidence = Math.min(0.98, finalConfidence + 0.08);
      } else if (bestScore < 0.85) {
        // Avoid matching a completely unrelated series when title match isn't near-exact and artist disagrees
        return null;
      }
    }

    return MangaUpdatesSourcer.mapDetailToResult(detail, finalConfidence);
  }

  private async fetchSeriesDetail(numericSeriesId: string): Promise<MuSeriesDetail | null> {
    if (!/^\d{1,16}$/.test(numericSeriesId)) return null;
    const data = await this.requestJson<MuSeriesDetail | undefined>(
      'GET',
      `/series/${numericSeriesId}`,
      'series-detail'
    );
    if (!data || !data.series_id) return null;
    return data;
  }

  public static mapDetailToResult(detail: MuSeriesDetail, confidence: number): SourcerResult {
    const associatedTitles = (detail.associated ?? [])
      .map((a) => (a.title || '').trim())
      .filter(Boolean);

    const nativeCandidate = associatedTitles.find((t) => CJK_REGEX.test(t));
    const titleNative = nativeCandidate || detail.title;
    const titleEnglish = detail.title;

    const genres = (detail.genres ?? [])
      .map((g) => (g.genre || '').trim())
      .filter(Boolean);

    // Keep community categories with non-negative net votes sorted by confidence
    const positiveCategories = (detail.categories ?? [])
      .filter((c) => c.category && (c.votes ?? 0) >= 0)
      .sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0))
      .slice(0, 25)
      .map((c) => c.category!.trim());

    const combinedTags = Array.from(new Set([...genres, ...positiveCategories]));

    const isAdult = genres.some((g) => /^(hentai|adult|smut|erotica)$/i.test(g));
    const ageRating = isAdult ? 'R18' : 'All Ages';

    const artists = Array.from(
      new Set(
        (detail.authors ?? [])
          .map((a) => (a.name || '').trim())
          .filter(Boolean)
      )
    );

    const description = cleanMangaUpdatesDescription(detail.description);
    const coverUrl = detail.image?.url?.original || detail.image?.url?.thumb || undefined;

    const relatedWorks: RelatedWork[] = (detail.related_series ?? [])
      .filter((rw) => rw.related_series_name)
      .slice(0, 15)
      .map((rw, idx) => {
        const rel = (rw.relation_type || '').toLowerCase();
        const relationship: RelatedWork['relationship'] = rel.includes('prequel')
          ? 'previous'
          : rel.includes('sequel')
            ? 'subsequent'
            : rel.includes('spin') || rel.includes('side')
              ? 'spin_off'
              : 'series_entry';
        return {
          relationship,
          workCode: rw.related_series_id ? `MU:${rw.related_series_id}` : undefined,
          title: rw.related_series_name!,
          order: idx + 1,
        };
      });

    return {
      sourceName: 'mangaupdates',
      sourceUrl: detail.url || `https://www.mangaupdates.com/series.html?id=${detail.series_id}`,
      confidence,
      identifiers: {
        mangaUpdatesId: String(detail.series_id),
      },
      titleNative,
      titleEnglish,
      altTitles: Array.from(new Set([detail.title, ...associatedTitles])),
      artists,
      description,
      descriptionEnglish: description || undefined,
      releaseDate: detail.year ? String(detail.year) : undefined,
      ageRating,
      publicationStatus: mapPublicationStatus(detail),
      originalLanguage: mapOriginalLanguage(detail.type),
      coverUrl,
      tags: combinedTags,
      series:
        relatedWorks.length > 0
          ? {
              relatedWorks,
            }
          : undefined,
    };
  }

  /**
   * Discovers works attributed to an author on MangaUpdates for the Artist Catalog.
   */
  public async searchByCreator(
    query: string,
    options?: {
      scope?: ArtistSearchScope;
      authorId?: string;
      page?: number;
      aliases?: string[];
    }
  ): Promise<ArtistSourcerDiscovery> {
    const startedAt = performance.now();
    const trimmed = query.trim();

    if (trimmed.length < 2) {
      return {
        sourceName: 'mangaupdates',
        status: 'empty',
        durationMs: 0,
        items: [],
        hasMore: false,
      };
    }

    try {
      let authorId = options?.authorId && /^\d{1,16}$/.test(options.authorId)
        ? options.authorId
        : undefined;
      let resolvedAuthorName = trimmed;

      if (!authorId) {
        const searchData = await this.requestJson<{
          results?: Array<{ record?: { id?: number; name?: string }; hit_name?: string }>;
        }>('POST', '/authors/search', 'author-search', {
          search: trimmed,
          perpage: 8,
        });
        const candidates = Array.isArray(searchData?.results) ? searchData.results : [];
        const queryNorm = normalizeCompare(trimmed);
        const aliasNorms = (options?.aliases ?? []).map(normalizeCompare).filter(Boolean);

        let bestMatch: { id: number; name: string; score: number } | null = null;
        for (const item of candidates) {
          const rec = item?.record;
          if (!rec?.id || !rec?.name) continue;
          const nameNorm = normalizeCompare(rec.name);
          const hitNorm = item.hit_name ? normalizeCompare(item.hit_name) : '';
          let score = Math.max(
            scoreMangaUpdatesTitle(trimmed, rec.name),
            item.hit_name ? scoreMangaUpdatesTitle(trimmed, item.hit_name) : 0
          );
          if (nameNorm === queryNorm || hitNorm === queryNorm) score = 1.0;
          if (aliasNorms.some((a) => a === nameNorm || a === hitNorm)) score = Math.max(score, 0.95);

          if (!bestMatch || score > bestMatch.score) {
            bestMatch = { id: rec.id, name: rec.name, score };
          }
        }

        if (!bestMatch || bestMatch.score < 0.8) {
          return {
            sourceName: 'mangaupdates',
            status: 'empty',
            durationMs: Math.round(performance.now() - startedAt),
            items: [],
            hasMore: false,
          };
        }

        authorId = String(bestMatch.id);
        resolvedAuthorName = bestMatch.name;
      }

      const seriesData = await this.requestJson<{
        series_list?: Array<{
          series_id?: number;
          title?: string;
          url?: string;
          year?: string;
          genres?: unknown[];
        }>;
      }>('POST', `/authors/${authorId}/series`, 'author-series', {
        orderby: 'year',
      });
      const list = Array.isArray(seriesData?.series_list) ? seriesData.series_list : [];

      const items: ArtistCatalogListing[] = [];
      for (const s of list) {
        if (!s?.series_id || !s?.title) continue;
        const genres: string[] = Array.isArray(s.genres)
          ? s.genres.filter((g: unknown): g is string => typeof g === 'string')
          : [];
        const isAdult = genres.some((g) => /^(hentai|adult|smut)$/i.test(g));

        items.push({
          source: 'mangaupdates',
          sourceId: String(s.series_id),
          title: s.title,
          titleEnglish: s.title,
          url: s.url || `https://www.mangaupdates.com/series.html?id=${s.series_id}`,
          releaseDate: s.year ? String(s.year) : undefined,
          language: 'English',
          category: isAdult ? 'Hentai' : 'Non-H',
          authors: [resolvedAuthorName],
          tags: genres,
          identifiers: {
            mangaUpdatesId: String(s.series_id),
          },
        });
      }

      return {
        sourceName: 'mangaupdates',
        status: items.length > 0 ? 'ok' : 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items,
        hasMore: false,
        detectedCreatorId: authorId,
      };
    } catch (err) {
      return {
        sourceName: 'mangaupdates',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
        error: err instanceof Error ? err.message : 'MangaUpdates creator search failed.',
      };
    }
  }
}
