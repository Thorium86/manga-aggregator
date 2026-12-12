import type {
  CanonicalMetadata,
  InternalChapter,
  IParserModule,
  ISourcerModule,
  ITranslatorModule,
  ParsedQuery,
  SourcerExecutionRecord,
  SourcerResult,
} from './types.ts';
import {
  cleanTranslatedTitle,
  isJapaneseOrCjk,
  prepareJapaneseTitleForTranslation,
} from '../modules/normalizers/TitleNormalizer.ts';
import { ArchiveInspector } from '../modules/inspectors/ArchiveInspector.ts';
import { buildFormattedDescription } from '../modules/publishers/MangaDotTagMapper.ts';
import { extractEditionFromSourcerResult } from '../modules/compiler/extractEdition.ts';
import { scoreSameWork } from '../modules/compiler/linker.ts';
import { synthesizeCanonicalMetadataFromResults } from '../modules/compiler/fieldPolicy.ts';
import {
  sanitizeDescriptionText,
  sanitizeTitleText,
} from '../modules/normalizers/TextSanitizer.ts';
import type { Edition } from '../modules/compiler/types.ts';
import type { SourceRegistry } from '../sources/registry.ts';
import type { HubDatabase } from '../modules/db/HubDatabase.ts';

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

export interface ExplicitSourceInputs {
  dlsite?: string;
  'e-hentai'?: string;
  mangaupdates?: string;
  nhentai?: string;
  mangadex?: string;
}

export interface MasterProcessOptions {
  internalChapters?: InternalChapter[];
  /** When provided, only sourcers in this list are executed; all other sourcers are recorded as 'skipped'. */
  enabledSources?: string[];
  /** Explicit per-source URL or ID overrides merged into ParsedQuery before running sourcers. */
  explicitSources?: ExplicitSourceInputs;
  /** Optional creator hints when the raw query string has no [Circle (Artist)] prefix. */
  artistHint?: string;
  circleHint?: string;
  /** Optional soft deadline (ms) for secondary non-anchor sourcers. */
  softDeadlineMs?: number;
}

export class MasterClient {
  private parser: IParserModule;
  private sourcers: ISourcerModule[] = [];
  private inspector = new ArchiveInspector();
  private translator?: ITranslatorModule;
  private sourceRegistry?: SourceRegistry;
  private telemetryDb?: HubDatabase;

  constructor(parser: IParserModule) {
    this.parser = parser;
  }

  public setSourceRegistry(registry: SourceRegistry): void {
    this.sourceRegistry = registry;
  }

  public setTelemetryDb(db: HubDatabase): void {
    this.telemetryDb = db;
  }

  public setParser(parser: IParserModule): void {
    this.parser = parser;
  }

  public setTranslator(translator: ITranslatorModule): void {
    this.translator = translator;
  }

  public getParserName(): string {
    return this.parser.name;
  }

  public registerSourcer(sourcer: ISourcerModule): void {
    this.sourcers.push(sourcer);
    this.sourcers.sort((a, b) => a.priority - b.priority);
  }

  public getRegisteredSourcers(): string[] {
    return this.sourcers.map((s) => s.name);
  }

  public getSourcerRegistry(): Array<{ name: string; priority: number }> {
    return this.sourcers.map((s) => ({ name: s.name, priority: s.priority }));
  }

  /**
   * Main orchestration pipeline from a raw filename or work code:
   * Raw Input -> Parser (+ optional explicit source overrides) -> Two-Pass Anchored Sourcers -> Field Policy -> Translator -> CanonicalMetadata
   */
  public async process(
    rawInput: string,
    options?: MasterProcessOptions
  ): Promise<CanonicalMetadata> {
    const baseParsed = this.parser.parse(rawInput);
    const parsedQuery = this.applyQueryOverrides(baseParsed, options);
    const enabledSet =
      options?.enabledSources && options.enabledSources.length > 0
        ? new Set(options.enabledSources.map((s) => s.trim().toLowerCase()))
        : undefined;

    const { results, errors, responses } = await this.executeSourcers(
      parsedQuery,
      enabledSet,
      options?.softDeadlineMs
    );
    const metadata = this.synthesizeWithContext(
      parsedQuery,
      results,
      options?.internalChapters ?? [],
      errors,
      responses
    );
    return this.ensureEnglishTitleAndDescription(metadata);
  }

