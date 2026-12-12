import type {
  ArtistCatalogListing,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ISourcerModule,
  NamespacedTags,
  ParsedQuery,
  SourcerResult,
} from '../../core/types.ts';
import { TagNormalizer } from '../normalizers/TagNormalizer.ts';
import { inferLanguageNameFromTitle } from '../normalizers/LanguageCatalog.ts';
import {
  sharedUnifiedHttpClient,
  type UnifiedHttpClient,
} from '../http/UnifiedHttpClient.ts';

export interface NHentaiSourcerOptions {
  minDelayMs?: number;
  timeoutMs?: number;
  userAgent?: string;
  httpClient?: UnifiedHttpClient;
}

export interface NHentaiV2Tag {
  id?: number;
  type: string;
  name: string;
  slug?: string;
  count?: number;
}

interface NHentaiV2Gallery {
  id: number;
  media_id: string;
  title: {
    english?: string;
    japanese?: string;
    pretty?: string;
  };
  cover?: {
    path?: string;
    width?: number;
    height?: number;
  };
  thumbnail?: {
    path?: string;
  };
  scanlator?: string;
  upload_date?: number;
  num_pages?: number;
  tags?: NHentaiV2Tag[];
}

interface NHentaiV2SearchHit {
  id: number;
  media_id: string;
  english_title?: string;
  japanese_title?: string;
  thumbnail?: string;
  num_pages?: number;
  tag_ids?: number[];
}

const NH_API_BASE = 'https://nhentai.net/api/v2';
const NH_THUMB_CDN = 'https://t3.nhentai.net';
const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

function normalizeCompare(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreNHentaiTitle(target: string, candidate: string): number {
  const a = normalizeCompare(target);
  const b = normalizeCompare(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen >= 5 && minLen / maxLen >= 0.55 && (b.includes(a) || a.includes(b))) {
    return 0.85;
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

function inferLanguageFromTitle(title: string): string {
  return inferLanguageNameFromTitle(title, 'Japanese');
}

const RELEASE_TAG_IGNORE = /^(?:DL版|デジタル|中国翻訳|漢化|韓国翻訳|英訳|カラー|フルカラー|無修正|修正|単話|同人誌|漫画|コミック|成人向け|18禁|Digital|Uncensored)$/i;

function extractJapaneseCreatorAlias(jpTitle?: string): string | null {
  if (!jpTitle) return null;
  const regex = /[\[【]([^\]】()（）]+?)(?:\s*[(\（]([^\]】)）]+?)[)\）])?[\]】]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(jpTitle)) !== null) {
    const candidate = (match[2] || match[1] || '').trim();
    if (
      candidate &&
      CJK_REGEX.test(candidate) &&
      candidate.length <= 30 &&
      !RELEASE_TAG_IGNORE.test(candidate)
    ) {
      return candidate;
    }
  }
  return null;
}

function buildCdnUrl(relativePath?: string): string | undefined {
  if (!relativePath) return undefined;
  const clean = relativePath.replace(/^\/+/, '');
  if (!/^[a-z0-9/_.-]+$/i.test(clean)) return undefined;
  return `${NH_THUMB_CDN}/${clean}`;
}

export class NHentaiSourcer implements ISourcerModule {
  public name = 'nhentai';
  public priority = 4;

  private httpClient: UnifiedHttpClient;
  private minDelayMs: number;
  private timeoutMs: number;
  private headers: Record<string, string>;
  private galleryCache = new Map<string, { data: NHentaiV2Gallery; expiresAt: number }>();
  private readonly galleryCacheTtlMs = 10 * 60 * 1000;
  private readonly galleryCacheMaxEntries = 200;

  constructor(options?: NHentaiSourcerOptions) {
    this.minDelayMs = options?.minDelayMs ?? 1200;
    this.timeoutMs = options?.timeoutMs ?? 12000;
    this.httpClient = options?.httpClient ?? sharedUnifiedHttpClient;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': options?.userAgent ?? 'MangaMetadataHub/1.0 (+https://mangadot.net)',
    };
    const apiKey = process.env.NHENTAI_API_KEY?.trim();
    if (apiKey) {
      headers.Authorization = `Key ${apiKey}`;
    }
    this.headers = headers;
  }

