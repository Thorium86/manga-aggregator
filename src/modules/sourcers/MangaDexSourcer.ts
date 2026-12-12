import type {
  ArtistCatalogListing,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ExternalChapter,
  ISourcerModule,
  ParsedQuery,
  SourcerResult,
} from '../../core/types.ts';
import { decodeMangaUpdatesId } from './MangaUpdatesSourcer.ts';
import {
  sharedUnifiedHttpClient,
  type UnifiedHttpClient,
} from '../http/UnifiedHttpClient.ts';

export interface MangaDexSourcerOptions {
  minDelayMs?: number;
  timeoutMs?: number;
  userAgent?: string;
  httpClient?: UnifiedHttpClient;
}

interface MdRelationship {
  id: string;
  type: string;
  attributes?: {
    name?: string;
    fileName?: string;
  };
}

interface MdMangaEntity {
  id: string;
  attributes: {
    title: Record<string, string>;
    altTitles?: Array<Record<string, string>>;
    description?: Record<string, string>;
    links?: Record<string, string>;
    originalLanguage?: string;
    status?: string;
    year?: number | null;
    contentRating?: string;
    tags?: Array<{
      id: string;
      attributes?: {
        name?: Record<string, string>;
        group?: string;
      };
    }>;
  };
  relationships?: MdRelationship[];
}

export interface MdFeedChapterEntity {
  id: string;
  attributes: {
    volume?: string | null;
    chapter?: string | null;
    title?: string | null;
    translatedLanguage?: string;
    pages?: number;
    publishAt?: string;
    externalUrl?: string | null;
  };
  relationships?: MdRelationship[];
}