  private applyQueryOverrides(
    baseQuery: ParsedQuery,
    options?: MasterProcessOptions
  ): ParsedQuery {
    if (!options) return baseQuery;

    const next: ParsedQuery = {
      ...baseQuery,
      flags: [...baseQuery.flags],
    };

    if (!next.artist && options.artistHint?.trim()) {
      next.artist = options.artistHint.trim();
    }
    if (!next.circle && options.circleHint?.trim()) {
      next.circle = options.circleHint.trim();
    }

    const explicit = options.explicitSources;
    if (!explicit) return next;

    if (explicit.dlsite?.trim()) {
      const raw = explicit.dlsite.trim();
      const parsed = this.parser.parse(raw);
      const codeMatch = raw.match(/(RJ|RE|BJ|VJ)(\d{6,8})/i);
      const workCode =
        parsed.workCode || (codeMatch ? `${codeMatch[1].toUpperCase()}${codeMatch[2]}` : undefined);
      if (workCode) {
        next.workCode = workCode;
      }
    }

    if (explicit['e-hentai']?.trim()) {
      const raw = explicit['e-hentai'].trim();
      const parsed = this.parser.parse(raw);
      if (parsed.ehGalleryId && parsed.ehGalleryToken) {
        next.ehGalleryId = parsed.ehGalleryId;
        next.ehGalleryToken = parsed.ehGalleryToken;
      } else {
        const bare = raw.match(/^(\d{1,12})\/([a-f0-9]{10})$/i);
        if (bare) {
          next.ehGalleryId = bare[1];
          next.ehGalleryToken = bare[2].toLowerCase();
        }
      }
    }

    if (explicit.nhentai?.trim()) {
      const raw = explicit.nhentai.trim();
      const parsed = this.parser.parse(raw);
      if (parsed.nhentaiId) {
        next.nhentaiId = parsed.nhentaiId;
      } else {
        const bare = raw.match(/^(?:#|nh:)?(\d{1,8})$/i);
        if (bare) {
          next.nhentaiId = bare[1];
        }
      }
    }

    if (explicit.mangaupdates?.trim()) {
      const raw = explicit.mangaupdates.trim();
      const parsed = this.parser.parse(raw);
      if (parsed.mangaUpdatesId) {
        next.mangaUpdatesId = parsed.mangaUpdatesId;
      } else {
        const bare = raw.match(/^([a-z0-9]{4,14}|\d{1,14})$/i);
        if (bare) {
          next.mangaUpdatesId = bare[1].toLowerCase();
        }
      }
    }

    if (explicit.mangadex?.trim()) {
      const raw = explicit.mangadex.trim();
      const parsed = this.parser.parse(raw);
      if (parsed.mangaDexId) {
        next.mangaDexId = parsed.mangaDexId;
      } else {
        const bareUuid = raw.match(
          /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i
        );
        if (bareUuid) {
          next.mangaDexId = bareUuid[1].toLowerCase();
        }
      }
    }

    return next;
  }

  /**
   * Processes a local archive file by path:
   * 1. Inspects internal archive chapters via random-access ZIP seeking
   * 2. Parses tokens from filename
   * 3. Queries registered sourcers with two-pass anchor validation
   * 4. Normalizes Japanese tags to English, translates Japanese-only title & description, and synthesizes series context
   */
  public async processFile(filePath: string): Promise<CanonicalMetadata> {
    const filename = filePath.split(/[\\/]/).pop() || filePath;
    const parsedQuery = this.parser.parse(filename);

    let internalChapters: InternalChapter[] = [];
    const errors: Array<{ source: string; message: string }> = [];

    if (/\.(cbz|zip)$/i.test(filePath)) {
      try {
        internalChapters = await this.inspector.inspectArchive(filePath);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ source: 'archive-inspector', message });
      }
    }

    const sourcerRun = await this.executeSourcers(parsedQuery);
    const metadata = this.synthesizeWithContext(
      parsedQuery,
      sourcerRun.results,
      internalChapters,
      [...errors, ...sourcerRun.errors],
      sourcerRun.responses
    );
    return this.ensureEnglishTitleAndDescription(metadata);
  }

  /**
   * Processes an in-memory CBZ/ZIP buffer (e.g. uploaded from the web workbench) without writing to disk.
   */
  public async processBuffer(filename: string, buffer: Buffer): Promise<CanonicalMetadata> {
    const parsedQuery = this.parser.parse(filename);
    let internalChapters: InternalChapter[] = [];
    const errors: Array<{ source: string; message: string }> = [];

    try {
      internalChapters = await this.inspector.inspectBuffer(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ source: 'archive-inspector', message });
    }