  private async getWithRetry<T = unknown>(
    pathStr: string,
    config?: { params?: Record<string, string | number> },
    maxRetries = 2
  ): Promise<{ data: T }> {
    const urlObj = new URL(`${NH_API_BASE}${pathStr}`);
    if (config?.params) {
      for (const [k, v] of Object.entries(config.params)) {
        urlObj.searchParams.set(k, String(v));
      }
    }
    const fullUrl = urlObj.toString();
    const operation = pathStr.startsWith('/galleries/') ? 'gallery' : 'search';

    let attempt = 0;
    while (true) {
      try {
        const res = await this.httpClient.requestText(fullUrl, {
          source: this.name,
          operation,
          method: 'GET',
          headers: this.headers,
          timeoutMs: this.timeoutMs,
          limiterPolicy: { minDelayMs: this.minDelayMs },
          coalesceKey: `nhentai:${fullUrl}`,
        });
        if (!res.ok) {
          const err = new Error(`nhentai HTTP ${res.status}`) as Error & {
            status: number;
            response: { status: number; headers: Record<string, string> };
          };
          err.status = res.status;
          err.response = { status: res.status, headers: res.headers };
          throw err;
        }
        return { data: JSON.parse(res.text) as T };
      } catch (err) {
        const httpErr = err as {
          status?: number;
          response?: { status?: number; headers?: Record<string, string> };
        };
        const status = httpErr?.status ?? httpErr?.response?.status;
        if (status === 429 && attempt < maxRetries) {
          attempt++;
          const retryHeader = Number(httpErr?.response?.headers?.['retry-after']);
          const backoffMs =
            Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(6000, retryHeader * 1000)
              : 1500 * attempt;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }
        throw err;
      }
    }
  }

  public canHandle(query: ParsedQuery): boolean {
    if (query.nhentaiId) return true;
    return Boolean(query.cleanTitle && query.cleanTitle.trim().length >= 2);
  }

  /**
   * Splits nhentai v2 categorized tags into creators, parodies, language, category, flat tags, and inferred namespaces.
   */
  public static classifyV2Tags(tags: NHentaiV2Tag[]): {
    artists: string[];
    circle?: string;
    parodies: string[];
    languages: string[];
    category?: string;
    flatTags: string[];
    namespacedTags: NamespacedTags;
  } {
    const artists: string[] = [];
    let circle: string | undefined;
    const parodies: string[] = [];
    const languages: string[] = [];
    let category: string | undefined;
    const flatSet = new Set<string>();
    const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
      male: new Set(),
      female: new Set(),
      mixed: new Set(),
      other: new Set(),
    };

    for (const t of tags) {
      const name = (t.name || '').trim();
      if (!name) continue;
      const type = (t.type || '').toLowerCase();

      if (type === 'artist') {
        artists.push(name);
      } else if (type === 'group') {
        if (!circle) circle = name;
      } else if (type === 'parody') {
        parodies.push(name);
      } else if (type === 'language') {
        if (name.toLowerCase() !== 'translated') {
          languages.push(name.charAt(0).toUpperCase() + name.slice(1).toLowerCase());
        }
      } else if (type === 'category') {
        if (!category) category = name;
      } else if (type === 'tag') {
        const lower = name.toLowerCase();
        flatSet.add(lower);
        const inferred = TagNormalizer.inferNamespace(lower);
        nsBuckets[inferred].add(lower);
      }
    }

    return {
      artists: Array.from(new Set(artists)),
      circle,
      parodies: Array.from(new Set(parodies)),
      languages: Array.from(new Set(languages)),
      category,
      flatTags: Array.from(flatSet),
      namespacedTags: {
        male: Array.from(nsBuckets.male),
        female: Array.from(nsBuckets.female),
        mixed: Array.from(nsBuckets.mixed),
        other: Array.from(nsBuckets.other),
      },
    };
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    if (query.nhentaiId) {
      const gallery = await this.fetchGallery(query.nhentaiId);
      return gallery ? NHentaiSourcer.mapGalleryToResult(gallery, 1.0) : null;
    }

    const searchTitle = query.cleanTitle.trim();
    if (searchTitle.length < 2) return null;

    const candidateTerms = query.artist
      ? [`${searchTitle} artist:"${query.artist.replace(/"/g, '')}"`, searchTitle]
      : [searchTitle];

    let hits: NHentaiV2SearchHit[] = [];
    for (const term of candidateTerms) {
      const res = await this.getWithRetry<{ result?: NHentaiV2SearchHit[] }>('/search', {
        params: { query: term, page: 1 },
      });
      const found = Array.isArray(res.data?.result) ? (res.data.result as NHentaiV2SearchHit[]) : [];
      if (found.length > 0) {
        hits = found;
        break;
      }
    }

    if (hits.length === 0) return null;

    // Score hits preferring exact title overlap + English/Japanese editions over third-language translations
    let bestHit: NHentaiV2SearchHit | null = null;
    let bestScore = 0;

