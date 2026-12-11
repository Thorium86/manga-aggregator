import type { CanonicalMetadata, CatalogSourceName } from '../../core/types.ts';
import { parseChapterDescriptor } from '../aggregators/ChapterResolver.ts';
import { inferScanlator } from '../parsers/ScanlatorInferrer.ts';
import { cleanSingleDisplayTitle } from '../normalizers/TitleNormalizer.ts';
import {
  inferLanguageCodeFromTitle,
  LANGUAGE_SORT_RANK,
  normalizeLanguageCode,
} from '../normalizers/LanguageCatalog.ts';
import {
  isAllowedAcquisitionUrl,
  parseAcquisitionInput,
  type AcquisitionEngine,
} from './AcquisitionEngine.ts';
import type { NHentaiSourcer } from '../sourcers/NHentaiSourcer.ts';
import type { EHentaiSourcer } from '../sourcers/EHentaiSourcer.ts';
import type {
  AcquisitionSegmentDraft,
  PipelineChapterDraft,
} from './types.ts';

export interface ChapterAutoFindInput {
  queryTitle: string;
  metadata: CanonicalMetadata;
  enabledSources: CatalogSourceName[];
  explicitSources?: Partial<Record<CatalogSourceName, string>>;
  extraChapterUrls?: string[];
  artistHint?: string;
  circleHint?: string;
  maxChapters?: number;
}

export interface ChapterAutoFindResult {
  chapters: PipelineChapterDraft[];
  notices: string[];
  errors: Array<{ source: string; message: string }>;
}

interface DiscoveredGalleryCandidate {
  sourceType: 'nhentai' | 'e-hentai' | 'asmhentai' | 'hitomi';
  sourceId: string;
  sourceUrl: string;
  title: string;
  nativeTitle?: string;
  coverUrl?: string;
  language: string;
  pageCount?: number;
  scanlationGroup: string;
  scanlatorSource?: PipelineChapterDraft['scanlatorSource'];
  scanlatorCandidates?: PipelineChapterDraft['scanlatorCandidates'];
  chapterKind?: string;
  chapterNumber: string;
  chapterTitle?: string;
  chapterLabel: string;
  sortOrder: number;
  isDirect: boolean;
}

function inferLanguageFromGalleryTitle(title: string): string {
  const inferred = inferLanguageCodeFromTitle(title);
  if (inferred) return inferred;
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(title)) return 'ja';
  return 'en';
}

export class ChapterAutoFinder {
  private acquisitionEngine: AcquisitionEngine;
  private nhentaiSourcer: Pick<NHentaiSourcer, 'searchMatchingGalleries'>;
  private ehentaiSourcer: Pick<EHentaiSourcer, 'searchMatchingGalleries'>;

  constructor(
    acquisitionEngine: AcquisitionEngine,
    nhentaiSourcer: Pick<NHentaiSourcer, 'searchMatchingGalleries'>,
    ehentaiSourcer: Pick<EHentaiSourcer, 'searchMatchingGalleries'>
  ) {
    this.acquisitionEngine = acquisitionEngine;
    this.nhentaiSourcer = nhentaiSourcer;
    this.ehentaiSourcer = ehentaiSourcer;
  }

