import * as cheerio from 'cheerio';
import type {
  ArtistCatalogListing,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ISourcerModule,
  NamespacedTags,
  ParsedQuery,
  SourcerResult,
} from '../../core/types.ts';
import {
  sharedUnifiedHttpClient,
  type UnifiedHttpClient,
} from '../http/UnifiedHttpClient.ts';
import {
  DISCOVERY_PAGE_TTL_MS,
  PersistentResponseCache,
  sharedResponseCache,
} from '../cache/PersistentResponseCache.ts';
import { sanitizeTitleText } from '../normalizers/TextSanitizer.ts';
import { MicroBatcher } from '../http/SingleFlight.ts';
import {
  EHentaiGDataResponseSchema,
  validateUpstreamPayload,
} from '../../sources/schemas.ts';

interface EHentaiGMetadataEntry {
  gid?: number | string;
  token?: string;
  title?: string;
  title_jpn?: string;
  category?: string;
  thumb?: string;
  uploader?: string;
  posted?: string;
  filecount?: string | number;
  filesize?: number;
  expunged?: boolean;
  rating?: string;
  tags?: string[];
  parent_gid?: number | string;
  parent_key?: string;
  first_gid?: number | string;
  first_key?: string;
  current_gid?: number | string;
  current_key?: string;
  error?: string;
}

interface EHentaiGDataResponse {
  gmetadata?: EHentaiGMetadataEntry[];
  error?: string;
}

interface SearchCandidate {
  gid: string;
  token: string;
  title: string;
  score: number;
}

export interface ClassifiedEHTags {
  namespacedTags: NamespacedTags;
  flatTags: string[];
  artists: string[];
  circle?: string;
  parodies: string[];
}

const VALID_GID_REGEX = /^\d+$/;
const VALID_TOKEN_REGEX = /^[a-f0-9]{10}$/i;
const EH_SEARCH_BASE = 'https://e-hentai.org/';
const EH_API_URL = 'https://api.e-hentai.org/api.php';

function toSafeHttpsUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export class EHentaiSourcer implements ISourcerModule {
  public name = 'e-hentai';
  public priority = 2;

  private httpClient: UnifiedHttpClient;
  private minDelayMs: number;
  private timeoutMs: number;
  private headers: Record<string, string>;
  private burstCount = 0;
  private cache: PersistentResponseCache | null;
  private gdataBatcher: MicroBatcher<{ gid: string; token: string }, EHentaiGMetadataEntry>;

  constructor(options?: {
    minDelayMs?: number;
    timeoutMs?: number;
    cache?: PersistentResponseCache | null;
    batchWindowMs?: number;
    httpClient?: UnifiedHttpClient;
  }) {
    this.minDelayMs = options?.minDelayMs ?? 1500;
    this.timeoutMs = options?.timeoutMs ?? 12000;
    this.cache = options?.cache === null ? null : (options?.cache ?? sharedResponseCache);
    this.httpClient = options?.httpClient ?? sharedUnifiedHttpClient;
    this.headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9,ja;q=0.8',
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    };
    this.gdataBatcher = new MicroBatcher({
      maxBatchSize: 25,
      windowMs: options?.batchWindowMs ?? 25,
      keyOf: (item) => `${item.gid}/${item.token.toLowerCase()}`,
      dispatchBatch: (items) => this.dispatchGdataBatch(items),
    });
  }

  public canHandle(query: ParsedQuery): boolean {
    const hasDirectGallery = Boolean(
      query.ehGalleryId &&
        query.ehGalleryToken &&
        VALID_GID_REGEX.test(query.ehGalleryId) &&
        VALID_TOKEN_REGEX.test(query.ehGalleryToken)
    );
    return hasDirectGallery || Boolean(query.cleanTitle && query.cleanTitle.length >= 2);
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    let gid = query.ehGalleryId;
    let token = query.ehGalleryToken?.toLowerCase();
    let confidence = 1.0;

    if (!gid || !token || !VALID_GID_REGEX.test(gid) || !VALID_TOKEN_REGEX.test(token)) {
      const candidate = await this.searchBestMatch(query);
      if (!candidate) return null;
      gid = candidate.gid;
      token = candidate.token;
      confidence = candidate.score;
    }

    if (!VALID_GID_REGEX.test(gid) || !VALID_TOKEN_REGEX.test(token)) {
      return null;
    }

    const entry = await this.fetchGalleryMetadata(gid, token);
    if (!entry || entry.error || entry.expunged) {
      return null;
    }

    const classified = EHentaiSourcer.classifyTags(entry.tags || []);

    const postedEpoch = entry.posted ? Number(entry.posted) : NaN;
    const releaseDate =
      Number.isFinite(postedEpoch) && postedEpoch > 0
        ? new Date(postedEpoch * 1000).toISOString().split('T')[0]
        : undefined;

    const titleEnglish = entry.title?.trim() ? sanitizeTitleText(entry.title) : undefined;
    const titleNative =
      (entry.title_jpn?.trim() ? sanitizeTitleText(entry.title_jpn) : undefined) ||
      titleEnglish ||
      query.cleanTitle;

    const ageRating =
      entry.category && /^non-h$/i.test(entry.category.trim()) ? 'All Ages' : 'R18';

    return {
      sourceName: this.name,
      sourceUrl: `https://e-hentai.org/g/${encodeURIComponent(gid)}/${encodeURIComponent(token)}/`,
      confidence,
      identifiers: {
        ehGalleryId: gid,
        ehGalleryToken: token,
        ...(entry.category ? { ehCategory: entry.category } : {}),
      },
      titleNative,
      titleEnglish:
        titleEnglish && titleEnglish !== titleNative ? titleEnglish : undefined,
      circle: classified.circle,
      artists: classified.artists,
      description: '',
      releaseDate,
      ageRating,
      coverUrl: toSafeHttpsUrl(entry.thumb),
      tags: classified.flatTags,
      namespacedTags: classified.namespacedTags,
      parodies: classified.parodies,
    };
  }

  /**
   * Splits E-Hentai tags into:
   * - Structural metadata (artists, circle, parodies)
   * - Explicit namespace buckets (male, female, mixed, other)
   * - Stripped flat lowercase English tag list
   */
  public static classifyTags(rawTags: string[]): ClassifiedEHTags {
    const male = new Set<string>();
    const female = new Set<string>();
    const mixed = new Set<string>();
    const other = new Set<string>();
    const flat = new Set<string>();
    const artists = new Set<string>();
    const parodies = new Set<string>();
    let circle: string | undefined;

    for (const raw of rawTags) {
      const cleaned = raw.trim();
      if (!cleaned) continue;

      const colonIdx = cleaned.indexOf(':');
      if (colonIdx === -1) {
        const val = cleaned.toLowerCase();
        other.add(val);
        flat.add(val);
        continue;
      }

      const ns = cleaned.slice(0, colonIdx).trim().toLowerCase();
      const value = cleaned.slice(colonIdx + 1).trim();
      if (!value) continue;
      const lowerVal = value.toLowerCase();

      switch (ns) {
        case 'artist':
          artists.add(value);
          break;
        case 'group':
          if (!circle) circle = value;
          break;
        case 'parody':
          parodies.add(value);
          break;
        case 'language':
        case 'reclass':
        case 'temp':
          // Structural/upload metadata excluded from content tags
          break;
        case 'male':
          male.add(lowerVal);
          flat.add(lowerVal);
          break;
        case 'female':
          female.add(lowerVal);
          flat.add(lowerVal);
          break;
        case 'mixed':
          mixed.add(lowerVal);
          flat.add(lowerVal);
          break;
        case 'other':
        default:
          other.add(lowerVal);
          flat.add(lowerVal);
          break;
      }
    }

    return {
      namespacedTags: {
        male: Array.from(male),
        female: Array.from(female),
        mixed: Array.from(mixed),
        other: Array.from(other),
      },
      flatTags: Array.from(flat),
      artists: Array.from(artists),
      circle,
      parodies: Array.from(parodies),
    };
  }

  private nextMinDelayMs(): number {
    const requiredDelay = this.burstCount >= 4 ? Math.max(this.minDelayMs, 4500) : this.minDelayMs;
    this.burstCount = this.burstCount >= 4 ? 1 : this.burstCount + 1;
    return requiredDelay;
  }

  private async getHtml(url: string, operation: string): Promise<string> {
    const res = await this.httpClient.requestText(url, {
      source: this.name,
      operation,
      method: 'GET',
      headers: this.headers,
      timeoutMs: this.timeoutMs,
      limiterPolicy: { minDelayMs: this.nextMinDelayMs() },
      coalesceKey: `ehentai:${url}`,
    });
    if (!res.ok) {
      const err = new Error(`E-Hentai HTTP ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return res.text;
  }

  private async postGdata(
    gidlist: Array<[number, string]>,
    operation: string
  ): Promise<EHentaiGDataResponse> {
    const res = await this.httpClient.requestText(EH_API_URL, {
      source: this.name,
      operation,
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        method: 'gdata',
        gidlist,
        namespace: 1,
      }),
      timeoutMs: this.timeoutMs,
      limiterPolicy: { minDelayMs: this.nextMinDelayMs() },
    });
    if (!res.ok) {
      const err = new Error(`E-Hentai API HTTP ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return JSON.parse(res.text) as EHentaiGDataResponse;
  }

  private async dispatchGdataBatch(
    items: Array<{ gid: string; token: string }>
  ): Promise<Map<string, EHentaiGMetadataEntry>> {
    const out = new Map<string, EHentaiGMetadataEntry>();
    if (items.length === 0) return out;

    const rawData = await this.postGdata(
      items.map((i) => [Number(i.gid), i.token]),
      'gdata-batch'
    );

    const validated = validateUpstreamPayload(
      this.name,
      'EHentaiGDataResponse',
      EHentaiGDataResponseSchema,
      rawData
    );
    const payload = validated.ok ? validated.data : rawData;

    if (payload?.error) {
      throw new Error(`E-Hentai API error: ${payload.error}`);
    }

    const entries = payload?.gmetadata;
    if (!Array.isArray(entries) || entries.length === 0) {
      return out;
    }

    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx] as EHentaiGMetadataEntry;
      const reqItem = items[idx];
      const entryGid = entry?.gid !== undefined ? String(entry.gid) : reqItem?.gid;
      const entryToken = (entry?.token || reqItem?.token || '').toLowerCase();
      if (!entryGid || !entryToken) continue;
      const key = `${entryGid}/${entryToken}`;
      out.set(key, entry);
      if (!entry.error && !entry.expunged) {
        this.cache?.set('eh-gdata', key, entry, DISCOVERY_PAGE_TTL_MS);
      }
    }
    return out;
  }

  private async fetchGalleryMetadata(
    gid: string,
    token: string
  ): Promise<EHentaiGMetadataEntry | null> {
    const normalizedToken = token.toLowerCase();
    const cacheKey = `${gid}/${normalizedToken}`;
    const cached = this.cache?.get<EHentaiGMetadataEntry>('eh-gdata', cacheKey);
    if (cached?.hit && cached.value) {
      return cached.value;
    }
    return this.gdataBatcher.load({ gid, token: normalizedToken });
  }

  private async searchBestMatch(query: ParsedQuery): Promise<SearchCandidate | null> {
    const creator = query.artist || query.circle;
    const attempts: string[] = [];

    if (creator) {
      attempts.push(`${query.cleanTitle} ${creator}`);
    }
    attempts.push(query.cleanTitle);

    let bestOverall: SearchCandidate | null = null;

    for (const searchTerm of attempts) {
      const candidates = await this.fetchSearchCandidates(searchTerm, query);
      if (candidates.length === 0) continue;

      candidates.sort((a, b) => b.score - a.score);
      const top = candidates[0];
      if (!bestOverall || top.score > bestOverall.score) {
        bestOverall = top;
      }
      if (top.score >= 0.7) {
        return top;
      }
    }

    return bestOverall && bestOverall.score >= 0.45 ? bestOverall : null;
  }

  /**
   * Searches E-Hentai listings for galleries matching a work title (and optional creator)
   * so ChapterAutoFinder can discover chapters/parts automatically.
   */
  public async searchMatchingGalleries(
    searchTitle: string,
    artist?: string,
    maxResults = 10
  ): Promise<
    Array<{
      gid: string;
      token: string;
      sourceId: string;
      url: string;
      title: string;
      score: number;
    }>
  > {
    const cleanTitle = searchTitle.trim();
    if (cleanTitle.length < 2) return [];

    const pseudoQuery: ParsedQuery = {
      rawInput: cleanTitle,
      cleanTitle,
      artist: artist?.trim() || undefined,
      flags: [],
    };

    const attempts = artist?.trim()
      ? [`${cleanTitle} ${artist.trim()}`, cleanTitle]
      : [cleanTitle];

    const seen = new Map<
      string,
      { gid: string; token: string; sourceId: string; url: string; title: string; score: number }
    >();

    for (const term of attempts) {
      const candidates = await this.fetchSearchCandidates(term, pseudoQuery);
      for (const c of candidates) {
        if (c.score < 0.45) continue;
        const key = `${c.gid}/${c.token}`;
        const existing = seen.get(key);
        if (!existing || c.score > existing.score) {
          seen.set(key, {
            gid: c.gid,
            token: c.token,
            sourceId: key,
            url: `https://e-hentai.org/g/${encodeURIComponent(c.gid)}/${encodeURIComponent(c.token)}/`,
            title: c.title,
            score: c.score,
          });
        }
      }
      if (seen.size >= maxResults) break;
    }

    return Array.from(seen.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, Math.min(20, maxResults)));
  }

  private async fetchSearchCandidates(
    searchTerm: string,
    query: ParsedQuery
  ): Promise<SearchCandidate[]> {
    const searchUrl = `${EH_SEARCH_BASE}?f_search=${encodeURIComponent(searchTerm.trim())}`;
    const html = await this.getHtml(searchUrl, 'search');

    if (/Your IP address has been temporarily banned/i.test(html)) {
      throw new Error('E-Hentai temporarily rate-limited this IP. Please retry later.');
    }

    const $ = cheerio.load(html);
    const candidates: SearchCandidate[] = [];
    const seen = new Set<string>();

    $('a[href*="e-hentai.org/g/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const match = href.match(/e-hentai\.org\/g\/(\d+)\/([a-f0-9]{10})/i);
      if (!match) return;

      const gid = match[1];
      const token = match[2].toLowerCase();
      if (seen.has(gid)) return;

      const title = $(el).find('.glink').first().text().trim() || $(el).text().trim();
      if (!title) return;

      seen.add(gid);
      const score = this.scoreCandidate(query, title);
      candidates.push({ gid, token, title, score });
    });

    return candidates;
  }

  private scoreCandidate(query: ParsedQuery, galleryTitle: string): number {
    const norm = (s: string) => s.toLowerCase().replace(/[\s　\-_.,!?！？。、「」【】~〜|]/g, '');

    // Extract core title segment before translated "| ..." subtitle and without bracket tags
    const primarySegment = galleryTitle.split('|')[0] || galleryTitle;
    const strippedCore = primarySegment
      .replace(/[\[【][^\]】]*[\]】]/g, ' ')
      .replace(/[(\（][^()（）]*[)\）]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const targetNorm = norm(query.cleanTitle);
    const coreNorm = norm(strippedCore);
    const fullNorm = norm(galleryTitle);

    let score = 0;

    if (coreNorm && coreNorm === targetNorm) {
      score += 0.75;
    } else if (coreNorm && (coreNorm.includes(targetNorm) || targetNorm.includes(coreNorm))) {
      // Penalize sequels/epilogues/chapters slightly compared to exact standalone title match
      const hasExtraSuffix =
        coreNorm.length > targetNorm.length + 2 &&
        /(epilogue|extra|ch\d|part\d|\d+(\.\d+)?$)/i.test(strippedCore);
      score += hasExtraSuffix ? 0.48 : 0.6;
    } else if (fullNorm.includes(targetNorm)) {
      score += 0.5;
    } else {
      const targetWords = query.cleanTitle
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      if (targetWords.length > 0) {
        const lowerTitle = galleryTitle.toLowerCase();
        const hits = targetWords.filter((w) => lowerTitle.includes(w)).length;
        score += (hits / targetWords.length) * 0.45;
      }
    }

    // Creator match boost
    const expectedCreator = norm(query.artist || query.circle || '');
    if (expectedCreator && fullNorm.includes(expectedCreator)) {
      score += 0.2;
    }

    // Digital flag alignment
    if (
      query.flags.some((f) => /digital|dl版/i.test(f)) &&
      /\[(?:digital|dl版)\]/i.test(galleryTitle)
    ) {
      score += 0.05;
    }

    // Prefer English or original releases unless another language was specifically requested
    if (!query.language) {
      if (/\[english\]/i.test(galleryTitle)) {
        score += 0.05;
      } else if (/\[(thai|korean|russian|vietnamese|spanish|french|portuguese|chinese)[^\]]*\]/i.test(galleryTitle)) {
        score -= 0.08;
      }
    } else if (galleryTitle.toLowerCase().includes(query.language.toLowerCase())) {
      score += 0.08;
    }

    return Math.max(0, Math.min(1.0, Number(score.toFixed(2))));
  }

  /**
   * Discovers works for an artist or circle/group on public E-Hentai and batch-hydrates up to 25
   * galleries in a single gdata API call.
   */
  public async searchByCreator(
    creatorName: string,
    options?: {
      scope?: ArtistSearchScope;
      nextCursor?: string;
    }
  ): Promise<ArtistSourcerDiscovery> {
    const startedAt = performance.now();
    const scope: ArtistSearchScope = options?.scope ?? 'artist';
    const cleanCreator = creatorName.replace(/["$<>]/g, ' ').replace(/\s+/g, ' ').trim();
    const safeCursor =
      options?.nextCursor && /^\d{1,12}$/.test(options.nextCursor.trim())
        ? options.nextCursor.trim()
        : undefined;

    if (cleanCreator.length < 2) {
      return {
        sourceName: 'e-hentai',
        status: 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
      };
    }

    const discoveryCacheKey = `v1:${scope}:${safeCursor || 'p1'}:${cleanCreator.toLowerCase()}`;
    const cachedDiscovery = this.cache?.get<ArtistSourcerDiscovery>(
      'eh-discovery',
      discoveryCacheKey
    );
    if (cachedDiscovery?.hit && cachedDiscovery.value) {
      return {
        ...cachedDiscovery.value,
        durationMs: Math.round(performance.now() - startedAt),
      };
    }

    const searchQueries: string[] =
      scope === 'circle'
        ? [`group:"${cleanCreator}"$`, `artist:"${cleanCreator}"$`, cleanCreator]
        : [`artist:"${cleanCreator}"$`, `group:"${cleanCreator}"$`, cleanCreator];

    try {
      let pairs: Array<{ gid: string; token: string }> = [];
      let nextCursor: string | undefined;

      let matchedQuery: string | undefined;
      for (const q of searchQueries) {
        const pageResult = await this.fetchCreatorSearchPairs(q, safeCursor);
        if (pageResult.pairs.length > 0) {
          pairs = pageResult.pairs;
          nextCursor = pageResult.nextCursor;
          matchedQuery = q;
          break;
        }
        // Only fall back to alternate queries on the first page (never on cursor pagination)
        if (safeCursor) break;
      }

      if (pairs.length === 0) {
        return {
          sourceName: 'e-hentai',
          status: 'empty',
          durationMs: Math.round(performance.now() - startedAt),
          items: [],
          hasMore: false,
        };
      }

      const hydratePairs = async (
        batchPairs: Array<{ gid: string; token: string }>
      ): Promise<{ listings: ArtistCatalogListing[]; jpnTitles: string[] }> => {
        const hydrated = await this.fetchGalleryMetadataBatch(batchPairs.slice(0, 25));
        const batchListings: ArtistCatalogListing[] = [];
        const batchJpnTitles: string[] = [];

        for (const entry of hydrated) {
          if (!entry || entry.error || entry.expunged || !entry.gid || !entry.token) continue;
          const gid = String(entry.gid);
          const token = String(entry.token).toLowerCase();
          const rawTags = Array.isArray(entry.tags) ? entry.tags : [];
          const classified = EHentaiSourcer.classifyTags(rawTags);
          const language = EHentaiSourcer.detectLanguageFromTags(rawTags, entry.title || '');

          const postedEpoch = entry.posted ? Number(entry.posted) : NaN;
          const releaseDate =
            Number.isFinite(postedEpoch) && postedEpoch > 0
              ? new Date(postedEpoch * 1000).toISOString().split('T')[0]
              : undefined;

          const fileCountNum = entry.filecount !== undefined ? Number(entry.filecount) : NaN;
          const pageCount =
            Number.isFinite(fileCountNum) && fileCountNum > 0 ? fileCountNum : undefined;

          const titleEnglish = entry.title?.trim() || `E-Hentai Gallery #${gid}`;
          const titleNative = entry.title_jpn?.trim() || undefined;
          if (titleNative) batchJpnTitles.push(titleNative);

          const parentGid =
            entry.parent_gid !== undefined && String(entry.parent_gid).trim()
              ? String(entry.parent_gid).trim()
              : undefined;
          const firstGid =
            entry.first_gid !== undefined && String(entry.first_gid).trim()
              ? String(entry.first_gid).trim()
              : undefined;
          const currentGid =
            entry.current_gid !== undefined && String(entry.current_gid).trim()
              ? String(entry.current_gid).trim()
              : undefined;

          batchListings.push({
            source: 'e-hentai',
            sourceId: `${gid}/${token}`,
            title: titleEnglish,
            titleNative,
            titleEnglish,
            url: `https://e-hentai.org/g/${encodeURIComponent(gid)}/${encodeURIComponent(token)}/`,
            coverUrl: toSafeHttpsUrl(entry.thumb),
            releaseDate,
            language,
            category: entry.category?.trim() || undefined,
            pageCount,
            authors: classified.artists,
            circle: classified.circle,
            parodies: classified.parodies,
            tags: classified.flatTags,
            namespacedTags: classified.namespacedTags,
            ...(parentGid ? { parentGid } : {}),
            ...(firstGid ? { firstGid } : {}),
            ...(currentGid ? { currentGid } : {}),
            expunged: Boolean(entry.expunged),
            ...(entry.uploader?.trim() ? { uploader: entry.uploader.trim() } : {}),
            identifiers: {
              ehGalleryId: gid,
              ehGalleryToken: token,
            },
          });
        }

        return { listings: batchListings, jpnTitles: batchJpnTitles };
      };

      const firstBatch = await hydratePairs(pairs);
      const byGid = new Map<string, ArtistCatalogListing>();
      for (const item of firstBatch.listings) {
        const gid = item.identifiers.ehGalleryId || item.sourceId;
        if (!byGid.has(gid)) byGid.set(gid, item);
      }
      const jpnTitles = [...firstBatch.jpnTitles];

      // On initial search (page 1), if other translation languages (Chinese/Korean/etc.) fill
      // a large slice of the first 25 slots, page one step further (up to 50 hydrated galleries)
      // so older English/Japanese works aren't crowded out while keeping every language intact.
      const enJaCount = firstBatch.listings.filter(
        (item) => item.language === 'English' || item.language === 'Japanese'
      ).length;
      if (!safeCursor && nextCursor && matchedQuery && enJaCount < 18) {
        try {
          const secondPage = await this.fetchCreatorSearchPairs(matchedQuery, nextCursor);
          if (secondPage.pairs.length > 0) {
            const unseenPairs = secondPage.pairs.filter((p) => !byGid.has(p.gid));
            if (unseenPairs.length > 0) {
              const secondBatch = await hydratePairs(unseenPairs);
              for (const item of secondBatch.listings) {
                const gid = item.identifiers.ehGalleryId || item.sourceId;
                if (!byGid.has(gid)) byGid.set(gid, item);
              }
              jpnTitles.push(...secondBatch.jpnTitles);
            }
            nextCursor = secondPage.nextCursor;
          }
        } catch {
          // Keep page 1 items if the extra page hits a transient rate limit
        }
      }

      const items = EHentaiSourcer.filterSupersededGalleries(Array.from(byGid.values()));
      const detectedAliases = EHentaiSourcer.extractJapaneseCreatorAliases(jpnTitles, scope);

      const result: ArtistSourcerDiscovery = {
        sourceName: 'e-hentai',
        status: items.length > 0 ? 'ok' : 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items,
        hasMore: Boolean(nextCursor && items.length > 0),
        nextCursor,
        detectedAliases,
      };
      if (items.length > 0) {
        this.cache?.set('eh-discovery', discoveryCacheKey, result, DISCOVERY_PAGE_TTL_MS);
      }
      return result;
    } catch (err) {
      return {
        sourceName: 'e-hentai',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
        error: err instanceof Error ? err.message : 'E-Hentai creator search failed',
      };
    }
  }

  /**
   * Drops older E-Hentai galleries superseded by a newer version present in the same batch
   * using E-Hentai's `parent_gid`, `first_gid`, and `current_gid` version-chain metadata.
   */
  public static filterSupersededGalleries(items: ArtistCatalogListing[]): ArtistCatalogListing[] {
    const presentGids = new Set<string>();
    const supersededGids = new Set<string>();
    const byFirstGidAndLang = new Map<string, ArtistCatalogListing[]>();

    for (const item of items) {
      const gid = item.identifiers.ehGalleryId;
      if (gid) presentGids.add(gid);
    }

    for (const item of items) {
      const gid = item.identifiers.ehGalleryId;
      if (!gid) continue;
      if (item.parentGid && presentGids.has(item.parentGid) && item.parentGid !== gid) {
        supersededGids.add(item.parentGid);
      }
      if (item.currentGid && item.currentGid !== gid && presentGids.has(item.currentGid)) {
        supersededGids.add(gid);
      }
      if (item.firstGid) {
        const chainKey = `${item.firstGid}:${item.language.toLowerCase()}`;
        const list = byFirstGidAndLang.get(chainKey) ?? [];
        list.push(item);
        byFirstGidAndLang.set(chainKey, list);
      }
    }

    for (const chain of byFirstGidAndLang.values()) {
      if (chain.length <= 1) continue;
      // Keep the single newest version in the same (first_gid, language) chain
      const sorted = [...chain].sort((a, b) => {
        const aIsCurrent = a.currentGid && a.currentGid === a.identifiers.ehGalleryId ? 1 : 0;
        const bIsCurrent = b.currentGid && b.currentGid === b.identifiers.ehGalleryId ? 1 : 0;
        if (bIsCurrent !== aIsCurrent) return bIsCurrent - aIsCurrent;
        return Number(b.identifiers.ehGalleryId || 0) - Number(a.identifiers.ehGalleryId || 0);
      });
      for (let i = 1; i < sorted.length; i++) {
        const olderGid = sorted[i].identifiers.ehGalleryId;
        if (olderGid) supersededGids.add(olderGid);
      }
    }

    return items.filter((item) => {
      if (item.expunged) return false;
      const gid = item.identifiers.ehGalleryId;
      return !gid || !supersededGids.has(gid);
    });
  }

  private async fetchCreatorSearchPairs(
    fSearch: string,
    nextCursor?: string
  ): Promise<{ pairs: Array<{ gid: string; token: string }>; nextCursor?: string }> {
    const url = new URL(EH_SEARCH_BASE);
    url.searchParams.set('f_search', fSearch);
    if (nextCursor) {
      url.searchParams.set('next', nextCursor);
    }

    const html = await this.getHtml(url.toString(), 'creator-search');
    if (/Your IP address has been temporarily banned/i.test(html)) {
      throw new Error('E-Hentai temporarily rate-limited this IP. Please retry later.');
    }

    const $ = cheerio.load(html);
    const pairs: Array<{ gid: string; token: string }> = [];
    const seen = new Set<string>();

    $('a[href*="e-hentai.org/g/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const match = href.match(/e-hentai\.org\/g\/(\d+)\/([a-f0-9]{10})/i);
      if (!match) return;
      const gid = match[1];
      const token = match[2].toLowerCase();
      if (seen.has(gid)) return;
      seen.add(gid);
      pairs.push({ gid, token });
    });

    const nextHref = $('#unext').attr('href') || $('#dnext').attr('href') || '';
    const nextMatch = nextHref.match(/[?&]next=(\d+)/i);
    const extractedNext = nextMatch ? nextMatch[1] : undefined;

    return { pairs, nextCursor: extractedNext };
  }

  private async fetchGalleryMetadataBatch(
    pairs: Array<{ gid: string; token: string }>
  ): Promise<EHentaiGMetadataEntry[]> {
    if (pairs.length === 0) return [];

    const data = await this.postGdata(
      pairs.slice(0, 25).map((p) => [Number(p.gid), p.token]),
      'gdata-creator-batch'
    );

    if (data?.error) {
      throw new Error(`E-Hentai API error: ${data.error}`);
    }

    return Array.isArray(data?.gmetadata) ? data.gmetadata : [];
  }

  public static detectLanguageFromTags(rawTags: string[], title = ''): string {
    const langTags = rawTags
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.startsWith('language:'))
      .map((t) => t.slice('language:'.length).trim())
      .filter((v) => v && v !== 'translated' && v !== 'rewrite');

    const mapLang = (raw: string): string => {
      if (raw === 'english') return 'English';
      if (raw === 'japanese') return 'Japanese';
      if (raw === 'chinese') return 'Chinese';
      if (raw === 'korean') return 'Korean';
      if (raw === 'thai') return 'Thai';
      if (raw === 'spanish') return 'Spanish';
      if (raw === 'french') return 'French';
      if (raw === 'russian') return 'Russian';
      if (raw === 'vietnamese') return 'Vietnamese';
      return 'Other';
    };

    if (langTags.length > 0) {
      return mapLang(langTags[0]);
    }

    if (/\[english\]/i.test(title)) return 'English';
    if (/\[(chinese|中国翻訳|漢化|汉化)\]/i.test(title)) return 'Chinese';
    if (/\[korean\]/i.test(title)) return 'Korean';
    return 'Japanese';
  }

  /**
   * Extracts recurring Japanese creator names from E-Hentai `title_jpn` bracket headers,
   * e.g. `[みな本] タイトル` or `[サークル名 (みな本)] タイトル` -> `['みな本']`.
   */
  public static extractJapaneseCreatorAliases(
    jpnTitles: string[],
    scope: ArtistSearchScope
  ): string[] {
    const cjkRegex = /[\u3040-\u30ff\u4e00-\u9faf]/;
    const counts = new Map<string, number>();

    for (const raw of jpnTitles) {
      const cleaned = raw
        .trim()
        .replace(/^[(\（][^()（）]*[)\）]\s*/, ''); // Strip leading event like (C102)
      const bracketMatch = cleaned.match(/^[\[【]([^\]】]+)[\]】]/);
      if (!bracketMatch) continue;

      const inside = bracketMatch[1].trim();
      const nestedMatch = inside.match(/^(.+?)\s*[(\（]([^()（）]+)[)\）]$/);

      const candidate =
        nestedMatch
          ? scope === 'circle'
            ? nestedMatch[1].trim()
            : nestedMatch[2].trim()
          : inside;

      if (!candidate || candidate.length < 2 || candidate.length > 30) continue;
      if (!cjkRegex.test(candidate)) continue;
      if (/^(デジタル|DL版|成年コミック|雑誌|アンソロジー|同人誌)$/i.test(candidate)) continue;

      counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
    }

    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([alias]) => alias);
  }
}