    for (const hit of hits) {
      const enScore = hit.english_title ? scoreNHentaiTitle(searchTitle, hit.english_title) : 0;
      const jpScore = hit.japanese_title ? scoreNHentaiTitle(searchTitle, hit.japanese_title) : 0;
      let score = Math.max(enScore, jpScore);

      if (query.artist) {
        const hay = `${hit.english_title || ''} ${hit.japanese_title || ''}`.toLowerCase();
        if (hay.includes(query.artist.toLowerCase())) {
          score += 0.08;
        }
      }

      const lang = inferLanguageFromTitle(hit.english_title || '');
      if (lang === 'English') score += 0.04;
      else if (lang === 'Japanese') score += 0.02;

      if (score > bestScore) {
        bestScore = score;
        bestHit = hit;
      }
    }

    if (!bestHit || bestScore < 0.65) return null;

    const gallery = await this.fetchGallery(String(bestHit.id));
    if (!gallery) return null;

    return NHentaiSourcer.mapGalleryToResult(gallery, Math.min(0.95, bestScore));
  }

  /**
   * Searches nhentai for matching galleries (chapters/parts/editions) of a work title.
   * Used by ChapterAutoFinder during selective metadata regeneration.
   */
  public async searchMatchingGalleries(
    searchTitle: string,
    artist?: string,
    maxResults = 10
  ): Promise<
    Array<{
      id: string;
      url: string;
      title: string;
      nativeTitle?: string;
      coverUrl?: string;
      language: string;
      pageCount?: number;
      score: number;
    }>
  > {
    const cleanTitle = searchTitle.trim();
    if (cleanTitle.length < 2) return [];

    const candidateTerms = artist?.trim()
      ? [`${cleanTitle} artist:"${artist.trim().replace(/"/g, '')}"`, cleanTitle]
      : [cleanTitle];

    let hits: NHentaiV2SearchHit[] = [];
    for (const term of candidateTerms) {
      const res = await this.getWithRetry<{ result?: NHentaiV2SearchHit[] }>('/search', {
        params: { query: term, page: 1 },
      });
      const found = Array.isArray(res.data?.result) ? (res.data.result as NHentaiV2SearchHit[]) : [];
      if (found.length > 0) {
        hits = found;
        break;
      }
    }

    const scored: Array<{
      id: string;
      url: string;
      title: string;
      nativeTitle?: string;
      coverUrl?: string;
      language: string;
      pageCount?: number;
      score: number;
    }> = [];

    for (const hit of hits) {
      const enTitle = hit.english_title?.trim() || '';
      const jpTitle = hit.japanese_title?.trim() || '';
      const enScore = enTitle ? scoreNHentaiTitle(cleanTitle, enTitle) : 0;
      const jpScore = jpTitle ? scoreNHentaiTitle(cleanTitle, jpTitle) : 0;
      let score = Math.max(enScore, jpScore);

      if (artist?.trim()) {
        const hay = `${enTitle} ${jpTitle}`.toLowerCase();
        if (hay.includes(artist.trim().toLowerCase())) {
          score += 0.08;
        }
      }

      if (score < 0.52) continue;

      const displayTitle = enTitle || jpTitle || `nhentai #${hit.id}`;
      const coverUrl = hit.thumbnail
        ? hit.thumbnail.startsWith('http')
          ? hit.thumbnail
          : `${NH_THUMB_CDN}/${hit.thumbnail.replace(/^\/+/, '')}`
        : undefined;
      scored.push({
        id: String(hit.id),
        url: `https://nhentai.net/g/${hit.id}/`,
        title: displayTitle,
        nativeTitle: jpTitle || undefined,
        coverUrl,
        language: inferLanguageFromTitle(enTitle || jpTitle),
        pageCount: typeof hit.num_pages === 'number' && hit.num_pages > 0 ? hit.num_pages : undefined,
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(20, maxResults)));
  }

  private async fetchGallery(galleryId: string): Promise<NHentaiV2Gallery | null> {
    const cleanId = galleryId.trim();
    if (!/^\d{1,8}$/.test(cleanId)) return null;

    const cached = this.galleryCache.get(cleanId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const res = await this.getWithRetry<NHentaiV2Gallery>(`/galleries/${cleanId}`);
    const data = res.data as NHentaiV2Gallery | undefined;
    if (!data || !data.id) return null;

    if (this.galleryCache.size >= this.galleryCacheMaxEntries) {
      const oldestKey = this.galleryCache.keys().next().value;
      if (oldestKey) this.galleryCache.delete(oldestKey);
    }
    this.galleryCache.set(cleanId, {
      data,
      expiresAt: Date.now() + this.galleryCacheTtlMs,
    });
    return data;
  }

  public static mapGalleryToResult(gallery: NHentaiV2Gallery, confidence: number): SourcerResult {
    const classified = NHentaiSourcer.classifyV2Tags(gallery.tags ?? []);

    const titleNative =
      gallery.title.japanese?.trim() ||
      gallery.title.english?.trim() ||
      gallery.title.pretty?.trim() ||
      `nhentai #${gallery.id}`;
    const titleEnglish =
      gallery.title.pretty?.trim() || gallery.title.english?.trim() || undefined;

    const altTitles = Array.from(
      new Set(
        [gallery.title.pretty, gallery.title.english, gallery.title.japanese]
          .map((t) => (t || '').trim())
          .filter(Boolean)
      )
    );

    const releaseDate =
      typeof gallery.upload_date === 'number' && gallery.upload_date > 0
        ? new Date(gallery.upload_date * 1000).toISOString().slice(0, 10)
        : undefined;

    const ageRating =
      classified.category && /^non-h$/i.test(classified.category) ? 'All Ages' : 'R18';

    return {
      sourceName: 'nhentai',
      sourceUrl: `https://nhentai.net/g/${gallery.id}/`,
      confidence,
      identifiers: {
        nhentaiId: String(gallery.id),
      },
      titleNative,
      titleEnglish,
      altTitles,
      circle: classified.circle,
      artists: classified.artists,
      description: '',
      releaseDate,
      ageRating,
      coverUrl: buildCdnUrl(gallery.cover?.path || gallery.thumbnail?.path),
      tags: classified.flatTags,
      namespacedTags: classified.namespacedTags,
      parodies: classified.parodies,
    };
  }

  /**
   * Discovers galleries by artist or group via nhentai v2 search API.
   */
  public async searchByCreator(
    query: string,
    options?: {
      scope?: ArtistSearchScope;
      page?: number;
    }
  ): Promise<ArtistSourcerDiscovery> {
    const startedAt = performance.now();
    const trimmed = query.trim();
    const page = Math.max(1, Math.min(20, Math.floor(options?.page ?? 1)));
    const scope = options?.scope === 'circle' ? 'group' : 'artist';

    if (trimmed.length < 2) {
      return {
        sourceName: 'nhentai',
        status: 'empty',
        durationMs: 0,
        items: [],
        hasMore: false,
      };
    }

    try {
      const sanitized = trimmed.replace(/"/g, '').toLowerCase();
      let res = await this.getWithRetry<{ result?: NHentaiV2SearchHit[]; num_pages?: number }>('/search', {
        params: { query: `${scope}:"${sanitized}"`, page },
      });

      let hits: NHentaiV2SearchHit[] = Array.isArray(res.data?.result) ? res.data.result : [];
      let totalPages = Number(res.data?.num_pages ?? 1);

      // Fallback to broader quoted query on page 1 if strict tag qualifier yields nothing
      if (hits.length === 0 && page === 1) {
        res = await this.getWithRetry<{ result?: NHentaiV2SearchHit[]; num_pages?: number }>('/search', {
          params: { query: `"${trimmed.replace(/"/g, '')}"`, page: 1 },
        });
        hits = Array.isArray(res.data?.result) ? res.data.result : [];
        totalPages = Number(res.data?.num_pages ?? 1);
      }

      const aliasCounter = new Map<string, number>();
      const items: ArtistCatalogListing[] = [];

      for (const hit of hits) {
        if (!hit?.id) continue;
        const displayTitle = hit.english_title || hit.japanese_title || `nhentai #${hit.id}`;
        const jpAlias = extractJapaneseCreatorAlias(hit.japanese_title);
        if (jpAlias) {
          aliasCounter.set(jpAlias, (aliasCounter.get(jpAlias) ?? 0) + 1);
        }

        items.push({
          source: 'nhentai',
          sourceId: String(hit.id),
          title: displayTitle,
          titleNative: hit.japanese_title || undefined,
          titleEnglish: hit.english_title || undefined,
          url: `https://nhentai.net/g/${hit.id}/`,
          coverUrl: buildCdnUrl(hit.thumbnail),
          language: inferLanguageFromTitle(displayTitle),
          category: 'Doujinshi',
          pageCount: typeof hit.num_pages === 'number' ? hit.num_pages : undefined,
          authors: scope === 'artist' ? [trimmed] : [],
          circle: scope === 'group' ? trimmed : undefined,
          tags: [],
          identifiers: {
            nhentaiId: String(hit.id),
          },
        });
      }

      const detectedAliases = Array.from(aliasCounter.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([alias]) => alias);

      return {
        sourceName: 'nhentai',
        status: items.length > 0 ? 'ok' : 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items,
        hasMore: page < totalPages,
        nextPage: page < totalPages ? page + 1 : undefined,
        detectedAliases,
      };
    } catch (err) {
      return {
        sourceName: 'nhentai',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
        error: err instanceof Error ? err.message : 'nhentai creator search failed.',
      };
    }
  }
}
