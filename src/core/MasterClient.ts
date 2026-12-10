import type {
  CanonicalMetadata,
  ExternalChapter,
  InternalChapter,
  IParserModule,
  ISourcerModule,
  ITranslatorModule,
  ParsedQuery,
  RelatedWork,
  SourcerExecutionRecord,
  SourcerResult,
} from './types.ts';
import { TagNormalizer } from '../modules/normalizers/TagNormalizer.ts';
import {
  cleanTranslatedTitle,
  isJapaneseOrCjk,
  prepareJapaneseTitleForTranslation,
  selectCanonicalTitles,
} from '../modules/normalizers/TitleNormalizer.ts';
import { ArchiveInspector } from '../modules/inspectors/ArchiveInspector.ts';
import { buildFormattedDescription } from '../modules/publishers/MangaDotTagMapper.ts';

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
}

export class MasterClient {
  private parser: IParserModule;
  private sourcers: ISourcerModule[] = [];
  private inspector = new ArchiveInspector();
  private translator?: ITranslatorModule;

  constructor(parser: IParserModule) {
    this.parser = parser;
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
   * Raw Input -> Parser (+ optional explicit source overrides) -> Sourcers (Concurrent) -> TagNormalizer -> Translator -> CanonicalMetadata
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

    const { results, errors, responses } = await this.executeSourcers(parsedQuery, enabledSet);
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
      const workCode = parsed.workCode || (codeMatch ? `${codeMatch[1].toUpperCase()}${codeMatch[2]}` : undefined);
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
   * 3. Queries registered sourcers concurrently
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
          const cleanedTranslated = translatedRaw ? cleanTranslatedTitle(translatedRaw) : '';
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
        if (translated?.trim()) {
          metadata.description.english = translated.trim();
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

  private async executeSourcers(
    parsedQuery: ParsedQuery,
    enabledSources?: Set<string>
  ): Promise<{
    results: SourcerResult[];
    errors: Array<{ source: string; message: string }>;
    responses: SourcerExecutionRecord[];
  }> {
    const results: SourcerResult[] = [];
    const errors: Array<{ source: string; message: string }> = [];
    const responses: SourcerExecutionRecord[] = [];

    const executions = this.sourcers.map(async (sourcer) => {
      if (enabledSources && !enabledSources.has(sourcer.name.toLowerCase())) {
        responses.push({
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'skipped',
          durationMs: 0,
        });
        return;
      }

      if (!sourcer.canHandle(parsedQuery)) {
        responses.push({
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'skipped',
          durationMs: 0,
        });
        return;
      }

      const startedAt = performance.now();
      try {
        const result = await sourcer.resolve(parsedQuery);
        const durationMs = Math.round(performance.now() - startedAt);
        if (result) {
          results.push(result);
          responses.push({
            sourceName: sourcer.name,
            priority: sourcer.priority,
            status: 'matched',
            durationMs,
            result,
          });
        } else {
          responses.push({
            sourceName: sourcer.name,
            priority: sourcer.priority,
            status: 'unmatched',
            durationMs,
          });
        }
      } catch (err) {
        const durationMs = Math.round(performance.now() - startedAt);
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ source: sourcer.name, message });
        responses.push({
          sourceName: sourcer.name,
          priority: sourcer.priority,
          status: 'error',
          durationMs,
          error: message,
        });
      }
    });

    await Promise.allSettled(executions);
    responses.sort((a, b) => a.priority - b.priority);
    return { results, errors, responses };
  }

