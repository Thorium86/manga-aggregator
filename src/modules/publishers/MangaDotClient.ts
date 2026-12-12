import {
  buildMangaDotFormFields,
  MANGADOT_ALLOWED_TAGS,
  MANGADOT_COUNTRY_OPTIONS,
  MANGADOT_STATUS_OPTIONS,
  sanitizeAllowlistedGenres,
  type MangaDotCreateDraft,
} from './MangaDotTagMapper.ts';
import { buildCbzArchive } from '../pipeline/ChapterStitcher.ts';
import {
  detectImageMagic,
  isPrivateOrBlockedHost,
  safeFetchWithRedirects,
} from '../http/ssrfGuard.ts';

const MANGADOT_BASE_URL = 'https://mangadot.net';
const DEFAULT_CREATE_PATH = '/api/manga/create-from-mangabaka';
const DEFAULT_BATCH_INIT_PATH = '/api/uploads/batch/init';
const DEFAULT_TUS_PATH = '/api/tus/';
const DEFAULT_BATCH_COMPLETE_PATH = '/api/uploads/batch/{batchId}/complete';
const TUS_VERSION = '1.0.0';
const TUS_CHUNK_SIZE = 20 * 1024 * 1024; // 20 MB chunks (matches MangaDot UploadPage)
const MAX_TUS_FILE_BYTES = 900 * 1024 * 1024; // 900 MB MangaDot limit
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB cap

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

// Allowlisted HTTPS image hosts permitted for server-side cover fetching (prevents untrusted URL fetches)
const ALLOWED_COVER_HOST_PATTERNS: RegExp[] = [
  /^img\.dlsite\.jp$/i,
  /^[a-z0-9-]+\.dlsite\.jp$/i,
  /^[a-z0-9-]+\.dlsite\.com$/i,
  /^ehgt\.org$/i,
  /^[a-z0-9-]+\.ehgt\.org$/i,
  /^s\.exhentai\.org$/i,
  /^cdn\.mangaupdates\.com$/i,
  /^[a-z0-9-]+\.mangaupdates\.com$/i,
  /^uploads\.mangadex\.org$/i,
  /^[a-z0-9-]+\.mangadex\.org$/i,
  /^[ti]\d*\.nhentai\.net$/i,
  /^[a-z0-9-]+\.asmhentai\.com$/i,
  /^mangadot\.net$/i,
  /^[a-z0-9-]+\.mangadot\.net$/i,
];

export interface CoverUploadPayload {
  filename: string;
  mimeType: string;
  dataBase64: string;
}

export interface MangaDotConfigStatus {
  configured: boolean;
  authMode: 'upload-token' | 'session-cookie' | 'none';
  createPath: string;
  endpointUrl: string;
  chapterUploadPath: string;
  batchInitPath: string;
  batchCompletePath: string;
  chapterFileField: string;
  allowedTagsCount: number;
  allowedTags: readonly string[];
}