    const sourcerRun = await this.executeSourcers(parsedQuery);
    const metadata = this.synthesizeWithContext(
      parsedQuery,
      sourcerRun.results,
      internalChapters,
      [...errors, ...sourcerRun.errors],
      sourcerRun.responses
    );
    return this.ensureEnglishTitleAndDescription(metadata);
  }

  private async ensureEnglishTitleAndDescription(
    metadata: CanonicalMetadata
  ): Promise<CanonicalMetadata> {
    // 0. Sanitize all synthesized titles, alt titles, and raw descriptions (Unicode escapes, HTML entities, repeated dashes, repetition loops)
    if (metadata.title.display) {
      metadata.title.display = sanitizeTitleText(metadata.title.display);
    }
    if (metadata.title.english) {
      metadata.title.english = sanitizeTitleText(metadata.title.english) || undefined;
    }
    if (metadata.title.native) {
      metadata.title.native = sanitizeTitleText(metadata.title.native);
    }
    if (metadata.title.altTitles?.length) {
      const seenAlt = new Set<string>();
      metadata.title.altTitles = metadata.title.altTitles
        .map((t) => sanitizeTitleText(t))
        .filter((t) => {
          if (!t) return false;
          const k = t.toLowerCase();
          if (seenAlt.has(k)) return false;
          seenAlt.add(k);
          return true;
        });
    }
    if (metadata.description.native) {
      metadata.description.native = sanitizeDescriptionText(metadata.description.native);
    }
    if (metadata.description.english) {
      metadata.description.english = sanitizeDescriptionText(metadata.description.english) || undefined;
    }

    // 1. Translate primary title to English locally when only a Japanese/CJK title exists
    const currentDisplay = metadata.title.display?.trim() || '';
    const currentEnglish = metadata.title.english?.trim() || '';
    const currentNative = metadata.title.native?.trim() || '';
    const needsTitleTranslation = Boolean(
      this.translator &&
        (!currentEnglish || isJapaneseOrCjk(currentDisplay)) &&
        isJapaneseOrCjk(currentNative || currentDisplay)
    );

    if (needsTitleTranslation && this.translator) {
      const japaneseSource = prepareJapaneseTitleForTranslation(currentNative || currentDisplay);
      if (japaneseSource && isJapaneseOrCjk(japaneseSource)) {
        try {
          const translatedRaw = await this.translator.translateToEnglish(japaneseSource);
          const cleanedTranslated = translatedRaw
            ? sanitizeTitleText(cleanTranslatedTitle(translatedRaw))
            : '';
          if (cleanedTranslated && !isJapaneseOrCjk(cleanedTranslated)) {
            metadata.title.english = cleanedTranslated;
            metadata.title.display = cleanedTranslated;
            metadata.title.translatedFromNative = true;
            if (!metadata.title.native?.trim()) {
              metadata.title.native = currentNative || currentDisplay;
            }
            if (metadata.title.altTitles?.length) {
              const lowerTrans = cleanedTranslated.toLowerCase();
              metadata.title.altTitles = metadata.title.altTitles.filter(
                (t) => t.trim().toLowerCase() !== lowerTrans
              );
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          metadata.errors.push({ source: this.translator.name, message });
        }
      }
    }

    // 2. Translate description to English locally when native Japanese exists without English
    const rawNative = metadata.description.native?.trim() || '';
    const rawEnglish = metadata.description.english?.trim() || '';
    const englishHasCjk = Boolean(rawEnglish && CJK_REGEX.test(rawEnglish));

    if (this.translator && ((!rawEnglish && rawNative) || englishHasCjk)) {
      const sourceText =
        rawNative && (!rawEnglish || rawNative.length >= rawEnglish.length)
          ? rawNative
          : rawEnglish;
      try {
        const translated = await this.translator.translateToEnglish(sourceText);
        const sanitizedTranslated = translated ? sanitizeDescriptionText(translated) : '';
        if (sanitizedTranslated) {
          metadata.description.english = sanitizedTranslated;
          if (CJK_REGEX.test(sourceText)) {
            metadata.description.translatedFromNative = true;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        metadata.errors.push({ source: this.translator.name, message });
      }
    }

    metadata.description.formatted = buildFormattedDescription(metadata);
    return metadata;
  }

  private hasExplicitDirectId(sourceName: string, query: ParsedQuery): boolean {
    switch (sourceName) {
      case 'dlsite':
        return Boolean(query.workCode);
      case 'e-hentai':
        return Boolean(query.ehGalleryId);
      case 'mangaupdates':
        return Boolean(query.mangaUpdatesId);
      case 'nhentai':
        return Boolean(query.nhentaiId);
      case 'mangadex':
        return Boolean(query.mangaDexId);
      default:
        return false;
    }
  }

  private selectAnchorRecord(
    matchedRecords: SourcerExecutionRecord[],
    query: ParsedQuery
  ): SourcerExecutionRecord | null {
    if (matchedRecords.length === 0) return null;
    const sorted = [...matchedRecords].sort((a, b) => {
      const aDirect = this.hasExplicitDirectId(a.sourceName, query) ? 1 : 0;
      const bDirect = this.hasExplicitDirectId(b.sourceName, query) ? 1 : 0;
      if (bDirect !== aDirect) return bDirect - aDirect;

      const aHigh = (a.result?.confidence ?? 0) >= 0.75 ? 1 : 0;
      const bHigh = (b.result?.confidence ?? 0) >= 0.75 ? 1 : 0;
      if (bHigh !== aHigh) return bHigh - aHigh;

      if (a.priority !== b.priority) return a.priority - b.priority;
      return (b.result?.confidence ?? 0) - (a.result?.confidence ?? 0);
    });
    return sorted[0] ?? null;
  }

  private validateCandidateAgainstAnchor(
    anchorEdition: Edition,
    anchorSourceName: string,
    candidate: SourcerResult,
    originalQuery: ParsedQuery
  ): { accepted: boolean; reason?: string } {
    if (candidate.sourceName === anchorSourceName) {
      return { accepted: true };
    }
    // Never reject a source explicitly targeted by direct URL/ID in the user's query
    if (this.hasExplicitDirectId(candidate.sourceName, originalQuery)) {
      return { accepted: true };
    }

    const candidateEdition = extractEditionFromSourcerResult(candidate);
    const ev = scoreSameWork(anchorEdition, candidateEdition);

    if (ev.cannotLink) {
      return {
        accepted: false,
        reason: ev.cannotLinkReason || 'Conflicting work identifiers or chapter markers',
      };
    }

    if (ev.linked || ev.score >= 0.45) {
      return { accepted: true };
    }

    // Authoritative / direct high-confidence hits (>= 0.90) with no hard cannot-link conflict are accepted
    if (candidate.confidence >= 0.9) {
      return { accepted: true };
    }

    // Cross-script match where one source is CJK-only and the other is English-only, sharing the same creator
    const anchorCjkOnly =
      anchorEdition.nativeTitleKeys.length > 0 && anchorEdition.englishTitleKeys.length === 0;
    const anchorEngOnly =
      anchorEdition.englishTitleKeys.length > 0 && anchorEdition.nativeTitleKeys.length === 0;
    const candCjkOnly =
      candidateEdition.nativeTitleKeys.length > 0 && candidateEdition.englishTitleKeys.length === 0;
    const candEngOnly =
      candidateEdition.englishTitleKeys.length > 0 && candidateEdition.nativeTitleKeys.length === 0;
    const isDisjointScript = (anchorCjkOnly && candEngOnly) || (anchorEngOnly && candCjkOnly);
    const hasCreatorOverlap = ev.reasons.includes('Creator/circle overlap');

    if (isDisjointScript && hasCreatorOverlap && candidate.confidence >= 0.8) {
      return { accepted: true };
    }

    const scorePct = Math.round(ev.score * 100);
    const detail = ev.reasons.length > 0 ? `: ${ev.reasons.join(', ')}` : '';
    return {
      accepted: false,
      reason: `Rejected fuzzy mismatch against ${anchorSourceName} anchor (${scorePct}% match${detail})`,
    };
  }

  private buildPass2EnrichedQuery(
    originalQuery: ParsedQuery,
    anchorResult: SourcerResult,
    anchorEdition: Edition
  ): ParsedQuery | null {
    const discoveredWorkCode =
      !originalQuery.workCode
        ? anchorResult.identifiers.dlsiteId?.toUpperCase() || anchorEdition.embeddedDlsiteIds[0]
        : undefined;

    const originalHasCjk = CJK_REGEX.test(originalQuery.cleanTitle || '');
    const anchorNativeRaw = anchorResult.titleNative?.trim() || '';
    const cleanedNative = anchorNativeRaw ? prepareJapaneseTitleForTranslation(anchorNativeRaw) : '';
    const discoveredNativeTitle =
      !originalHasCjk && cleanedNative && CJK_REGEX.test(cleanedNative) ? cleanedNative : undefined;

    const discoveredArtist =
      !originalQuery.artist && anchorResult.artists[0]?.trim()
        ? anchorResult.artists[0].trim()
        : undefined;
    const discoveredCircle =
      !originalQuery.circle && anchorResult.circle?.trim() ? anchorResult.circle.trim() : undefined;

    if (!discoveredWorkCode && !discoveredNativeTitle && !discoveredArtist && !discoveredCircle) {
      return null;
    }

    return {
      ...originalQuery,
      flags: [...originalQuery.flags],
      workCode: discoveredWorkCode || originalQuery.workCode,
      cleanTitle: discoveredNativeTitle || originalQuery.cleanTitle,
      artist: discoveredArtist || originalQuery.artist,
      circle: discoveredCircle || originalQuery.circle,
    };
  }

  private async executeSourcers(
    parsedQuery: ParsedQuery,
    enabledSources?: Set<string>,
    softDeadlineMs?: number
  ): Promise<{
    results: SourcerResult[];
    errors: Array<{ source: string; message: string }>;
    responses: SourcerExecutionRecord[];
  }> {
    const errors: Array<{ source: string; message: string }> = [];
    const recordMap = new Map<string, SourcerExecutionRecord>();

    const isAllowedByPolicy = (name: string): boolean => {
      if (enabledSources && !enabledSources.has(name.toLowerCase())) return false;
      if (this.sourceRegistry && !this.sourceRegistry.isEnabled(name)) return false;
      if (this.sourceRegistry && this.sourceRegistry.isSourceCircuitOpen(name)) return false;
      return true;
    };

    const resolveWithOptionalDeadline = async (
      sourcer: ISourcerModule,
      query: ParsedQuery
    ): Promise<SourcerResult | null> => {
      if (!softDeadlineMs || softDeadlineMs <= 0 || this.hasExplicitDirectId(sourcer.name, query)) {
        return sourcer.resolve(query);
      }
      return new Promise<SourcerResult | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Soft deadline exceeded (${softDeadlineMs}ms)`));
        }, softDeadlineMs);
        sourcer
          .resolve(query)
          .then(
            (r) => {
              clearTimeout(timer);
              resolve(r);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            }
          );
      });
    };

    // Pass 1: Concurrent execution of all enabled sourcers
    const pass1Executions = this.sourcers.map(async (sourcer) => {
      if (!isAllowedByPolicy(sourcer.name)) {
        recordMap.set(sourcer.name, {
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'skipped',
          durationMs: 0,
        });
        return;
      }

      if (!sourcer.canHandle(parsedQuery)) {
        recordMap.set(sourcer.name, {
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'skipped',
          durationMs: 0,
        });
        return;
      }

      const startedAt = performance.now();
      try {
        const result = await resolveWithOptionalDeadline(sourcer, parsedQuery);
        const durationMs = Math.round(performance.now() - startedAt);
        this.telemetryDb?.recordSourceCall({
          source: sourcer.name,
          host: this.sourceRegistry?.getPlugin(sourcer.name)?.hosts[0] ?? sourcer.name,
          operation: 'resolve',
          status: result ? 200 : 404,
          ok: true,
          cacheHit: durationMs <= 5,
          durationMs,
        });
        if (result) {
          recordMap.set(sourcer.name, {
            sourceName: sourcer.name,
            priority: sourcer.priority,
            status: 'matched',
            durationMs,
            result,
          });
        } else {
          recordMap.set(sourcer.name, {
            sourceName: sourcer.name,
            priority: sourcer.priority,
            status: 'unmatched',
            durationMs,
          });
        }
      } catch (err) {
        const durationMs = Math.round(performance.now() - startedAt);
        const message = err instanceof Error ? err.message : String(err);
        this.telemetryDb?.recordSourceCall({
          source: sourcer.name,
          host: this.sourceRegistry?.getPlugin(sourcer.name)?.hosts[0] ?? sourcer.name,
          operation: 'resolve',
          status: /429|rate.?limit/i.test(message) ? 429 : 500,
          ok: false,
          cacheHit: false,
          durationMs,
          errorCode: err instanceof Error ? err.name : 'Error',
        });
        errors.push({ source: sourcer.name, message });
        recordMap.set(sourcer.name, {
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'error',
          durationMs,
          error: message,
        });
      }
    });

    await Promise.allSettled(pass1Executions);

    // Anchor selection & Pass 1 cross-source validation using Work-Graph scoreSameWork()
    const pass1Matched = Array.from(recordMap.values()).filter(
      (r) => r.status === 'matched' && r.result
    );
    const anchorRecord = this.selectAnchorRecord(pass1Matched, parsedQuery);

    if (anchorRecord?.result) {
      const anchorResult = anchorRecord.result;
      const anchorEdition = extractEditionFromSourcerResult(anchorResult);

      for (const rec of pass1Matched) {
        if (!rec.result || rec.sourceName === anchorRecord.sourceName) continue;
        const check = this.validateCandidateAgainstAnchor(
          anchorEdition,
          anchorRecord.sourceName,
          rec.result,
          parsedQuery
        );
        if (!check.accepted) {
          rec.status = 'rejected';
          rec.rejectionReason = check.reason;
        }
      }

      // Pass 2: Enriched re-query for BOTH 'unmatched' AND Pass-1 'rejected' sourcers
      // (a sourcer hit rejected in Pass 1 competes again once the anchor reveals the JP title or RJ code)
      const enrichedQuery = this.buildPass2EnrichedQuery(parsedQuery, anchorResult, anchorEdition);
      if (enrichedQuery) {
        const pass2Candidates = this.sourcers.filter((sourcer) => {
          if (enabledSources && !enabledSources.has(sourcer.name.toLowerCase())) return false;
          const prev = recordMap.get(sourcer.name);
          if (!prev) return false;
          const eligiblePrevStatus =
            prev.status === 'unmatched' ||
            prev.status === 'rejected' ||
            (prev.status === 'skipped' && Boolean(enrichedQuery.workCode || enrichedQuery.cleanTitle));
          return eligiblePrevStatus && sourcer.canHandle(enrichedQuery);
        });

        if (pass2Candidates.length > 0) {
          const pass2Executions = pass2Candidates.map(async (sourcer) => {
            const prev = recordMap.get(sourcer.name)!;
            const startedAt = performance.now();
            try {
              const pass2Result = await sourcer.resolve(enrichedQuery);
              const durationMs = Math.round(performance.now() - startedAt);
              prev.durationMs += durationMs;

              if (!pass2Result) return;

              const check = this.validateCandidateAgainstAnchor(
                anchorEdition,
                anchorRecord.sourceName,
                pass2Result,
                parsedQuery
              );
              if (check.accepted) {
                prev.status = 'matched';
                prev.result = pass2Result;
                prev.rejectionReason = undefined;
                prev.recoveredInPass2 = true;
              } else {
                prev.status = 'rejected';
                prev.result = pass2Result;
                prev.rejectionReason = check.reason;
              }
            } catch (err) {
              const durationMs = Math.round(performance.now() - startedAt);
              prev.durationMs += durationMs;
              const message = err instanceof Error ? err.message : String(err);
              errors.push({ source: sourcer.name, message });
            }
          });

          await Promise.allSettled(pass2Executions);
        }
      }
    }

    const responses = Array.from(recordMap.values()).sort((a, b) => a.priority - b.priority);
    const results = responses
      .filter((r): r is SourcerExecutionRecord & { result: SourcerResult } =>
        r.status === 'matched' && Boolean(r.result)
      )
      .map((r) => r.result);

    return { results, errors, responses };
  }

  private synthesizeWithContext(
    query: ParsedQuery,
    results: SourcerResult[],
    internalChapters: InternalChapter[],
    errors: Array<{ source: string; message: string }>,
    sourcerResponses: SourcerExecutionRecord[]
  ): CanonicalMetadata {
    const priorityMap = new Map(this.sourcers.map((s) => [s.name, s.priority]));
    return synthesizeCanonicalMetadataFromResults({
      query,
      results,
      priorityMap,
      internalChapters,
      errors,
      sourcerResponses,
    });
  }
}