  public async findChapters(input: ChapterAutoFindInput): Promise<ChapterAutoFindResult> {
    const maxChapters = Math.max(1, Math.min(24, input.maxChapters ?? 16));
    const notices: string[] = [];
    const errors: Array<{ source: string; message: string }> = [];

    const enabledSet = new Set(input.enabledSources);
    const knownArtists = [
      ...(input.metadata.creators.artists || []),
      ...(input.artistHint ? [input.artistHint] : []),
    ].filter(Boolean);
    const knownCircles = [
      ...(input.metadata.creators.circle ? [input.metadata.creators.circle] : []),
      ...(input.circleHint ? [input.circleHint] : []),
    ].filter(Boolean);
    const creatorHint = knownArtists[0] || knownCircles[0];

    // 1. Collect direct acquirable URLs (extraChapterUrls + explicit nhentai/e-hentai + resolved metadata)
    const directUrlMap = new Map<string, string>();
    const pushDirectUrl = (rawUrl?: string) => {
      if (!rawUrl?.trim()) return;
      const parsed = parseAcquisitionInput(rawUrl);
      if (!parsed) return;
      if (!isAllowedAcquisitionUrl(parsed.canonicalUrl)) return;
      const key = `${parsed.sourceType}:${parsed.sourceId.toLowerCase()}`;
      if (!directUrlMap.has(key)) {
        directUrlMap.set(key, parsed.canonicalUrl);
      }
    };

    for (const url of input.extraChapterUrls ?? []) {
      pushDirectUrl(url);
    }
    if (input.explicitSources?.nhentai) {
      const raw = input.explicitSources.nhentai.trim();
      pushDirectUrl(/^\d{1,8}$/.test(raw) ? `nh:${raw}` : raw);
    }
    if (input.explicitSources?.['e-hentai']) {
      const raw = input.explicitSources['e-hentai'].trim();
      pushDirectUrl(
        /^\d{1,12}\/[a-f0-9]{10}$/i.test(raw) ? `https://e-hentai.org/g/${raw}/` : raw
      );
    }

    if (input.metadata.identifiers.nhentaiId) {
      pushDirectUrl(`https://nhentai.net/g/${input.metadata.identifiers.nhentaiId}/`);
    }
    if (input.metadata.identifiers.ehGalleryId && input.metadata.identifiers.ehGalleryToken) {
      pushDirectUrl(
        `https://e-hentai.org/g/${input.metadata.identifiers.ehGalleryId}/${input.metadata.identifiers.ehGalleryToken}/`
      );
    }
    for (const src of input.metadata.sourceUrls || []) {
      if (src.source === 'nhentai' || src.source === 'e-hentai') {
        pushDirectUrl(src.url);
      }
    }

    const candidatesByKey = new Map<string, DiscoveredGalleryCandidate>();

    // 2. Probe direct URLs concurrently (bounded up to 8 direct targets)
    const directUrls = Array.from(directUrlMap.values()).slice(0, 8);
    if (directUrls.length > 0) {
      const probedList = await Promise.allSettled(
        directUrls.map((url) => this.acquisitionEngine.probeUrl(url))
      );

      for (let i = 0; i < probedList.length; i++) {
        const outcome = probedList[i];
        const url = directUrls[i];
        if (outcome.status !== 'fulfilled') {
          errors.push({
            source: 'chapter-probe',
            message: outcome.reason instanceof Error ? outcome.reason.message : `Failed to probe ${url}`,
          });
          continue;
        }
        const probe = outcome.value;
        if (!probe.ok || !probe.sourceUrl) {
          if (probe.error) {
            errors.push({ source: probe.sourceType || 'chapter-probe', message: probe.error });
          }
          continue;
        }

        const parsedTarget = parseAcquisitionInput(probe.sourceUrl);
        if (!parsedTarget) continue;
        const probeRawTitle = probe.rawTitle || probe.title || parsedTarget.sourceId;
        const probeDisplayTitle = probe.title || probeRawTitle;
        const lang = normalizeLanguageCode(probe.language);
        const desc = parseChapterDescriptor(probeRawTitle);
        const scan = inferScanlator({
          rawTitle: probeRawTitle,
          altTitle: probeDisplayTitle !== probeRawTitle ? probeDisplayTitle : undefined,
          language: lang,
          artists: knownArtists,
          circles: knownCircles,
          uploader: probe.uploader,
        });

        const isComp = desc.chapterKind === 'compilation';
        const key = `${parsedTarget.sourceType}:${parsedTarget.sourceId.toLowerCase()}`;
        candidatesByKey.set(key, {
          sourceType: parsedTarget.sourceType,
          sourceId: parsedTarget.sourceId,
          sourceUrl: parsedTarget.canonicalUrl,
          title: cleanSingleDisplayTitle(probeDisplayTitle) || probeDisplayTitle,
          coverUrl: probe.coverUrl || undefined,
          language: lang,
          pageCount: probe.pageCount,
          scanlationGroup: probe.inferredScanlator || scan.inferredName || '',
          scanlatorSource: probe.scanlatorSource || scan.source,
          scanlatorCandidates: probe.scanlatorCandidates?.length
            ? probe.scanlatorCandidates
            : scan.candidates,
          chapterKind: desc.chapterKind,
          chapterNumber: isComp
            ? '00'
            : desc.chapterNumberText || (desc.chapterNumber !== undefined ? String(desc.chapterNumber) : '1'),
          chapterTitle: isComp ? 'COMPLETE EDITION' : desc.chapterTitle,
          chapterLabel: desc.chapterLabel,
          sortOrder: desc.sortOrder,
          isDirect: true,
        });
      }
    }

    // 3. Search acquirable catalogs (nhentai & E-Hentai) for matching chapters/parts
    const searchTitle =
      input.metadata.title.english?.trim() ||
      input.metadata.title.display?.trim() ||
      input.metadata.parseContext.cleanTitle?.trim() ||
      input.queryTitle.trim();

    if (searchTitle.length >= 2) {
      const searchTasks: Array<Promise<void>> = [];

      if (enabledSet.has('nhentai')) {
        searchTasks.push(
          this.nhentaiSourcer
            .searchMatchingGalleries(searchTitle, creatorHint, maxChapters)
            .then((hits) => {
              for (const hit of hits) {
                const key = `nhentai:${hit.id.toLowerCase()}`;
                if (candidatesByKey.has(key)) continue;
                const lang = normalizeLanguageCode(hit.language);
                const desc = parseChapterDescriptor(hit.title);
                const isComp = desc.chapterKind === 'compilation';
                const scan = inferScanlator({
                  rawTitle: hit.title,
                  altTitle: hit.nativeTitle,
                  language: lang,
                  artists: knownArtists,
                  circles: knownCircles,
                });
                candidatesByKey.set(key, {
                  sourceType: 'nhentai',
                  sourceId: hit.id,
                  sourceUrl: hit.url,
                  title: cleanSingleDisplayTitle(hit.title) || hit.title,
                  nativeTitle: hit.nativeTitle,
                  coverUrl: hit.coverUrl,
                  language: lang,
                  pageCount: hit.pageCount,
                  scanlationGroup: scan.inferredName || '',
                  scanlatorSource: scan.source,
                  scanlatorCandidates: scan.candidates,
                  chapterKind: desc.chapterKind,
                  chapterNumber: isComp
                    ? '00'
                    : desc.chapterNumberText ||
                      (desc.chapterNumber !== undefined ? String(desc.chapterNumber) : '1'),
                  chapterTitle: isComp ? 'COMPLETE EDITION' : desc.chapterTitle,
                  chapterLabel: desc.chapterLabel,
                  sortOrder: desc.sortOrder,
                  isDirect: false,
                });
              }
            })
            .catch((err) => {
              errors.push({
                source: 'nhentai-chapters',
                message: err instanceof Error ? err.message : 'nhentai chapter search failed.',
              });
            })
        );
      }

      if (enabledSet.has('e-hentai')) {
        searchTasks.push(
          this.ehentaiSourcer
            .searchMatchingGalleries(searchTitle, creatorHint, maxChapters)
            .then((hits) => {
              for (const hit of hits) {
                const key = `e-hentai:${hit.sourceId.toLowerCase()}`;
                if (candidatesByKey.has(key)) continue;
                const lang = inferLanguageFromGalleryTitle(hit.title);
                const desc = parseChapterDescriptor(hit.title);
                const isComp = desc.chapterKind === 'compilation';
                const scan = inferScanlator({
                  rawTitle: hit.title,
                  language: lang,
                  artists: knownArtists,
                  circles: knownCircles,
                });
                candidatesByKey.set(key, {
                  sourceType: 'e-hentai',
                  sourceId: hit.sourceId,
                  sourceUrl: hit.url,
                  title: cleanSingleDisplayTitle(hit.title) || hit.title,
                  language: lang,
                  scanlationGroup: scan.inferredName || '',
                  scanlatorSource: scan.source,
                  scanlatorCandidates: scan.candidates,
                  chapterKind: desc.chapterKind,
                  chapterNumber: isComp
                    ? '00'
                    : desc.chapterNumberText ||
                      (desc.chapterNumber !== undefined ? String(desc.chapterNumber) : '1'),
                  chapterTitle: isComp ? 'COMPLETE EDITION' : desc.chapterTitle,
                  chapterLabel: desc.chapterLabel,
                  sortOrder: desc.sortOrder,
                  isDirect: false,
                });
              }
            })
            .catch((err) => {
              errors.push({
                source: 'e-hentai-chapters',
                message: err instanceof Error ? err.message : 'E-Hentai chapter search failed.',
              });
            })
        );
      }

      await Promise.allSettled(searchTasks);
    }

    // 4. Deduplicate within each (chapter, language, scanlator) slot so all available languages AND distinct scanlation groups for a chapter are preserved
    const allCandidates = Array.from(candidatesByKey.values());
    const slotMap = new Map<string, DiscoveredGalleryCandidate>();

    const rankCandidate = (c: DiscoveredGalleryCandidate): number => {
      let score = 0;
      if (c.isDirect) score += 100;
      if (c.language === 'en') score += 40;
      else if (c.language === 'ja') score += 25;
      else if (c.language === 'zh') score += 20;
      if (c.sourceType === 'nhentai') score += 12;
      else if (c.sourceType === 'e-hentai') score += 10;
      if (c.scanlationGroup.trim()) score += 8;
      if (c.pageCount && c.pageCount > 0) score += 5;
      return score;
    };

    for (const cand of allCandidates) {
      const normalizedScanlator = cand.scanlationGroup.trim().toLowerCase().replace(/\s+/g, ' ');
      const baseSlot = `slot:${cand.sortOrder}:${cand.chapterNumber.toLowerCase()}:${cand.language.toLowerCase()}`;

      let slotKey: string;
      if (normalizedScanlator) {
        // Different scanlation groups on the same chapter + language get their own slot
        slotKey = `${baseSlot}:scan:${normalizedScanlator}`;
      } else {
        // Uncredited galleries: collapse only cross-host mirrors with matching page count (or both unknown),
        // while preserving distinct uncredited releases on the same host (different sourceId)
        const existingMirrorKey = Array.from(slotMap.entries()).find(([k, ex]) => {
          if (!k.startsWith(`${baseSlot}:uncredited:`)) return false;
          if (ex.sourceType === cand.sourceType) return false;
          if (ex.pageCount && cand.pageCount && ex.pageCount !== cand.pageCount) return false;
          return true;
        })?.[0];
        slotKey =
          existingMirrorKey ||
          `${baseSlot}:uncredited:${cand.sourceType}:${cand.sourceId.toLowerCase()}`;
      }

      const existing = slotMap.get(slotKey);
      if (!existing || rankCandidate(cand) > rankCandidate(existing)) {
        slotMap.set(slotKey, cand);
      }
    }

    const ordered = Array.from(slotMap.values())
      .sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        const langDiff =
          (LANGUAGE_SORT_RANK[a.language] ?? 99) - (LANGUAGE_SORT_RANK[b.language] ?? 99);
        if (langDiff !== 0) return langDiff;
        return rankCandidate(b) - rankCandidate(a);
      })
      .slice(0, maxChapters);

    const chapters: PipelineChapterDraft[] = ordered.map((cand, idx) => {
      const isComp = cand.chapterKind === 'compilation' || cand.chapterNumber === '00';
      const seg: AcquisitionSegmentDraft = {
        id: `seg-auto-${cand.sourceType}-${cand.sourceId.replace(/[^a-z0-9_-]/gi, '')}-${idx}`,
        sourceType: cand.sourceType,
        sourceId: cand.sourceId,
        sourceUrl: cand.sourceUrl,
        title: cand.title,
        coverUrl: cand.coverUrl,
        pageCount: cand.pageCount,
        language: cand.language,
        probeStatus: 'ready',
      };
      return {
        id: `ch-auto-${cand.sourceType}-${cand.sourceId.replace(/[^a-z0-9_-]/gi, '')}-${idx}`,
        chapterNumber: isComp ? '00' : cand.chapterNumber || String(idx + 1),
        volume: '',
        title: isComp
          ? 'COMPLETE EDITION'
          : cand.chapterTitle || (cand.chapterLabel !== 'Oneshot' ? cand.chapterLabel : cand.title),
        language: cand.language,
        scanlationGroup: cand.scanlationGroup,
        scanlatorSource: cand.scanlatorSource,
        scanlatorCandidates: cand.scanlatorCandidates,
        segments: [seg],
      };
    });

    if (chapters.length > 0) {
      notices.push(`Discovered ${chapters.length} acquirable chapter${chapters.length === 1 ? '' : 's'}.`);
    }

    return { chapters, notices, errors };
  }
}
