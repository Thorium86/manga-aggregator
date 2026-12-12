import * as cheerio from 'cheerio';
import type {
  ArtistCatalogListing,
  ArtistSearchScope,
  ArtistSourcerDiscovery,
  ISourcerModule,
  ParsedQuery,
  RelatedWork,
  SourcerResult,
  SourcerSeriesData,
} from '../../core/types.ts';
import {
  sharedUnifiedHttpClient,
  type UnifiedHttpClient,
} from '../http/UnifiedHttpClient.ts';
import {
  DISCOVERY_PAGE_TTL_MS,
  DLSITE_PRODUCT_TTL_MS,
  PersistentResponseCache,
  sharedResponseCache,
} from '../cache/PersistentResponseCache.ts';
import {
  sanitizeDescriptionText,
  sanitizeTitleText,
} from '../normalizers/TextSanitizer.ts';

export type DLsiteSeriesData = SourcerSeriesData;

interface DLsiteCreatorEntry {
  name?: string;
  author_name?: string;
}

interface DLsiteProductJson {
  product_id?: string;
  workno?: string;
  site_id?: string;
  work_name?: string;
  maker_name?: string;
  label_name?: string;
  series_id?: string;
  series_name?: string;
  intro?: string;
  intro_s?: string;
  regist_date?: string;
  age_category_string?: string;
  age_category?: number;
  image_main?: { url?: string };
  image_thum?: { url?: string };
  genres?: Array<{ name?: string }>;
  genres_replaced?: Array<{ name?: string }>;
  creaters?: {
    created_by?: DLsiteCreatorEntry[];
    illust_by?: DLsiteCreatorEntry[];
    scenario_by?: DLsiteCreatorEntry[];
  };
  authors?: DLsiteCreatorEntry[];
}

interface SearchCandidate {
  workCode: string;
  title: string;
  maker: string;
  score: number;
}

const VALID_WORK_CODE_REGEX = /^(RJ|RE|BJ|VJ)\d{6,8}$/;
const VALID_SERIES_ID_REGEX = /^(?:SRI|TITLE)?\d+$/i;
const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

/**
 * DLsite's WAF returns 403 Forbidden if spaces are encoded as %20 inside /fsr/=/keyword/... paths.
 * Encode each whitespace-delimited token individually and join with '+'.
 */
function encodeKeywordPath(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => encodeURIComponent(token))
    .join('+');
}

function toSafeHttpsUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  let candidate = rawUrl.trim();
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith('/')) {
    candidate = `https://www.dlsite.com${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function cleanExtractedHtmlBlock($: cheerio.CheerioAPI, el: ReturnType<cheerio.CheerioAPI>): string {
  const clone = el.clone();
  clone
    .find(
      'script, style, noscript, button, iframe, .work_parts.type_image, .work_parts_image, .work_sample, .c-productSlider, .c-productImage'
    )
    .remove();
  clone.find('br').replaceWith('\n');
  clone.find('p, div, li, h1, h2, h3, h4, h5, h6, dt, dd, tr, section').each((_, node) => {
    $(node).append('\n');
  });

  const rawLines = clone
    .text()
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u3000]+/g, ' ').trim());

  const collapsed: string[] = [];
  for (const line of rawLines) {
    if (line === '') {
      if (collapsed.length > 0 && collapsed[collapsed.length - 1] !== '') {
        collapsed.push('');
      }
      continue;
    }
    collapsed.push(line);
  }

  const joined = collapsed
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return sanitizeDescriptionText(joined);
}

/**
 * Extracts the complete multi-block product description from a DLsite HTML page
 * (modern Vue/books `section.c-productContent`, classic `.work_parts_container`,
 * repeated `.work_parts_area` / `.work_parts_multitext` blocks, or schema `itemprop="description"`).
 * Never stops at `.first()` when multiple sibling description blocks exist.
 */
export function extractDLsiteProductSummary($: cheerio.CheerioAPI): string {
  const candidates: string[] = [];

  // Strategy 1: Full wrapper containers (collect all matching wrapper blocks)
  const wrapperSelectors = [
    '.work_parts_container',
    'section.c-productContent',
    'div[itemprop="description"]',
  ];

  for (const selector of wrapperSelectors) {
    const nodes = $(selector);
    if (nodes.length === 0) continue;

    const parts: string[] = [];
    const seenParts = new Set<string>();
    nodes.each((_, node) => {
      const text = cleanExtractedHtmlBlock($, $(node));
      if (text && !seenParts.has(text)) {
        seenParts.add(text);
        parts.push(text);
      }
    });

    const joined = parts.join('\n\n').trim();
    if (joined) {
      candidates.push(joined);
    }
  }

  // Strategy 2: Repeated sibling description blocks (classic DLsite splits chapters/notes across multiple .work_parts_area elements)
  const repeatedSelectors = [
    '.work_parts_area',
    '.work_parts_multitext',
    '.work_parts.type_text',
    'section.c-productContent > div',
  ];

  for (const selector of repeatedSelectors) {
    const nodes = $(selector);
    if (nodes.length === 0) continue;

    const parts: string[] = [];
    const seenParts = new Set<string>();
    nodes.each((_, node) => {
      const text = cleanExtractedHtmlBlock($, $(node));
      if (text && !seenParts.has(text)) {
        seenParts.add(text);
        parts.push(text);
      }
    });

    const joined = parts.join('\n\n').trim();
    if (joined) {
      candidates.push(joined);
    }
  }

  if (candidates.length === 0) return '';

  // Prefer the richest extracted multi-line description
  candidates.sort((a, b) => b.length - a.length);
  return candidates[0];
}

/**
 * Determines whether DLsite's en_US `intro` / `intro_s` is a genuinely complete English description
 * rather than a 1-line truncated teaser when a longer multi-line Japanese description exists.
 */
export function selectDLsiteEnglishDescription(
  enData: Pick<DLsiteProductJson, 'intro' | 'intro_s'> | null | undefined,
  fullNativeDescription: string
): string | undefined {
  const rawCandidates = [
    sanitizeDescriptionText(enData?.intro),
    sanitizeDescriptionText(enData?.intro_s),
  ]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  const enCandidate = rawCandidates[0];
  if (!enCandidate) return undefined;
  if (enCandidate === fullNativeDescription) return undefined;
  if (!/[a-zA-Z]{4,}/.test(enCandidate)) return undefined;
  if (CJK_REGEX.test(enCandidate)) return undefined;

  const nativeTrimmed = fullNativeDescription.trim();
  if (!nativeTrimmed) {
    return enCandidate;
  }

  // Reject DLsite's 1-line truncated teaser when we already scraped a fuller multi-line description
  const looksTruncatedTeaser = /(?:\.{3}|…)\s*$/.test(enCandidate);
  if (looksTruncatedTeaser && nativeTrimmed.length > enCandidate.length) {
    return undefined;
  }

  const nativeLines = nativeTrimmed.split('\n').filter((l) => l.trim().length > 0).length;
  const enLines = enCandidate.split('\n').filter((l) => l.trim().length > 0).length;
  if (nativeLines >= 2 && enLines === 1 && nativeTrimmed.length > enCandidate.length * 1.25) {
    return undefined;
  }

  if (enCandidate.length < nativeTrimmed.length * 0.55) {
    return undefined;
  }

  return enCandidate;
}

export class DLsiteSourcer implements ISourcerModule {
  public name = 'dlsite';
  public priority = 1;

  private httpClient: UnifiedHttpClient;
  private minDelayMs: number;
  private timeoutMs: number;
  private headers: Record<string, string>;
  private cache: PersistentResponseCache | null;

  constructor(options?: {
    minDelayMs?: number;
    timeoutMs?: number;
    cache?: PersistentResponseCache | null;
    httpClient?: UnifiedHttpClient;
  }) {
    this.minDelayMs = options?.minDelayMs ?? 800;
    this.timeoutMs = options?.timeoutMs ?? 12000;
    this.cache = options?.cache === null ? null : (options?.cache ?? sharedResponseCache);
    this.httpClient = options?.httpClient ?? sharedUnifiedHttpClient;
    this.headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      Cookie: 'adultchecked=1; adult=1; locale=ja_JP',
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    };
  }

  private async getText(url: string, operation: string): Promise<string> {
    const res = await this.httpClient.requestText(url, {
      source: this.name,
      operation,
      method: 'GET',
      headers: this.headers,
      timeoutMs: this.timeoutMs,
      limiterPolicy: { minDelayMs: this.minDelayMs },
      coalesceKey: `dlsite:${url}`,
    });
    if (!res.ok) {
      const err = new Error(`DLsite HTTP ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return res.text;
  }

  private async getJson<T = unknown>(url: string, operation: string): Promise<T> {
    const text = await this.getText(url, operation);
    return JSON.parse(text) as T;
  }

  public canHandle(query: ParsedQuery): boolean {
    return Boolean(query.workCode || (query.cleanTitle && query.cleanTitle.length >= 2));
  }

  public async resolve(query: ParsedQuery): Promise<SourcerResult | null> {
    let workCode = query.workCode?.toUpperCase();
    let confidence = 1.0;

    if (!workCode || !VALID_WORK_CODE_REGEX.test(workCode)) {
      const candidate = await this.searchBestMatch(query);
      if (!candidate) return null;
      workCode = candidate.workCode;
      confidence = candidate.score;
    }

    if (!VALID_WORK_CODE_REGEX.test(workCode)) {
      return null;
    }

    const siteSection = this.getSiteSection(workCode);
    const jpData = await this.fetchProductJson(siteSection, workCode, 'ja_JP');
    if (!jpData) return null;

    // Optionally check if an official English translation entry exists for this workno
    const enData = await this.fetchProductJson(siteSection, workCode, 'en_US').catch(() => null);

    // Fetch the work HTML page for the full multi-line product summary & series relationship crawling
    const jsonIntroCandidates = [
      sanitizeDescriptionText(jpData.intro),
      sanitizeDescriptionText(jpData.intro_s),
    ]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    let fullDescription = jsonIntroCandidates[0] || '';
    let seriesData: DLsiteSeriesData = { relatedWorks: [] };

    const workDoc = await this.fetchWorkHtmlDoc(siteSection, workCode);
    if (workDoc) {
      const htmlSummary = this.extractProductSummary(workDoc);
      if (htmlSummary.length >= fullDescription.length && htmlSummary.length > 0) {
        fullDescription = htmlSummary;
      }
      seriesData = await this.fetchSeriesContext(siteSection, workCode, workDoc, {
        seriesId: jpData.series_id,
        seriesName: jpData.series_name,
      });
    } else if (jpData.series_id || jpData.series_name) {
      seriesData = await this.crawlSeriesPage(
        siteSection,
        workCode,
        jpData.series_id,
        jpData.series_name
      );
    }

    fullDescription = sanitizeDescriptionText(fullDescription);

    const artists = this.extractArtists(jpData).map((a) => sanitizeTitleText(a)).filter(Boolean);
    const circle = sanitizeTitleText(jpData.maker_name || jpData.label_name) || undefined;
    const rawGenres =
      Array.isArray(jpData.genres_replaced) && jpData.genres_replaced.length > 0
        ? jpData.genres_replaced
        : jpData.genres || [];

    const tags = Array.from(
      new Set(rawGenres.map((g) => g.name?.trim()).filter((n): n is string => Boolean(n)))
    );

    const coverUrl = toSafeHttpsUrl(jpData.image_main?.url || jpData.image_thum?.url);

    const ageRating =
      jpData.age_category_string ||
      (jpData.age_category && jpData.age_category >= 3 ? 'R18' : 'All Ages');

    const cleanJpTitle = sanitizeTitleText(jpData.work_name) || query.cleanTitle;
    const cleanEnTitle = sanitizeTitleText(enData?.work_name);

    return {
      sourceName: this.name,
      sourceUrl: `https://www.dlsite.com/${siteSection}/work/=/product_id/${encodeURIComponent(workCode)}.html`,
      confidence,
      identifiers: {
        dlsiteId: workCode,
      },
      titleNative: cleanJpTitle,
      titleEnglish:
        cleanEnTitle && cleanEnTitle !== cleanJpTitle
          ? cleanEnTitle
          : undefined,
      circle,
      artists: artists.length > 0 ? artists : circle ? [circle] : [],
      description: fullDescription,
      descriptionEnglish: selectDLsiteEnglishDescription(enData, fullDescription),
      releaseDate: jpData.regist_date ? jpData.regist_date.split(' ')[0] : undefined,
      ageRating,
      coverUrl,
      tags,
      series:
        seriesData.seriesId || seriesData.seriesName || seriesData.relatedWorks.length > 0
          ? seriesData
          : undefined,
    };
  }

  /**
   * Extracts series metadata from a DLsite work page and crawls the series index to discover
   * preceding and subsequent entries in the series continuum.
   */
  public async fetchSeriesContext(
    siteSection: 'maniax' | 'books' | 'pro',
    workCode: string,
    cheerioDoc: cheerio.CheerioAPI,
    hints?: { seriesId?: string; seriesName?: string }
  ): Promise<DLsiteSeriesData> {
    const $ = cheerioDoc;

    // 1. Look for series block in the DLsite outline table: th:contains("シリーズ名")
    const seriesTh = $('#work_outline th:contains("シリーズ名")');
    let seriesName = hints?.seriesName?.trim() || undefined;
    let seriesId = hints?.seriesId?.trim() || undefined;

    if (seriesTh.length > 0) {
      const seriesLink = seriesTh.next('td').find('a').first();
      const extractedName = seriesLink.text().trim();
      const seriesHref = seriesLink.attr('href') || '';
      const seriesIdMatch = seriesHref.match(/series_id\/((?:SRI)?\d+)/i);
      if (extractedName) seriesName = extractedName;
      if (seriesIdMatch) seriesId = seriesIdMatch[1];
    }

    if (!seriesId && !seriesName) {
      return { relatedWorks: [] };
    }

    return this.crawlSeriesPage(siteSection, workCode, seriesId, seriesName);
  }

  private async crawlSeriesPage(
    siteSection: 'maniax' | 'books' | 'pro',
    workCode: string,
    seriesId?: string,
    seriesName?: string
  ): Promise<DLsiteSeriesData> {
    const relatedWorks: RelatedWork[] = [];
    if (!seriesId || !VALID_SERIES_ID_REGEX.test(seriesId)) {
      return { seriesName, relatedWorks };
    }

    try {
      const isTitleSeries = /^TITLE\d+$/i.test(seriesId);
      const seriesUrl = isTitleSeries
        ? `https://www.dlsite.com/${siteSection}/fsr/=/title_id/${encodeURIComponent(seriesId)}`
        : `https://www.dlsite.com/${siteSection}/series/=/series_id/${encodeURIComponent(
            seriesId
          )}`;
      const seriesHtml = await this.getText(seriesUrl, 'series');
      const $series = cheerio.load(seriesHtml);

      const entries: Array<{ workCode?: string; title: string; order: number; sourceUrl?: string }> =
        [];
      const seenCodes = new Set<string>();

      $series('.work_name a, dt.work_name a').each((_, el) => {
        const title = $series(el).text().trim();
        const href = $series(el).attr('href') || '';
        const codeMatch = href.match(/(RJ|RE|BJ|VJ)\d{6,8}/i);
        const code = codeMatch ? codeMatch[0].toUpperCase() : undefined;
        if (!title) return;
        if (code && seenCodes.has(code)) return;
        if (code) seenCodes.add(code);

        entries.push({
          workCode: code,
          title,
          order: entries.length + 1,
          sourceUrl: toSafeHttpsUrl(href),
        });
      });

      const currentEntry = entries.find((e) => e.workCode === workCode);
      const currentOrder = currentEntry?.order;
      const totalInSeries = entries.length > 0 ? entries.length : undefined;

      for (const entry of entries) {
        if (entry.workCode === workCode) continue;
        let relationship: RelatedWork['relationship'] = 'series_entry';
        if (currentOrder !== undefined) {
          relationship = entry.order > currentOrder ? 'subsequent' : 'previous';
        }
        relatedWorks.push({
          relationship,
          workCode: entry.workCode,
          title: entry.title,
          order: entry.order,
          sourceUrl: entry.sourceUrl,
        });
      }

      return {
        seriesId,
        seriesName,
        currentOrder,
        totalInSeries,
        relatedWorks,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[DLsiteSourcer] Could not fetch series details for ${seriesId}: ${msg}`);
      return { seriesId, seriesName, relatedWorks };
    }
  }

  private getSiteSection(workCode: string): 'maniax' | 'books' | 'pro' {
    const prefix = workCode.slice(0, 2).toUpperCase();
    if (prefix === 'BJ') return 'books';
    if (prefix === 'VJ') return 'pro';
    return 'maniax';
  }

  private async fetchProductJson(
    siteSection: 'maniax' | 'books' | 'pro',
    workCode: string,
    locale: 'ja_JP' | 'en_US'
  ): Promise<DLsiteProductJson | null> {
    const cacheKey = `${siteSection}:${workCode.toUpperCase()}:${locale}`;
    const cached = this.cache?.get<DLsiteProductJson>('dlsite-product', cacheKey);
    if (cached?.hit && cached.value) {
      return cached.value;
    }

    const url = `https://www.dlsite.com/${siteSection}/api/=/product.json?workno=${encodeURIComponent(
      workCode
    )}&locale=${locale}`;

    const data = await this.getJson<unknown>(url, 'product-json');
    if (Array.isArray(data) && data.length > 0) {
      const product = data[0] as DLsiteProductJson;
      this.cache?.set('dlsite-product', cacheKey, product, DLSITE_PRODUCT_TTL_MS);
      return product;
    }

    // Fallback to maniax endpoint if BJ/VJ returned empty on its sub-route
    if (siteSection !== 'maniax') {
      const fallbackUrl = `https://www.dlsite.com/maniax/api/=/product.json?workno=${encodeURIComponent(
        workCode
      )}&locale=${locale}`;
      const fallbackData = await this.getJson<unknown>(fallbackUrl, 'product-json');
      if (Array.isArray(fallbackData) && fallbackData.length > 0) {
        const product = fallbackData[0] as DLsiteProductJson;
        this.cache?.set('dlsite-product', cacheKey, product, DLSITE_PRODUCT_TTL_MS);
        return product;
      }
    }

    return null;
  }

  private async fetchWorkHtmlDoc(
    siteSection: 'maniax' | 'books' | 'pro',
    workCode: string
  ): Promise<cheerio.CheerioAPI | null> {
    const cacheKey = `${siteSection}:${workCode.toUpperCase()}`;
    const cachedHtml = this.cache?.get<string>('dlsite-html', cacheKey);
    if (cachedHtml?.hit && typeof cachedHtml.value === 'string') {
      return cheerio.load(cachedHtml.value);
    }

    try {
      const url = `https://www.dlsite.com/${siteSection}/work/=/product_id/${encodeURIComponent(
        workCode
      )}.html`;
      const html = await this.getText(url, 'work-html');
      if (html.length > 200) {
        this.cache?.set('dlsite-html', cacheKey, html, DLSITE_PRODUCT_TTL_MS);
      }
      return cheerio.load(html);
    } catch {
      return null;
    }
  }

  private extractProductSummary($: cheerio.CheerioAPI): string {
    return extractDLsiteProductSummary($);
  }

  private async searchBestMatch(query: ParsedQuery): Promise<SearchCandidate | null> {
    const isLatinTitle = !CJK_REGEX.test(query.cleanTitle);
    const titleEncoded = encodeKeywordPath(query.cleanTitle);
    if (!titleEncoded) return null;

    const creator = query.artist || query.circle;
    const titleWithCreatorEncoded = creator
      ? encodeKeywordPath(`${query.cleanTitle} ${creator}`)
      : null;

    const searchUrls: string[] = [];
    if (isLatinTitle) {
      // DLsite indexes Romaji / English titles under /language/en/ without rejecting romaji artist mismatches
      searchUrls.push(
        `https://www.dlsite.com/maniax/fsr/=/language/en/keyword/${titleEncoded}/per_page/15`
      );
      if (titleWithCreatorEncoded) {
        searchUrls.push(
          `https://www.dlsite.com/maniax/fsr/=/keyword/${titleWithCreatorEncoded}/per_page/15`
        );
      }
      searchUrls.push(`https://www.dlsite.com/books/fsr/=/keyword/${titleEncoded}/per_page/15`);
    } else {
      if (titleWithCreatorEncoded) {
        searchUrls.push(
          `https://www.dlsite.com/maniax/fsr/=/keyword/${titleWithCreatorEncoded}/per_page/15`
        );
      }
      searchUrls.push(`https://www.dlsite.com/maniax/fsr/=/keyword/${titleEncoded}/per_page/15`);
      searchUrls.push(`https://www.dlsite.com/books/fsr/=/keyword/${titleEncoded}/per_page/15`);
    }

    let bestOverall: SearchCandidate | null = null;

    for (const url of searchUrls) {
      const candidates = await this.fetchSearchCandidates(url, query);
      if (candidates.length === 0) continue;

      candidates.sort((a, b) => b.score - a.score);
      const top = candidates[0];
      if (!bestOverall || top.score > bestOverall.score) {
        bestOverall = top;
      }
      if (top.score >= 0.65) {
        return top;
      }
    }

    return bestOverall && bestOverall.score >= 0.45 ? bestOverall : null;
  }

  private async fetchSearchCandidates(
    searchUrl: string,
    query: ParsedQuery
  ): Promise<SearchCandidate[]> {
    const html = await this.getText(searchUrl, 'search');
    const $ = cheerio.load(html);

    const candidates: SearchCandidate[] = [];
    const seen = new Set<string>();

    $('li.search_result_img_box_inner, tr.search_result_list, .n_worklist_item').each(
      (rankIndex, el) => {
        const linkEl = $(el).find('a[href*="/product_id/"]').first();
        const href = linkEl.attr('href') || '';
        const codeMatch = href.match(/(RJ|RE|BJ|VJ)\d{6,8}/i);
        if (!codeMatch) return;

        const workCode = codeMatch[0].toUpperCase();
        if (seen.has(workCode)) return;
        seen.add(workCode);

        const title =
          $(el).find('.work_name a, dt.work_name a').first().text().trim() ||
          linkEl.attr('title')?.trim() ||
          linkEl.text().trim();
        const maker = $(el).find('.maker_name a, dd.maker_name a').first().text().trim();

        const score = this.scoreCandidate(query, title, maker, workCode, rankIndex);
        candidates.push({ workCode, title, maker, score });
      }
    );

    return candidates;
  }

  private scoreCandidate(
    query: ParsedQuery,
    candidateTitle: string,
    candidateMaker: string,
    workCode: string,
    rankIndex: number
  ): number {
    const norm = (s: string) => s.toLowerCase().replace(/[\s　\-_.,!?！？。、「」【】]/g, '');
    const targetTitle = norm(query.cleanTitle);
    const foundTitle = norm(candidateTitle);

    const targetIsCjk = CJK_REGEX.test(query.cleanTitle);
    const foundIsCjk = CJK_REGEX.test(candidateTitle);
    const isCrossScript = !targetIsCjk && foundIsCjk;

    let score = 0;

    if (isCrossScript) {
      // Cross-script (Romaji/English query matched by DLsite's own search index to a Japanese title)
      score += Math.max(0.3, 0.62 - rankIndex * 0.08);
    } else if (foundTitle === targetTitle) {
      score += 0.75;
    } else if (foundTitle.includes(targetTitle) || targetTitle.includes(foundTitle)) {
      score += 0.55;
    } else {
      const targetChars = new Set(targetTitle);
      let matches = 0;
      for (const ch of foundTitle) {
        if (targetChars.has(ch)) matches++;
      }
      const overlap = matches / Math.max(targetTitle.length, foundTitle.length, 1);
      score += overlap * 0.45;
    }

    // Prefer manga/book/doujinshi entries (BJ/RJ) over video/OVA (VJ) unless OVA is requested
    const wantsVideo = /\b(ova|anime|video|animation)\b/i.test(query.rawInput);
    const prefix = workCode.slice(0, 2).toUpperCase();
    if (!wantsVideo && (prefix === 'BJ' || prefix === 'RJ')) {
      score += 0.15;
    } else if (!wantsVideo && prefix === 'VJ') {
      score -= 0.12;
    }

    // Bonus if Digital flag matches デジタル in candidate title
    if (
      query.flags.some((f) => /digital|dl版/i.test(f)) &&
      /デジタル|digital/i.test(candidateTitle)
    ) {
      score += 0.1;
    }

    const expectedCreator = norm(query.circle || query.artist || '');
    const foundMaker = norm(candidateMaker);
    if (expectedCreator && foundMaker) {
      if (foundMaker === expectedCreator || foundMaker.includes(expectedCreator)) {
        score += 0.25;
      }
    }

    return Math.max(0, Math.min(1.0, Number(score.toFixed(2))));
  }

  private extractArtists(data: DLsiteProductJson): string[] {
    const names = new Set<string>();

    if (data.creaters) {
      const roles = [
        ...(data.creaters.illust_by || []),
        ...(data.creaters.created_by || []),
        ...(data.creaters.scenario_by || []),
      ];
      for (const entry of roles) {
        const artistName = entry.name?.trim() || entry.author_name?.trim();
        if (artistName) names.add(artistName);
      }
    }

    if (Array.isArray(data.authors)) {
      for (const entry of data.authors) {
        const artistName = entry.name?.trim() || entry.author_name?.trim();
        if (artistName) names.add(artistName);
      }
    }

    return Array.from(names);
  }

  /**
   * Discovers works by an author/artist or circle across DLsite (books + maniax).
   * Filters search results strictly to matching creators and promotes exact DLsite author_id / maker_id pages when found.
   */
  public async searchByCreator(
    creatorName: string,
    options?: {
      scope?: ArtistSearchScope;
      aliases?: string[];
      page?: number;
      creatorId?: string;
    }
  ): Promise<ArtistSourcerDiscovery> {
    const startedAt = performance.now();
    const scope: ArtistSearchScope = options?.scope ?? 'artist';
    const page = Math.max(1, Math.min(20, Math.floor(options?.page ?? 1)));
    const candidateTerms = Array.from(
      new Set(
        [creatorName, ...(options?.aliases ?? [])]
          .map((t) => t.trim())
          .filter((t) => t.length >= 2)
      )
    );

    // Prioritize CJK terms first since DLsite indexes Japanese creators natively under kanji/kana
    candidateTerms.sort((a, b) => Number(CJK_REGEX.test(b)) - Number(CJK_REGEX.test(a)));

    if (candidateTerms.length === 0) {
      return {
        sourceName: 'dlsite',
        status: 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items: [],
        hasMore: false,
      };
    }

    const discoveryCacheKey = `v1:${scope}:${page}:${options?.creatorId || ''}:${candidateTerms.join('|').toLowerCase()}`;
    const cachedDiscovery = this.cache?.get<ArtistSourcerDiscovery>(
      'dlsite-discovery',
      discoveryCacheKey
    );
    if (cachedDiscovery?.hit && cachedDiscovery.value) {
      return {
        ...cachedDiscovery.value,
        durationMs: Math.round(performance.now() - startedAt),
      };
    }

    const byCode = new Map<string, ArtistCatalogListing>();
    let detectedCreatorId: string | undefined = options?.creatorId;
    let hasMore = false;

    try {
      // Fast path: if we already know a validated DLsite author_id or maker_id (e.g. pagination), query it directly
      if (detectedCreatorId && /^(AJ|RG|BG)\d+$/i.test(detectedCreatorId)) {
        const directPage = await this.fetchCreatorProfilePage(
          detectedCreatorId,
          page,
          creatorName
        );
        for (const item of directPage.items) {
          byCode.set(item.sourceId, item);
        }
        hasMore = directPage.hasMore;
      } else {
        const urlsToQuery: Array<{ url: string; siteSection: 'books' | 'maniax'; language: string }> =
          [];

        const primaryTerm = candidateTerms[0];
        const primaryEncoded = encodeKeywordPath(primaryTerm);
        const paramKey = scope === 'circle' ? 'keyword_maker_name' : 'keyword_creater';

        if (CJK_REGEX.test(primaryTerm)) {
          urlsToQuery.push({
            url: `https://www.dlsite.com/books/fsr/=/${paramKey}/${primaryEncoded}/per_page/30/page/${page}`,
            siteSection: 'books',
            language: 'Japanese',
          });
          urlsToQuery.push({
            url: `https://www.dlsite.com/maniax/fsr/=/${paramKey}/${primaryEncoded}/per_page/30/page/${page}`,
            siteSection: 'maniax',
            language: 'Japanese',
          });
        } else {
          urlsToQuery.push({
            url: `https://www.dlsite.com/maniax/fsr/=/language/en/keyword/${primaryEncoded}/per_page/30/page/${page}`,
            siteSection: 'maniax',
            language: 'English',
          });
          urlsToQuery.push({
            url: `https://www.dlsite.com/books/fsr/=/${paramKey}/${primaryEncoded}/per_page/30/page/${page}`,
            siteSection: 'books',
            language: 'Japanese',
          });
        }

        // If a secondary alias with different script exists, query books/maniax with it too
        const secondaryTerm = candidateTerms.find((t) => t !== primaryTerm);
        if (secondaryTerm) {
          const secEncoded = encodeKeywordPath(secondaryTerm);
          if (!CJK_REGEX.test(secondaryTerm)) {
            urlsToQuery.push({
              url: `https://www.dlsite.com/maniax/fsr/=/language/en/keyword/${secEncoded}/per_page/30/page/${page}`,
              siteSection: 'maniax',
              language: 'English',
            });
          }
        }

        let firstMatchedWorkForAuthorProbe: { workCode: string; siteSection: 'books' | 'maniax' } | null =
          null;

        // Fetch independent DLsite search sections concurrently through the FIFO host throttle queue
        const parsedPages = await Promise.all(
          urlsToQuery.map((target) =>
            this.fetchCreatorSearchPage(
              target.url,
              target.siteSection,
              target.language,
              candidateTerms,
              scope
            )
          )
        );

        for (const parsedPage of parsedPages) {
          if (parsedPage.detectedCreatorId && !detectedCreatorId) {
            detectedCreatorId = parsedPage.detectedCreatorId;
          }
          if (parsedPage.hasMore) {
            hasMore = true;
          }

          for (const item of parsedPage.items) {
            if (!byCode.has(item.sourceId)) {
              byCode.set(item.sourceId, item);
              if (!firstMatchedWorkForAuthorProbe) {
                firstMatchedWorkForAuthorProbe = {
                  workCode: item.sourceId,
                  siteSection: item.sourceId.startsWith('BJ') ? 'books' : 'maniax',
                };
              }
            }
          }
        }

        // On page 1, if we matched a work in books/maniax without an explicit author_id link in search results,
        // inspect that single work page once to discover the exact DLsite author_id/maker_id bibliography index.
        if (page === 1 && !detectedCreatorId && firstMatchedWorkForAuthorProbe) {
          const workDoc = await this.fetchWorkHtmlDoc(
            firstMatchedWorkForAuthorProbe.siteSection,
            firstMatchedWorkForAuthorProbe.workCode
          );
          if (workDoc) {
            detectedCreatorId = this.extractCreatorIdFromWorkDoc(
              workDoc,
              candidateTerms,
              scope
            );
          }
        }

        // If we discovered an authoritative DLsite author_id (AJ...) or maker_id (RG.../BG...), pull its exact catalog
        if (detectedCreatorId && /^(AJ|RG|BG)\d+$/i.test(detectedCreatorId)) {
          const profilePage = await this.fetchCreatorProfilePage(
            detectedCreatorId,
            page,
            candidateTerms[0]
          );
          if (profilePage.hasMore) {
            hasMore = true;
          }
          for (const item of profilePage.items) {
            if (!byCode.has(item.sourceId)) {
              byCode.set(item.sourceId, item);
            }
          }
        }
      }

      // Rank solo / directly-credited works ahead of multi-author magazine anthologies
      const items = Array.from(byCode.values()).sort((a, b) => {
        const aDirect = this.matchesAnyCreator(a.authors, a.circle, candidateTerms) ? 1 : 0;
        const bDirect = this.matchesAnyCreator(b.authors, b.circle, candidateTerms) ? 1 : 0;
        if (aDirect !== bDirect) return bDirect - aDirect;
        return b.sourceId.localeCompare(a.sourceId);
      });

      const result: ArtistSourcerDiscovery = {
        sourceName: 'dlsite',
        status: items.length > 0 ? 'ok' : 'empty',
        durationMs: Math.round(performance.now() - startedAt),
        items,
        hasMore,
        nextPage: hasMore ? page + 1 : undefined,
        detectedCreatorId,
      };
      if (items.length > 0) {
        this.cache?.set('dlsite-discovery', discoveryCacheKey, result, DISCOVERY_PAGE_TTL_MS);
      }
      return result;
    } catch (err) {
      return {
        sourceName: 'dlsite',
        status: 'error',
        durationMs: Math.round(performance.now() - startedAt),
        items: Array.from(byCode.values()),
        hasMore: false,
        detectedCreatorId,
        error: err instanceof Error ? err.message : 'DLsite creator search failed',
      };
    }
  }

  private async fetchCreatorSearchPage(
    searchUrl: string,
    siteSection: 'books' | 'maniax',
    defaultLanguage: string,
    targetTerms: string[],
    scope: ArtistSearchScope
  ): Promise<{ items: ArtistCatalogListing[]; hasMore: boolean; detectedCreatorId?: string }> {
    const html = await this.getText(searchUrl, 'creator-search');
    const $ = cheerio.load(html);

    const items: ArtistCatalogListing[] = [];
    const seen = new Set<string>();
    let detectedCreatorId: string | undefined;

    $(
      '#search_result_img_box li.search_result_img_box_inner, #search_result_list tr.search_result_list, .n_worklist_item'
    ).each((_, el) => {
      const parsed = this.parseSearchCard($, el, siteSection, defaultLanguage);
      if (!parsed || seen.has(parsed.listing.sourceId)) return;

      const matched =
        scope === 'circle'
          ? this.matchesAnyCreator([], parsed.listing.circle, targetTerms) ||
            this.matchesAnyCreator(parsed.listing.authors, parsed.listing.circle, targetTerms)
          : this.matchesAnyCreator(parsed.listing.authors, parsed.listing.circle, targetTerms);

      if (!matched) return;

      seen.add(parsed.listing.sourceId);
      items.push(parsed.listing);

      if (!detectedCreatorId) {
        detectedCreatorId =
          scope === 'circle' ? parsed.makerId || parsed.authorId : parsed.authorId || parsed.makerId;
      }
    });

    const hasMore = $('a[title="次へ"], .page_no a[title="次へ"]').length > 0 && items.length > 0;
    return { items, hasMore, detectedCreatorId };
  }

  private async fetchCreatorProfilePage(
    creatorId: string,
    page: number,
    fallbackAuthorName: string
  ): Promise<{ items: ArtistCatalogListing[]; hasMore: boolean }> {
    const upperId = creatorId.toUpperCase();
    let url: string;
    let siteSection: 'books' | 'maniax';

    if (upperId.startsWith('AJ')) {
      siteSection = 'books';
      url =
        page > 1
          ? `https://www.dlsite.com/books/author/=/author_id/${encodeURIComponent(upperId)}/page/${page}`
          : `https://www.dlsite.com/books/author/=/author_id/${encodeURIComponent(upperId)}/`;
    } else if (upperId.startsWith('BG')) {
      siteSection = 'books';
      url =
        page > 1
          ? `https://www.dlsite.com/books/circle/profile/=/maker_id/${encodeURIComponent(upperId)}.html/page/${page}`
          : `https://www.dlsite.com/books/circle/profile/=/maker_id/${encodeURIComponent(upperId)}.html`;
    } else {
      siteSection = 'maniax';
      url =
        page > 1
          ? `https://www.dlsite.com/maniax/circle/profile/=/maker_id/${encodeURIComponent(upperId)}.html/page/${page}`
          : `https://www.dlsite.com/maniax/circle/profile/=/maker_id/${encodeURIComponent(upperId)}.html`;
    }

    const html = await this.getText(url, 'creator-profile');
    const $ = cheerio.load(html);

    const items: ArtistCatalogListing[] = [];
    const seen = new Set<string>();

    $(
      '#search_result_img_box li.search_result_img_box_inner, #search_result_list tr.search_result_list, .n_worklist_item'
    ).each((_, el) => {
      const parsed = this.parseSearchCard($, el, siteSection, 'Japanese');
      if (!parsed || seen.has(parsed.listing.sourceId)) return;
      seen.add(parsed.listing.sourceId);

      // Author profile pages include anthologies where the primary card author may list another contributor first
      if (
        fallbackAuthorName &&
        !parsed.listing.authors.some(
          (a) => a.toLowerCase() === fallbackAuthorName.toLowerCase()
        )
      ) {
        parsed.listing.authors.push(fallbackAuthorName);
      }

      items.push(parsed.listing);
    });

    const hasMore = $('a[title="次へ"], .page_no a[title="次へ"]').length > 0 && items.length > 0;
    return { items, hasMore };
  }

  private parseSearchCard(
    $: cheerio.CheerioAPI,
    el: Parameters<cheerio.CheerioAPI>[0],
    siteSection: 'books' | 'maniax',
    defaultLanguage: string
  ): { listing: ArtistCatalogListing; authorId?: string; makerId?: string } | null {
    const $el = $(el);
    const linkEl = $el.find('a[href*="/product_id/"]').first();
    const href = linkEl.attr('href') || '';
    const codeMatch = href.match(/(RJ|RE|BJ|VJ)\d{6,8}/i);
    if (!codeMatch) return null;

    const workCode = codeMatch[0].toUpperCase();
    const title =
      $el.find('.work_name a, dt.work_name a').first().text().trim() ||
      linkEl.attr('title')?.trim() ||
      linkEl.text().trim();
    if (!title) return null;

    const makerLink = $el.find('.maker_name a, dd.maker_name a').first();
    const maker = makerLink.text().trim() || undefined;
    const makerHref = makerLink.attr('href') || '';
    const makerIdMatch = makerHref.match(/maker_id\/((?:RG|BG)\d+)/i);

    const authors: string[] = [];
    let authorId: string | undefined;
    $el.find('.author a, dd.author a').each((_, aEl) => {
      const aName = $(aEl).text().trim();
      if (aName && !authors.includes(aName)) {
        authors.push(aName);
      }
      if (!authorId) {
        const aHref = $(aEl).attr('href') || '';
        const aMatch = aHref.match(/author_id\/(AJ\d+)/i);
        if (aMatch) authorId = aMatch[1].toUpperCase();
      }
    });

    const imgEl = $el.find('img').first();
    const coverUrl = this.extractCardCoverUrl(imgEl);
    const category = $el.find('.work_category a, dd.work_category a').first().text().trim() || undefined;
    const seriesLink = $el
      .find('.series_name a, dd.series_name a, a[href*="/series_id/"], a[href*="/title_id/"]')
      .first();
    const seriesName = seriesLink.text().trim() || undefined;
    const seriesHref = seriesLink.attr('href') || '';
    const seriesIdMatch = seriesHref.match(/(?:series_id|title_id)\/((?:SRI|TITLE)?\d+)/i);
    const seriesId = seriesIdMatch ? seriesIdMatch[1].toUpperCase() : undefined;
    const workSection = workCode.startsWith('BJ')
      ? 'books'
      : workCode.startsWith('VJ')
        ? 'pro'
        : siteSection;

    const language =
      defaultLanguage === 'English' || /\[english\]|英語版/i.test(title)
        ? 'English'
        : /中国語|中文|繁體|簡体/i.test(title)
          ? 'Chinese'
          : 'Japanese';

    return {
      listing: {
        source: 'dlsite',
        sourceId: workCode,
        title,
        titleNative: CJK_REGEX.test(title) ? title : undefined,
        titleEnglish: !CJK_REGEX.test(title) ? title : undefined,
        url: `https://www.dlsite.com/${workSection}/work/=/product_id/${encodeURIComponent(workCode)}.html`,
        coverUrl,
        language,
        category,
        authors: authors.length > 0 ? authors : maker ? [maker] : [],
        circle: maker,
        tags: category ? [category] : [],
        ...(seriesId ? { seriesId } : {}),
        ...(seriesName ? { seriesName } : {}),
        identifiers: {
          dlsiteId: workCode,
        },
      },
      authorId,
      makerId: makerIdMatch ? makerIdMatch[1].toUpperCase() : undefined,
    };
  }

  private extractCardCoverUrl(imgEl: ReturnType<cheerio.CheerioAPI>): string | undefined {
    const rawVueSrc = imgEl.attr(':src') || '';
    const vueMatch = rawVueSrc.match(/(\/\/img\.dlsite\.jp\/[^'"]+)/i);
    if (vueMatch) {
      return toSafeHttpsUrl(vueMatch[1]);
    }
    const candidates = [imgEl.attr('data-src'), imgEl.attr('src')];
    for (const c of candidates) {
      if (!c || c.startsWith('data:')) continue;
      const safe = toSafeHttpsUrl(c);
      if (safe) return safe;
    }
    return undefined;
  }

  private extractCreatorIdFromWorkDoc(
    $: cheerio.CheerioAPI,
    targetTerms: string[],
    scope: ArtistSearchScope
  ): string | undefined {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s　]/g, '');
    const normTargets = targetTerms.map(normalize).filter(Boolean);

    if (scope === 'artist') {
      let matchedAuthorId: string | undefined;
      $('a[href*="/author_id/"]').each((_, aEl) => {
        if (matchedAuthorId) return;
        const text = normalize($(aEl).text().trim());
        const href = $(aEl).attr('href') || '';
        const idMatch = href.match(/author_id\/(AJ\d+)/i);
        if (!idMatch) return;
        if (
          normTargets.some(
            (t) => text === t || (t.length >= 2 && (text.includes(t) || t.includes(text)))
          )
        ) {
          matchedAuthorId = idMatch[1].toUpperCase();
        }
      });
      if (matchedAuthorId) return matchedAuthorId;
    }

    let matchedMakerId: string | undefined;
    $('a[href*="/maker_id/"]').each((_, aEl) => {
      if (matchedMakerId) return;
      const text = normalize($(aEl).text().trim());
      const href = $(aEl).attr('href') || '';
      const idMatch = href.match(/maker_id\/((?:RG|BG)\d+)/i);
      if (!idMatch) return;
      if (
        normTargets.some(
          (t) => text === t || (t.length >= 2 && (text.includes(t) || t.includes(text)))
        )
      ) {
        matchedMakerId = idMatch[1].toUpperCase();
      }
    });

    return matchedMakerId;
  }

  private matchesAnyCreator(
    authors: string[],
    circle: string | undefined,
    targetTerms: string[]
  ): boolean {
    const norm = (s: string) => s.toLowerCase().replace(/[\s　\-_.,・]/g, '');
    const haystack = [...authors, ...(circle ? [circle] : [])]
      .map(norm)
      .filter(Boolean);
    if (haystack.length === 0) return false;

    for (const rawTerm of targetTerms) {
      const needle = norm(rawTerm);
      if (needle.length < 2) continue;
      for (const candidate of haystack) {
        if (candidate === needle) return true;
        if (needle.length >= 3 && (candidate.includes(needle) || needle.includes(candidate))) {
          return true;
        }
        // Exact 2-character CJK names (e.g. short kanji/kana pen names) must match cleanly
        if (CJK_REGEX.test(needle) && candidate.includes(needle)) {
          return true;
        }
      }
    }

    return false;
  }
}