export interface MangaDotChapterPagePayload {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

export interface MangaDotChapterUploadInput {
  mangaId: string | number;
  chapterNumber: string;
  volume?: string;
  title?: string;
  language?: string;
  scanlationGroup?: string;
  groupIds?: number[];
  uploadType?: 'chapter' | 'volume';
  stitchSpreads?: boolean;
  pages: MangaDotChapterPagePayload[];
}

export interface MangaDotChapterUploadResult {
  ok: boolean;
  statusCode: number;
  durationMs: number;
  endpointUrl: string;
  batchId?: string;
  uploadLocation?: string;
  duplicate?: boolean;
  chapterId?: string | number;
  chapterUrl?: string;
  responseBody?: unknown;
  error?: string;
}

export interface MangaDotSearchMatch {
  id: number | string;
  title: string;
  year?: number | string | null;
  status?: string | null;
  url: string;
}

export interface MangaDotCreateResult {
  ok: boolean;
  statusCode: number;
  durationMs: number;
  endpointUrl: string;
  mangaId?: string | number;
  mangaUrl?: string;
  responseBody?: unknown;
  error?: string;
}

function getValidatedApiPath(envValue: string | undefined, fallback: string): string {
  const configured = envValue?.trim();
  if (!configured) return fallback;
  if (!configured.startsWith('/api/') || configured.includes('..') || /\s/.test(configured)) {
    return fallback;
  }
  return configured;
}

function getValidatedCreatePath(): string {
  return getValidatedApiPath(process.env.MANGADOT_CREATE_PATH, DEFAULT_CREATE_PATH);
}

function getValidatedBatchInitPath(): string {
  return getValidatedApiPath(process.env.MANGADOT_BATCH_INIT_PATH, DEFAULT_BATCH_INIT_PATH);
}

function getValidatedTusPath(): string {
  return getValidatedApiPath(process.env.MANGADOT_TUS_PATH, DEFAULT_TUS_PATH);
}

function getValidatedBatchCompletePath(): string {
  return getValidatedApiPath(process.env.MANGADOT_BATCH_COMPLETE_PATH, DEFAULT_BATCH_COMPLETE_PATH);
}

/**
 * Encodes key-value pairs into a TUS 1.0.0 `Upload-Metadata` header string:
 * `key <base64(utf8Value)>,key2 <base64(utf8Value2)>`
 */
export function encodeTusMetadata(metadata: Record<string, string | undefined | null>): string {
  const entries: string[] = [];
  for (const [key, rawVal] of Object.entries(metadata)) {
    if (!key || rawVal === undefined || rawVal === null) continue;
    const strVal = String(rawVal);
    if (strVal.length === 0) continue;
    const encoded = Buffer.from(strVal, 'utf8').toString('base64');
    entries.push(`${key} ${encoded}`);
  }
  return entries.join(',');
}

function parseNumericChapterOrVolume(raw?: string): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^(?:ch(?:apter)?|vol(?:ume)?)\.?\s*/i, '');
  if (!cleaned) return null;
  const match = cleaned.match(/^(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

function resolveTrustedMangaDotUrl(locationHeader: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(locationHeader.trim(), baseUrl);
    if (resolved.protocol !== 'https:') return null;
    if (resolved.hostname.toLowerCase() !== 'mangadot.net') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isDuplicateError(status: number, bodyText: string): boolean {
  return status === 409 || /already uploaded|duplicate/i.test(bodyText);
}

function sanitizeCbzFilename(
  uploadType: 'chapter' | 'volume',
  chapterNum: number,
  volumeNum: number | null,
  title?: string
): string {
  const prefix =
    uploadType === 'volume' && volumeNum !== null
      ? `Vol_${volumeNum}`
      : `Ch_${chapterNum}`;
  const cleanTitle = (title || '')
    .replace(/[^\w\s.-]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return cleanTitle ? `${prefix}_${cleanTitle}.cbz` : `${prefix}.cbz`;
}

function isAllowedCoverUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrBlockedHost(host)) return null;
    const matched = ALLOWED_COVER_HOST_PATTERNS.some((re) => re.test(host));
    return matched ? parsed : null;
  } catch {
    return null;
  }
}

function isSafeHttpOrEmpty(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function extractCsrfFromCookieHeader(cookieHeader: string): string | null {
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name.startsWith('csrf_token') && val) {
      return val;
    }
  }
  return null;
}

function mimeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('avif')) return 'avif';
  return 'jpg';
}

export class MangaDotClient {
  public getStatus(): MangaDotConfigStatus {
    const uploadToken = process.env.MANGADOT_UPLOAD_TOKEN?.trim();
    const cookies = process.env.MANGADOT_COOKIES?.trim();
    const authMode: MangaDotConfigStatus['authMode'] = uploadToken
      ? 'upload-token'
      : cookies
        ? 'session-cookie'
        : 'none';
    const createPath = getValidatedCreatePath();
    const batchInitPath = getValidatedBatchInitPath();
    const tusPath = getValidatedTusPath();
    const batchCompletePath = getValidatedBatchCompletePath();

    return {
      configured: authMode !== 'none',
      authMode,
      createPath,
      endpointUrl: `${MANGADOT_BASE_URL}${createPath}`,
      chapterUploadPath: tusPath,
      batchInitPath,
      batchCompletePath,
      chapterFileField: 'cbz-tus',
      allowedTagsCount: MANGADOT_ALLOWED_TAGS.length,
      allowedTags: MANGADOT_ALLOWED_TAGS,
    };
  }

  private buildAuthHeaders(
    refererPath?: string,
    uploadTokenOverride?: string
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: MANGADOT_BASE_URL,
      'User-Agent':
        process.env.MANGADOT_UA?.trim() ||
        'Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0',
    };

    if (refererPath) {
      headers.Referer = `${MANGADOT_BASE_URL}${refererPath}`;
    }

    const overrideToken = uploadTokenOverride?.trim();
    const uploadToken = overrideToken || process.env.MANGADOT_UPLOAD_TOKEN?.trim();
    const cookies = overrideToken ? undefined : process.env.MANGADOT_COOKIES?.trim();

    if (uploadToken) {
      const customHeader = process.env.MANGADOT_AUTH_HEADER?.trim();
      if (customHeader && /^[a-zA-Z0-9-]+$/.test(customHeader)) {
        headers[customHeader] = uploadToken;
      } else {
        headers.Authorization = `Bearer ${uploadToken}`;
      }
    }

    if (cookies) {
      headers.Cookie = cookies;
      const csrf = extractCsrfFromCookieHeader(cookies);
      if (csrf) {
        const csrfHeader = process.env.MANGADOT_CSRF_HEADER?.trim() || 'X-CSRF-Token';
        if (/^[a-zA-Z0-9-]+$/.test(csrfHeader)) {
          headers[csrfHeader] = csrf;
        }
      }
    }

