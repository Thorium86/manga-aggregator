import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import * as yauzl from 'yauzl';
import { ArchiveInspector } from '../inspectors/ArchiveInspector.ts';
import { inferScanlator } from '../parsers/ScanlatorInferrer.ts';
import { cleanSingleDisplayTitle } from '../normalizers/TitleNormalizer.ts';
import type {
  AcquisitionProbeResult,
  AcquisitionSegmentDraft,
  AcquisitionSourceType,
  InspectSplitResponse,
  SplitPageThumbnailItem,
  SplitProposalItem,
  SplitProposalMethod,
  SplitThumbnailsResponse,
  StagedCbzChapterInfo,
} from './types.ts';

export interface AcquiredPageImage {
  bytes: Buffer;
  mimeType: string;
  ext: string;
  originalName?: string;
}

export interface ParsedAcquisitionTarget {
  sourceType: Exclude<AcquisitionSourceType, 'local-cbz'>;
  sourceId: string;
  canonicalUrl: string;
  ehToken?: string;
}

export interface HitomiGgConfig {
  b: string;
  defaultSub: number;
  caseSet: Set<number>;
  fetchedAt: number;
}

interface StagedCbzRecord {
  token: string;
  filename: string;
  buffer: Buffer;
  chapters: Array<{
    chapterIndex: number;
    chapterNumber?: number;
    name: string;
    imagePaths: string[];
  }>;
  createdAt: number;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const MAX_PAGES_PER_CHAPTER = 400;
export const MAX_CH00_PAGES = 1200;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_CHAPTER_BYTES = 120 * 1024 * 1024;
export const MAX_CH00_BYTES = 500 * 1024 * 1024;
const CBZ_TTL_MS = 30 * 60 * 1000;
const MAX_STAGED_CBZ_TOTAL_BYTES = 80 * 1024 * 1024;

function resolvePageSliceBounds(
  availableCount: number,
  maxPages: number,
  pageRange?: { startPage: number; endPage: number }
): { startIdx: number; endIdxExclusive: number } {
  if (availableCount <= 0) return { startIdx: 0, endIdxExclusive: 0 };
  if (
    pageRange &&
    Number.isFinite(pageRange.startPage) &&
    Number.isFinite(pageRange.endPage)
  ) {
    const startIdx = Math.max(0, Math.min(availableCount - 1, Math.floor(pageRange.startPage) - 1));
    const requestedEnd = Math.max(startIdx + 1, Math.min(availableCount, Math.floor(pageRange.endPage)));
    const clampedEnd = Math.min(requestedEnd, startIdx + maxPages);
    return { startIdx, endIdxExclusive: clampedEnd };
  }
  return { startIdx: 0, endIdxExclusive: Math.min(availableCount, maxPages) };
}

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const ALLOWED_ACQUISITION_HOST_PATTERNS: RegExp[] = [
  /^(?:www\.)?nhentai\.net$/i,
  /^[it]\d*\.nhentai\.net$/i,
  /^(?:g\.)?e-hentai\.org$/i,
  /^api\.e-hentai\.org$/i,
  /^(?:[a-z0-9-]+\.)?ehgt\.org$/i,
  /^[a-z0-9.-]+\.hath\.network$/i,
  /^(?:www\.)?asmhentai\.com$/i,
  /^[a-z0-9-]+\.asmhentai\.com$/i,
  /^(?:www\.)?hitomi\.la$/i,
  /^[a-z0-9-]+\.hitomi\.la$/i,
  /^[a-z0-9-]+\.gold-usergeneratedcontent\.net$/i,
];

/**
 * Checks whether a hostname is a loopback, link-local, or private IP/host that must never be fetched.
 */
export function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }

  // IPv4 literal check
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  // IPv6 loopback / unique local / link-local
  if (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates that an outbound acquisition or image CDN URL uses http/https,
 * is not a private/loopback address, and matches the trusted acquisition host allowlist.
 */
export function isAllowedAcquisitionUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrBlockedHost(host)) return null;
    const allowed = ALLOWED_ACQUISITION_HOST_PATTERNS.some((re) => re.test(host));
    return allowed ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses a direct URL or shorthand token into a supported acquisition target:
 * nhentai, E-Hentai, ASMHentai, or Hitomi.la.
 */
export function parseAcquisitionInput(rawInput: string): ParsedAcquisitionTarget | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // 1. nhentai URL or nh:<id>
  const nhUrl = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?nhentai\.net\/g\/(\d{1,8})\/?(?:\?[^\s]*)?/i
  );
  if (nhUrl) {
    return {
      sourceType: 'nhentai',
      sourceId: nhUrl[1],
      canonicalUrl: `https://nhentai.net/g/${nhUrl[1]}/`,
    };
  }
  const nhToken = trimmed.match(/^nh:(\d{1,8})$/i);
  if (nhToken) {
    return {
      sourceType: 'nhentai',
      sourceId: nhToken[1],
      canonicalUrl: `https://nhentai.net/g/${nhToken[1]}/`,
    };
  }

  // 2. E-Hentai gallery URL
  const ehUrl = trimmed.match(
    /(?:https?:\/\/)?(?:g\.)?e-hentai\.org\/g\/(\d{1,12})\/([a-f0-9]{10})\/?(?:\?[^\s]*)?/i
  );
  if (ehUrl) {
    return {
      sourceType: 'e-hentai',
      sourceId: `${ehUrl[1]}/${ehUrl[2].toLowerCase()}`,
      ehToken: ehUrl[2].toLowerCase(),
      canonicalUrl: `https://e-hentai.org/g/${ehUrl[1]}/${ehUrl[2].toLowerCase()}/`,
    };
  }

  // 3. ASMHentai gallery URL or asm:<id>
  const asmUrl = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?asmhentai\.com\/(?:g|gallery)\/(\d{1,10})\/?(?:\?[^\s]*)?/i
  );
  if (asmUrl) {
    return {
      sourceType: 'asmhentai',
      sourceId: asmUrl[1],
      canonicalUrl: `https://asmhentai.com/g/${asmUrl[1]}/`,
    };
  }
  const asmToken = trimmed.match(/^asm:(\d{1,10})$/i);
  if (asmToken) {
    return {
      sourceType: 'asmhentai',
      sourceId: asmToken[1],
      canonicalUrl: `https://asmhentai.com/g/${asmToken[1]}/`,
    };
  }

  // 4. Hitomi.la gallery / reader URL or hitomi:<id>
  const hitomiUrl = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?hitomi\.la\/(?:(?:galleries|reader)\/|(?:doujinshi|manga|cg|gamecg|anime|imageset)\/[^?#\s]*?-)(\d{1,10})\.html(?:#[^\s]*)?(?:\?[^\s]*)?/i
  );
  if (hitomiUrl) {
    return {
      sourceType: 'hitomi',
      sourceId: hitomiUrl[1],
      canonicalUrl: `https://hitomi.la/galleries/${hitomiUrl[1]}.html`,
    };
  }
  const hitomiToken = trimmed.match(/^hitomi:(\d{1,10})$/i);
  if (hitomiToken) {
    return {
      sourceType: 'hitomi',
      sourceId: hitomiToken[1],
      canonicalUrl: `https://hitomi.la/galleries/${hitomiToken[1]}.html`,
    };
  }

  return null;
}

/**
 * Pure parser for Hitomi's gg.js script without executing untrusted JS.
 * Extracts the base path segment `b`, the `switch` case integers, and default subdomain index.
 */
export function parseHitomiGgScript(script: string): HitomiGgConfig {
  const bMatch = script.match(/b:\s*['"]([^'"]+)['"]/);
  const b = bMatch ? bMatch[1].replace(/^\/+|\/+$/g, '') : '';

  const caseSet = new Set<number>();
  const caseRegex = /case\s+(\d+)\s*:/g;
  let cm: RegExpExecArray | null;
  while ((cm = caseRegex.exec(script)) !== null) {
    caseSet.add(Number(cm[1]));
  }

  // `var o = 0;` or `o = 1;` inside m: function(g) before switch
  const defaultMatch = script.match(/var\s+o\s*=\s*(\d+)/);
  const defaultSub = defaultMatch ? Number(defaultMatch[1]) : 0;

  return {
    b,
    defaultSub,
    caseSet,
    fetchedAt: Date.now(),
  };
}