  private synthesizeWithContext(
    query: ParsedQuery,
    results: SourcerResult[],
    internalChapters: InternalChapter[],
    errors: Array<{ source: string; message: string }>,
    sourcerResponses: SourcerExecutionRecord[]
  ): CanonicalMetadata {
    const DEFAULT_HENTAI_FLAT_TAGS = ['Adult', 'Hentai', 'Doujinshi'] as const;
    const emptyNamespaced = { male: [], female: [], mixed: [], other: [] };

    if (results.length === 0) {
      const fallbackTitle =
        query.cleanTitle ||
        (query.ehGalleryId ? `E-Hentai Gallery #${query.ehGalleryId}` : '') ||
        (query.nhentaiId ? `nhentai Gallery #${query.nhentaiId}` : '') ||
        (query.mangaUpdatesId ? `MangaUpdates #${query.mangaUpdatesId}` : '') ||
        (query.mangaDexId ? `MangaDex ${query.mangaDexId}` : '') ||
        query.rawInput;
      const fallbackIds: Record<string, string | number> = {};
      if (query.workCode) fallbackIds.dlsiteId = query.workCode;
      if (query.ehGalleryId) fallbackIds.ehGalleryId = query.ehGalleryId;
      if (query.mangaUpdatesId) fallbackIds.mangaUpdatesId = query.mangaUpdatesId;
      if (query.nhentaiId) fallbackIds.nhentaiId = query.nhentaiId;
      if (query.mangaDexId) fallbackIds.mangaDexId = query.mangaDexId;

      const fallbackSelected = selectCanonicalTitles(
        [{ title: fallbackTitle }],
        fallbackTitle
      );

      return {
        identifiers: fallbackIds,
        title: {
          display: fallbackSelected.display,
          native: fallbackSelected.native,
          english: fallbackSelected.english,
          altTitles: fallbackSelected.altTitles,
        },
        creators: {
          circle: query.circle,
          artists: query.artist ? [query.artist] : [],
        },
        description: {
          native: '',
        },
        releaseDate: null,
        ageRating: null,
        coverUrl: null,
        taxonomies: {
          parodies: query.parodyHint ? [query.parodyHint] : [],
          tags: [...DEFAULT_HENTAI_FLAT_TAGS],
          namespacedTags: emptyNamespaced,
          nativeTags: [],
        },
        series: {
          chapters: internalChapters,
          externalChapters: [],
          relatedWorks: [],
        },
        sourceUrls: [],
        sourcerResponses,
        parseContext: query,
        status: errors.length > 0 ? 'partial' : 'unmatched',
        errors,
      };
    }

    // Sort strictly by provider priority first (DLsite=1, E-Hentai=2, MangaUpdates=3, nhentai=4, MangaDex=5), then confidence
    const priorityMap = new Map(this.sourcers.map((s) => [s.name, s.priority]));
    results.sort((a, b) => {
      const prioDiff = (priorityMap.get(a.sourceName) ?? 99) - (priorityMap.get(b.sourceName) ?? 99);
      if (prioDiff !== 0) return prioDiff;
      return b.confidence - a.confidence;
    });

    const primary = results[0];

    const identifiers: Record<string, string | number> = {};
    const artistSet = new Set<string>(query.artist ? [query.artist] : []);
    const parodySet = new Set<string>(query.parodyHint ? [query.parodyHint] : []);
    const mergedFlatTags = new Set<string>();
    const nativeTagsSet = new Set<string>();
    const namespaceBuckets = {
      male: new Set<string>(),
      female: new Set<string>(),
      mixed: new Set<string>(),
      other: new Set<string>(),
    };
    const assignedNamespaces = new Set<string>();
    const unnamespacedEnglishTags: string[] = [];
    const relatedWorkMap = new Map<string, RelatedWork>();
    const externalChapterMap = new Map<string, ExternalChapter>();

    // Pass 1: Collect core fields, identifiers, external chapters, and tags in priority order
    for (const r of results) {
      for (const [k, v] of Object.entries(r.identifiers)) {
        if (v !== undefined && identifiers[k] === undefined) {
          identifiers[k] = v;
        }
      }
      r.artists.forEach((a) => {
        if (a.trim()) artistSet.add(a.trim());
      });
      r.parodies?.forEach((p) => {
        if (p.trim()) parodySet.add(p.trim());
      });

      if (r.namespacedTags) {
        (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
          r.namespacedTags![ns].forEach((t) => {
            const clean = t.trim().toLowerCase();
            if (clean) {
              namespaceBuckets[ns].add(clean);
              assignedNamespaces.add(clean);
              mergedFlatTags.add(clean);
            }
          });
        });
        r.tags.forEach((t) => {
          const clean = t.trim().toLowerCase();
          if (clean) {
            mergedFlatTags.add(clean);
            unnamespacedEnglishTags.push(clean);
          }
        });
      } else {
        const normalized = TagNormalizer.normalize(r.tags);
        normalized.englishTags.forEach((t) => {
          const clean = t.trim().toLowerCase();
          if (clean) {
            mergedFlatTags.add(clean);
            unnamespacedEnglishTags.push(clean);
          }
        });
        normalized.nativeTags.forEach((t) => nativeTagsSet.add(t));
      }

      r.series?.relatedWorks?.forEach((rw) => {
        const key = rw.workCode || `${rw.order ?? 'x'}:${rw.title}`;
        if (!relatedWorkMap.has(key)) {
          relatedWorkMap.set(key, rw);
        }
      });

      r.series?.externalChapters?.forEach((ch) => {
        const key = `${ch.volume ?? ''}:${ch.chapterNumber ?? ch.id}`;
        if (!externalChapterMap.has(key)) {
          externalChapterMap.set(key, ch);
        }
      });
    }