    return headers;
  }

  public validateDraft(draft: MangaDotCreateDraft): string | null {
    if (!draft.title || !draft.title.trim()) {
      return 'Title is required.';
    }
    if (draft.title.trim().length > 300) {
      return 'Title must be 300 characters or fewer.';
    }
    if (draft.description.length > 10000) {
      return 'Description must be 10,000 characters or fewer.';
    }
    if (!MANGADOT_STATUS_OPTIONS.includes(draft.status)) {
      return `Invalid status "${draft.status}".`;
    }
    if (!MANGADOT_COUNTRY_OPTIONS.includes(draft.country_of_origin)) {
      return `Invalid country_of_origin "${draft.country_of_origin}".`;
    }
    if (!isSafeHttpOrEmpty(draft.source_url)) {
      return 'source_url must be a valid http or https URL.';
    }
    if (!Array.isArray(draft.genres) || draft.genres.length === 0) {
      return 'Select at least one allowlisted MangaDot genre/tag.';
    }
    const { invalid } = sanitizeAllowlistedGenres(draft.genres);
    if (invalid.length > 0) {
      return `Unsupported MangaDot tags: ${invalid.slice(0, 5).join(', ')}`;
    }
    for (const idField of ['anilist_id', 'mangaupdates_id', 'mangabaka_id'] as const) {
      const val = draft[idField].trim();
      if (val && !/^[a-zA-Z0-9_-]{1,64}$/.test(val)) {
        return `${idField} contains invalid characters.`;
      }
    }
    return null;
  }

  private async resolveCoverBytes(
    coverUrl: string,
    coverUpload?: CoverUploadPayload
  ): Promise<{ bytes: Buffer; mimeType: string; filename: string }> {
    if (coverUpload && coverUpload.dataBase64) {
      const mime = coverUpload.mimeType.trim().toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mime)) {
        throw new Error('Uploaded cover must be a JPEG, PNG, WebP, GIF, or AVIF image.');
      }
      const bytes = Buffer.from(coverUpload.dataBase64, 'base64');
      if (bytes.length === 0 || bytes.length > MAX_COVER_BYTES) {
        throw new Error('Uploaded cover image must be between 1 byte and 10 MB.');
      }
      const ext = mimeToExt(mime);
      return { bytes, mimeType: mime, filename: `cover.${ext}` };
    }

    if (!coverUrl || !coverUrl.trim()) {
      throw new Error(
        'A cover image is required by MangaDot. Provide a resolved cover URL or upload a cover image.'
      );
    }

    const validatedUrl = isAllowedCoverUrl(coverUrl);
    if (!validatedUrl) {
      throw new Error(
        'Cover URL host is not in the trusted source HTTPS allowlist. Upload a cover file directly instead.'
      );
    }

    const res = await safeFetchWithRedirects(validatedUrl.toString(), {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'image/*,*/*;q=0.8',
      },
      maxBytes: MAX_COVER_BYTES,
      maxRedirects: 5,
      timeoutMs: 15000,
      validateUrl: isAllowedCoverUrl,
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch cover image from source (HTTP ${res.status}).`);
    }

    const bytes = res.bytes;
    if (bytes.length === 0 || bytes.length > MAX_COVER_BYTES) {
      throw new Error('Fetched cover image is empty or exceeds the 10 MB size cap.');
    }

    const detectedMagic = detectImageMagic(bytes);
    const rawMime = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!detectedMagic) {
      throw new Error('Fetched cover image did not match a valid image file signature.');
    }
    const mimeType = ALLOWED_IMAGE_MIMES.has(detectedMagic)
      ? detectedMagic
      : ALLOWED_IMAGE_MIMES.has(rawMime)
        ? rawMime
        : 'image/jpeg';

    const ext = mimeToExt(mimeType);
    return { bytes, mimeType, filename: `cover.${ext}` };
  }

  public async createEntry(
    draft: MangaDotCreateDraft,
    coverUpload?: CoverUploadPayload,
    uploadTokenOverride?: string
  ): Promise<MangaDotCreateResult> {
    const status = this.getStatus();
    const startedAt = performance.now();
    const hasAuth = status.configured || Boolean(uploadTokenOverride?.trim());

    if (!hasAuth) {
      return {
        ok: false,
        statusCode: 503,
        durationMs: 0,
        endpointUrl: status.endpointUrl,
        error:
          'MangaDot credentials are not configured. Enter a MangaDot upload token in the Pipeline panel or set MANGADOT_UPLOAD_TOKEN in server environment variables.',
      };
    }

    const validationError = this.validateDraft(draft);
    if (validationError) {
      return {
        ok: false,
        statusCode: 400,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: status.endpointUrl,
        error: validationError,
      };
    }

    const { valid: canonicalGenres } = sanitizeAllowlistedGenres(draft.genres);
    const sanitizedDraft: MangaDotCreateDraft = {
      ...draft,
      genres: canonicalGenres,
    };

    let cover: { bytes: Buffer; mimeType: string; filename: string };
    try {
      cover = await this.resolveCoverBytes(sanitizedDraft.coverUrl, coverUpload);
    } catch (err) {
      return {
        ok: false,
        statusCode: 400,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: status.endpointUrl,
        error: err instanceof Error ? err.message : 'Unable to prepare cover image.',
      };
    }

    const formFields = buildMangaDotFormFields(sanitizedDraft);
    const form = new FormData();
    for (const [key, value] of Object.entries(formFields)) {
      form.append(key, value);
    }
    const coverBlob = new Blob([new Uint8Array(cover.bytes)], { type: cover.mimeType });
    form.append('cover_file', coverBlob, cover.filename);

    try {
      const response = await fetch(status.endpointUrl, {
        method: 'POST',
        headers: this.buildAuthHeaders('/add-manga', uploadTokenOverride),
        body: form,
        signal: AbortSignal.timeout(30000),
      });

      const durationMs = Math.round(performance.now() - startedAt);
      const rawText = await response.text();
      let parsedBody: unknown = rawText;
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        // Keep sanitized text excerpt when response is non-JSON (e.g., Cloudflare HTML)
        parsedBody = rawText.slice(0, 600);
      }

      if (!response.ok) {
        const detail =
          typeof parsedBody === 'object' &&
          parsedBody !== null &&
          ('detail' in parsedBody || 'message' in parsedBody || 'title' in parsedBody)
            ? String(
                (parsedBody as Record<string, unknown>).detail ||
                  (parsedBody as Record<string, unknown>).message ||
                  (parsedBody as Record<string, unknown>).title
              )
            : `MangaDot rejected the request with HTTP ${response.status}.`;
        return {
          ok: false,
          statusCode: response.status,
          durationMs,
          endpointUrl: status.endpointUrl,
          responseBody: parsedBody,
          error: detail,
        };
      }

      const bodyObj =
        typeof parsedBody === 'object' && parsedBody !== null
          ? (parsedBody as Record<string, unknown>)
          : {};
      if (bodyObj.success === false) {
        return {
          ok: false,
          statusCode: response.status,
          durationMs,
          endpointUrl: status.endpointUrl,
          responseBody: parsedBody,
          error: String(bodyObj.error || bodyObj.message || 'MangaDot reported creation failure.'),
        };
      }

      const nestedManga =
        typeof bodyObj.manga === 'object' && bodyObj.manga !== null
          ? (bodyObj.manga as Record<string, unknown>)
          : undefined;
      const nestedData =
        typeof bodyObj.data === 'object' && bodyObj.data !== null
          ? (bodyObj.data as Record<string, unknown>)
          : undefined;

      const rawId = nestedManga?.id ?? bodyObj.id ?? bodyObj.manga_id ?? nestedData?.id;
      const mangaId =
        typeof rawId === 'string' || typeof rawId === 'number' ? rawId : undefined;
      const mangaUrl =
        mangaId !== undefined
          ? `${MANGADOT_BASE_URL}/manga/${encodeURIComponent(String(mangaId))}`
          : undefined;

      return {
        ok: true,
        statusCode: response.status,
        durationMs,
        endpointUrl: status.endpointUrl,
        mangaId,
        mangaUrl,
        responseBody: parsedBody,
      };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: status.endpointUrl,
        error: err instanceof Error ? err.message : 'Network failure contacting mangadot.net.',
      };
    }
  }

  public async searchExistingTitles(query: string): Promise<{
    ok: boolean;
    statusCode: number;
    results: MangaDotSearchMatch[];
    error?: string;
  }> {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      return { ok: true, statusCode: 200, results: [] };
    }

    const searchUrl = new URL('/api/search', MANGADOT_BASE_URL);
    searchUrl.searchParams.set('search', trimmed);
    searchUrl.searchParams.set('sortBy', 'relevance');
    searchUrl.searchParams.set('sortOrder', 'desc');
    searchUrl.searchParams.set('limit', '10');

    try {
      const response = await fetch(searchUrl.toString(), {
        method: 'GET',
        headers: this.buildAuthHeaders('/'),
        signal: AbortSignal.timeout(12000),
      });

      if (!response.ok) {
        return {
          ok: false,
          statusCode: response.status,
          results: [],
          error: `MangaDot search returned HTTP ${response.status}.`,
        };
      }

      const data = (await response.json()) as Record<string, unknown>;
      const list = Array.isArray(data?.manga_list) ? data.manga_list : [];
      const results: MangaDotSearchMatch[] = [];

      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const id = rec.id;
        if (typeof id !== 'number' && typeof id !== 'string') continue;

        let title = '';
        if (typeof rec.title === 'string') {
          title = rec.title;
        } else if (rec.title && typeof rec.title === 'object') {
          const tObj = rec.title as Record<string, unknown>;
          title = String(tObj.en || Object.values(tObj)[0] || '');
        }
        if (!title) continue;

        results.push({
          id,
          title,
          year:
            typeof rec.year === 'number' || typeof rec.year === 'string' ? rec.year : null,
          status: typeof rec.status === 'string' ? rec.status : null,
          url: `${MANGADOT_BASE_URL}/manga/${encodeURIComponent(String(id))}`,
        });
      }

      return { ok: true, statusCode: response.status, results };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        results: [],
        error: err instanceof Error ? err.message : 'Unable to reach mangadot.net search.',
      };
    }
  }

  private async sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }

  private extractProblemError(parsedBody: unknown, fallback: string): string {
    if (typeof parsedBody === 'object' && parsedBody !== null) {
      const rec = parsedBody as Record<string, unknown>;
      const msg = rec.detail || rec.message || rec.error || rec.title;
      if (typeof msg === 'string' && msg.trim()) {
        return msg.trim();
      }
    }
    return fallback;
  }

  /**
   * Uploads a stitched chapter to MangaDot using MangaDot's official Uploads API:
   * 1. Packages ordered page buffers into a PKZIP `.cbz` archive
   * 2. Initializes an upload batch via `POST /api/uploads/batch/init`
   * 3. Creates a TUS 1.0.0 resumable upload via `POST /api/tus/` with base64 `Upload-Metadata`
   * 4. Streams 20 MB binary chunks via `PATCH <Location>` (with `HEAD` offset recovery on retry)
   * 5. Finalizes the batch via `POST /api/uploads/batch/{batchId}/complete`
   */
  public async uploadChapter(
    input: MangaDotChapterUploadInput,
    signal?: AbortSignal,
    uploadTokenOverride?: string
  ): Promise<MangaDotChapterUploadResult> {
    const status = this.getStatus();
    const startedAt = performance.now();
    const rawMangaId = String(input.mangaId).trim();
    const encodedMangaId = encodeURIComponent(rawMangaId);
    const batchInitUrl = `${MANGADOT_BASE_URL}${status.batchInitPath}`;
    const tusEndpointUrl = `${MANGADOT_BASE_URL}${status.chapterUploadPath}`;
    const refererPath = `/manga/${encodedMangaId}/upload`;
    const hasAuth = status.configured || Boolean(uploadTokenOverride?.trim());

    if (!hasAuth) {
      return {
        ok: false,
        statusCode: 503,
        durationMs: 0,
        endpointUrl: tusEndpointUrl,
        error:
          'MangaDot credentials are not configured. Enter a MangaDot upload token in the Pipeline panel or set MANGADOT_UPLOAD_TOKEN in server environment variables.',
      };
    }

    if (!rawMangaId) {
      return {
        ok: false,
        statusCode: 400,
        durationMs: 0,
        endpointUrl: tusEndpointUrl,
        error: 'A valid MangaDot mangaId is required to upload a chapter.',
      };
    }

    if (!input.pages || input.pages.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        durationMs: 0,
        endpointUrl: tusEndpointUrl,
        error: 'Chapter has 0 stitched pages to upload.',
      };
    }

    // 1. Package stitched pages into a valid `.cbz` archive (ZIP STORE method 0)
    let cbzBuffer: Buffer;
    try {
      cbzBuffer = buildCbzArchive(input.pages);
    } catch (err) {
      return {
        ok: false,
        statusCode: 400,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: tusEndpointUrl,
        error: err instanceof Error ? err.message : 'Unable to package chapter into CBZ archive.',
      };
    }

    if (cbzBuffer.length > MAX_TUS_FILE_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: tusEndpointUrl,
        error: 'Chapter CBZ exceeds MangaDot’s 900 MB per-file upload limit.',
      };
    }

    const uploadType: 'chapter' | 'volume' = input.uploadType === 'volume' ? 'volume' : 'chapter';
    const parsedChapterNum = parseNumericChapterOrVolume(input.chapterNumber) ?? 1;
    const parsedVolumeNum = parseNumericChapterOrVolume(input.volume);
    const chapterNumForApi = uploadType === 'volume' ? 0 : parsedChapterNum;
    const volumeNumForApi =
      uploadType === 'volume' ? (parsedVolumeNum ?? parsedChapterNum) : parsedVolumeNum;
    const chapterTitle = (input.title || '').trim();
    const language = (input.language || 'en').trim().toLowerCase() || 'en';
    const scanlatorName = (input.scanlationGroup || '').trim();
    const groupIds = Array.isArray(input.groupIds)
      ? input.groupIds.filter((g) => typeof g === 'number' && Number.isFinite(g))
      : [];
    const numericMangaId: number | string = /^\d+$/.test(rawMangaId)
      ? Number(rawMangaId)
      : rawMangaId;
    const cbzFilename = sanitizeCbzFilename(
      uploadType,
      parsedChapterNum,
      volumeNumForApi,
      chapterTitle
    );

    const makeTimeoutSignal = (timeoutMs: number) =>
      signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);

    // 2. Initialize MangaDot upload batch (`POST /api/uploads/batch/init`)
    const initPayload: Record<string, unknown> = {
      manga_id: numericMangaId,
      language,
      group_ids: groupIds,
      type: uploadType,
      chapters: [
        {
          chapter_number: chapterNumForApi,
          volume_number: volumeNumForApi,
          chapter_title: chapterTitle,
        },
      ],
    };
    if (scanlatorName) {
      initPayload.scanlator_name = scanlatorName;
    }

    let batchId: string | null = null;
    const retryDelays = [1000, 3000];

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const initRes = await fetch(batchInitUrl, {
          method: 'POST',
          headers: {
            ...this.buildAuthHeaders(refererPath, uploadTokenOverride),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(initPayload),
          signal: makeTimeoutSignal(30000),
        });

        const rawText = await initRes.text();
        let parsedBody: unknown = rawText;
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText.slice(0, 600);
        }

        if (!initRes.ok) {
          if (attempt < retryDelays.length && isRetryableStatus(initRes.status) && !signal?.aborted) {
            await this.sleepWithSignal(retryDelays[attempt], signal);
            continue;
          }
          return {
            ok: false,
            statusCode: initRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: batchInitUrl,
            duplicate: isDuplicateError(initRes.status, rawText),
            responseBody: parsedBody,
            error: this.extractProblemError(
              parsedBody,
              `MangaDot batch init failed (HTTP ${initRes.status}).`
            ),
          };
        }

        const bodyObj =
          typeof parsedBody === 'object' && parsedBody !== null
            ? (parsedBody as Record<string, unknown>)
            : {};
        if (bodyObj.success === false) {
          return {
            ok: false,
            statusCode: initRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: batchInitUrl,
            responseBody: parsedBody,
            error: this.extractProblemError(parsedBody, 'MangaDot rejected batch initialization.'),
          };
        }

        const rawBatchId = bodyObj.batch_id ?? bodyObj.batchId ?? bodyObj.id;
        if (typeof rawBatchId !== 'string' && typeof rawBatchId !== 'number') {
          return {
            ok: false,
            statusCode: initRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: batchInitUrl,
            responseBody: parsedBody,
            error: 'MangaDot batch init did not return a batch_id.',
          };
        }
        batchId = String(rawBatchId);
        break;
      } catch (err) {
        if (attempt < retryDelays.length && !signal?.aborted) {
          await this.sleepWithSignal(retryDelays[attempt], signal);
          continue;
        }
        return {
          ok: false,
          statusCode: 502,
          durationMs: Math.round(performance.now() - startedAt),
          endpointUrl: batchInitUrl,
          error:
            err instanceof Error
              ? err.message
              : 'Network failure initializing MangaDot upload batch.',
        };
      }
    }

    if (!batchId) {
      return {
        ok: false,
        statusCode: 502,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: batchInitUrl,
        error: 'Unable to initialize MangaDot upload batch.',
      };
    }

    // 3. Create TUS 1.0.0 upload resource (`POST /api/tus/`)
    const tusMetadataHeader = encodeTusMetadata({
      manga_id: rawMangaId,
      chapter_number: String(chapterNumForApi),
      language,
      group_ids: JSON.stringify(groupIds),
      group_id: String(groupIds[0] ?? 0),
      upload_type: uploadType,
      stitch_spreads: input.stitchSpreads ? '1' : '0',
      batch_id: batchId,
      name: cbzFilename,
      filename: cbzFilename,
      type: 'application/zip',
      filetype: 'application/zip',
      volume_number: volumeNumForApi !== null ? String(volumeNumForApi) : undefined,
      chapter_title: chapterTitle || undefined,
      scanlator_name: scanlatorName || undefined,
    });

    let uploadLocation: string | null = null;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const createRes = await fetch(tusEndpointUrl, {
          method: 'POST',
          headers: {
            ...this.buildAuthHeaders(refererPath, uploadTokenOverride),
            'Tus-Resumable': TUS_VERSION,
            'Upload-Length': String(cbzBuffer.length),
            'Upload-Metadata': tusMetadataHeader,
          },
          signal: makeTimeoutSignal(30000),
        });

        if (!createRes.ok) {
          const rawText = await createRes.text();
          let parsedBody: unknown = rawText;
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = rawText.slice(0, 600);
          }

          if (isDuplicateError(createRes.status, rawText)) {
            return {
              ok: false,
              statusCode: createRes.status === 409 ? 409 : createRes.status,
              durationMs: Math.round(performance.now() - startedAt),
              endpointUrl: tusEndpointUrl,
              batchId,
              duplicate: true,
              responseBody: parsedBody,
              error: this.extractProblemError(
                parsedBody,
                `Chapter ${chapterNumForApi} already exists on MangaDot.`
              ),
            };
          }

          if (
            attempt < retryDelays.length &&
            isRetryableStatus(createRes.status) &&
            !signal?.aborted
          ) {
            await this.sleepWithSignal(retryDelays[attempt], signal);
            continue;
          }

          return {
            ok: false,
            statusCode: createRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: tusEndpointUrl,
            batchId,
            responseBody: parsedBody,
            error: this.extractProblemError(
              parsedBody,
              `MangaDot TUS upload creation failed (HTTP ${createRes.status}).`
            ),
          };
        }

        const rawLocation = createRes.headers.get('location');
        if (!rawLocation) {
          return {
            ok: false,
            statusCode: createRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: tusEndpointUrl,
            batchId,
            error: 'MangaDot TUS server did not return a Location header.',
          };
        }

        const trustedLocation = resolveTrustedMangaDotUrl(rawLocation, tusEndpointUrl);
        if (!trustedLocation) {
          return {
            ok: false,
            statusCode: 502,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: tusEndpointUrl,
            batchId,
            error: 'MangaDot TUS Location header pointed to an untrusted host.',
          };
        }

        uploadLocation = trustedLocation;
        break;
      } catch (err) {
        if (attempt < retryDelays.length && !signal?.aborted) {
          await this.sleepWithSignal(retryDelays[attempt], signal);
          continue;
        }
        return {
          ok: false,
          statusCode: 502,
          durationMs: Math.round(performance.now() - startedAt),
          endpointUrl: tusEndpointUrl,
          batchId,
          error:
            err instanceof Error
              ? err.message
              : 'Network failure creating MangaDot TUS upload.',
        };
      }
    }

    if (!uploadLocation) {
      return {
        ok: false,
        statusCode: 502,
        durationMs: Math.round(performance.now() - startedAt),
        endpointUrl: tusEndpointUrl,
        batchId,
        error: 'Unable to obtain TUS upload location from MangaDot.',
      };
    }

    // 4. Stream `.cbz` bytes in 20 MB chunks via `PATCH <uploadLocation>` with true TUS HEAD recovery
    let offset = 0;
    let finalPatchStatus = 204;

    while (offset < cbzBuffer.length) {
      if (signal?.aborted) {
        return {
          ok: false,
          statusCode: 499,
          durationMs: Math.round(performance.now() - startedAt),
          endpointUrl: uploadLocation,
          batchId,
          uploadLocation,
          error: 'Chapter upload cancelled.',
        };
      }

      let chunkUploaded = false;

      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        const chunkEnd = Math.min(offset + TUS_CHUNK_SIZE, cbzBuffer.length);
        const chunk = cbzBuffer.subarray(offset, chunkEnd);

        try {
          const patchRes = await fetch(uploadLocation, {
            method: 'PATCH',
            headers: {
              ...this.buildAuthHeaders(refererPath, uploadTokenOverride),
              'Tus-Resumable': TUS_VERSION,
              'Upload-Offset': String(offset),
              'Content-Type': 'application/offset+octet-stream',
            },
            body: new Uint8Array(chunk),
            signal: makeTimeoutSignal(120000),
          });

          if (patchRes.status === 204 || patchRes.ok) {
            finalPatchStatus = patchRes.status;
            const serverOffset = patchRes.headers.get('upload-offset');
            const parsedOffset = serverOffset !== null ? Number(serverOffset) : NaN;
            offset = Number.isFinite(parsedOffset) && parsedOffset > offset ? parsedOffset : chunkEnd;
            chunkUploaded = true;
            break;
          }

          const rawText = await patchRes.text();
          let parsedBody: unknown = rawText;
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = rawText.slice(0, 600);
          }

          if (isDuplicateError(patchRes.status, rawText)) {
            return {
              ok: false,
              statusCode: patchRes.status === 409 ? 409 : patchRes.status,
              durationMs: Math.round(performance.now() - startedAt),
              endpointUrl: uploadLocation,
              batchId,
              uploadLocation,
              duplicate: true,
              responseBody: parsedBody,
              error: this.extractProblemError(
                parsedBody,
                `Chapter ${chapterNumForApi} already exists on MangaDot.`
              ),
            };
          }

          if (attempt < retryDelays.length && isRetryableStatus(patchRes.status) && !signal?.aborted) {
            await this.sleepWithSignal(retryDelays[attempt], signal);
            // Query server Upload-Offset via TUS HEAD for true resumability
            try {
              const headRes = await fetch(uploadLocation, {
                method: 'HEAD',
                headers: {
                  ...this.buildAuthHeaders(refererPath, uploadTokenOverride),
                  'Tus-Resumable': TUS_VERSION,
                },
                signal: makeTimeoutSignal(15000),
              });
              const headOffset = headRes.headers.get('upload-offset');
              const recovered = headOffset !== null ? Number(headOffset) : NaN;
              if (headRes.ok && Number.isFinite(recovered) && recovered >= 0 && recovered <= cbzBuffer.length) {
                offset = recovered;
                if (offset >= cbzBuffer.length) {
                  chunkUploaded = true;
                  break;
                }
              }
            } catch {
              // Fall back to retrying current offset
            }
            continue;
          }

          return {
            ok: false,
            statusCode: patchRes.status,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: uploadLocation,
            batchId,
            uploadLocation,
            responseBody: parsedBody,
            error: this.extractProblemError(
              parsedBody,
              `MangaDot TUS chunk upload failed (HTTP ${patchRes.status}).`
            ),
          };
        } catch (err) {
          if (attempt < retryDelays.length && !signal?.aborted) {
            await this.sleepWithSignal(retryDelays[attempt], signal);
            try {
              const headRes = await fetch(uploadLocation, {
                method: 'HEAD',
                headers: {
                  ...this.buildAuthHeaders(refererPath, uploadTokenOverride),
                  'Tus-Resumable': TUS_VERSION,
                },
                signal: makeTimeoutSignal(15000),
              });
              const headOffset = headRes.headers.get('upload-offset');
              const recovered = headOffset !== null ? Number(headOffset) : NaN;
              if (headRes.ok && Number.isFinite(recovered) && recovered >= 0 && recovered <= cbzBuffer.length) {
                offset = recovered;
                if (offset >= cbzBuffer.length) {
                  chunkUploaded = true;
                  break;
                }
              }
            } catch {
              // Retry from current offset
            }
            continue;
          }

          return {
            ok: false,
            statusCode: 502,
            durationMs: Math.round(performance.now() - startedAt),
            endpointUrl: uploadLocation,
            batchId,
            uploadLocation,
            error:
              err instanceof Error
                ? err.message
                : 'Network failure uploading CBZ chunk to MangaDot TUS.',
          };
        }
      }

      if (!chunkUploaded) {
        return {
          ok: false,
          statusCode: 502,
          durationMs: Math.round(performance.now() - startedAt),
          endpointUrl: uploadLocation,
          batchId,
          uploadLocation,
          error: 'Chapter TUS upload exhausted retries.',
        };
      }
    }

    // 5. Finalize batch (`POST /api/uploads/batch/{batchId}/complete`, best-effort matching MangaDot web uploader)
    const completePath = status.batchCompletePath
      .replace(/\{batchId\}/g, encodeURIComponent(batchId))
      .replace(/\{id\}/g, encodeURIComponent(batchId))
      .replace(/:id/g, encodeURIComponent(batchId));
    const completeUrl = `${MANGADOT_BASE_URL}${completePath}`;
    let completeBody: unknown;
    let chapterId: string | number | undefined;

    try {
      const completeRes = await fetch(completeUrl, {
        method: 'POST',
        headers: this.buildAuthHeaders(refererPath, uploadTokenOverride),
        signal: makeTimeoutSignal(20000),
      });
      const text = await completeRes.text();
      if (text) {
        try {
          completeBody = JSON.parse(text);
          if (completeBody && typeof completeBody === 'object') {
            const obj = completeBody as Record<string, unknown>;
            const nested =
              obj.chapter && typeof obj.chapter === 'object'
                ? (obj.chapter as Record<string, unknown>)
                : undefined;
            const rawCid = nested?.id ?? obj.chapter_id ?? obj.id;
            if (typeof rawCid === 'string' || typeof rawCid === 'number') {
              chapterId = rawCid;
            }
          }
        } catch {
          completeBody = text.slice(0, 600);
        }
      }
    } catch {
      // Best-effort completion call matching MangaDot UploadPage behavior
    }

    const chapterUrl =
      chapterId !== undefined
        ? `${MANGADOT_BASE_URL}/chapter/${encodeURIComponent(String(chapterId))}`
        : `${MANGADOT_BASE_URL}/manga/${encodedMangaId}`;

    return {
      ok: true,
      statusCode: finalPatchStatus,
      durationMs: Math.round(performance.now() - startedAt),
      endpointUrl: uploadLocation,
      batchId,
      uploadLocation,
      chapterId,
      chapterUrl,
      responseBody: completeBody,
    };
  }
}