/**
 * Computes the Hitomi.la image CDN URLs (primary + fallback) for a file hash using parsed gg.js rules.
 */
export function buildHitomiImageUrls(
  file: { hash: string; hasavif?: number; haswebp?: number; name?: string },
  gg: HitomiGgConfig
): string[] {
  const hash = file.hash.trim().toLowerCase();
  if (!/^[a-f0-9]{4,}$/.test(hash)) return [];

  // Hitomi s(h): last char + second-to-last two chars reversed => integer key
  const mKeyHex = hash.slice(-1) + hash.slice(-3, -1);
  const mKey = parseInt(mKeyHex, 16);
  const subNum = gg.caseSet.has(mKey) ? (gg.defaultSub === 0 ? 1 : 0) : gg.defaultSub;

  const bSegment = gg.b ? `${gg.b}/` : '';
  const candidates: string[] = [];

  // Prefer webp first (universally accepted by manga platforms), fallback to avif
  const webpSub = `w${subNum + 1}`;
  candidates.push(
    `https://${webpSub}.gold-usergeneratedcontent.net/${bSegment}${mKey}/${hash}.webp`
  );
  candidates.push(
    `https://${subNum === 0 ? 'a' : 'b'}a.gold-usergeneratedcontent.net/webp/${bSegment}${mKey}/${hash}.webp`
  );

  if (file.hasavif) {
    const avifSub = `a${subNum + 1}`;
    candidates.push(
      `https://${avifSub}.gold-usergeneratedcontent.net/${bSegment}${mKey}/${hash}.avif`
    );
  }

  return candidates;
}

/**
 * Parses ASMHentai gallery HTML to extract title, cover, page count, load_dir, load_id, and per-page extensions.
 */