    // Pass 2: Route every remaining merged flat tag into its namespace bucket
    for (const tag of unnamespacedEnglishTags) {
      if (!assignedNamespaces.has(tag)) {
        const inferred = TagNormalizer.inferNamespace(tag);
        namespaceBuckets[inferred].add(tag);
        assignedNamespaces.add(tag);
      }
    }

    const firstWith = <K extends keyof SourcerResult>(key: K): SourcerResult[K] | undefined =>
      results.find((r) => Boolean(r[key]))?.[key];

    const primarySeries = results.find((r) => r.series)?.series;
    const relatedWorks = Array.from(relatedWorkMap.values()).sort(
      (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
    );
    const externalChapters = Array.from(externalChapterMap.values());

    const selectedTitles = selectCanonicalTitles(
      results.map((r) => ({
        source: r.sourceName,
        titleNative: r.titleNative,
        titleEnglish: r.titleEnglish,
        altTitles: r.altTitles,
      })),
      query.cleanTitle || primary.titleNative || query.rawInput
    );

    const ageRating = firstWith('ageRating') || null;
    const publicationStatus = firstWith('publicationStatus');
    const originalLanguage = firstWith('originalLanguage');

    // Prepend ['Adult', 'Hentai', 'Doujinshi'] as the first three merged flat tags on every hentai entry
    const isNonHentai = Boolean(
      ageRating && /^(all ages|r15|general|safe|suggestive)$/i.test(ageRating.trim())
    );
    const isHentaiEntry = !isNonHentai;
    const defaultPrefixLower = new Set(DEFAULT_HENTAI_FLAT_TAGS.map((t) => t.toLowerCase()));
    const finalMergedFlatTags = isHentaiEntry
      ? [
          ...DEFAULT_HENTAI_FLAT_TAGS,
          ...Array.from(mergedFlatTags).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
        ]
      : Array.from(mergedFlatTags);

    // Description ALWAYS prioritizes DLsite and strictly excludes MangaDex
    // (MangaDex descriptions usually contain chapter/release notes instead of work summaries).
    const eligibleDescriptionResults = results.filter(
      (r) =>
        r.sourceName !== 'mangadex' &&
        Boolean(r.description?.trim() || r.descriptionEnglish?.trim())
    );
    const dlsiteDescResult = eligibleDescriptionResults.find((r) => r.sourceName === 'dlsite');
    const descriptionSource = dlsiteDescResult ?? eligibleDescriptionResults[0];
    const selectedDescriptionNative = descriptionSource?.description?.trim() || '';
    const selectedDescriptionEnglish = descriptionSource?.descriptionEnglish?.trim() || undefined;

    return {
      identifiers,
      title: {
        display: selectedTitles.display,
        native: selectedTitles.native,
        english: selectedTitles.english,
        altTitles: selectedTitles.altTitles,
        sourceName: selectedTitles.winningSource,
      },
      creators: {
        circle: firstWith('circle') || query.circle,
        artists: Array.from(artistSet),
      },
      description: {
        native: selectedDescriptionNative,
        english: selectedDescriptionEnglish,
        sourceName: descriptionSource?.sourceName,
      },
      releaseDate: firstWith('releaseDate') || null,
      ageRating,
      publicationStatus,
      originalLanguage,
      coverUrl: firstWith('coverUrl') || null,
      taxonomies: {
        parodies: Array.from(parodySet),
        tags: finalMergedFlatTags,
        namespacedTags: {
          male: Array.from(namespaceBuckets.male),
          female: Array.from(namespaceBuckets.female),
          mixed: Array.from(namespaceBuckets.mixed),
          other: Array.from(namespaceBuckets.other),
        },
        nativeTags: Array.from(nativeTagsSet),
      },
      series: {
        seriesId: primarySeries?.seriesId,
        seriesName: primarySeries?.seriesName,
        currentOrder: primarySeries?.currentOrder,
        totalInSeries: primarySeries?.totalInSeries,
        chapters: internalChapters,
        externalChapters,
        relatedWorks,
      },
      sourceUrls: results.map((r) => ({ source: r.sourceName, url: r.sourceUrl })),
      sourcerResponses,
      parseContext: query,
      status: 'matched',
      errors,
    };
  }
}