const MD_API_BASE = 'https://api.mangadex.org';
const MD_COVER_BASE = 'https://uploads.mangadex.org/covers';
const ALL_RATINGS = ['safe', 'suggestive', 'erotica', 'pornographic'] as const;
const UUID_REGEX = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function normalizeCompare(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreMangaDexTitle(target: string, candidate: string): number {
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

function mapStatus(raw?: string): string | undefined {
  const lower = (raw || '').toLowerCase();
  if (lower === 'completed') return 'Completed';
  if (lower === 'ongoing') return 'Ongoing';
  if (lower === 'hiatus') return 'Hiatus';
  if (lower === 'cancelled') return 'Cancelled';
  return undefined;
}

function mapAgeRating(rating?: string): string {
  const lower = (rating || '').toLowerCase();
  if (lower === 'pornographic' || lower === 'erotica') return 'R18';
  if (lower === 'suggestive') return 'Suggestive';
  return 'All Ages';
}

function mapLangLabel(code?: string): string {
  const lower = (code || '').toLowerCase();
  if (lower.startsWith('en')) return 'English';
  if (lower.startsWith('ja')) return 'Japanese';
  if (lower.startsWith('zh')) return 'Chinese';
  if (lower.startsWith('ko')) return 'Korean';
  if (lower.startsWith('es')) return 'Spanish';
  if (lower.startsWith('fr')) return 'French';
  return code ? code.toUpperCase() : 'English';
}

function buildRatingQuery(): URLSearchParams {
  const params = new URLSearchParams();
  for (const r of ALL_RATINGS) {
    params.append('contentRating[]', r);
  }
  return params;
}

export class MangaDexSourcer implements ISourcerModule {
  public name = 'mangadex';
  public priority = 5;

  private httpClient: UnifiedHttpClient;
  private minDelayMs: number;
  private timeoutMs: number;
  private headers: Record<string, string>;

  constructor(options?: MangaDexSourcerOptions) {
    this.minDelayMs = options?.minDelayMs ?? 450;
    this.timeoutMs = options?.timeoutMs ?? 12000;
    this.httpClient = options?.httpClient ?? sharedUnifiedHttpClient;
    this.headers = {
      Accept: 'application/json',
      'User-Agent': options?.userAgent ?? 'MangaMetadataHub/1.0',
    };
  }

  private async getJson<T = Record<string, unknown>>(
    pathAndQuery: string,
    operation: string
  ): Promise<T> {
    const url = `${MD_API_BASE}${pathAndQuery}`;
    const res = await this.httpClient.requestText(url, {
      source: this.name,
      operation,
      method: 'GET',
      headers: this.headers,
      timeoutMs: this.timeoutMs,
      limiterPolicy: { minDelayMs: this.minDelayMs },
      coalesceKey: `mangadex:${url}`,
    });
    if (!res.ok) {
      const err = new Error(`MangaDex HTTP ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return JSON.parse(res.text) as T;
  }

  public canHandle(query: ParsedQuery): boolean {
    if (query.mangaDexId) return true;
    return Boolean(query.cleanTitle && query.cleanTitle.trim().length >= 2);
  }

  /**
   * Deduplicates a MangaDex chapter feed by (volume, chapter), preferring English translations
   * and entries with explicit chapter titles, sorted numerically ascending.
   */
  public static deduplicateChapters(rawFeed: MdFeedChapterEntity[]): ExternalChapter[] {
    const byKey = new Map<string, { item: ExternalChapter; score: number }>();

    for (const ch of rawFeed) {
      if (!ch?.id || !ch.attributes) continue;
      const vol = ch.attributes.volume?.trim() || undefined;
      const num = ch.attributes.chapter?.trim() || undefined;
      const title = ch.attributes.title?.trim() || undefined;
      const lang = ch.attributes.translatedLanguage?.trim() || undefined;
      const groupRel = ch.relationships?.find((r) => r.type === 'scanlation_group');
      const scanlationGroup = groupRel?.attributes?.name?.trim() || undefined;

      const key = num ? `${vol ?? ''}:${num}` : `oneshot:${ch.id}`;
      let score = 0;
      if (lang === 'en') score += 10;
      else if (lang === 'ja') score += 5;
      if (title) score += 3;
      if ((ch.attributes.pages ?? 0) > 0) score += 2;

      const mapped: ExternalChapter = {
        id: ch.id,
        source: 'mangadex',
        volume: vol,
        chapterNumber: num,
        title,
        language: mapLangLabel(lang),
        pageCount: typeof ch.attributes.pages === 'number' ? ch.attributes.pages : undefined,
        scanlationGroup,
        publishedAt: ch.attributes.publishAt ? ch.attributes.publishAt.slice(0, 10) : undefined,
        sourceUrl: `https://mangadex.org/chapter/${ch.id}`,
      };

      const prev = byKey.get(key);
      if (!prev || score > prev.score) {
        byKey.set(key, { item: mapped, score });
      }
    }

    return Array.from(byKey.values())
      .map((entry) => entry.item)
      .sort((a, b) => {
        const volA = a.volume ? Number(a.volume) : Number.MAX_SAFE_INTEGER;
        const volB = b.volume ? Number(b.volume) : Number.MAX_SAFE_INTEGER;
        if (Number.isFinite(volA) && Number.isFinite(volB) && volA !== volB) {
          return volA - volB;
        }
        const chA = a.chapterNumber ? Number(a.chapterNumber) : Number.MAX_SAFE_INTEGER;
        const chB = b.chapterNumber ? Number(b.chapterNumber) : Number.MAX_SAFE_INTEGER;
        if (Number.isFinite(chA) && Number.isFinite(chB) && chA !== chB) {
          return chA - chB;
        }
        return (a.chapterNumber || a.title || '').localeCompare(b.chapterNumber || b.title || '');
      });
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    let matched: MdMangaEntity | null = null;
    let confidence = 0.85;

    if (query.mangaDexId && UUID_REGEX.test(query.mangaDexId)) {
      const params = new URLSearchParams();
      params.append('includes[]', 'author');
      params.append('includes[]', 'artist');
      params.append('includes[]', 'cover_art');
      const data = await this.getJson<{ data?: MdMangaEntity }>(
        `/manga/${query.mangaDexId}?${params.toString()}`,
        'resolve-id'
      );
      matched = data?.data || null;
      confidence = 1.0;
    } else {
      const searchTitle = query.cleanTitle.trim();
      if (searchTitle.length < 2) return null;

      const params = buildRatingQuery();
      params.set('title', searchTitle);
      params.set('limit', '10');
      params.append('includes[]', 'author');
      params.append('includes[]', 'artist');
      params.append('includes[]', 'cover_art');

      const data = await this.getJson<{ data?: MdMangaEntity[] }>(
        `/manga?${params.toString()}`,
        'search'
      );
      const list: MdMangaEntity[] = Array.isArray(data?.data) ? data.data : [];
      if (list.length === 0) return null;

      let bestScore = 0;
      for (const entity of list) {
        const candidateTitles: string[] = [
          ...Object.values(entity.attributes.title || {}),
          ...(entity.attributes.altTitles ?? []).flatMap((obj) => Object.values(obj)),
        ];

        let score = 0;
        for (const t of candidateTitles) {
          score = Math.max(score, scoreMangaDexTitle(searchTitle, t));
        }

        if (query.artist) {
          const creators = (entity.relationships ?? [])
            .filter((r) => r.type === 'author' || r.type === 'artist')
            .map((r) => normalizeCompare(r.attributes?.name || ''));
          const qArtist = normalizeCompare(query.artist);
          if (creators.some((c) => c && (c.includes(qArtist) || qArtist.includes(c)))) {
            score = Math.min(1, score + 0.1);
          } else if (score < 0.85) {
            score -= 0.15;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          matched = entity;
        }
      }

      if (!matched || bestScore < 0.65) return null;
      confidence = Math.min(0.96, bestScore);
    }

    if (!matched) return null;

    // Fetch chapter list feed for this manga (best-effort so metadata still returns if feed fails)
    let externalChapters: ExternalChapter[] = [];
    try {
      const feedParams = buildRatingQuery();
      feedParams.set('limit', '100');
      feedParams.set('order[volume]', 'asc');
      feedParams.set('order[chapter]', 'asc');
      feedParams.append('includes[]', 'scanlation_group');

      const feedData = await this.getJson<{ data?: MdFeedChapterEntity[] }>(
        `/manga/${matched.id}/feed?${feedParams.toString()}`,
        'feed'
      );
      const rawFeed: MdFeedChapterEntity[] = Array.isArray(feedData?.data) ? feedData.data : [];
      externalChapters = MangaDexSourcer.deduplicateChapters(rawFeed);
    } catch {
      externalChapters = [];
    }

    return MangaDexSourcer.mapMangaToResult(matched, externalChapters, confidence);
  }

  public static mapMangaToResult(
    manga: MdMangaEntity,
    externalChapters: ExternalChapter[],
    confidence: number
  ): SourcerResult {
    const attrs = manga.attributes;
    const primaryTitles = attrs.title || {};
    const altTitleObjects = attrs.altTitles ?? [];

    const allTitlesByLang = new Map<string, string[]>();
    const addTitle = (lang: string, val: string) => {
      const clean = val.trim();
      if (!clean) return;
      const arr = allTitlesByLang.get(lang) ?? [];
      if (!arr.includes(clean)) arr.push(clean);
      allTitlesByLang.set(lang, arr);
    };

    for (const [lang, val] of Object.entries(primaryTitles)) {
      addTitle(lang, val);
    }
    for (const obj of altTitleObjects) {
      for (const [lang, val] of Object.entries(obj)) {
        addTitle(lang, val);
      }
    }

    const firstPrimary = Object.values(primaryTitles)[0] || manga.id;
    const titleEnglish =
      primaryTitles.en || allTitlesByLang.get('en')?.[0] || primaryTitles['ja-ro'] || firstPrimary;
    const titleNative =
      allTitlesByLang.get('ja')?.[0] ||
      allTitlesByLang.get('ko')?.[0] ||
      allTitlesByLang.get('zh')?.[0] ||
      firstPrimary;

    const altTitles = Array.from(
      new Set(Array.from(allTitlesByLang.values()).flat())
    );

    const descMap = attrs.description || {};
    const descriptionEnglish = descMap.en?.trim() || undefined;
    const descriptionNative = descMap.ja?.trim() || descriptionEnglish || Object.values(descMap)[0] || '';

    const creators = Array.from(
      new Set(
        (manga.relationships ?? [])
          .filter((r) => r.type === 'author' || r.type === 'artist')
          .map((r) => (r.attributes?.name || '').trim())
          .filter(Boolean)
      )
    );

    const coverRel = manga.relationships?.find((r) => r.type === 'cover_art');
    const coverFile = coverRel?.attributes?.fileName?.trim();
    const coverUrl =
      coverFile && /^[a-z0-9._-]+$/i.test(coverFile)
        ? `${MD_COVER_BASE}/${manga.id}/${coverFile}.512.jpg`
        : undefined;

    const tags = Array.from(
      new Set(
        (attrs.tags ?? [])
          .map((t) => t.attributes?.name?.en?.trim())
          .filter((t): t is string => Boolean(t))
      )
    );

    const links = attrs.links || {};
    const identifiers: SourcerResult['identifiers'] = {
      mangaDexId: manga.id,
    };
    if (links.mu && /^[a-z0-9]{4,16}$/i.test(links.mu.trim())) {
      const rawMu = links.mu.trim();
      identifiers.mangaUpdatesId = decodeMangaUpdatesId(rawMu) ?? rawMu;
    }
    if (links.al && /^\d{1,12}$/.test(links.al.trim())) {
      identifiers.anilistId = links.al.trim();
    }

    return {
      sourceName: 'mangadex',
      sourceUrl: `https://mangadex.org/title/${manga.id}`,
      confidence,
      identifiers,
      titleNative,
      titleEnglish,
      altTitles,
      artists: creators,
      description: descriptionNative,
      descriptionEnglish,
      releaseDate: attrs.year ? String(attrs.year) : undefined,
      ageRating: mapAgeRating(attrs.contentRating),
      publicationStatus: mapStatus(attrs.status),
      originalLanguage: attrs.originalLanguage,
      coverUrl,
      tags,
      series:
        externalChapters.length > 0
          ? {
              externalChapters,
              relatedWorks: [],
            }
          : undefined,
    };
  }

  /**
   * Discovers works by an author/artist on MangaDex without bulk-fetching chapter feeds.
   */
  public async searchByCreator(
    query: string,
    options?: {
      scope?: ArtistSearchScope;
      authorId?: string;
      offset?: number;
      aliases?: string[];
    }
  ): Promise<ArtistSourcerDiscovery> {
    const startedAt = performance.now();
    const trimmed = query.trim();
    const offset = Math.max(0, Math.min(500, Math.floor(options?.offset ?? 0)));
    const limit = 25;

    if (trimmed.length < 2) {
      return {
        sourceName: 'mangadex',
        status: 'empty',
        durationMs: 0,
        items: [],
        hasMore: false,
      };
    }

    try {
      let authorId =
        options?.authorId && UUID_REGEX.test(options.authorId) ? options.authorId : undefined;
      let authorName = trimmed;

      if (!authorId) {
        const authParams = new URLSearchParams({ name: trimmed, limit: '8' });
        const authData = await this.getJson<{
          data?: Array<{ id?: string; attributes?: { name?: string } }>;
        }>(`/author?${authParams.toString()}`, 'creator-lookup');
        const authors = Array.isArray(authData?.data) ? authData.data : [];
        const queryNorm = normalizeCompare(trimmed);
        const aliasNorms = (options?.aliases ?? []).map(normalizeCompare).filter(Boolean);

        let best: { id: string; name: string; score: number } | null = null;
        for (const a of authors) {
          const name: string = a?.attributes?.name || '';
          if (!a?.id || !name) continue;
          const norm = normalizeCompare(name);
          let score = scoreMangaDexTitle(trimmed, name);
          if (norm === queryNorm || aliasNorms.includes(norm)) score = 1.0;
          if (!best || score > best.score) {
            best = { id: a.id, name, score };
          }
        }

        if (!best || best.score < 0.8) {
          return {
            sourceName: 'mangadex',
            status: 'empty',
            durationMs: Math.round(performance.now() - startedAt),
            items: [],
            hasMore: false,
          };
        }

        authorId = best.id;
        authorName = best.name;
      }

      const fetchList = async (roleParam: 'artists[]' | 'authors[]') => {
        const params = buildRatingQuery();
        params.append(roleParam, authorId!);
        params.set('limit', String(limit));
        params.set('offset', String(offset));
        params.append('includes[]', 'author');
        params.append('includes[]', 'artist');
        params.append('includes[]', 'cover_art');

        return this.getJson<{ data?: MdMangaEntity[]; total?: number }>(
          `/manga?${params.toString()}`,
          'creator-works'
        );
      };

      let listData = await fetchList('artists[]');
      let list: MdMangaEntity[] = Array.isArray(listData?.data) ? listData.data : [];
      let total = Number(listData?.total ?? list.length);

      if (list.length === 0 && offset === 0) {
        listData = await fetchList('authors[]');
        list = Array.isArray(listData?.data) ? listData.data : [];
        total = Number(listData?.total ?? list.length);
      }

      const items: ArtistCatalogListing[] = [];
      for (const entity of list) {
        const mapped = MangaDexSourcer.mapMangaToResult(entity, [], 0.9);
        const isHentai = mapped.ageRating === 'R18';
        items.push({
          source: 'mangadex',
          sourceId: entity.id,
          title: mapped.titleEnglish || mapped.titleNative,
          titleNative:
            mapped.titleNative !== mapped.titleEnglish ? mapped.titleNative : undefined,
          titleEnglish: mapped.titleEnglish,
          url: mapped.sourceUrl,
          coverUrl: mapped.coverUrl,
          releaseDate: mapped.releaseDate,
          language: mapLangLabel(entity.attributes.originalLanguage),
          category: isHentai ? 'Hentai' : 'Non-H',
          authors: mapped.artists.length > 0 ? mapped.artists : [authorName],
          tags: mapped.tags,
          identifiers: {
            mangaDexId: entity.id,
            ...(mapped.identifiers.mangaUpdatesId
              ? { mangaUpdatesId: mapped.identifiers.mangaUpdatesId }
              : {}),
            ...(mapped.identifiers.anilistId
              ? { anilistId: mapped.identifiers.anilistId }
              : {}),
          },
        });
      }

      const nextOffset = offset + items.length;
      const hasMore = nextOffset < total && items.length > 0;

      return {
        sourceName: 'mangadex',
        status: items.length > 0 ? 'ok' : 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items,
        hasMore,
        nextOffset: hasMore ? nextOffset : undefined,
        detectedCreatorId: authorId,
      };
    } catch (err) {
      return {
        sourceName: 'mangadex',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
        error: err instanceof Error ? err.message : 'MangaDex creator search failed.',
      };
    }
  }
}