export function parseASMHentaiGalleryHtml(
  html: string,
  galleryId: string
): {
  title: string;
  coverUrl: string | null;
  pageCount: number;
  loadDir: string;
  loadId: string;
  pageExtensions: string[];
  language?: string;
  authors: string[];
  circles: string[];
  tags: string[];
  uploader?: string;
} {
  const $ = cheerio.load(html);
  const title =
    $('div.info h1').first().text().trim() ||
    $('h1').first().text().trim() ||
    `ASMHentai #${galleryId}`;

  const loadDir =
    $('#load_dir').attr('value')?.trim() ||
    html.match(/id=["']load_dir["'][^>]*value=["']([^"']+)["']/i)?.[1]?.trim() ||
    '';
  const loadId =
    $('#load_id').attr('value')?.trim() ||
    html.match(/id=["']load_id["'][^>]*value=["']([^"']+)["']/i)?.[1]?.trim() ||
    galleryId;
  const rawPages =
    $('#t_pages').attr('value')?.trim() ||
    html.match(/id=["']t_pages["'][^>]*value=["'](\d+)["']/i)?.[1] ||
    '';

  let pageCount = parseInt(rawPages, 10);
  if (!Number.isFinite(pageCount) || pageCount <= 0) {
    const pagesText = $('div.pages h3, .pages').text();
    const pm = pagesText.match(/(\d+)\s*pages/i);
    pageCount = pm ? parseInt(pm[1], 10) : 0;
  }

  let coverUrl =
    $('div.cover img').first().attr('data-src') ||
    $('div.cover img').first().attr('src') ||
    null;
  if (coverUrl && coverUrl.startsWith('//')) {
    coverUrl = `https:${coverUrl}`;
  }

  // Detect per-page extension from thumbnail URLs (e.g., /1t.jpg, /2t.png, /3t.webp)
  const extMap = new Map<number, string>();
  $('div.preview_thumb img, .gallery_thumb img').each((_i, el) => {
    const src = $(el).attr('data-src') || $(el).attr('src') || '';
    const m = src.match(/\/(\d+)t\.(jpe?g|png|webp|gif)$/i);
    if (m) {
      const idx = parseInt(m[1], 10);
      const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
      extMap.set(idx, ext);
    }
  });

  if (pageCount <= 0 && extMap.size > 0) {
    pageCount = Math.max(...Array.from(extMap.keys()));
  }

  const pageExtensions: string[] = [];
  for (let p = 1; p <= pageCount; p++) {
    pageExtensions.push(extMap.get(p) || 'jpg');
  }

  const stripCount = (el: cheerio.Cheerio<any>) => {
    const clone = el.clone();
    clone.find('span.badge, span.split_tag, .count').remove();
    return clone.text().replace(/\d[\d,]*$/, '').trim();
  };

  let language: string | undefined;
  $('a[href*="/language/"]').each((_i, el) => {
    const txt = stripCount($(el));
    if (txt && !/translated/i.test(txt)) {
      language = txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase();
    }
  });

  const authors: string[] = [];
  $('a[href*="/artist/"]').each((_i, el) => {
    const txt = stripCount($(el));
    if (txt && !authors.includes(txt)) authors.push(txt);
  });

  const circles: string[] = [];
  $('a[href*="/group/"]').each((_i, el) => {
    const txt = stripCount($(el));
    if (txt && !circles.includes(txt)) circles.push(txt);
  });

  const tags: string[] = [];
  $('a[href*="/tag/"]').each((_i, el) => {
    const txt = stripCount($(el));
    if (txt && !tags.includes(txt)) tags.push(txt);
  });

  const uploaderText = $('a[href*="/user/"], .uploader a').first().text().trim();
  const uploader = uploaderText || undefined;

  return {
    title,
    coverUrl,
    pageCount,
    loadDir,
    loadId,
    pageExtensions,
    language,
    authors,
    circles,
    tags,
    uploader,
  };
}

function extToMime(ext: string): string {
  const lower = ext.toLowerCase().replace(/^\./, '');
  if (lower === 'png') return 'image/png';
  if (lower === 'webp') return 'image/webp';
  if (lower === 'gif') return 'image/gif';
  if (lower === 'avif') return 'image/avif';
  return 'image/jpeg';
}

function mimeToExt(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('avif')) return 'avif';
  return 'jpg';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AcquisitionEngine {
  private archiveInspector = new ArchiveInspector();
  private stagedCbzs = new Map<string, StagedCbzRecord>();
  private hitomiGgCache: HitomiGgConfig | null = null;

  /**
   * Prunes expired local CBZ buffers from server memory.
   */
  public pruneExpiredCbz(): void {
    const now = Date.now();
    for (const [token, rec] of this.stagedCbzs.entries()) {
      if (now - rec.createdAt > CBZ_TTL_MS) {
        this.stagedCbzs.delete(token);
      }
    }
  }

  private getTotalStagedCbzBytes(): number {
    let total = 0;
    for (const rec of this.stagedCbzs.values()) {
      total += rec.buffer.length;
    }
    return total;
  }

  /**
   * Stages an uploaded CBZ/ZIP archive in server memory and segments its internal chapters.
   */
  public async stageLocalCbz(
    filename: string,
    buffer: Buffer
  ): Promise<{
    cbzToken: string;
    totalPages: number;
    chapters: StagedCbzChapterInfo[];
  }> {
    this.pruneExpiredCbz();

    // Evict oldest staged CBZ if adding this one would exceed the memory cap
    while (
      this.stagedCbzs.size > 0 &&
      this.getTotalStagedCbzBytes() + buffer.length > MAX_STAGED_CBZ_TOTAL_BYTES
    ) {
      const oldestKey = this.stagedCbzs.keys().next().value;
      if (!oldestKey) break;
      this.stagedCbzs.delete(oldestKey);
    }

    const allImagePaths = await this.listSortedImagePathsFromBuffer(buffer);
    if (allImagePaths.length === 0) {
      throw new Error('Archive contains no supported image files (.jpg, .png, .webp, .avif).');
    }

    const segmented = this.archiveInspector.segmentEntries(allImagePaths);
    const token = crypto.randomBytes(12).toString('hex');

    const storedChapters = segmented.map((ch) => ({
      chapterIndex: ch.chapterIndex,
      chapterNumber: ch.chapterNumber,
      name: ch.name,
      imagePaths: allImagePaths.slice(ch.startPage, ch.endPage + 1),
    }));

    this.stagedCbzs.set(token, {
      token,
      filename,
      buffer,
      chapters: storedChapters,
      createdAt: Date.now(),
    });

    const chapters: StagedCbzChapterInfo[] = storedChapters.map((ch, idx) => {
      const chTitle = ch.name === 'Complete' ? filename.replace(/\.(cbz|zip)$/i, '') : ch.name;
      const scanlatorInfo = inferScanlator({
        cbzFilename: filename,
        cbzChapterFolder: ch.name === 'Complete' ? undefined : ch.name,
      });
      return {
        cbzToken: token,
        cbzChapterIndex: ch.chapterIndex,
        chapterNumber:
          ch.chapterNumber !== undefined ? String(ch.chapterNumber) : String(idx + 1),
        title: chTitle,
        pageCount: ch.imagePaths.length,
        filename,
        inferredScanlator: scanlatorInfo.inferredName,
        scanlatorSource: scanlatorInfo.source,
        scanlatorCandidates: scanlatorInfo.candidates,
      };
    });

    return {
      cbzToken: token,
      totalPages: allImagePaths.length,
      chapters,
    };
  }

  /**
   * Lightweight probe for a single gallery URL/ID across nhentai, E-Hentai, ASMHentai, or Hitomi.la.
   */
  public async probeUrl(rawInput: string): Promise<AcquisitionProbeResult> {
    const parsed = parseAcquisitionInput(rawInput);
    if (!parsed) {
      return {
        ok: false,
        input: rawInput,
        error:
          'Unsupported URL or ID. Supported sources: nhentai, E-Hentai, ASMHentai, or Hitomi.la.',
      };
    }

    try {
      switch (parsed.sourceType) {
        case 'nhentai':
          return await this.probeNHentai(parsed);
        case 'e-hentai':
          return await this.probeEHentai(parsed);
        case 'asmhentai':
          return await this.probeASMHentai(parsed);
        case 'hitomi':
          return await this.probeHitomi(parsed);
      }
    } catch (err) {
      return {
        ok: false,
        input: rawInput,
        sourceType: parsed.sourceType,
        sourceId: parsed.sourceId,
        sourceUrl: parsed.canonicalUrl,
        error: err instanceof Error ? err.message : 'Unable to probe source gallery.',
      };
    }
  }

  /**
   * Three-tier compilation split boundary inspector:
   * 1. ArchiveInspector folder/filename breaks for staged local CBZ archives
   * 2. Compiler-derived single-chapter page-count offsets for flat E-Hentai/nhentai/Hitomi/ASMHentai galleries
   * 3. Manual page-range fallback (with helpful chunk suggestions when > 400 pages)
   */
  public async inspectSplitCandidates(params: {
    cbzToken?: string;
    sourceUrl?: string;
    totalPagesHint?: number;
    sourceTypeHint?: AcquisitionSourceType;
    sourceLabelHint?: string;
    seriesChapterPageCounts?: Array<{
      chapterNumber: string;
      title?: string;
      pageCount: number;
    }>;
  }): Promise<InspectSplitResponse> {
    this.pruneExpiredCbz();
    const notes: string[] = [];

    // Tier 1: Staged local CBZ inspected via ArchiveInspector
    if (params.cbzToken) {
      const rec = this.stagedCbzs.get(params.cbzToken);
      if (!rec) {
        return {
          ok: false,
          method: 'manual',
          totalPages: 0,
          sourceType: 'local-cbz',
          sourceLabel: params.sourceLabelHint || 'Local CBZ',
          proposals: [],
          notes: [],
          exceedsStandardCap: false,
          error: 'Staged CBZ expired from server memory. Re-upload the archive to inspect split points.',
        };
      }

      const totalPages = rec.chapters.reduce((sum, ch) => sum + ch.imagePaths.length, 0);
      if (rec.chapters.length > 1) {
        const hasFolders = rec.chapters.some((ch) =>
          ch.imagePaths.some((p) => p.includes('/'))
        );
        const method: SplitProposalMethod = hasFolders ? 'archive-folders' : 'archive-filenames';
        const proposals: SplitProposalItem[] = [];
        let cursor = 1;
        for (const ch of rec.chapters) {
          const count = ch.imagePaths.length;
          if (count <= 0) continue;
          const endPage = cursor + count - 1;
          proposals.push({
            chapterNumber:
              ch.chapterNumber !== undefined ? String(ch.chapterNumber) : String(ch.chapterIndex),
            title: ch.name || `Chapter ${ch.chapterIndex}`,
            startPage: cursor,
            endPage,
            pageCount: count,
            cbzChapterIndex: ch.chapterIndex,
          });
          cursor = endPage + 1;
        }
        notes.push(
          hasFolders
            ? `ArchiveInspector detected ${proposals.length} chapter folders inside "${rec.filename}".`
            : `ArchiveInspector detected ${proposals.length} chapters from filename numbering inside "${rec.filename}".`
        );
        return {
          ok: true,
          method,
          totalPages,
          sourceType: 'local-cbz',
          sourceLabel: rec.filename,
          proposals,
          notes,
          exceedsStandardCap: totalPages > MAX_PAGES_PER_CHAPTER,
        };
      }

      notes.push(
        `ArchiveInspector found flat image paths in "${rec.filename}" with no internal chapter subfolders.`
      );
      return this.buildFlatGallerySplitProposal({
        totalPages,
        sourceType: 'local-cbz',
        sourceLabel: rec.filename,
        seriesChapterPageCounts: params.seriesChapterPageCounts,
        notes,
      });
    }

    // Remote gallery probe (or hint)
    let totalPages =
      typeof params.totalPagesHint === 'number' && params.totalPagesHint > 0
        ? Math.floor(params.totalPagesHint)
        : 0;
    let sourceType: AcquisitionSourceType = params.sourceTypeHint || 'e-hentai';
    let sourceLabel = params.sourceLabelHint || params.sourceUrl || 'Compilation Gallery';

    if (params.sourceUrl) {
      const parsed = parseAcquisitionInput(params.sourceUrl);
      if (!parsed) {
        return {
          ok: false,
          method: 'manual',
          totalPages: 0,
          sourceType,
          sourceLabel,
          proposals: [],
          notes: [],
          exceedsStandardCap: false,
          error: 'Source URL is not from a supported acquisition host.',
        };
      }
      sourceType = parsed.sourceType;
      if (totalPages <= 0) {
        const probed = await this.probeUrl(parsed.canonicalUrl);
        if (!probed.ok) {
          return {
            ok: false,
            method: 'manual',
            totalPages: 0,
            sourceType,
            sourceLabel,
            proposals: [],
            notes: [],
            exceedsStandardCap: false,
            error: probed.error || 'Failed to probe gallery page count.',
          };
        }
        totalPages = probed.pageCount ?? 0;
        sourceLabel = probed.title || sourceLabel;
      }
    }

    if (totalPages <= 0) {
      return {
        ok: false,
        method: 'manual',
        totalPages: 0,
        sourceType,
        sourceLabel,
        proposals: [],
        notes: [],
        exceedsStandardCap: false,
        error: 'Unable to determine total page count for split inspection.',
      };
    }

    notes.push(
      `Remote ${sourceType} galleries arrive as flat numbered pages (001.jpg … ${String(totalPages).padStart(3, '0')}.jpg) without folder boundaries.`
    );
    return this.buildFlatGallerySplitProposal({
      totalPages,
      sourceType,
      sourceLabel,
      seriesChapterPageCounts: params.seriesChapterPageCounts,
      notes,
    });
  }

  private buildFlatGallerySplitProposal(params: {
    totalPages: number;
    sourceType: AcquisitionSourceType;
    sourceLabel: string;
    seriesChapterPageCounts?: Array<{
      chapterNumber: string;
      title?: string;
      pageCount: number;
    }>;
    notes: string[];
  }): InspectSplitResponse {
    const { totalPages, sourceType, sourceLabel, notes } = params;
    const validKnown = (params.seriesChapterPageCounts ?? []).filter(
      (c) => Number.isFinite(c.pageCount) && c.pageCount >= 1
    );

    // Tier 2: Compiler-derived offsets from sibling single-chapter editions
    if (validKnown.length >= 2) {
      const proposals: SplitProposalItem[] = [];
      let cursor = 1;
      for (let i = 0; i < validKnown.length; i += 1) {
        if (cursor > totalPages) break;
        const ch = validKnown[i];
        const isLast = i === validKnown.length - 1;
        const endPage = isLast
          ? Math.min(totalPages, Math.max(cursor, cursor + Math.floor(ch.pageCount) - 1))
          : Math.min(totalPages, cursor + Math.floor(ch.pageCount) - 1);
        proposals.push({
          chapterNumber: ch.chapterNumber || String(i + 1),
          title: ch.title?.trim() || `Chapter ${ch.chapterNumber || i + 1}`,
          startPage: cursor,
          endPage,
          pageCount: endPage - cursor + 1,
        });
        cursor = endPage + 1;
      }

      if (cursor <= totalPages) {
        const remaining = totalPages - cursor + 1;
        if (remaining <= 6 && proposals.length > 0) {
          // Small cover/colophon tail: absorb into final chapter by default
          const last = proposals[proposals.length - 1];
          last.endPage = totalPages;
          last.pageCount = last.endPage - last.startPage + 1;
        } else {
          proposals.push({
            chapterNumber: String(proposals.length + 1),
            title: 'Bonus / Extra Pages',
            startPage: cursor,
            endPage: totalPages,
            pageCount: remaining,
          });
        }
      }

      notes.push(
        `Proposed ${proposals.length} chapter cuts from known single-chapter page counts in this series. Adjust start/end pages before approving.`
      );
      return {
        ok: true,
        method: 'compiler-offsets',
        totalPages,
        sourceType,
        sourceLabel,
        proposals,
        notes,
        exceedsStandardCap: totalPages > MAX_PAGES_PER_CHAPTER,
      };
    }

    // Tier 3: Manual split fallback
    const proposals: SplitProposalItem[] = [];
    if (totalPages > MAX_PAGES_PER_CHAPTER) {
      const partCount = Math.ceil(totalPages / 250);
      const chunkSize = Math.ceil(totalPages / partCount);
      let cursor = 1;
      for (let i = 0; i < partCount && cursor <= totalPages; i += 1) {
        const endPage = Math.min(totalPages, cursor + chunkSize - 1);
        proposals.push({
          chapterNumber: String(i + 1),
          title: `Part ${i + 1}`,
          startPage: cursor,
          endPage,
          pageCount: endPage - cursor + 1,
        });
        cursor = endPage + 1;
      }
      notes.push(
        `Gallery exceeds the standard ${MAX_PAGES_PER_CHAPTER}-page chapter cap (${totalPages} pages). You can keep uploading as a single Ch. 00 (allowed up to ${MAX_CH00_PAGES} pages / ${Math.round(MAX_CH00_BYTES / (1024 * 1024))} MB) or adjust these manual page-range cuts.`
      );
    } else {
      const mid = Math.max(1, Math.floor(totalPages / 2));
      if (totalPages >= 2) {
        proposals.push(
          { chapterNumber: '1', title: 'Chapter 1', startPage: 1, endPage: mid, pageCount: mid },
          {
            chapterNumber: '2',
            title: 'Chapter 2',
            startPage: mid + 1,
            endPage: totalPages,
            pageCount: totalPages - mid,
          }
        );
      } else {
        proposals.push({
          chapterNumber: '1',
          title: 'Chapter 1',
          startPage: 1,
          endPage: totalPages,
          pageCount: totalPages,
        });
      }
      notes.push(
        'No sibling chapter page counts were available. Edit the chapter page ranges below or add/remove rows before approving.'
      );
    }

    return {
      ok: true,
      method: 'manual',
      totalPages,
      sourceType,
      sourceLabel,
      proposals,
      notes,
      exceedsStandardCap: totalPages > MAX_PAGES_PER_CHAPTER,
    };
  }

  /**
   * Fetches on-demand page thumbnails for specific 1-based page numbers around
   * suggested complete-edition split boundaries (local staged CBZ or SSRF-guarded remote gallery).
   */
  public async fetchSplitPageThumbnails(params: {
    cbzToken?: string;
    sourceUrl?: string;
    pageNumbers: number[];
    signal?: AbortSignal;
  }): Promise<SplitThumbnailsResponse> {
    const MAX_PREVIEW_PAGES = 12;
    const MAX_THUMB_BYTES = 4 * 1024 * 1024;
    const requestedPages = Array.from(
      new Set(
        params.pageNumbers
          .map((n) => Math.floor(Number(n)))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_CH00_PAGES)
      )
    )
      .sort((a, b) => a - b)
      .slice(0, MAX_PREVIEW_PAGES);

    if (requestedPages.length === 0) {
      return {
        ok: false,
        thumbnails: [],
        error: 'Provide at least one valid 1-based page number.',
      };
    }

    // 1. Local staged CBZ extraction (fast, offline)
    if (params.cbzToken) {
      this.pruneExpiredCbz();
      const rec = this.stagedCbzs.get(params.cbzToken);
      if (!rec) {
        return {
          ok: false,
          sourceType: 'local-cbz',
          thumbnails: [],
          error: 'Staged CBZ archive expired. Re-upload the archive to preview pages.',
        };
      }
      const flatPaths = rec.chapters.flatMap((c) => c.imagePaths);
      const wantedPathByPage = new Map<number, string>();
      for (const pageNum of requestedPages) {
        const idx = pageNum - 1;
        if (idx >= 0 && idx < flatPaths.length) {
          wantedPathByPage.set(pageNum, flatPaths[idx]);
        }
      }
      const extracted = await this.readSelectedZipImages(
        rec.buffer,
        new Set(wantedPathByPage.values())
      );

      const thumbnails: SplitPageThumbnailItem[] = requestedPages.map((pageNum) => {
        const p = wantedPathByPage.get(pageNum);
        if (!p) {
          return { pageNumber: pageNum, error: 'Page out of bounds' };
        }
        const buf = extracted.get(p);
        if (!buf || buf.length === 0) {
          return { pageNumber: pageNum, error: 'Unable to read page image' };
        }
        if (buf.length > MAX_THUMB_BYTES) {
          return { pageNumber: pageNum, error: 'Image exceeds 4 MB preview cap' };
        }
        const extMatch = p.match(/\.([a-z0-9]+)$/i);
        const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
        const mime = extToMime(ext);
        return {
          pageNumber: pageNum,
          dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        };
      });

      return {
        ok: true,
        sourceType: 'local-cbz',
        totalPages: flatPaths.length,
        thumbnails,
      };
    }

    // 2. Remote SSRF-guarded gallery page fetch
    if (!params.sourceUrl || !isAllowedAcquisitionUrl(params.sourceUrl)) {
      return {
        ok: false,
        thumbnails: [],
        error: 'Provide a staged cbzToken or a trusted remote gallery sourceUrl.',
      };
    }

    const parsed = parseAcquisitionInput(params.sourceUrl);
    if (!parsed) {
      return {
        ok: false,
        thumbnails: [],
        error: 'Unsupported remote gallery URL for split previews.',
      };
    }

    const thumbnails: SplitPageThumbnailItem[] = [];
    for (const pageNum of requestedPages) {
      if (params.signal?.aborted) break;
      try {
        const seg: AcquisitionSegmentDraft = {
          id: `preview-${pageNum}`,
          sourceType: parsed.sourceType,
          sourceId: parsed.sourceId,
          sourceUrl: parsed.canonicalUrl,
          pageRange: { startPage: pageNum, endPage: pageNum },
          title: `Page ${pageNum}`,
          probeStatus: 'ready',
        };
        const pages = await this.acquireSegmentPages(seg, {
          signal: params.signal,
          isCompilationCh00: true,
        });
        const img = pages[0];
        if (!img || !img.bytes.length) {
          thumbnails.push({ pageNumber: pageNum, error: 'Page not returned' });
        } else if (img.bytes.length > MAX_THUMB_BYTES) {
          thumbnails.push({ pageNumber: pageNum, error: 'Page image exceeds 4 MB preview cap' });
        } else {
          thumbnails.push({
            pageNumber: pageNum,
            dataUrl: `data:${img.mimeType};base64,${img.bytes.toString('base64')}`,
          });
        }
      } catch (err) {
        thumbnails.push({
          pageNumber: pageNum,
          error: err instanceof Error ? err.message : 'Preview unavailable',
        });
      }
    }

    return {
      ok: true,
      sourceType: parsed.sourceType,
      thumbnails,
    };
  }

  /**
   * Acquires all ordered page image buffers for a single AcquisitionSegmentDraft.
   */
  public async acquireSegmentPages(
    segment: AcquisitionSegmentDraft,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      signal?: AbortSignal;
      isCompilationCh00?: boolean;
    } = {}
  ): Promise<AcquiredPageImage[]> {
    const maxPages = options.isCompilationCh00 ? MAX_CH00_PAGES : MAX_PAGES_PER_CHAPTER;
    const maxBytes = options.isCompilationCh00 ? MAX_CH00_BYTES : MAX_CHAPTER_BYTES;

    if (segment.sourceType === 'local-cbz') {
      return this.extractCbzSegmentPages(segment, {
        onProgress: options.onProgress,
        maxPages,
        maxBytes,
      });
    }

    const parsed = parseAcquisitionInput(segment.sourceUrl || segment.sourceId);
    if (!parsed) {
      throw new Error(`Invalid acquisition source URL for "${segment.title || segment.id}".`);
    }

    const adapterOpts = {
      onProgress: options.onProgress,
      signal: options.signal,
      maxPages,
      pageRange: segment.pageRange,
    };

    switch (parsed.sourceType) {
      case 'nhentai':
        return this.acquireNHentaiPages(parsed, adapterOpts);
      case 'e-hentai':
        return this.acquireEHentaiPages(parsed, adapterOpts);
      case 'asmhentai':
        return this.acquireASMHentaiPages(parsed, adapterOpts);
      case 'hitomi':
        return this.acquireHitomiPages(parsed, adapterOpts);
    }
  }

  // ---------------------------------------------------------------------------
  // 1. nhentai Adapter
  // ---------------------------------------------------------------------------

  private buildNHentaiHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://nhentai.net/',
    };
    const apiKey = process.env.NHENTAI_API_KEY?.trim();
    if (apiKey) {
      headers.Authorization = `Key ${apiKey}`;
    }
    return headers;
  }

  private async fetchNHentaiGalleryJson(galleryId: string): Promise<{
    id: number;
    mediaId: string;
    title: string;
    rawTitle: string;
    japaneseTitle?: string;
    coverUrl: string | null;
    pageCount: number;
    language?: string;
    authors: string[];
    circles: string[];
    tags: string[];
    pagePaths: string[];
  }> {
    const headers = this.buildNHentaiHeaders();

    // Try v2 API first, fallback to legacy /api/gallery/<id>
    let raw: Record<string, unknown> | null = null;
    const v2Res = await fetch(`https://nhentai.net/api/v2/galleries/${galleryId}`, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (v2Res.ok) {
      raw = (await v2Res.json()) as Record<string, unknown>;
    } else {
      const v1Res = await fetch(`https://nhentai.net/api/gallery/${galleryId}`, {
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (!v1Res.ok) {
        throw new Error(`nhentai returned HTTP ${v2Res.status} for gallery #${galleryId}.`);
      }
      raw = (await v1Res.json()) as Record<string, unknown>;
    }

    const mediaId = String(raw.media_id || '');
    if (!mediaId) {
      throw new Error(`nhentai gallery #${galleryId} is missing media_id.`);
    }

    const titleObj = (raw.title as Record<string, unknown>) || {};
    const title = String(
      titleObj.pretty || titleObj.english || titleObj.japanese || `nhentai #${galleryId}`
    );
    const rawTitle = String(
      titleObj.english || titleObj.japanese || titleObj.pretty || `nhentai #${galleryId}`
    );
    const japaneseTitle =
      typeof titleObj.japanese === 'string' && titleObj.japanese.trim()
        ? titleObj.japanese.trim()
        : undefined;

    const authors: string[] = [];
    const circles: string[] = [];
    const tags: string[] = [];
    let language: string | undefined;
    if (Array.isArray(raw.tags)) {
      for (const t of raw.tags as Array<Record<string, unknown>>) {
        const type = String(t.type || '').toLowerCase();
        const name = String(t.name || '').trim();
        if (!name) continue;
        if (type === 'artist') authors.push(name);
        else if (type === 'group') circles.push(name);
        else if (type === 'tag' || type === 'parody') tags.push(name);
        else if (type === 'language' && name !== 'translated') {
          language = name.charAt(0).toUpperCase() + name.slice(1);
        }
      }
    }

    let coverUrl: string | null = null;
    const coverObj = raw.cover as Record<string, unknown> | undefined;
    if (coverObj && typeof coverObj.path === 'string' && coverObj.path) {
      coverUrl = `https://t3.nhentai.net/${coverObj.path.replace(/^\/+/, '')}`;
    } else {
      coverUrl = `https://t3.nhentai.net/galleries/${mediaId}/cover.jpg`;
    }

    const pagePaths: string[] = [];
    // v2 format: raw.pages = [{ path: "galleries/.../1.webp" }]
    // v1 format: raw.images.pages = [{ t: "j" | "p" | "w" | "g" }]
    const extCharMap: Record<string, string> = { j: 'jpg', p: 'png', w: 'webp', g: 'gif' };
    if (Array.isArray(raw.pages)) {
      for (let i = 0; i < raw.pages.length; i++) {
        const p = raw.pages[i] as Record<string, unknown>;
        if (typeof p.path === 'string' && p.path) {
          pagePaths.push(p.path.replace(/^\/+/, ''));
        } else {
          const ext = extCharMap[String(p.t || 'j')] || 'jpg';
          pagePaths.push(`galleries/${mediaId}/${i + 1}.${ext}`);
        }
      }
    } else if (
      raw.images &&
      typeof raw.images === 'object' &&
      Array.isArray((raw.images as Record<string, unknown>).pages)
    ) {
      const v1Pages = (raw.images as Record<string, unknown>).pages as Array<
        Record<string, unknown>
      >;
      for (let i = 0; i < v1Pages.length; i++) {
        const ext = extCharMap[String(v1Pages[i].t || 'j')] || 'jpg';
        pagePaths.push(`galleries/${mediaId}/${i + 1}.${ext}`);
      }
    }

    const numPages = Number(raw.num_pages) || pagePaths.length;
    if (pagePaths.length === 0 && numPages > 0) {
      for (let i = 1; i <= numPages; i++) {
        pagePaths.push(`galleries/${mediaId}/${i}.jpg`);
      }
    }

    return {
      id: Number(raw.id) || Number(galleryId),
      mediaId,
      title,
      rawTitle,
      japaneseTitle,
      coverUrl,
      pageCount: pagePaths.length || numPages,
      language,
      authors,
      circles,
      tags,
      pagePaths,
    };
  }

  private async probeNHentai(target: ParsedAcquisitionTarget): Promise<AcquisitionProbeResult> {
    const info = await this.fetchNHentaiGalleryJson(target.sourceId);
    const scanlatorInfo = inferScanlator({
      rawTitle: info.rawTitle,
      altTitle: info.japaneseTitle,
      artists: info.authors,
      circles: info.circles,
      knownTags: info.tags,
      language: info.language,
    });
    return {
      ok: true,
      input: target.canonicalUrl,
      sourceType: 'nhentai',
      sourceId: target.sourceId,
      sourceUrl: target.canonicalUrl,
      title: cleanSingleDisplayTitle(info.title, 'nhentai'),
      rawTitle: info.rawTitle,
      coverUrl: info.coverUrl,
      pageCount: info.pageCount,
      language: info.language,
      authors: info.authors,
      circles: info.circles,
      tags: info.tags,
      inferredScanlator: scanlatorInfo.inferredName,
      scanlatorSource: scanlatorInfo.source,
      scanlatorCandidates: scanlatorInfo.candidates,
    };
  }

  private async acquireNHentaiPages(
    target: ParsedAcquisitionTarget,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      signal?: AbortSignal;
      maxPages?: number;
      pageRange?: { startPage: number; endPage: number };
    }
  ): Promise<AcquiredPageImage[]> {
    const info = await this.fetchNHentaiGalleryJson(target.sourceId);
    const maxPages = options.maxPages ?? MAX_PAGES_PER_CHAPTER;
    const { startIdx, endIdxExclusive } = resolvePageSliceBounds(
      info.pagePaths.length,
      maxPages,
      options.pageRange
    );
    const total = endIdxExclusive - startIdx;
    if (total <= 0) {
      throw new Error(`nhentai gallery #${target.sourceId} returned 0 pages.`);
    }

    const mirrors = ['https://i3.nhentai.net', 'https://i2.nhentai.net', 'https://i1.nhentai.net', 'https://i4.nhentai.net', 'https://i.nhentai.net'];
    const images: AcquiredPageImage[] = [];

    for (let i = startIdx; i < endIdxExclusive; i++) {
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');
      const pagePath = info.pagePaths[i];
      const candidates = mirrors.map((host) => `${host}/${pagePath}`);
      const img = await this.downloadImageWithFallback(candidates, {
        referer: target.canonicalUrl,
        signal: options.signal,
      });
      images.push(img);
      options.onProgress?.(images.length, total);
      if (i < endIdxExclusive - 1) await sleep(120);
    }

    return images;
  }

  // ---------------------------------------------------------------------------
  // 2. E-Hentai Adapter
  // ---------------------------------------------------------------------------

  private buildEHentaiHeaders(referer?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    if (referer) headers.Referer = referer;
    const cookies = process.env.EHENTAI_COOKIES?.trim();
    headers.Cookie = cookies ? `${cookies}; nw=1` : 'nw=1';
    return headers;
  }

  private async probeEHentai(target: ParsedAcquisitionTarget): Promise<AcquisitionProbeResult> {
    const [gidStr, token] = target.sourceId.split('/');
    const gid = parseInt(gidStr, 10);
    const res = await fetch('https://api.e-hentai.org/api.php', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': DEFAULT_UA,
      },
      body: JSON.stringify({
        method: 'gdata',
        gidlist: [[gid, token]],
        namespace: 1,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      throw new Error(`E-Hentai API returned HTTP ${res.status}.`);
    }

    const data = (await res.json()) as { gmetadata?: Array<Record<string, unknown>> };
    const meta = data.gmetadata?.[0];
    if (!meta || meta.error) {
      throw new Error(String(meta?.error || 'E-Hentai gallery metadata not found.'));
    }

    const authors: string[] = [];
    const circles: string[] = [];
    const tags: string[] = [];
    let language: string | undefined;
    if (Array.isArray(meta.tags)) {
      for (const rawTag of meta.tags) {
        if (typeof rawTag !== 'string') continue;
        const [ns, val] = rawTag.includes(':') ? rawTag.split(':', 2) : ['other', rawTag];
        if (ns === 'artist') authors.push(val);
        else if (ns === 'group') circles.push(val);
        else if (ns === 'language' && val !== 'translated') {
          language = val.charAt(0).toUpperCase() + val.slice(1);
        } else if (
          ns === 'female' ||
          ns === 'male' ||
          ns === 'mixed' ||
          ns === 'other' ||
          ns === 'parody'
        ) {
          tags.push(val);
        }
      }
    }

    const rawTitle = String(meta.title || meta.title_jpn || `E-Hentai ${gid}`);
    const jpnTitle = typeof meta.title_jpn === 'string' ? meta.title_jpn : undefined;
    const uploader = typeof meta.uploader === 'string' && meta.uploader.trim() ? meta.uploader.trim() : undefined;

    const scanlatorInfo = inferScanlator({
      rawTitle,
      altTitle: jpnTitle,
      artists: authors,
      circles,
      knownTags: tags,
      uploader,
      language,
    });

    return {
      ok: true,
      input: target.canonicalUrl,
      sourceType: 'e-hentai',
      sourceId: target.sourceId,
      sourceUrl: target.canonicalUrl,
      title: cleanSingleDisplayTitle(rawTitle, 'e-hentai'),
      rawTitle,
      coverUrl: typeof meta.thumb === 'string' ? meta.thumb : null,
      pageCount: parseInt(String(meta.filecount || '0'), 10) || undefined,
      language,
      authors,
      circles,
      uploader,
      tags,
      inferredScanlator: scanlatorInfo.inferredName,
      scanlatorSource: scanlatorInfo.source,
      scanlatorCandidates: scanlatorInfo.candidates,
    };
  }

  private async acquireEHentaiPages(
    target: ParsedAcquisitionTarget,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      signal?: AbortSignal;
      maxPages?: number;
      pageRange?: { startPage: number; endPage: number };
    }
  ): Promise<AcquiredPageImage[]> {
    const maxPages = options.maxPages ?? MAX_PAGES_PER_CHAPTER;
    const neededCount = options.pageRange
      ? Math.min(MAX_CH00_PAGES, Math.max(maxPages, Math.floor(options.pageRange.endPage)))
      : maxPages;
    const viewerUrls: string[] = [];
    const seen = new Set<string>();
    const maxIndexPages = Math.min(35, Math.ceil(neededCount / 20) + 2);

    for (let p = 0; p < maxIndexPages; p++) {
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');
      const pageUrl = p === 0 ? `${target.canonicalUrl}?nw=always` : `${target.canonicalUrl}?p=${p}&nw=always`;
      const res = await fetch(pageUrl, {
        headers: this.buildEHentaiHeaders(target.canonicalUrl),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        if (p === 0) throw new Error(`E-Hentai gallery returned HTTP ${res.status}.`);
        break;
      }
      const html = await res.text();
      const $ = cheerio.load(html);
      let addedOnPage = 0;

      $('a[href*="/s/"]').each((_i, el) => {
        const href = $(el).attr('href');
        if (!href) return;
        const match = href.match(/https?:\/\/(?:g\.)?e-hentai\.org\/s\/[a-f0-9]+\/\d+-\d+/i);
        if (match && !seen.has(match[0])) {
          seen.add(match[0]);
          viewerUrls.push(match[0]);
          addedOnPage++;
        }
      });

      if (addedOnPage === 0 || viewerUrls.length >= neededCount) break;
      const hasNext = $(`a[href*="?p=${p + 1}"]`).length > 0;
      if (!hasNext) break;
      await sleep(500);
    }

    const { startIdx, endIdxExclusive } = resolvePageSliceBounds(
      viewerUrls.length,
      maxPages,
      options.pageRange
    );
    const total = endIdxExclusive - startIdx;
    if (total <= 0) {
      throw new Error(
        `No page links found on E-Hentai gallery ${target.sourceId}. It may be expunged or rate-limited.`
      );
    }

    const images: AcquiredPageImage[] = [];
    for (let i = startIdx; i < endIdxExclusive; i++) {
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');
      const viewerUrl = viewerUrls[i];
      const vRes = await fetch(viewerUrl, {
        headers: this.buildEHentaiHeaders(target.canonicalUrl),
        signal: AbortSignal.timeout(15000),
      });
      if (!vRes.ok) {
        throw new Error(`E-Hentai viewer page ${i + 1} returned HTTP ${vRes.status}.`);
      }
      const vHtml = await vRes.text();
      const $v = cheerio.load(vHtml);
      const imgSrc = $v('#img').attr('src')?.trim();
      if (!imgSrc) {
        throw new Error(`Unable to locate image URL on E-Hentai page ${i + 1}.`);
      }

      const img = await this.downloadImageWithFallback([imgSrc], {
        referer: viewerUrl,
        signal: options.signal,
      });
      images.push(img);
      options.onProgress?.(images.length, total);
      if (i < endIdxExclusive - 1) await sleep(450);
    }

    return images;
  }

  // ---------------------------------------------------------------------------
  // 3. ASMHentai Adapter
  // ---------------------------------------------------------------------------

  private async fetchASMHentaiInfo(target: ParsedAcquisitionTarget) {
    const res = await fetch(target.canonicalUrl, {
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        Referer: 'https://asmhentai.com/',
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`ASMHentai returned HTTP ${res.status} for gallery #${target.sourceId}.`);
    }
    const html = await res.text();
    return parseASMHentaiGalleryHtml(html, target.sourceId);
  }

  private async probeASMHentai(target: ParsedAcquisitionTarget): Promise<AcquisitionProbeResult> {
    const parsed = await this.fetchASMHentaiInfo(target);
    const scanlatorInfo = inferScanlator({
      rawTitle: parsed.title,
      artists: parsed.authors,
      circles: parsed.circles,
      knownTags: parsed.tags,
      uploader: parsed.uploader,
      language: parsed.language,
    });
    return {
      ok: true,
      input: target.canonicalUrl,
      sourceType: 'asmhentai',
      sourceId: target.sourceId,
      sourceUrl: target.canonicalUrl,
      title: cleanSingleDisplayTitle(parsed.title),
      rawTitle: parsed.title,
      coverUrl: parsed.coverUrl,
      pageCount: parsed.pageCount || undefined,
      language: parsed.language,
      authors: parsed.authors,
      circles: parsed.circles,
      uploader: parsed.uploader,
      tags: parsed.tags,
      inferredScanlator: scanlatorInfo.inferredName,
      scanlatorSource: scanlatorInfo.source,
      scanlatorCandidates: scanlatorInfo.candidates,
    };
  }

  private async acquireASMHentaiPages(
    target: ParsedAcquisitionTarget,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      signal?: AbortSignal;
      maxPages?: number;
      pageRange?: { startPage: number; endPage: number };
    }
  ): Promise<AcquiredPageImage[]> {
    const info = await this.fetchASMHentaiInfo(target);
    const maxPages = options.maxPages ?? MAX_PAGES_PER_CHAPTER;
    const { startIdx, endIdxExclusive } = resolvePageSliceBounds(
      info.pageCount,
      maxPages,
      options.pageRange
    );
    const total = endIdxExclusive - startIdx;
    if (!info.loadDir || !info.loadId || total <= 0) {
      throw new Error(`Unable to determine ASMHentai image directory/page count for #${target.sourceId}.`);
    }

    const images: AcquiredPageImage[] = [];
    for (let idx = startIdx; idx < endIdxExclusive; idx++) {
      const p = idx + 1;
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');
      const primaryExt = info.pageExtensions[idx] || 'jpg';
      const fallbackExts = Array.from(new Set([primaryExt, 'jpg', 'png', 'webp']));
      const candidates: string[] = [];
      for (const ext of fallbackExts) {
        candidates.push(`https://images.asmhentai.com/${info.loadDir}/${info.loadId}/${p}.${ext}`);
        candidates.push(`https://images2.asmhentai.com/${info.loadDir}/${info.loadId}/${p}.${ext}`);
      }

      const img = await this.downloadImageWithFallback(candidates, {
        referer: target.canonicalUrl,
        signal: options.signal,
      });
      images.push(img);
      options.onProgress?.(images.length, total);
      if (idx < endIdxExclusive - 1) await sleep(150);
    }

    return images;
  }

  // ---------------------------------------------------------------------------
  // 4. Hitomi.la Adapter
  // ---------------------------------------------------------------------------

  private async getHitomiGgConfig(): Promise<HitomiGgConfig> {
    if (this.hitomiGgCache && Date.now() - this.hitomiGgCache.fetchedAt < 5 * 60 * 1000) {
      return this.hitomiGgCache;
    }

    const res = await fetch('https://ltn.gold-usergeneratedcontent.net/gg.js', {
      headers: {
        'User-Agent': DEFAULT_UA,
        Referer: 'https://hitomi.la/',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      throw new Error(`Hitomi gg.js routing table returned HTTP ${res.status}.`);
    }
    const script = await res.text();
    const parsed = parseHitomiGgScript(script);
    this.hitomiGgCache = parsed;
    return parsed;
  }

  private async fetchHitomiGalleryInfo(galleryId: string): Promise<{
    title: string;
    japaneseTitle?: string;
    language?: string;
    authors: string[];
    circles: string[];
    tags: string[];
    files: Array<{ hash: string; hasavif?: number; haswebp?: number; name?: string }>;
  }> {
    const res = await fetch(
      `https://ltn.gold-usergeneratedcontent.net/galleries/${galleryId}.js`,
      {
        headers: {
          'User-Agent': DEFAULT_UA,
          Referer: 'https://hitomi.la/',
        },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!res.ok) {
      throw new Error(`Hitomi gallery #${galleryId} returned HTTP ${res.status}.`);
    }
    const text = await res.text();
    const jsonText = text.replace(/^\s*var\s+galleryinfo\s*=\s*/, '').replace(/;\s*$/, '');
    const data = JSON.parse(jsonText) as Record<string, unknown>;

    const title = String(data.title || data.japanese_title || `Hitomi #${galleryId}`);
    const japaneseTitle =
      typeof data.japanese_title === 'string' && data.japanese_title.trim()
        ? data.japanese_title.trim()
        : undefined;
    const language =
      typeof data.language === 'string' && data.language.trim()
        ? data.language.trim().charAt(0).toUpperCase() + data.language.trim().slice(1).toLowerCase()
        : undefined;

    const authors: string[] = [];
    if (Array.isArray(data.artists)) {
      for (const a of data.artists as Array<Record<string, unknown>>) {
        if (typeof a.artist === 'string' && a.artist.trim()) authors.push(a.artist.trim());
      }
    }

    const circles: string[] = [];
    if (Array.isArray(data.groups)) {
      for (const g of data.groups as Array<Record<string, unknown>>) {
        if (typeof g.group === 'string' && g.group.trim()) circles.push(g.group.trim());
      }
    }

    const tags: string[] = [];
    if (Array.isArray(data.tags)) {
      for (const t of data.tags as Array<Record<string, unknown>>) {
        if (typeof t.tag === 'string' && t.tag.trim()) tags.push(t.tag.trim());
      }
    }

    const files = Array.isArray(data.files)
      ? (data.files as Array<{ hash: string; hasavif?: number; haswebp?: number; name?: string }>)
      : [];

    return { title, japaneseTitle, language, authors, circles, tags, files };
  }

  private async probeHitomi(target: ParsedAcquisitionTarget): Promise<AcquisitionProbeResult> {
    const info = await this.fetchHitomiGalleryInfo(target.sourceId);
    const scanlatorInfo = inferScanlator({
      rawTitle: info.title,
      altTitle: info.japaneseTitle,
      artists: info.authors,
      circles: info.circles,
      knownTags: info.tags,
      language: info.language,
    });
    return {
      ok: true,
      input: target.canonicalUrl,
      sourceType: 'hitomi',
      sourceId: target.sourceId,
      sourceUrl: target.canonicalUrl,
      title: cleanSingleDisplayTitle(info.title),
      rawTitle: info.title,
      coverUrl: null, // Hitomi CDN blocks hotlink without Referer header in browser <img>
      pageCount: info.files.length,
      language: info.language,
      authors: info.authors,
      circles: info.circles,
      tags: info.tags,
      inferredScanlator: scanlatorInfo.inferredName,
      scanlatorSource: scanlatorInfo.source,
      scanlatorCandidates: scanlatorInfo.candidates,
    };
  }

  private async acquireHitomiPages(
    target: ParsedAcquisitionTarget,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      signal?: AbortSignal;
      maxPages?: number;
      pageRange?: { startPage: number; endPage: number };
    }
  ): Promise<AcquiredPageImage[]> {
    const [info, gg] = await Promise.all([
      this.fetchHitomiGalleryInfo(target.sourceId),
      this.getHitomiGgConfig(),
    ]);

    const maxPages = options.maxPages ?? MAX_PAGES_PER_CHAPTER;
    const { startIdx, endIdxExclusive } = resolvePageSliceBounds(
      info.files.length,
      maxPages,
      options.pageRange
    );
    const total = endIdxExclusive - startIdx;
    if (total <= 0) {
      throw new Error(`Hitomi gallery #${target.sourceId} has no files.`);
    }

    const images: AcquiredPageImage[] = [];
    for (let i = startIdx; i < endIdxExclusive; i++) {
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');
      const candidates = buildHitomiImageUrls(info.files[i], gg);
      if (candidates.length === 0) {
        throw new Error(`Hitomi page ${i + 1} has an invalid file hash.`);
      }
      const img = await this.downloadImageWithFallback(candidates, {
        referer: 'https://hitomi.la/',
        signal: options.signal,
      });
      images.push(img);
      options.onProgress?.(images.length, total);
      if (i < endIdxExclusive - 1) await sleep(120);
    }

    return images;
  }

  // ---------------------------------------------------------------------------
  // 5. Local CBZ / ZIP Extractor
  // ---------------------------------------------------------------------------

  private async extractCbzSegmentPages(
    segment: AcquisitionSegmentDraft,
    options: {
      onProgress?: (acquired: number, total: number) => void;
      maxPages?: number;
      maxBytes?: number;
    } = {}
  ): Promise<AcquiredPageImage[]> {
    this.pruneExpiredCbz();
    if (!segment.cbzToken) {
      throw new Error('Local CBZ reference token is missing. Please re-upload the archive.');
    }
    const rec = this.stagedCbzs.get(segment.cbzToken);
    if (!rec) {
      throw new Error(
        `Local CBZ "${segment.title}" expired from server staging memory. Please drop the file again.`
      );
    }

    const maxPages = options.maxPages ?? MAX_PAGES_PER_CHAPTER;
    const maxBytes = options.maxBytes ?? MAX_CHAPTER_BYTES;

    let candidatePaths: string[];
    if (segment.pageRange && rec.chapters.length > 1 && segment.cbzChapterIndex === undefined) {
      // Slicing across the entire flattened CBZ by pageRange
      candidatePaths = rec.chapters.flatMap((c) => c.imagePaths);
    } else {
      const chapterIdx = segment.cbzChapterIndex ?? 1;
      const chapter = rec.chapters.find((c) => c.chapterIndex === chapterIdx) || rec.chapters[0];
      if (!chapter || chapter.imagePaths.length === 0) {
        throw new Error(`No image entries found in local CBZ chapter #${chapterIdx}.`);
      }
      candidatePaths = chapter.imagePaths;
    }

    const { startIdx, endIdxExclusive } = resolvePageSliceBounds(
      candidatePaths.length,
      maxPages,
      segment.pageRange
    );
    const slicedPaths = candidatePaths.slice(startIdx, endIdxExclusive);
    const wantedSet = new Set(slicedPaths);
    const extracted = await this.readSelectedZipImages(rec.buffer, wantedSet);
    const ordered: AcquiredPageImage[] = [];
    let totalBytes = 0;

    for (let i = 0; i < slicedPaths.length; i++) {
      const p = slicedPaths[i];
      const buf = extracted.get(p);
      if (!buf || buf.length === 0) continue;
      if (buf.length > MAX_IMAGE_BYTES) {
        throw new Error(`Page "${p}" exceeds the 15 MB per-image limit.`);
      }
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        throw new Error(
          `Chapter total size exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety cap.`
        );
      }
      const extMatch = p.match(/\.([a-z0-9]+)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
      ordered.push({
        bytes: buf,
        mimeType: extToMime(ext),
        ext,
        originalName: p.split('/').pop(),
      });
      options.onProgress?.(ordered.length, slicedPaths.length);
    }

    return ordered;
  }

  private listSortedImagePathsFromBuffer(buffer: Buffer): Promise<string[]> {
    return new Promise((resolve, reject) => {
      yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
        if (err || !zipfile) {
          return reject(err ?? new Error('Invalid or corrupted ZIP/CBZ archive.'));
        }
        const paths: string[] = [];
        const imgRe = /\.(jpg|jpeg|png|webp|avif|bmp)$/i;
        zipfile.readEntry();
        zipfile.on('entry', (entry: yauzl.Entry) => {
          const normalized = entry.fileName.replace(/\\/g, '/').replace(/^\/+/, '');
          const base = normalized.split('/').pop() || '';
          if (
            !normalized.endsWith('/') &&
            !normalized.startsWith('__MACOSX/') &&
            !normalized.includes('/__MACOSX/') &&
            !base.startsWith('._') &&
            imgRe.test(normalized)
          ) {
            paths.push(normalized);
          }
          zipfile.readEntry();
        });
        zipfile.on('end', () => {
          paths.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
          resolve(paths);
        });
        zipfile.on('error', (e: Error) => reject(e));
      });
    });
  }

  private readSelectedZipImages(
    buffer: Buffer,
    wantedPaths: Set<string>
  ): Promise<Map<string, Buffer>> {
    return new Promise((resolve, reject) => {
      yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
        if (err || !zipfile) {
          return reject(err ?? new Error('Unable to open staged CBZ buffer.'));
        }
        const results = new Map<string, Buffer>();
        let settled = false;

        const fail = (e: Error) => {
          if (settled) return;
          settled = true;
          try {
            zipfile.close();
          } catch {
            // ignore
          }
          reject(e);
        };

        zipfile.readEntry();
        zipfile.on('entry', (entry: yauzl.Entry) => {
          const normalized = entry.fileName.replace(/\\/g, '/').replace(/^\/+/, '');
          if (!wantedPaths.has(normalized)) {
            zipfile.readEntry();
            return;
          }

          zipfile.openReadStream(entry, (streamErr, stream) => {
            if (streamErr || !stream) {
              fail(streamErr ?? new Error(`Failed reading "${normalized}" from archive.`));
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            stream.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > MAX_IMAGE_BYTES) {
                stream.destroy(new Error(`Archive image "${normalized}" exceeds 15 MB limit.`));
                return;
              }
              chunks.push(chunk);
            });
            stream.on('end', () => {
              results.set(normalized, Buffer.concat(chunks));
              zipfile.readEntry();
            });
            stream.on('error', (e: Error) => fail(e));
          });
        });

        zipfile.on('end', () => {
          if (!settled) {
            settled = true;
            resolve(results);
          }
        });
        zipfile.on('error', (e: Error) => fail(e));
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Safe Image Downloader with Allowlist + Redirect Guard + Mirror Fallback
  // ---------------------------------------------------------------------------

  private async downloadImageWithFallback(
    candidateUrls: string[],
    options: { referer: string; signal?: AbortSignal }
  ): Promise<AcquiredPageImage> {
    let lastError = 'Image fetch failed.';

    for (const rawUrl of candidateUrls) {
      if (options.signal?.aborted) throw new Error('Pipeline run cancelled.');

      const allowedUrl = isAllowedAcquisitionUrl(rawUrl);
      if (!allowedUrl) {
        lastError = `Blocked untrusted image host: ${rawUrl}`;
        continue;
      }

      try {
        const res = await fetch(allowedUrl.toString(), {
          method: 'GET',
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            Referer: options.referer,
          },
          redirect: 'follow',
          signal: options.signal
            ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)])
            : AbortSignal.timeout(20000),
        });

        if (!res.ok) {
          lastError = `HTTP ${res.status} from ${allowedUrl.hostname}`;
          continue;
        }

        const finalUrl = isAllowedAcquisitionUrl(res.url);
        if (!finalUrl) {
          lastError = 'Image request redirected to an untrusted host.';
          continue;
        }

        const rawMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (rawMime && !ALLOWED_IMAGE_MIMES.has(rawMime) && !rawMime.startsWith('image/')) {
          lastError = `Unexpected non-image content-type "${rawMime}"`;
          continue;
        }

        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
          lastError = 'Image is empty or exceeds the 15 MB per-page cap.';
          continue;
        }

        const mimeType = ALLOWED_IMAGE_MIMES.has(rawMime)
          ? rawMime
          : extToMime(allowedUrl.pathname.split('.').pop() || 'jpg');
        const ext = mimeToExt(mimeType);
        return { bytes: buf, mimeType, ext };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network error fetching image.';
      }
    }

    throw new Error(`Failed to acquire page image (${lastError}).`);
  }
}
