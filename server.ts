import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import compression from 'compression';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MasterClient } from './src/core/MasterClient.ts';
import { TitleParser } from './src/modules/parsers/TitleParser.ts';
import { DLsiteSourcer } from './src/modules/sourcers/DLsiteSourcer.ts';
import { EHentaiSourcer } from './src/modules/sourcers/EHentaiSourcer.ts';
import { MangaUpdatesSourcer } from './src/modules/sourcers/MangaUpdatesSourcer.ts';
import { NHentaiSourcer } from './src/modules/sourcers/NHentaiSourcer.ts';
import { MangaDexSourcer } from './src/modules/sourcers/MangaDexSourcer.ts';
import { ArchiveInspector } from './src/modules/inspectors/ArchiveInspector.ts';
import { TagNormalizer } from './src/modules/normalizers/TagNormalizer.ts';
import { SynopsisTranslator } from './src/modules/normalizers/SynopsisTranslator.ts';
import {
  MangaDotClient,
  type CoverUploadPayload,
} from './src/modules/publishers/MangaDotClient.ts';
import {
  filterMangaDotTags,
  type MangaDotCreateDraft,
} from './src/modules/publishers/MangaDotTagMapper.ts';
import { ArtistCatalogAggregator } from './src/modules/aggregators/ArtistCatalogAggregator.ts';
import {
  groupEntriesIntoSeries,
  parseChapterDescriptor,
} from './src/modules/aggregators/ChapterResolver.ts';
import { PARSER_TEST_CASES } from './src/tests/parserTestCases.ts';
import type { ArtistSearchScope, CatalogSourceName, ChapterGroupingOverrides, ParsedQuery } from './src/core/types.ts';
import {
  AcquisitionEngine,
  MAX_CH00_PAGES,
  isAllowedAcquisitionUrl,
  parseAcquisitionInput,
} from './src/modules/pipeline/AcquisitionEngine.ts';
import { ChapterAutoFinder } from './src/modules/pipeline/ChapterAutoFinder.ts';
import {
  PipelineOrchestrator,
  clampChapterConcurrency,
} from './src/modules/pipeline/PipelineOrchestrator.ts';
import {
  CatalogBatchManager,
  DEFAULT_CATALOG_BATCH_CONCURRENCY,
  MAX_CATALOG_BATCH_CONCURRENCY,
  MAX_CATALOG_BATCH_ITEMS,
  type CatalogBatchItemInput,
} from './src/modules/pipeline/CatalogBatchManager.ts';
import { sharedAliasBridgeStore } from './src/modules/cache/AliasBridgeStore.ts';
import { sharedResponseCache } from './src/modules/cache/PersistentResponseCache.ts';
import {
  sharedWorkspaceStore,
  WorkspacePersistenceStore,
} from './src/modules/cache/WorkspacePersistenceStore.ts';
import { ALL_METADATA_SOURCES } from './src/modules/pipeline/SelectiveRegenerator.ts';
import {
  listCurationBackups,
  loadArtistOverrides,
  loadFullCurationRegistry,
  restoreCurationBackup,
  saveArtistOverrides,
  saveFullCurationPatch,
  type FullCurationPatch,
} from './src/modules/compiler/overrideStore.ts';
import {
  LocalChapterStore,
  MAX_LOCAL_DOWNLOAD_WORKS,
} from './src/modules/pipeline/LocalChapterStore.ts';
import {
  BatchResolveManager,
  type BatchResolverFn,
} from './src/modules/pipeline/BatchResolveManager.ts';
import type {
  AcquisitionSegmentDraft,
  AcquisitionSourceType,
  LocalDownloadWorkInput,
  PipelineChapterDraft,
  PipelineTargetMode,
} from './src/modules/pipeline/types.ts';
import {
  closeSharedHubDatabase,
  getSharedHubDatabase,
  HubDatabase,
} from './src/modules/db/HubDatabase.ts';
import { LocalSearchIndex } from './src/modules/db/LocalSearchIndex.ts';
import { migrateLegacyJsonToSqlite } from './src/modules/db/legacyMigrator.ts';
import { sharedAdaptiveHostLimiter } from './src/modules/http/AdaptiveHostLimiter.ts';
import { sharedSingleFlight } from './src/modules/http/SingleFlight.ts';
import {
  assertSafeBindConfig,
  createRequestSecurityMiddleware,
  resolveBindHost,
  type RequestSecurityOptions,
} from './src/modules/http/requestSecurity.ts';
import { sharedSourceRegistry } from './src/sources/registry.ts';
import { getRecentParseIssues } from './src/sources/schemas.ts';
import { buildSeedLabeledPairs, loadLabeledCorpusFile } from './src/eval/labels.ts';
import { evaluateLinkerCorpus } from './src/eval/linkerEval.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_INPUT_LENGTH = 500;
const MAX_PARSE_BATCH = 25;
const MAX_RESOLVE_BATCH = 10;
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024; // 25 MB upload cap
const MAX_ENTRY_LINES = 5000;

const parser = new TitleParser();
const archiveInspector = new ArchiveInspector();
const mangaDotClient = new MangaDotClient();
const acquisitionEngine = new AcquisitionEngine();
const localChapterStore = new LocalChapterStore();
const pipelineOrchestrator = new PipelineOrchestrator(
  acquisitionEngine,
  mangaDotClient,
  localChapterStore
);
const dlsiteSourcer = new DLsiteSourcer({ minDelayMs: 800, timeoutMs: 12000 });
const ehentaiSourcer = new EHentaiSourcer({ minDelayMs: 1500, timeoutMs: 12000 });
const mangaUpdatesSourcer = new MangaUpdatesSourcer({ minDelayMs: 500, timeoutMs: 12000 });
const nhentaiSourcer = new NHentaiSourcer({ minDelayMs: 1200, timeoutMs: 12000 });
const mangaDexSourcer = new MangaDexSourcer({ minDelayMs: 350, timeoutMs: 12000 });
const artistCatalogAggregator = new ArtistCatalogAggregator(
  dlsiteSourcer,
  ehentaiSourcer,
  mangaUpdatesSourcer,
  nhentaiSourcer,
  mangaDexSourcer,
  undefined,
  undefined,
  {
    aliasBridgeStore: sharedAliasBridgeStore,
    responseCache: sharedResponseCache,
    enableTimingLogs: true,
  }
);
sharedSourceRegistry.registerSourcerModule(dlsiteSourcer, { minDelayMs: 800 });
sharedSourceRegistry.registerSourcerModule(ehentaiSourcer, { minDelayMs: 1500 });
sharedSourceRegistry.registerSourcerModule(mangaUpdatesSourcer, { minDelayMs: 500 });
sharedSourceRegistry.registerSourcerModule(nhentaiSourcer, { minDelayMs: 1200 });
sharedSourceRegistry.registerSourcerModule(mangaDexSourcer, { minDelayMs: 350 });

const master = new MasterClient(parser);
master.setSourceRegistry(sharedSourceRegistry);
master.registerSourcer(dlsiteSourcer);
master.registerSourcer(ehentaiSourcer);
master.registerSourcer(mangaUpdatesSourcer);
master.registerSourcer(nhentaiSourcer);
master.registerSourcer(mangaDexSourcer);
const synopsisTranslator = new SynopsisTranslator();
master.setTranslator(synopsisTranslator);
artistCatalogAggregator.setTranslator(synopsisTranslator);
const catalogBatchManager = new CatalogBatchManager(pipelineOrchestrator, master);
const batchResolveManager = new BatchResolveManager((input) => master.process(input));
const chapterAutoFinder = new ChapterAutoFinder(
  acquisitionEngine,
  nhentaiSourcer,
  ehentaiSourcer
);

function validateRawInput(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_LENGTH) return null;
  return trimmed;
}

function deepEqualField(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((item, idx) => actual[idx] === item);
  }
  return actual === expected;
}

function sanitizeUploadedFilename(headerVal: unknown): string {
  if (typeof headerVal !== 'string' || !headerVal.trim()) {
    return 'uploaded_archive.cbz';
  }
  let decoded = headerVal;
  try {
    decoded = decodeURIComponent(headerVal);
  } catch {
    decoded = headerVal;
  }
  const base = decoded.split(/[\\/]/).pop()?.trim() || 'uploaded_archive.cbz';
  return base.slice(0, MAX_INPUT_LENGTH);
}

function sanitizePageRange(
  raw: unknown
): { startPage: number; endPage: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const start = Number(obj.startPage);
  const end = Number(obj.endPage);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  const startPage = Math.max(1, Math.min(MAX_CH00_PAGES, Math.floor(start)));
  const endPage = Math.max(startPage, Math.min(MAX_CH00_PAGES, Math.floor(end)));
  return { startPage, endPage };
}

const MAX_UPLOAD_TOKEN_LENGTH = 512;

/**
 * Extracts and validates an optional per-request MangaDot upload token override from
 * `X-MangaDot-Upload-Token`. Returns:
 * - `undefined` when omitted or blank (server falls back to `process.env.MANGADOT_UPLOAD_TOKEN`)
 * - `null` when malformed (contains control characters or exceeds length cap)
 * - sanitized token string when valid
 */
function extractUploadTokenHeader(req: Request): string | undefined | null {
  const raw = req.headers['x-mangadot-upload-token'];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_UPLOAD_TOKEN_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

export interface CreateApiAppOptions {
  batchResolver?: BatchResolverFn;
  workspaceStore?: WorkspacePersistenceStore;
  /** Optional data directory override (used by tests and MMH_DATA_DIR to avoid writing to ./data). */
  dataDir?: string;
  /** Optional SQLite database handle override (defaults to in-dataDir or shared DB lazily). */
  hubDb?: HubDatabase;
  /** Optional Host/Origin/session-secret request security configuration. */
  security?: RequestSecurityOptions;
}

export function createApiApp(options?: CreateApiAppOptions) {
  const app = express();
  const activeBatchResolveManager = options?.batchResolver
    ? new BatchResolveManager(options.batchResolver)
    : batchResolveManager;
  const activeDataDir = options?.dataDir
    ? path.resolve(options.dataDir)
    : process.env.MMH_DATA_DIR?.trim()
      ? path.resolve(process.env.MMH_DATA_DIR.trim())
      : undefined;
  const workspaceStore =
    options?.workspaceStore ??
    (activeDataDir
      ? new WorkspacePersistenceStore(path.join(activeDataDir, 'workspace'))
      : sharedWorkspaceStore);

  let scopedHubDb: HubDatabase | null = options?.hubDb ?? null;
  let scopedSearchIndex: LocalSearchIndex | null = scopedHubDb
    ? new LocalSearchIndex(scopedHubDb)
    : null;
  const getActiveHubDb = (): HubDatabase => {
    if (!scopedHubDb) {
      scopedHubDb = activeDataDir
        ? new HubDatabase(path.join(activeDataDir, 'hub.db'))
        : getSharedHubDatabase();
    }
    return scopedHubDb;
  };
  const getActiveSearchIndex = (): LocalSearchIndex => {
    if (!scopedSearchIndex) {
      scopedSearchIndex = new LocalSearchIndex(getActiveHubDb());
    }
    return scopedSearchIndex;
  };

  app.use(createRequestSecurityMiddleware(options?.security));

  // Per-route JSON parsers: never mount a global 256kb express.json() ahead of 15mb routes
  const jsonSmall = express.json({ limit: '256kb' });
  const jsonLarge = express.json({ limit: '15mb' });

  app.use(
    compression({
      filter: (req, res) => {
        if (req.path === '/api/artist/works/stream') return false;
        const contentType = String(res.getHeader('Content-Type') || '');
        if (
          contentType.includes('application/x-ndjson') ||
          contentType.includes('text/event-stream')
        ) {
          return false;
        }
        return compression.filter(req, res);
      },
    })
  );

  app.get('/api/info', (_req: Request, res: Response) => {
    res.json({
      parser: master.getParserName(),
      sourcers: master.getSourcerRegistry(),
      tagDictionarySize: TagNormalizer.getDictionarySize(),
      translator: synopsisTranslator.getStatus(),
      limits: {
        maxInputLength: MAX_INPUT_LENGTH,
        maxParseBatch: MAX_PARSE_BATCH,
        maxResolveBatch: MAX_RESOLVE_BATCH,
        maxArchiveMb: Math.round(MAX_ARCHIVE_BYTES / (1024 * 1024)),
      },
    });
  });

  app.post('/api/parse', jsonSmall, (req: Request, res: Response) => {
    const rawInput = validateRawInput(req.body?.rawInput);
    if (!rawInput) {
      res.status(400).json({
        error: `rawInput must be a non-empty string up to ${MAX_INPUT_LENGTH} characters.`,
      });
      return;
    }

    const startedAt = performance.now();
    const parsed = parser.parse(rawInput);
    const durationMs = Number((performance.now() - startedAt).toFixed(2));

    res.json({ parsed, durationMs });
  });

  app.post('/api/resolve', jsonSmall, async (req: Request, res: Response) => {
    const rawInput = validateRawInput(req.body?.rawInput);
    if (!rawInput) {
      res.status(400).json({
        error: `rawInput must be a non-empty string up to ${MAX_INPUT_LENGTH} characters.`,
      });
      return;
    }

    const startedAt = performance.now();
    try {
      const metadata = await master.process(rawInput);
      const durationMs = Math.round(performance.now() - startedAt);
      res.json({ metadata, durationMs });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unexpected resolution error';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/resolve/selective', jsonSmall, async (req: Request, res: Response) => {
    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (rawQuery.length > MAX_INPUT_LENGTH) {
      res.status(400).json({
        ok: false,
        error: `query must be at most ${MAX_INPUT_LENGTH} characters.`,
      });
      return;
    }

    const artistHint =
      typeof req.body?.artist === 'string' && req.body.artist.trim().length <= 120
        ? req.body.artist.trim()
        : undefined;
    const circleHint =
      typeof req.body?.circle === 'string' && req.body.circle.trim().length <= 120
        ? req.body.circle.trim()
        : undefined;

    const validSourceSet = new Set<string>(ALL_METADATA_SOURCES);
    let enabledSources: CatalogSourceName[] = [...ALL_METADATA_SOURCES];
    if (Array.isArray(req.body?.enabledSources)) {
      const filtered = req.body.enabledSources
        .filter((s: unknown): s is string => typeof s === 'string')
        .map((s: string) => s.trim().toLowerCase())
        .filter((s: string): s is CatalogSourceName => validSourceSet.has(s));
      const deduped = Array.from(new Set<CatalogSourceName>(filtered));
      if (deduped.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'Select at least one metadata source to regenerate.',
        });
        return;
      }
      enabledSources = deduped;
    }

    const explicitSources: Partial<Record<CatalogSourceName, string>> = {};
    if (req.body?.explicitSources && typeof req.body.explicitSources === 'object') {
      const rawMap = req.body.explicitSources as Record<string, unknown>;
      for (const sourceName of ALL_METADATA_SOURCES) {
        const rawVal = rawMap[sourceName];
        if (typeof rawVal !== 'string') continue;
        const val = rawVal.trim();
        if (!val) continue;
        if (val.length > MAX_INPUT_LENGTH || /[\u0000-\u001f\u007f]/.test(val)) {
          res.status(400).json({
            ok: false,
            error: `Invalid source input for ${sourceName}.`,
          });
          return;
        }

        // Strict per-provider URL/ID format validation (prevents untrusted URLs)
        const parsedHint = parser.parse(val);
        if (sourceName === 'dlsite') {
          const valid = Boolean(parsedHint.workCode || /(RJ|RE|BJ|VJ)\d{6,8}/i.test(val));
          if (!valid) {
            res.status(400).json({
              ok: false,
              error: 'DLsite source must be a DLsite work URL or RJ/RE/BJ/VJ code.',
            });
            return;
          }
        } else if (sourceName === 'e-hentai') {
          const valid = Boolean(
            (parsedHint.ehGalleryId && parsedHint.ehGalleryToken) ||
              /^\d{1,12}\/[a-f0-9]{10}$/i.test(val)
          );
          if (!valid) {
            res.status(400).json({
              ok: false,
              error: 'E-Hentai source must be a valid e-hentai.org/g/<id>/<token>/ URL or <id>/<token>.',
            });
            return;
          }
        } else if (sourceName === 'nhentai') {
          const valid = Boolean(parsedHint.nhentaiId || /^(?:#|nh:)?\d{1,8}$/i.test(val));
          if (!valid) {
            res.status(400).json({
              ok: false,
              error: 'nhentai source must be a valid nhentai.net/g/<id>/ URL or numeric gallery ID.',
            });
            return;
          }
        } else if (sourceName === 'mangaupdates') {
          const valid = Boolean(
            parsedHint.mangaUpdatesId || /^([a-z0-9]{4,14}|\d{1,14})$/i.test(val)
          );
          if (!valid) {
            res.status(400).json({
              ok: false,
              error: 'MangaUpdates source must be a mangaupdates.com series URL or ID/slug.',
            });
            return;
          }
        } else if (sourceName === 'mangadex') {
          const valid = Boolean(
            parsedHint.mangaDexId ||
              /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(val)
          );
          if (!valid) {
            res.status(400).json({
              ok: false,
              error: 'MangaDex source must be a mangadex.org/title/<uuid> URL or UUID.',
            });
            return;
          }
        }

        explicitSources[sourceName] = val;
      }
    }

    const extraChapterUrls: string[] = [];
    if (Array.isArray(req.body?.extraChapterUrls)) {
      if (req.body.extraChapterUrls.length > 12) {
        res.status(400).json({
          ok: false,
          error: 'At most 12 extra chapter URLs can be probed per regeneration.',
        });
        return;
      }
      for (const rawItem of req.body.extraChapterUrls) {
        if (typeof rawItem !== 'string') continue;
        const trimmed = rawItem.trim();
        if (!trimmed) continue;
        const parsedTarget = parseAcquisitionInput(trimmed);
        if (!parsedTarget || !isAllowedAcquisitionUrl(parsedTarget.canonicalUrl)) {
          res.status(400).json({
            ok: false,
            error: `Unsupported or disallowed chapter URL: "${trimmed.slice(0, 80)}". Only nhentai, E-Hentai, ASMHentai, and Hitomi.la URLs are allowed.`,
          });
          return;
        }
        extraChapterUrls.push(parsedTarget.canonicalUrl);
      }
    }

    const hasExplicitSource = Object.keys(explicitSources).length > 0;
    const effectiveQuery =
      rawQuery ||
      Object.values(explicitSources)[0] ||
      extraChapterUrls[0] ||
      '';

    if (!effectiveQuery) {
      res.status(400).json({
        ok: false,
        error: 'Provide a title query or at least one explicit source URL/ID.',
      });
      return;
    }

    const autoFindChapters = req.body?.autoFindChapters === true;
    const startedAt = performance.now();

    try {
      const metadata = await master.process(effectiveQuery, {
        enabledSources,
        explicitSources: hasExplicitSource ? explicitSources : undefined,
        artistHint,
        circleHint,
      });

      let discoveredChapters: PipelineChapterDraft[] = [];
      let notices: string[] = [];
      let chapterErrors: Array<{ source: string; message: string }> = [];

      if (autoFindChapters || extraChapterUrls.length > 0) {
        const found = await chapterAutoFinder.findChapters({
          queryTitle: rawQuery || metadata.title.display || effectiveQuery,
          metadata,
          enabledSources,
          explicitSources,
          extraChapterUrls,
          artistHint,
          circleHint,
        });
        discoveredChapters = found.chapters;
        notices = found.notices;
        chapterErrors = found.errors;
      }

      const durationMs = Math.round(performance.now() - startedAt);
      res.json({
        ok: true,
        metadata,
        discoveredChapters,
        notices,
        errors: [...metadata.errors, ...chapterErrors],
        durationMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Selective regeneration failed.';
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/translate', jsonSmall, async (req: Request, res: Response) => {
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText || rawText.length > 12000) {
      res.status(400).json({
        ok: false,
        error: 'text must be a non-empty string up to 12,000 characters.',
      });
      return;
    }

    try {
      const translated = await synopsisTranslator.translateToEnglish(rawText);
      if (!translated) {
        res.status(502).json({
          ok: false,
          error: 'Translator returned an empty response.',
        });
        return;
      }
      res.json({ ok: true, translated });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Translation failed.';
      res.status(502).json({ ok: false, error: message });
    }
  });

  const parseArtistWorksRequest = (req: Request) => {
    const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (rawQuery.length < 2 || rawQuery.length > 120) {
      return {
        error: 'Artist or circle name must be between 2 and 120 characters.',
      } as const;
    }

    const scope: ArtistSearchScope = req.body?.scope === 'circle' ? 'circle' : 'artist';
    const isLoadMore = req.body?.isLoadMore === true;
    const forceRefresh = req.body?.forceRefresh === true;

    const rawPage = req.body?.dlsitePage !== undefined ? Number(req.body.dlsitePage) : undefined;
    const dlsitePage =
      rawPage !== undefined && Number.isFinite(rawPage)
        ? Math.max(1, Math.min(20, Math.floor(rawPage)))
        : undefined;

    const ehNext =
      typeof req.body?.ehNext === 'string' && /^\d{1,12}$/.test(req.body.ehNext.trim())
        ? req.body.ehNext.trim()
        : undefined;

    const dlsiteCreatorId =
      typeof req.body?.dlsiteCreatorId === 'string' &&
      /^(AJ|RG|BG)\d+$/i.test(req.body.dlsiteCreatorId.trim())
        ? req.body.dlsiteCreatorId.trim().toUpperCase()
        : undefined;

    const rawNhPage = req.body?.nhPage !== undefined ? Number(req.body.nhPage) : undefined;
    const nhPage =
      rawNhPage !== undefined && Number.isFinite(rawNhPage)
        ? Math.max(1, Math.min(20, Math.floor(rawNhPage)))
        : undefined;

    const rawMdOffset = req.body?.mdOffset !== undefined ? Number(req.body.mdOffset) : undefined;
    const mdOffset =
      rawMdOffset !== undefined && Number.isFinite(rawMdOffset)
        ? Math.max(0, Math.min(1000, Math.floor(rawMdOffset)))
        : undefined;

    const muAuthorId =
      typeof req.body?.muAuthorId === 'string' && /^\d{1,16}$/.test(req.body.muAuthorId.trim())
        ? req.body.muAuthorId.trim()
        : undefined;

    const mdAuthorId =
      typeof req.body?.mdAuthorId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        req.body.mdAuthorId.trim()
      )
        ? req.body.mdAuthorId.trim().toLowerCase()
        : undefined;

    const aliases = Array.isArray(req.body?.aliases)
      ? req.body.aliases
          .filter((a: unknown): a is string => typeof a === 'string')
          .map((a: string) => a.trim())
          .filter((a: string) => a.length >= 2 && a.length <= 60)
          .slice(0, 4)
      : undefined;

    const recordFixture = req.body?.recordFixture === true || req.query.record === '1';

    return {
      rawQuery,
      options: {
        scope,
        isLoadMore,
        forceRefresh,
        dlsitePage,
        ehNext,
        nhPage,
        mdOffset,
        dlsiteCreatorId,
        muAuthorId,
        mdAuthorId,
        aliases,
        recordFixture,
      },
    } as const;
  };

  app.post('/api/artist/works', jsonSmall, async (req: Request, res: Response) => {
    const parsedReq = parseArtistWorksRequest(req);
    if ('error' in parsedReq) {
      res.status(400).json({ error: parsedReq.error });
      return;
    }

    try {
      const catalog = await artistCatalogAggregator.searchArtistWorks(
        parsedReq.rawQuery,
        parsedReq.options
      );
      res.json(catalog);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Artist catalog discovery failed.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/artist/works/stream', jsonSmall, async (req: Request, res: Response) => {
    const parsedReq = parseArtistWorksRequest(req);
    if ('error' in parsedReq) {
      res.status(400).json({ error: parsedReq.error });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const controller = new AbortController();
    let streamClosed = false;
    res.on('close', () => {
      streamClosed = true;
      controller.abort();
    });

    const writeEvent = (event: unknown) => {
      if (streamClosed || res.writableEnded) return;
      try {
        res.write(`${JSON.stringify(event)}\n`);
      } catch {
        streamClosed = true;
        controller.abort();
      }
    };

    try {
      await artistCatalogAggregator.searchArtistWorksStream(
        parsedReq.rawQuery,
        parsedReq.options,
        writeEvent,
        controller.signal
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Artist catalog stream failed.';
      writeEvent({ type: 'error', message });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Shared curation registry persisted outside .cache/ (data/catalog-curation.json)
  // Shared across artist and circle queries and survives clearing .cache/
  app.get('/api/curation', (_req: Request, res: Response) => {
    const overrides = loadArtistOverrides('global', 'artist', activeDataDir);
    res.json({ ok: true, overrides });
  });

  app.put('/api/curation', jsonSmall, (req: Request, res: Response) => {
    const raw = req.body?.overrides;
    if (!raw || typeof raw !== 'object') {
      res.status(400).json({ ok: false, error: 'overrides object is required.' });
      return;
    }
    const scopedEntryIds = Array.isArray(req.body?.scopedEntryIds)
      ? req.body.scopedEntryIds.filter((id: unknown): id is string => typeof id === 'string')
      : undefined;
    const saved = saveArtistOverrides(
      typeof req.body?.artist === 'string' && req.body.artist.trim() ? req.body.artist.trim() : 'global',
      req.body?.scope === 'circle' ? 'circle' : 'artist',
      raw as ChapterGroupingOverrides,
      activeDataDir,
      scopedEntryIds
    );
    res.json({ ok: true, overrides: saved });
  });

  // Full v3 curation registry (overrides + seriesStatuses + per-artist undo history +
  // saved classification rules + persisted artist queue + rolling backups)
  app.get('/api/curation/state', (_req: Request, res: Response) => {
    try {
      const registry = loadFullCurationRegistry(activeDataDir);
      const backups = listCurationBackups(activeDataDir);
      res.json({ ok: true, overrides: registry, registry, backups });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load curation state.',
      });
    }
  });

  app.put('/api/curation/state', jsonLarge, (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const patch: FullCurationPatch = {};
      if (body.overrides && typeof body.overrides === 'object') {
        patch.overrides = body.overrides as ChapterGroupingOverrides;
      }
      if (Array.isArray(body.scopedEntryIds)) {
        patch.scopedEntryIds = body.scopedEntryIds.filter(
          (id): id is string => typeof id === 'string'
        );
      }
      if (typeof body.artistKey === 'string' && body.artistKey.trim()) {
        patch.artistKey = body.artistKey.trim();
      }
      if (Array.isArray(body.historyForArtist)) {
        patch.historyForArtist = body.historyForArtist as FullCurationPatch['historyForArtist'];
      }
      if (body.seriesStatuses && typeof body.seriesStatuses === 'object') {
        patch.seriesStatuses = body.seriesStatuses as FullCurationPatch['seriesStatuses'];
      }
      if (Array.isArray(body.scopedStatusKeys)) {
        patch.scopedStatusKeys = body.scopedStatusKeys.filter(
          (k): k is string => typeof k === 'string'
        );
      }
      if (Array.isArray(body.classificationRules)) {
        patch.classificationRules =
          body.classificationRules as FullCurationPatch['classificationRules'];
      }
      if (body.artistQueue && typeof body.artistQueue === 'object') {
        patch.artistQueue = body.artistQueue as FullCurationPatch['artistQueue'];
      }
      if (body.artistProgressEntry && typeof body.artistProgressEntry === 'object') {
        patch.artistProgressEntry =
          body.artistProgressEntry as FullCurationPatch['artistProgressEntry'];
      }

      const contributor =
        typeof body.artist === 'string' && body.artist.trim()
          ? {
              query: body.artist.trim(),
              scope: (body.scope === 'circle' ? 'circle' : 'artist') as ArtistSearchScope,
            }
          : undefined;

      const registry = saveFullCurationPatch(patch, { baseDir: activeDataDir, contributor });
      const backups = listCurationBackups(activeDataDir);
      res.json({ ok: true, registry, backups });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save curation state.',
      });
    }
  });

  app.get('/api/curation/backups', (_req: Request, res: Response) => {
    res.json({ ok: true, backups: listCurationBackups(activeDataDir) });
  });

  app.post('/api/curation/backups/restore', jsonSmall, (req: Request, res: Response) => {
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!filename) {
      res.status(400).json({ ok: false, error: 'Backup filename is required.' });
      return;
    }
    try {
      const registry = restoreCurationBackup(filename, activeDataDir);
      const backups = listCurationBackups(activeDataDir);
      res.json({ ok: true, registry, backups });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to restore backup.',
      });
    }
  });

  // ---- Durable Full-App Workspace Persistence (data/workspace/) ----
  // Stores settings, layout, tabs, histories, saved artist scrapes, hydrated metadata,
  // chapter edits/splits, compose drafts, and resolve outputs. Never persists upload tokens.
  app.get('/api/workspace/state', (_req: Request, res: Response) => {
    try {
      const state = workspaceStore.loadWorkbenchState();
      res.json({ ok: true, state });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load workspace state.',
      });
    }
  });

  app.put('/api/workspace/state', jsonLarge, (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const patch: Record<string, unknown> = {};
      if (body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) {
        patch.settings = body.settings;
      }
      if (body.layout && typeof body.layout === 'object' && !Array.isArray(body.layout)) {
        patch.layout = body.layout;
      }
      if (Array.isArray(body.tabs)) {
        patch.tabs = body.tabs.slice(0, 30);
      }
      if (typeof body.activeTabId === 'string') {
        patch.activeTabId = body.activeTabId.slice(0, 120);
      }
      if (Array.isArray(body.lookupHistory)) {
        patch.lookupHistory = body.lookupHistory.slice(0, 30);
      }
      if (Array.isArray(body.artistHistory)) {
        patch.artistHistory = body.artistHistory.slice(0, 50);
      }
      if (Array.isArray(body.draftsIndex)) {
        patch.draftsIndex = body.draftsIndex.slice(0, 50);
      }
      if (
        body.uploadRecords &&
        typeof body.uploadRecords === 'object' &&
        !Array.isArray(body.uploadRecords)
      ) {
        patch.uploadRecords = body.uploadRecords;
      }
      if (Array.isArray(body.excludedKeys)) {
        patch.excludedKeys = body.excludedKeys
          .filter((k): k is string => typeof k === 'string' && k.length <= 200)
          .slice(0, 5000);
      }

      const state = workspaceStore.saveWorkbenchPatch(patch);
      res.json({ ok: true, state });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save workspace state.',
      });
    }
  });

  app.get('/api/workspace/stats', (_req: Request, res: Response) => {
    try {
      const stats = workspaceStore.getStats();
      const catalogs = workspaceStore.listSavedCatalogs();
      res.json({ ok: true, stats, catalogs });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load workspace stats.',
      });
    }
  });

  app.get('/api/workspace/catalogs', (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, catalogs: workspaceStore.listSavedCatalogs() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to list saved catalogs.',
      });
    }
  });

  app.get('/api/workspace/catalog', (req: Request, res: Response) => {
    const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    const scope: ArtistSearchScope = req.query.scope === 'circle' ? 'circle' : 'artist';
    if (!query || query.length > 200) {
      res.status(400).json({ ok: false, error: 'Valid query parameter is required.' });
      return;
    }
    try {
      const workspace = workspaceStore.loadArtistWorkspace(query, scope);
      if (!workspace) {
        res.json({ ok: true, found: false, workspace: null });
        return;
      }
      res.json({ ok: true, found: true, workspace });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load saved artist workspace.',
      });
    }
  });

  app.put('/api/workspace/catalog', jsonLarge, (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const scope: ArtistSearchScope = body.scope === 'circle' ? 'circle' : 'artist';
    if (!query || query.length > 200) {
      res.status(400).json({ ok: false, error: 'Valid artist or circle query is required.' });
      return;
    }
    try {
      const saved = workspaceStore.saveArtistWorkspace({
        query,
        scope,
        catalog:
          body.catalog && typeof body.catalog === 'object'
            ? (body.catalog as Parameters<WorkspacePersistenceStore['saveArtistWorkspace']>[0]['catalog'])
            : undefined,
        resolvedCache:
          body.resolvedCache && typeof body.resolvedCache === 'object' && !Array.isArray(body.resolvedCache)
            ? (body.resolvedCache as Record<string, import('./src/core/types.ts').CanonicalMetadata>)
            : undefined,
        sessionEdits:
          body.sessionEdits && typeof body.sessionEdits === 'object' && !Array.isArray(body.sessionEdits)
            ? (body.sessionEdits as Record<string, unknown>)
            : undefined,
        replaceCatalog: Boolean(body.replaceCatalog),
        savedAt: typeof body.savedAt === 'string' ? body.savedAt : undefined,
      });
      res.json({
        ok: true,
        key: saved.key,
        savedAt: saved.savedAt,
        updatedAt: saved.updatedAt,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save artist workspace.',
      });
    }
  });

  app.delete('/api/workspace/catalog', (req: Request, res: Response) => {
    const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    const scope: ArtistSearchScope = req.query.scope === 'circle' ? 'circle' : 'artist';
    if (!query || query.length > 200) {
      res.status(400).json({ ok: false, error: 'Valid query parameter is required.' });
      return;
    }
    try {
      const deleted = workspaceStore.deleteArtistWorkspace(query, scope);
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to delete saved catalog.',
      });
    }
  });

  app.delete('/api/workspace/catalogs', (_req: Request, res: Response) => {
    try {
      const removedCount = workspaceStore.clearAllArtistWorkspaces();
      res.json({ ok: true, removedCount });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to clear saved catalogs.',
      });
    }
  });

  app.get('/api/workspace/draft', (req: Request, res: Response) => {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (!key || key.length > 200) {
      res.status(400).json({ ok: false, error: 'Valid draft key is required.' });
      return;
    }
    try {
      const record = workspaceStore.loadDraft(key);
      res.json({ ok: true, found: Boolean(record), record });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load draft.',
      });
    }
  });

  app.put('/api/workspace/draft', jsonLarge, (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const key = typeof body.draftKey === 'string' ? body.draftKey.trim() : '';
    const payload =
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : null;
    if (!key || key.length > 200 || !payload) {
      res.status(400).json({ ok: false, error: 'draftKey and payload object are required.' });
      return;
    }
    try {
      const record = workspaceStore.saveDraft(key, payload);
      res.json({ ok: true, updatedAt: record.updatedAt });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save draft.',
      });
    }
  });

  app.delete('/api/workspace/draft', (req: Request, res: Response) => {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (!key || key.length > 200) {
      res.status(400).json({ ok: false, error: 'Valid draft key is required.' });
      return;
    }
    try {
      const deleted = workspaceStore.deleteDraft(key);
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to delete draft.',
      });
    }
  });

  app.get('/api/workspace/resolve', (req: Request, res: Response) => {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (!key || key.length > 500) {
      res.status(400).json({ ok: false, error: 'Valid resolve key is required.' });
      return;
    }
    try {
      const record = workspaceStore.loadResolveRecord(key);
      res.json({ ok: true, found: Boolean(record), record });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to load resolve record.',
      });
    }
  });

  app.put('/api/workspace/resolve', jsonLarge, (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    const payload =
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : null;
    if (!key || key.length > 500 || !payload) {
      res.status(400).json({ ok: false, error: 'key and payload object are required.' });
      return;
    }
    try {
      const record = workspaceStore.saveResolveRecord(key, payload);
      res.json({ ok: true, updatedAt: record.updatedAt });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save resolve record.',
      });
    }
  });

  app.delete('/api/workspace/resolves', (_req: Request, res: Response) => {
    try {
      const removedCount = workspaceStore.clearAllResolveRecords();
      res.json({ ok: true, removedCount });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to clear resolve records.',
      });
    }
  });

  // Backwards-compatible artist/circle override endpoints backed by the single shared registry
  app.get('/api/artist/overrides', (req: Request, res: Response) => {
    const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const scope = req.query.scope === 'circle' ? 'circle' : 'artist';
    if (artist.length < 1 || artist.length > 120) {
      res.status(400).json({ ok: false, error: 'Provide an artist name (1-120 chars).' });
      return;
    }
    const overrides = loadArtistOverrides(artist, scope, activeDataDir);
    res.json({ ok: true, artist, scope, overrides });
  });

  app.put('/api/artist/overrides', jsonSmall, (req: Request, res: Response) => {
    const artist = typeof req.body?.artist === 'string' ? req.body.artist.trim() : '';
    const scope = req.body?.scope === 'circle' ? 'circle' : 'artist';
    if (artist.length < 1 || artist.length > 120) {
      res.status(400).json({ ok: false, error: 'Provide an artist name (1-120 chars).' });
      return;
    }
    const raw = req.body?.overrides;
    if (!raw || typeof raw !== 'object') {
      res.status(400).json({ ok: false, error: 'overrides object is required.' });
      return;
    }
    const scopedEntryIds = Array.isArray(req.body?.scopedEntryIds)
      ? req.body.scopedEntryIds.filter((id: unknown): id is string => typeof id === 'string')
      : undefined;

    const overrides: ChapterGroupingOverrides = {
      forcedMerges: Array.isArray(raw.forcedMerges) ? raw.forcedMerges : [],
      forcedSplits: Array.isArray(raw.forcedSplits) ? raw.forcedSplits : [],
      ...(Array.isArray(raw.discardedEntryIds) ? { discardedEntryIds: raw.discardedEntryIds } : {}),
      ...(raw.seriesCustomizations && typeof raw.seriesCustomizations === 'object'
        ? { seriesCustomizations: raw.seriesCustomizations }
        : {}),
      ...(raw.borderlineDecisions && typeof raw.borderlineDecisions === 'object'
        ? { borderlineDecisions: raw.borderlineDecisions }
        : {}),
    };
    const saved = saveArtistOverrides(artist, scope, overrides, activeDataDir, scopedEntryIds);
    res.json({ ok: true, artist, scope, overrides: saved });
  });

  app.post('/api/tags/normalize', jsonSmall, (req: Request, res: Response) => {
    const rawTags = req.body?.tags;
    if (!Array.isArray(rawTags) || rawTags.length === 0 || rawTags.length > 100) {
      res.status(400).json({ error: 'tags must be an array of 1 to 100 strings.' });
      return;
    }

    const sanitized: string[] = [];
    for (const tag of rawTags) {
      if (typeof tag !== 'string' || tag.length > 100) {
        res.status(400).json({ error: 'Each tag must be a string up to 100 characters.' });
        return;
      }
      if (tag.trim()) sanitized.push(tag.trim());
    }

    const dictionary = TagNormalizer.getDictionary();
    const { englishTags, nativeTags } = TagNormalizer.normalize(sanitized);
    const mappings = nativeTags.map((native) => {
      if (dictionary[native]) {
        return { native, english: dictionary[native], source: 'dictionary' as const };
      }
      if (/^[a-zA-Z0-9\s\-_()]+$/.test(native)) {
        return { native, english: native.toLowerCase(), source: 'ascii-passthrough' as const };
      }
      return { native, english: null, source: 'unmapped' as const };
    });

    res.json({
      englishTags,
      nativeTags,
      mappings,
      dictionarySize: TagNormalizer.getDictionarySize(),
    });
  });

  app.post('/api/archive/segment', jsonSmall, (req: Request, res: Response) => {
    const entries = req.body?.entries;
    const filename = validateRawInput(req.body?.filename) ?? 'simulated_archive.cbz';

    if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_ENTRY_LINES) {
      res.status(400).json({
        error: `entries must be an array of 1 to ${MAX_ENTRY_LINES} archive paths.`,
      });
      return;
    }

    const validEntries: string[] = [];
    for (const item of entries) {
      if (typeof item !== 'string' || item.length > MAX_INPUT_LENGTH) {
        res.status(400).json({
          error: `Each archive path must be a string up to ${MAX_INPUT_LENGTH} characters.`,
        });
        return;
      }
      if (item.trim()) validEntries.push(item.trim());
    }

    const startedAt = performance.now();
    const chapters = archiveInspector.segmentEntries(validEntries);
    const parsed = parser.parse(filename);
    const totalPages = chapters.reduce((acc, ch) => acc + ch.pageCount, 0);

    res.json({
      filename,
      parsed,
      chapters,
      totalPages,
      entryCount: validEntries.length,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
    });
  });

  app.post(
    '/api/archive/inspect',
    express.raw({
      type: ['application/zip', 'application/x-cbz', 'application/octet-stream'],
      limit: MAX_ARCHIVE_BYTES,
    }),
    async (req: Request, res: Response) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({
          error: 'Upload a valid binary .cbz or .zip archive (max 25 MB).',
        });
        return;
      }

      const filename = sanitizeUploadedFilename(req.headers['x-archive-filename']);
      const shouldResolve = req.query.resolve === 'true';
      const startedAt = performance.now();

      try {
        if (shouldResolve) {
          const metadata = await master.processBuffer(filename, req.body);
          res.json({
            filename,
            mode: 'resolve',
            metadata,
            chapters: metadata.series.chapters,
            totalPages: metadata.series.chapters.reduce((acc, ch) => acc + ch.pageCount, 0),
            durationMs: Math.round(performance.now() - startedAt),
          });
          return;
        }

        const chapters = await archiveInspector.inspectBuffer(req.body);
        const parsed = parser.parse(filename);
        res.json({
          filename,
          mode: 'inspect',
          parsed,
          chapters,
          totalPages: chapters.reduce((acc, ch) => acc + ch.pageCount, 0),
          durationMs: Number((performance.now() - startedAt).toFixed(2)),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to read ZIP directory.';
        res.status(400).json({ error: message });
      }
    }
  );

  app.post('/api/batch', jsonSmall, (req: Request, res: Response) => {
    const mode = req.body?.mode === 'resolve' ? 'resolve' : 'parse';
    const rawInputs = req.body?.inputs;

    if (!Array.isArray(rawInputs) || rawInputs.length === 0) {
      res.status(400).json({ error: 'inputs must be a non-empty array of strings.' });
      return;
    }

    const maxAllowed = mode === 'resolve' ? MAX_RESOLVE_BATCH : MAX_PARSE_BATCH;
    if (rawInputs.length > maxAllowed) {
      res.status(400).json({
        error: `Batch size exceeds limit of ${maxAllowed} items for ${mode} mode.`,
      });
      return;
    }

    const validatedInputs: string[] = [];
    for (const item of rawInputs) {
      const valid = validateRawInput(item);
      if (!valid) {
        res.status(400).json({
          error: `Every batch entry must be a non-empty string up to ${MAX_INPUT_LENGTH} characters.`,
        });
        return;
      }
      validatedInputs.push(valid);
    }

    const startedAt = performance.now();
    if (mode === 'parse') {
      const items = validatedInputs.map((input) => ({
        input,
        parsed: parser.parse(input),
      }));
      res.json({
        mode,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        items,
      });
      return;
    }

    // Launch live resolve batch on the background job manager (per-item error isolation + cancellation)
    const job = activeBatchResolveManager.startJob(validatedInputs);
    res.status(202).json({
      ok: true,
      mode: 'resolve',
      jobId: job.jobId,
      job,
    });
  });

  app.get('/api/batch/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid batch job ID.' });
      return;
    }
    const job = activeBatchResolveManager.getJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Batch resolve job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/batch/jobs/:jobId/cancel', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid batch job ID.' });
      return;
    }
    const job = activeBatchResolveManager.cancelJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Batch resolve job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.get('/api/mangadot/status', (_req: Request, res: Response) => {
    res.json(mangaDotClient.getStatus());
  });

  app.get('/api/mangadot/search', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2 || q.length > MAX_INPUT_LENGTH) {
      res.status(400).json({
        ok: false,
        statusCode: 400,
        results: [],
        error: 'Search query must be between 2 and 500 characters.',
      });
      return;
    }

    try {
      const searchResult = await mangaDotClient.searchExistingTitles(q);
      res.status(searchResult.ok ? 200 : searchResult.statusCode).json(searchResult);
    } catch (err) {
      res.status(502).json({
        ok: false,
        statusCode: 502,
        results: [],
        error: err instanceof Error ? err.message : 'MangaDot search failed.',
      });
    }
  });

  app.post(
    '/api/mangadot/create',
    jsonLarge,
    async (req: Request, res: Response) => {
      const rawDraft = req.body?.draft;
      if (!rawDraft || typeof rawDraft !== 'object') {
        res.status(400).json({
          ok: false,
          statusCode: 400,
          durationMs: 0,
          endpointUrl: mangaDotClient.getStatus().endpointUrl,
          error: 'Request body must include a valid draft object.',
        });
        return;
      }

      const draft: MangaDotCreateDraft = {
        title: typeof rawDraft.title === 'string' ? rawDraft.title : '',
        description: typeof rawDraft.description === 'string' ? rawDraft.description : '',
        status: rawDraft.status,
        country_of_origin: rawDraft.country_of_origin,
        genres: Array.isArray(rawDraft.genres)
          ? rawDraft.genres.filter((g: unknown): g is string => typeof g === 'string')
          : [],
        alt_titles: Array.isArray(rawDraft.alt_titles)
          ? rawDraft.alt_titles.filter((t: unknown): t is string => typeof t === 'string')
          : [],
        authors: typeof rawDraft.authors === 'string' ? rawDraft.authors : '',
        artists: typeof rawDraft.artists === 'string' ? rawDraft.artists : '',
        anilist_id: typeof rawDraft.anilist_id === 'string' ? rawDraft.anilist_id : '',
        mangaupdates_id:
          typeof rawDraft.mangaupdates_id === 'string' ? rawDraft.mangaupdates_id : '',
        mangabaka_id: typeof rawDraft.mangabaka_id === 'string' ? rawDraft.mangabaka_id : '',
        source_url: typeof rawDraft.source_url === 'string' ? rawDraft.source_url : '',
        scanlator: typeof rawDraft.scanlator === 'string' ? rawDraft.scanlator : '',
        coverUrl: typeof rawDraft.coverUrl === 'string' ? rawDraft.coverUrl : '',
      };

      let coverUpload: CoverUploadPayload | undefined;
      const rawCover = req.body?.coverUpload;
      if (rawCover && typeof rawCover === 'object') {
        if (
          typeof rawCover.filename === 'string' &&
          typeof rawCover.mimeType === 'string' &&
          typeof rawCover.dataBase64 === 'string'
        ) {
          coverUpload = {
            filename: rawCover.filename,
            mimeType: rawCover.mimeType,
            dataBase64: rawCover.dataBase64,
          };
        }
      }

      const uploadTokenOverride = extractUploadTokenHeader(req);
      if (uploadTokenOverride === null) {
        res.status(400).json({
          ok: false,
          statusCode: 400,
          durationMs: 0,
          endpointUrl: mangaDotClient.getStatus().endpointUrl,
          error: 'Invalid MangaDot upload token format.',
        });
        return;
      }

      try {
        const result = await mangaDotClient.createEntry(draft, coverUpload, uploadTokenOverride);
        res.status(result.ok ? 200 : result.statusCode).json(result);
      } catch (err) {
        res.status(502).json({
          ok: false,
          statusCode: 502,
          durationMs: 0,
          endpointUrl: mangaDotClient.getStatus().endpointUrl,
          error: err instanceof Error ? err.message : 'MangaDot entry creation failed.',
        });
      }
    }
  );

  // Batch check whether Artist Catalog titles already exist on MangaDot
  app.post('/api/mangadot/batch-presence', jsonSmall, async (req: Request, res: Response) => {
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 15) {
      res.status(400).json({
        ok: false,
        error: 'items must be an array of 1 to 15 catalog titles.',
      });
      return;
    }

    const normalizeForCompare = (s: string) =>
      s
        .toLowerCase()
        .replace(/[\[【][^\]】]*[\]】]/g, ' ')
        .replace(/[(\（][^()（）]*[)\）]/g, ' ')
        .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '')
        .trim();

    const matches: Record<
      string,
      { id: string | number; title: string; url: string } | null
    > = {};

    try {
      for (const entry of rawItems) {
        if (!entry || typeof entry !== 'object') continue;
        const id = typeof entry.id === 'string' ? entry.id.trim() : '';
        const title = typeof entry.title === 'string' ? entry.title.trim() : '';
        if (!id || title.length < 2) continue;

        const search = await mangaDotClient.searchExistingTitles(title.slice(0, 120));
        if (!search.ok || search.results.length === 0) {
          matches[id] = null;
          continue;
        }

        const normTarget = normalizeForCompare(title);
        const best =
          search.results.find((r) => {
            const normCand = normalizeForCompare(r.title);
            return (
              normCand === normTarget ||
              (normTarget.length >= 6 &&
                normCand.length >= 6 &&
                (normCand.includes(normTarget) || normTarget.includes(normCand)))
            );
          }) ?? null;

        matches[id] = best ? { id: best.id, title: best.title, url: best.url } : null;
      }

      res.json({ ok: true, matches });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Batch MangaDot presence check failed.',
      });
    }
  });

  // Probe one or more nhentai / E-Hentai / ASMHentai / Hitomi.la URLs or IDs
  app.post('/api/pipeline/probe', jsonSmall, async (req: Request, res: Response) => {
    const rawUrls = req.body?.urls;
    if (!Array.isArray(rawUrls) || rawUrls.length === 0 || rawUrls.length > 30) {
      res.status(400).json({
        ok: false,
        error: 'urls must be an array of 1 to 30 gallery URLs or IDs.',
      });
      return;
    }

    const sanitized: string[] = [];
    for (const u of rawUrls) {
      const valid = validateRawInput(u);
      if (valid) sanitized.push(valid);
    }
    if (sanitized.length === 0) {
      res.status(400).json({ ok: false, error: 'Provide at least one valid gallery URL or ID.' });
      return;
    }

    try {
      const results = await Promise.all(sanitized.map((u) => acquisitionEngine.probeUrl(u)));
      res.json({ ok: true, results });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Gallery probe failed.',
      });
    }
  });

  // Stage a local CBZ/ZIP archive in server memory and detect its internal chapters
  app.post(
    '/api/pipeline/stage-cbz',
    express.raw({
      type: ['application/zip', 'application/x-cbz', 'application/octet-stream'],
      limit: MAX_ARCHIVE_BYTES,
    }),
    async (req: Request, res: Response) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'Upload a valid binary .cbz or .zip archive (max 25 MB).',
        });
        return;
      }

      const filename = sanitizeUploadedFilename(req.headers['x-archive-filename']);
      try {
        const staged = await acquisitionEngine.stageLocalCbz(filename, req.body);
        res.json({
          ok: true,
          filename,
          cbzToken: staged.cbzToken,
          totalPages: staged.totalPages,
          chapters: staged.chapters,
        });
      } catch (err) {
        res.status(400).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to stage CBZ archive.',
        });
      }
    }
  );

  // Three-tier compilation split boundary inspector (ArchiveInspector -> compiler page offsets -> manual)
  app.post('/api/pipeline/inspect-split', jsonSmall, async (req: Request, res: Response) => {
    const cbzToken =
      typeof req.body?.cbzToken === 'string' && /^[a-f0-9]{10,80}$/i.test(req.body.cbzToken.trim())
        ? req.body.cbzToken.trim()
        : undefined;
    const rawSourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl.trim() : '';
    let sourceUrl: string | undefined;
    if (rawSourceUrl) {
      if (rawSourceUrl.length > MAX_INPUT_LENGTH || !isAllowedAcquisitionUrl(rawSourceUrl)) {
        res.status(400).json({
          ok: false,
          error: 'Source URL must be from a trusted acquisition host (nhentai, E-Hentai, ASMHentai, Hitomi).',
        });
        return;
      }
      sourceUrl = rawSourceUrl;
    }

    const totalPagesHint =
      typeof req.body?.totalPagesHint === 'number' && Number.isFinite(req.body.totalPagesHint)
        ? Math.max(0, Math.min(MAX_CH00_PAGES, Math.floor(req.body.totalPagesHint)))
        : undefined;

    const validSourceTypes = new Set<AcquisitionSourceType>([
      'nhentai',
      'e-hentai',
      'asmhentai',
      'hitomi',
      'local-cbz',
    ]);
    const sourceTypeHint =
      typeof req.body?.sourceTypeHint === 'string' &&
      validSourceTypes.has(req.body.sourceTypeHint as AcquisitionSourceType)
        ? (req.body.sourceTypeHint as AcquisitionSourceType)
        : undefined;
    const sourceLabelHint =
      typeof req.body?.sourceLabelHint === 'string'
        ? req.body.sourceLabelHint.trim().slice(0, 240)
        : undefined;

    const seriesChapterPageCounts = Array.isArray(req.body?.seriesChapterPageCounts)
      ? req.body.seriesChapterPageCounts
          .slice(0, 200)
          .filter((item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item: Record<string, unknown>, idx: number) => ({
            chapterNumber:
              typeof item.chapterNumber === 'string' && item.chapterNumber.trim()
                ? item.chapterNumber.trim().slice(0, 24)
                : String(idx + 1),
            title: typeof item.title === 'string' ? item.title.trim().slice(0, 180) : undefined,
            pageCount:
              typeof item.pageCount === 'number' && Number.isFinite(item.pageCount)
                ? Math.max(0, Math.min(MAX_CH00_PAGES, Math.floor(item.pageCount)))
                : 0,
          }))
          .filter((item: { pageCount: number }) => item.pageCount > 0)
      : undefined;

    if (!cbzToken && !sourceUrl && !totalPagesHint) {
      res.status(400).json({
        ok: false,
        error: 'Provide a staged cbzToken, an acquirable sourceUrl, or a totalPagesHint.',
      });
      return;
    }

    try {
      const inspection = await acquisitionEngine.inspectSplitCandidates({
        cbzToken,
        sourceUrl,
        totalPagesHint,
        sourceTypeHint,
        sourceLabelHint,
        seriesChapterPageCounts,
      });
      res.status(inspection.ok ? 200 : 400).json(inspection);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Split inspection failed.',
      });
    }
  });

  // On-demand page thumbnail fetcher around suggested complete-edition split boundaries
  // Supports both local staged CBZ archives and SSRF-guarded remote galleries
  app.post('/api/pipeline/split-thumbnails', jsonSmall, async (req: Request, res: Response) => {
    const cbzToken =
      typeof req.body?.cbzToken === 'string' && /^[a-f0-9]{10,80}$/i.test(req.body.cbzToken.trim())
        ? req.body.cbzToken.trim()
        : undefined;
    const rawSourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl.trim() : '';
    let sourceUrl: string | undefined;
    if (rawSourceUrl) {
      if (rawSourceUrl.length > MAX_INPUT_LENGTH || !isAllowedAcquisitionUrl(rawSourceUrl)) {
        res.status(400).json({
          ok: false,
          thumbnails: [],
          error: 'Source URL must be from a trusted acquisition host.',
        });
        return;
      }
      sourceUrl = rawSourceUrl;
    }
    const pageNumbers = Array.isArray(req.body?.pageNumbers)
      ? req.body.pageNumbers
          .map((n: unknown) => Math.floor(Number(n)))
          .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_CH00_PAGES)
          .slice(0, 12)
      : [];

    if ((!cbzToken && !sourceUrl) || pageNumbers.length === 0) {
      res.status(400).json({
        ok: false,
        thumbnails: [],
        error: 'Provide cbzToken or sourceUrl along with 1-12 pageNumbers.',
      });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await acquisitionEngine.fetchSplitPageThumbnails({
        cbzToken,
        sourceUrl,
        pageNumbers,
        signal: controller.signal,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        thumbnails: [],
        error: err instanceof Error ? err.message : 'Unable to fetch split page thumbnails.',
      });
    }
  });

  // Start automated MangaDot pipeline job (Create Entry / Attach ID -> Acquire -> Stitch -> Upload Chapters)
  app.post(
    '/api/pipeline/start',
    jsonLarge,
    (req: Request, res: Response) => {
      const targetMode: PipelineTargetMode =
        req.body?.targetMode === 'existing-id' ? 'existing-id' : 'create-new';
      const existingMangaId =
        typeof req.body?.existingMangaId === 'string' ? req.body.existingMangaId.trim() : '';

      const rawChapters = req.body?.chapters;
      if (!Array.isArray(rawChapters) || rawChapters.length === 0 || rawChapters.length > 100) {
        res.status(400).json({
          ok: false,
          error: 'Provide between 1 and 100 chapters in the upload queue.',
        });
        return;
      }

      const validSources = new Set(['nhentai', 'e-hentai', 'asmhentai', 'hitomi', 'local-cbz']);
      const chapters: PipelineChapterDraft[] = [];

      for (let i = 0; i < rawChapters.length; i++) {
        const ch = rawChapters[i];
        if (!ch || typeof ch !== 'object') continue;
        const rawSegs = Array.isArray(ch.segments) ? ch.segments : [];
        const segments: AcquisitionSegmentDraft[] = [];
        for (const s of rawSegs) {
          if (!s || typeof s !== 'object') continue;
          if (typeof s.sourceType !== 'string' || !validSources.has(s.sourceType)) continue;
          segments.push({
            id: typeof s.id === 'string' ? s.id : `seg-${i}-${segments.length}`,
            sourceType: s.sourceType,
            sourceId: typeof s.sourceId === 'string' ? s.sourceId.slice(0, 200) : '',
            sourceUrl: typeof s.sourceUrl === 'string' ? s.sourceUrl.slice(0, 500) : undefined,
            cbzToken: typeof s.cbzToken === 'string' ? s.cbzToken.slice(0, 80) : undefined,
            cbzChapterIndex:
              typeof s.cbzChapterIndex === 'number' && Number.isFinite(s.cbzChapterIndex)
                ? Math.max(1, Math.floor(s.cbzChapterIndex))
                : undefined,
            pageRange: sanitizePageRange(s.pageRange),
            title: typeof s.title === 'string' ? s.title.slice(0, 250) : '',
            coverUrl: typeof s.coverUrl === 'string' ? s.coverUrl.slice(0, 500) : null,
            pageCount:
              typeof s.pageCount === 'number' && Number.isFinite(s.pageCount)
                ? Math.max(0, Math.floor(s.pageCount))
                : undefined,
            language: typeof s.language === 'string' ? s.language.slice(0, 40) : undefined,
            probeStatus: 'ready',
          });
        }

        if (segments.length === 0) {
          res.status(400).json({
            ok: false,
            error: `Chapter #${i + 1} has no valid acquisition source attached.`,
          });
          return;
        }

        chapters.push({
          id: typeof ch.id === 'string' && ch.id.trim() ? ch.id.trim() : `ch-${i + 1}`,
          chapterNumber:
            typeof ch.chapterNumber === 'string' && ch.chapterNumber.trim()
              ? ch.chapterNumber.trim().slice(0, 24)
              : String(i + 1),
          volume: typeof ch.volume === 'string' ? ch.volume.trim().slice(0, 24) : '',
          title: typeof ch.title === 'string' ? ch.title.trim().slice(0, 240) : '',
          language:
            typeof ch.language === 'string' && ch.language.trim()
              ? ch.language.trim().slice(0, 24)
              : 'en',
          scanlationGroup:
            typeof ch.scanlationGroup === 'string' ? ch.scanlationGroup.trim().slice(0, 120) : '',
          segments,
        });
      }

      if (targetMode === 'existing-id') {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(existingMangaId)) {
          res.status(400).json({
            ok: false,
            error: 'Provide a valid existing MangaDot manga ID.',
          });
          return;
        }
      }

      let draft: MangaDotCreateDraft | undefined;
      let coverUpload: CoverUploadPayload | undefined;

      if (targetMode === 'create-new') {
        const rawDraft = req.body?.draft;
        if (!rawDraft || typeof rawDraft !== 'object') {
          res.status(400).json({
            ok: false,
            error: 'Entry draft is required when creating a new MangaDot title.',
          });
          return;
        }
        draft = {
          title: typeof rawDraft.title === 'string' ? rawDraft.title : '',
          description: typeof rawDraft.description === 'string' ? rawDraft.description : '',
          status: rawDraft.status,
          country_of_origin: rawDraft.country_of_origin,
          genres: Array.isArray(rawDraft.genres)
            ? rawDraft.genres.filter((g: unknown): g is string => typeof g === 'string')
            : [],
          alt_titles: Array.isArray(rawDraft.alt_titles)
            ? rawDraft.alt_titles.filter((t: unknown): t is string => typeof t === 'string')
            : [],
          authors: typeof rawDraft.authors === 'string' ? rawDraft.authors : '',
          artists: typeof rawDraft.artists === 'string' ? rawDraft.artists : '',
          anilist_id: typeof rawDraft.anilist_id === 'string' ? rawDraft.anilist_id : '',
          mangaupdates_id:
            typeof rawDraft.mangaupdates_id === 'string' ? rawDraft.mangaupdates_id : '',
          mangabaka_id: typeof rawDraft.mangabaka_id === 'string' ? rawDraft.mangabaka_id : '',
          source_url: typeof rawDraft.source_url === 'string' ? rawDraft.source_url : '',
          scanlator: typeof rawDraft.scanlator === 'string' ? rawDraft.scanlator : '',
          coverUrl: typeof rawDraft.coverUrl === 'string' ? rawDraft.coverUrl : '',
        };

        const validationErr = mangaDotClient.validateDraft(draft);
        if (validationErr) {
          res.status(400).json({ ok: false, error: validationErr });
          return;
        }

        const rawCover = req.body?.coverUpload;
        if (
          rawCover &&
          typeof rawCover === 'object' &&
          typeof rawCover.filename === 'string' &&
          typeof rawCover.mimeType === 'string' &&
          typeof rawCover.dataBase64 === 'string'
        ) {
          coverUpload = {
            filename: rawCover.filename,
            mimeType: rawCover.mimeType,
            dataBase64: rawCover.dataBase64,
          };
        }
      }

      const uploadTokenOverride = extractUploadTokenHeader(req);
      if (uploadTokenOverride === null) {
        res.status(400).json({
          ok: false,
          error: 'Invalid MangaDot upload token format.',
        });
        return;
      }

      const chapterConcurrency = clampChapterConcurrency(req.body?.chapterConcurrency);
      const preferLocalStorage = req.body?.preferLocalStorage !== false;
      const saveToLocalStorage = Boolean(req.body?.saveToLocalStorage);

      const job = pipelineOrchestrator.startJob({
        targetMode,
        existingMangaId,
        draft,
        coverUpload,
        chapters,
        uploadTokenOverride,
        chapterConcurrency,
        preferLocalStorage,
        saveToLocalStorage,
      });

      res.json({ ok: true, job });
    }
  );

  app.get('/api/pipeline/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid job ID.' });
      return;
    }
    const job = pipelineOrchestrator.getJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Pipeline job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/pipeline/jobs/:jobId/cancel', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid job ID.' });
      return;
    }
    const job = pipelineOrchestrator.cancelJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Pipeline job not found.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/pipeline/jobs/:jobId/retry', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid job ID.' });
      return;
    }
    const uploadTokenOverride = extractUploadTokenHeader(req);
    if (uploadTokenOverride === null) {
      res.status(400).json({ ok: false, error: 'Invalid MangaDot upload token format.' });
      return;
    }
    const job = pipelineOrchestrator.retryFailedChapters(jobId, {
      uploadTokenOverride,
    });
    if (!job) {
      res.status(404).json({ ok: false, error: 'Pipeline job not found.' });
      return;
    }
    res.json({ ok: true, job });
  });

  // Start concurrent Artist Catalog batch upload to MangaDot (default & cap: 8 simultaneous uploads)
  app.post(
    '/api/pipeline/batch/start',
    jsonLarge,
    (req: Request, res: Response) => {
      const rawItems = req.body?.items;
      if (
        !Array.isArray(rawItems) ||
        rawItems.length === 0 ||
        rawItems.length > MAX_CATALOG_BATCH_ITEMS
      ) {
        res.status(400).json({
          ok: false,
          error: `Provide between 1 and ${MAX_CATALOG_BATCH_ITEMS} catalog works to upload.`,
        });
        return;
      }

      const rawConcurrency = req.body?.concurrency;
      const concurrency =
        typeof rawConcurrency === 'number' && Number.isFinite(rawConcurrency)
          ? Math.max(1, Math.min(MAX_CATALOG_BATCH_CONCURRENCY, Math.floor(rawConcurrency)))
          : DEFAULT_CATALOG_BATCH_CONCURRENCY;

      const validSources = new Set(['nhentai', 'e-hentai', 'asmhentai', 'hitomi', 'local-cbz']);
      const items: CatalogBatchItemInput[] = [];

      for (let itemIdx = 0; itemIdx < rawItems.length; itemIdx++) {
        const rawItem = rawItems[itemIdx];
        if (!rawItem || typeof rawItem !== 'object') {
          res.status(400).json({ ok: false, error: `Invalid batch item at index ${itemIdx}.` });
          return;
        }

        const itemId =
          typeof rawItem.itemId === 'string' && rawItem.itemId.trim()
            ? rawItem.itemId.trim().slice(0, 120)
            : `batch-item-${itemIdx + 1}`;
        const recordKey =
          typeof rawItem.recordKey === 'string' ? rawItem.recordKey.trim().slice(0, 200) : '';
        const title =
          typeof rawItem.title === 'string' && rawItem.title.trim()
            ? rawItem.title.trim().slice(0, 300)
            : `Work #${itemIdx + 1}`;
        const coverUrl =
          typeof rawItem.coverUrl === 'string' ? rawItem.coverUrl.trim().slice(0, 500) : null;
        const targetMode: PipelineTargetMode =
          rawItem.targetMode === 'existing-id' ? 'existing-id' : 'create-new';
        const existingMangaId =
          typeof rawItem.existingMangaId === 'string' ? rawItem.existingMangaId.trim() : '';

        if (targetMode === 'existing-id' && !/^[a-zA-Z0-9_-]{1,64}$/.test(existingMangaId)) {
          res.status(400).json({
            ok: false,
            error: `"${title}" has an invalid existing MangaDot ID.`,
          });
          return;
        }

        const rawChapters = rawItem.chapters;
        if (!Array.isArray(rawChapters) || rawChapters.length === 0 || rawChapters.length > 100) {
          res.status(400).json({
            ok: false,
            error: `"${title}" must have between 1 and 100 chapters.`,
          });
          return;
        }

        const chapters: PipelineChapterDraft[] = [];
        for (let i = 0; i < rawChapters.length; i++) {
          const ch = rawChapters[i];
          if (!ch || typeof ch !== 'object') continue;
          const rawSegs = Array.isArray(ch.segments) ? ch.segments : [];
          const segments: AcquisitionSegmentDraft[] = [];
          for (const s of rawSegs) {
            if (!s || typeof s !== 'object') continue;
            if (typeof s.sourceType !== 'string' || !validSources.has(s.sourceType)) continue;
            segments.push({
              id: typeof s.id === 'string' ? s.id : `seg-${itemIdx}-${i}-${segments.length}`,
              sourceType: s.sourceType,
              sourceId: typeof s.sourceId === 'string' ? s.sourceId.slice(0, 200) : '',
              sourceUrl: typeof s.sourceUrl === 'string' ? s.sourceUrl.slice(0, 500) : undefined,
              cbzToken: typeof s.cbzToken === 'string' ? s.cbzToken.slice(0, 80) : undefined,
              cbzChapterIndex:
                typeof s.cbzChapterIndex === 'number' && Number.isFinite(s.cbzChapterIndex)
                  ? Math.max(1, Math.floor(s.cbzChapterIndex))
                  : undefined,
              pageRange: sanitizePageRange(s.pageRange),
              title: typeof s.title === 'string' ? s.title.slice(0, 250) : '',
              coverUrl: typeof s.coverUrl === 'string' ? s.coverUrl.slice(0, 500) : null,
              pageCount:
                typeof s.pageCount === 'number' && Number.isFinite(s.pageCount)
                  ? Math.max(0, Math.floor(s.pageCount))
                  : undefined,
              language: typeof s.language === 'string' ? s.language.slice(0, 40) : undefined,
              probeStatus: 'ready',
            });
          }

          if (segments.length === 0) {
            res.status(400).json({
              ok: false,
              error: `"${title}" chapter #${i + 1} has no valid gallery source attached.`,
            });
            return;
          }

          chapters.push({
            id: typeof ch.id === 'string' && ch.id.trim() ? ch.id.trim() : `ch-${itemIdx}-${i + 1}`,
            chapterNumber:
              typeof ch.chapterNumber === 'string' && ch.chapterNumber.trim()
                ? ch.chapterNumber.trim().slice(0, 24)
                : String(i + 1),
            volume: typeof ch.volume === 'string' ? ch.volume.trim().slice(0, 24) : '',
            title: typeof ch.title === 'string' ? ch.title.trim().slice(0, 240) : '',
            language:
              typeof ch.language === 'string' && ch.language.trim()
                ? ch.language.trim().slice(0, 24)
                : 'en',
            scanlationGroup:
              typeof ch.scanlationGroup === 'string' ? ch.scanlationGroup.trim().slice(0, 120) : '',
            segments,
          });
        }

        let draft: MangaDotCreateDraft | undefined;
        if (targetMode === 'create-new') {
          const rawDraft = rawItem.draft;
          if (!rawDraft || typeof rawDraft !== 'object') {
            res.status(400).json({
              ok: false,
              error: `"${title}" is missing a MangaDot entry draft.`,
            });
            return;
          }
          draft = {
            title: typeof rawDraft.title === 'string' ? rawDraft.title : title,
            description: typeof rawDraft.description === 'string' ? rawDraft.description : '',
            status: rawDraft.status,
            country_of_origin: rawDraft.country_of_origin,
            genres: Array.isArray(rawDraft.genres)
              ? rawDraft.genres.filter((g: unknown): g is string => typeof g === 'string')
              : [],
            alt_titles: Array.isArray(rawDraft.alt_titles)
              ? rawDraft.alt_titles.filter((t: unknown): t is string => typeof t === 'string')
              : [],
            authors: typeof rawDraft.authors === 'string' ? rawDraft.authors : '',
            artists: typeof rawDraft.artists === 'string' ? rawDraft.artists : '',
            anilist_id: typeof rawDraft.anilist_id === 'string' ? rawDraft.anilist_id : '',
            mangaupdates_id:
              typeof rawDraft.mangaupdates_id === 'string' ? rawDraft.mangaupdates_id : '',
            mangabaka_id: typeof rawDraft.mangabaka_id === 'string' ? rawDraft.mangabaka_id : '',
            source_url: typeof rawDraft.source_url === 'string' ? rawDraft.source_url : '',
            scanlator: typeof rawDraft.scanlator === 'string' ? rawDraft.scanlator : '',
            coverUrl: typeof rawDraft.coverUrl === 'string' ? rawDraft.coverUrl : coverUrl || '',
          };

          const validationErr = mangaDotClient.validateDraft(draft);
          if (validationErr) {
            res.status(400).json({
              ok: false,
              error: `"${title}": ${validationErr}`,
            });
            return;
          }
        }

        const resolveInputs: string[] = [];
        if (Array.isArray(rawItem.resolveInputs)) {
          for (const ri of rawItem.resolveInputs.slice(0, 2)) {
            const valid = validateRawInput(ri);
            if (valid) resolveInputs.push(valid);
          }
        }

        items.push({
          itemId,
          recordKey,
          title,
          coverUrl,
          targetMode,
          existingMangaId,
          resolveInputs,
          hydrateMetadata: Boolean(rawItem.hydrateMetadata),
          draft,
          chapters,
        });
      }

      const uploadTokenOverride = extractUploadTokenHeader(req);
      if (uploadTokenOverride === null) {
        res.status(400).json({
          ok: false,
          error: 'Invalid MangaDot upload token format.',
        });
        return;
      }

      const chapterConcurrency = clampChapterConcurrency(req.body?.chapterConcurrency);
      const preferLocalStorage = Boolean(req.body?.preferLocalStorage);

      const batch = catalogBatchManager.startBatch({
        concurrency,
        chapterConcurrency,
        items,
        uploadTokenOverride,
        preferLocalStorage,
      });

      res.json({ ok: true, batch });
    }
  );

  app.get('/api/pipeline/batch/:batchId', (req: Request, res: Response) => {
    const batchId = String(req.params.batchId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(batchId)) {
      res.status(400).json({ ok: false, error: 'Invalid batch ID.' });
      return;
    }
    const batch = catalogBatchManager.getBatch(batchId);
    if (!batch) {
      res.status(404).json({ ok: false, error: 'Batch upload job not found or expired.' });
      return;
    }
    res.json({ ok: true, batch });
  });

  app.post('/api/pipeline/batch/:batchId/cancel', jsonSmall, (req: Request, res: Response) => {
    const batchId = String(req.params.batchId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(batchId)) {
      res.status(400).json({ ok: false, error: 'Invalid batch ID.' });
      return;
    }
    const itemId =
      typeof req.body?.itemId === 'string' && req.body.itemId.trim()
        ? req.body.itemId.trim()
        : undefined;
    const batch = catalogBatchManager.cancelBatch(batchId, itemId);
    if (!batch) {
      res.status(404).json({ ok: false, error: 'Batch upload job not found or expired.' });
      return;
    }
    res.json({ ok: true, batch });
  });

  app.post('/api/pipeline/batch/:batchId/retry', (req: Request, res: Response) => {
    const batchId = String(req.params.batchId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(batchId)) {
      res.status(400).json({ ok: false, error: 'Invalid batch ID.' });
      return;
    }
    const uploadTokenOverride = extractUploadTokenHeader(req);
    if (uploadTokenOverride === null) {
      res.status(400).json({ ok: false, error: 'Invalid MangaDot upload token format.' });
      return;
    }
    const batch = catalogBatchManager.retryFailedItems(batchId, uploadTokenOverride);
    if (!batch) {
      res.status(404).json({ ok: false, error: 'Batch upload job not found or expired.' });
      return;
    }
    res.json({ ok: true, batch });
  });

  // Local chapter storage status & management (confined under .cache/local-chapters)
  app.get('/api/pipeline/local-storage/status', (_req: Request, res: Response) => {
    res.json(localChapterStore.getStatus());
  });

  app.delete('/api/pipeline/local-storage', (_req: Request, res: Response) => {
    const result = localChapterStore.clearAll();
    res.json({ ok: true, ...result, status: localChapterStore.getStatus() });
  });

  app.post(
    '/api/pipeline/local-download/start',
    jsonLarge,
    (req: Request, res: Response) => {
      const rawItems = req.body?.items ?? req.body?.works;
      if (
        !Array.isArray(rawItems) ||
        rawItems.length === 0 ||
        rawItems.length > MAX_LOCAL_DOWNLOAD_WORKS
      ) {
        res.status(400).json({
          ok: false,
          error: `Provide between 1 and ${MAX_LOCAL_DOWNLOAD_WORKS} works to download locally.`,
        });
        return;
      }

      const validSources = new Set(['nhentai', 'e-hentai', 'asmhentai', 'hitomi', 'local-cbz']);
      const works: LocalDownloadWorkInput[] = [];

      for (let wIdx = 0; wIdx < rawItems.length; wIdx++) {
        const rawWork = rawItems[wIdx];
        if (!rawWork || typeof rawWork !== 'object') continue;
        const itemId =
          typeof rawWork.itemId === 'string' && rawWork.itemId.trim()
            ? rawWork.itemId.trim().slice(0, 120)
            : `work-${wIdx + 1}`;
        const workTitle =
          typeof rawWork.workTitle === 'string' && rawWork.workTitle.trim()
            ? rawWork.workTitle.trim().slice(0, 200)
            : `Work #${wIdx + 1}`;

        const rawChapters = Array.isArray(rawWork.chapters) ? rawWork.chapters : [];
        const chapters: PipelineChapterDraft[] = [];
        for (let cIdx = 0; cIdx < rawChapters.length; cIdx++) {
          const ch = rawChapters[cIdx];
          if (!ch || typeof ch !== 'object') continue;
          const rawSegs = Array.isArray(ch.segments) ? ch.segments : [];
          const segments: AcquisitionSegmentDraft[] = [];
          for (const s of rawSegs) {
            if (!s || typeof s !== 'object') continue;
            if (typeof s.sourceType !== 'string' || !validSources.has(s.sourceType)) continue;
            if (
              s.sourceType !== 'local-cbz' &&
              typeof s.sourceUrl === 'string' &&
              s.sourceUrl.trim() &&
              !isAllowedAcquisitionUrl(s.sourceUrl)
            ) {
              continue;
            }
            segments.push({
              id: typeof s.id === 'string' ? s.id.slice(0, 120) : `seg-${wIdx}-${cIdx}`,
              sourceType: s.sourceType,
              sourceId: typeof s.sourceId === 'string' ? s.sourceId.slice(0, 200) : '',
              sourceUrl: typeof s.sourceUrl === 'string' ? s.sourceUrl.slice(0, 500) : undefined,
              cbzToken: typeof s.cbzToken === 'string' ? s.cbzToken.slice(0, 80) : undefined,
              cbzChapterIndex:
                typeof s.cbzChapterIndex === 'number' && Number.isFinite(s.cbzChapterIndex)
                  ? Math.max(1, Math.floor(s.cbzChapterIndex))
                  : undefined,
              pageRange: sanitizePageRange(s.pageRange),
              title: typeof s.title === 'string' ? s.title.slice(0, 250) : '',
              coverUrl: typeof s.coverUrl === 'string' ? s.coverUrl.slice(0, 500) : null,
              pageCount:
                typeof s.pageCount === 'number' && Number.isFinite(s.pageCount)
                  ? Math.max(0, Math.floor(s.pageCount))
                  : undefined,
              language: typeof s.language === 'string' ? s.language.slice(0, 40) : undefined,
              probeStatus: 'ready',
            });
          }
          if (segments.length === 0) continue;
          chapters.push({
            id:
              typeof ch.id === 'string' && ch.id.trim()
                ? ch.id.trim().slice(0, 120)
                : `ch-${wIdx}-${cIdx + 1}`,
            chapterNumber:
              typeof ch.chapterNumber === 'string' && ch.chapterNumber.trim()
                ? ch.chapterNumber.trim().slice(0, 24)
                : String(cIdx + 1),
            volume: typeof ch.volume === 'string' ? ch.volume.trim().slice(0, 24) : '',
            title: typeof ch.title === 'string' ? ch.title.trim().slice(0, 240) : '',
            language:
              typeof ch.language === 'string' && ch.language.trim()
                ? ch.language.trim().slice(0, 24)
                : 'en',
            scanlationGroup:
              typeof ch.scanlationGroup === 'string'
                ? ch.scanlationGroup.trim().slice(0, 120)
                : '',
            segments,
          });
        }

        if (chapters.length > 0) {
          works.push({ itemId, workTitle, chapters });
        }
      }

      if (works.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'None of the selected works have acquirable chapters attached.',
        });
        return;
      }

      const concurrency =
        typeof req.body?.concurrency === 'number' && Number.isFinite(req.body.concurrency)
          ? Math.floor(req.body.concurrency)
          : undefined;
      const forceRedownload = Boolean(req.body?.forceRedownload);

      const job = localChapterStore.startDownloadJob(acquisitionEngine, works, {
        concurrency,
        forceRedownload,
      });
      res.json({ ok: true, job });
    }
  );

  app.get('/api/pipeline/local-download/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid download job ID.' });
      return;
    }
    const job = localChapterStore.getDownloadJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Local download job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/pipeline/local-download/:jobId/cancel', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid download job ID.' });
      return;
    }
    const job = localChapterStore.cancelDownloadJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Local download job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/pipeline/local-download/:jobId/retry', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-f0-9]{10,40}$/i.test(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid download job ID.' });
      return;
    }
    const job = localChapterStore.retryFailedDownloadJob(jobId, acquisitionEngine);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Local download job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.get('/api/tests', (_req: Request, res: Response) => {
    const suiteStart = performance.now();
    const parserResults = PARSER_TEST_CASES.map((tc) => {
      const caseStart = performance.now();
      const actual = parser.parse(tc.input);
      const assertions: Array<{
        field: string;
        expected: unknown;
        actual: unknown;
        passed: boolean;
      }> = [];

      for (const [field, expected] of Object.entries(tc.expected)) {
        const actualVal = actual[field as keyof ParsedQuery];
        assertions.push({
          field,
          expected,
          actual: actualVal,
          passed: deepEqualField(actualVal, expected),
        });
      }

      return {
        id: tc.id,
        suite: 'TitleParser',
        name: tc.name,
        input: tc.input,
        passed: assertions.every((a) => a.passed),
        durationMs: Number((performance.now() - caseStart).toFixed(3)),
        assertions,
      };
    });

    // TagNormalizer verification case
    const tagStart = performance.now();
    const tagActual = TagNormalizer.normalize(['エルフ', '巨乳', '褐色', '催眠', 'フルカラー']);
    const tagExpected = ['elf', 'big breasts', 'dark skin', 'hypnosis', 'full color'];
    const tagResult = {
      id: 'tag-normalizer-jp-en',
      suite: 'TagNormalizer',
      name: 'Translates Japanese DLsite tags to standardized English taxonomy',
      input: 'エルフ, 巨乳, 褐色, 催眠, フルカラー',
      passed: deepEqualField(tagActual.englishTags, tagExpected),
      durationMs: Number((performance.now() - tagStart).toFixed(3)),
      assertions: [
        {
          field: 'englishTags',
          expected: tagExpected,
          actual: tagActual.englishTags,
          passed: deepEqualField(tagActual.englishTags, tagExpected),
        },
        {
          field: 'nativeTags.length',
          expected: 5,
          actual: tagActual.nativeTags.length,
          passed: tagActual.nativeTags.length === 5,
        },
      ],
    };

    // ArchiveInspector subfolder segmentation case
    const folderStart = performance.now();
    const folderChapters = archiveInspector.segmentEntries([
      'Chapter 01 - Forest/001.jpg',
      'Chapter 01 - Forest/002.jpg',
      'Chapter 02 - Cave/001.jpg',
      'Chapter 02 - Cave/002.jpg',
      'Chapter 02 - Cave/003.jpg',
    ]);
    const folderResult = {
      id: 'archive-subfolder-seg',
      suite: 'ArchiveInspector',
      name: 'Segments clumped archive pages by internal subdirectories',
      input: 'Chapter 01 - Forest/ (2 imgs), Chapter 02 - Cave/ (3 imgs)',
      passed:
        folderChapters.length === 2 &&
        folderChapters[0].startPage === 0 &&
        folderChapters[1].startPage === 2 &&
        folderChapters[1].endPage === 4,
      durationMs: Number((performance.now() - folderStart).toFixed(3)),
      assertions: [
        {
          field: 'chapters.length',
          expected: 2,
          actual: folderChapters.length,
          passed: folderChapters.length === 2,
        },
        {
          field: 'chapter[1].range',
          expected: '2..4 (3 pages)',
          actual: folderChapters[1]
            ? `${folderChapters[1].startPage}..${folderChapters[1].endPage} (${folderChapters[1].pageCount} pages)`
            : 'missing',
          passed:
            Boolean(folderChapters[1]) &&
            folderChapters[1].startPage === 2 &&
            folderChapters[1].endPage === 4,
        },
      ],
    };

    // ArchiveInspector filename prefix segmentation case
    const prefixStart = performance.now();
    const prefixChapters = archiveInspector.segmentEntries([
      'ch01_001.jpg',
      'ch01_002.jpg',
      'ch02_001.jpg',
      'ch2.5_001.webp',
    ]);
    const prefixResult = {
      id: 'archive-prefix-seg',
      suite: 'ArchiveInspector',
      name: 'Segments flat archive by filename chapter prefixes (including decimals)',
      input: 'ch01_001.jpg, ch01_002.jpg, ch02_001.jpg, ch2.5_001.webp',
      passed:
        prefixChapters.length === 3 &&
        prefixChapters[0].chapterNumber === 1 &&
        prefixChapters[2].chapterNumber === 2.5,
      durationMs: Number((performance.now() - prefixStart).toFixed(3)),
      assertions: [
        {
          field: 'chapters.length',
          expected: 3,
          actual: prefixChapters.length,
          passed: prefixChapters.length === 3,
        },
        {
          field: 'chapter[2].chapterNumber',
          expected: 2.5,
          actual: prefixChapters[2]?.chapterNumber,
          passed: prefixChapters[2]?.chapterNumber === 2.5,
        },
      ],
    };

    // EHentaiSourcer tag classification case
    const ehTagStart = performance.now();
    const ehClassified = EHentaiSourcer.classifyTags([
      'artist:minamoto',
      'group:studio sample',
      'parody:original',
      'language:english',
      'male:gyaru-oh',
      'female:milf',
      'female:netorare',
      'mixed:ffm threesome',
      'other:full color',
    ]);
    const ehTagPassed =
      deepEqualField(ehClassified.namespacedTags.male, ['gyaru-oh']) &&
      deepEqualField(ehClassified.namespacedTags.female, ['milf', 'netorare']) &&
      deepEqualField(ehClassified.namespacedTags.mixed, ['ffm threesome']) &&
      deepEqualField(ehClassified.namespacedTags.other, ['full color']) &&
      deepEqualField(ehClassified.flatTags, [
        'gyaru-oh',
        'milf',
        'netorare',
        'ffm threesome',
        'full color',
      ]) &&
      deepEqualField(ehClassified.artists, ['minamoto']) &&
      ehClassified.circle === 'studio sample' &&
      deepEqualField(ehClassified.parodies, ['original']);
    const ehTagResult = {
      id: 'ehentai-tag-classification',
      suite: 'EHentaiSourcer',
      name: 'Separates E-Hentai namespaces into male/female/mixed/other and merged flat tags',
      input:
        'artist:minamoto, group:studio sample, parody:original, language:english, male:gyaru-oh, female:milf, female:netorare, mixed:ffm threesome, other:full color',
      passed: ehTagPassed,
      durationMs: Number((performance.now() - ehTagStart).toFixed(3)),
      assertions: [
        {
          field: 'namespacedTags.female',
          expected: ['milf', 'netorare'],
          actual: ehClassified.namespacedTags.female,
          passed: deepEqualField(ehClassified.namespacedTags.female, ['milf', 'netorare']),
        },
        {
          field: 'namespacedTags.male',
          expected: ['gyaru-oh'],
          actual: ehClassified.namespacedTags.male,
          passed: deepEqualField(ehClassified.namespacedTags.male, ['gyaru-oh']),
        },
        {
          field: 'namespacedTags.mixed',
          expected: ['ffm threesome'],
          actual: ehClassified.namespacedTags.mixed,
          passed: deepEqualField(ehClassified.namespacedTags.mixed, ['ffm threesome']),
        },
        {
          field: 'namespacedTags.other',
          expected: ['full color'],
          actual: ehClassified.namespacedTags.other,
          passed: deepEqualField(ehClassified.namespacedTags.other, ['full color']),
        },
        {
          field: 'flatTags',
          expected: ['gyaru-oh', 'milf', 'netorare', 'ffm threesome', 'full color'],
          actual: ehClassified.flatTags,
          passed: deepEqualField(ehClassified.flatTags, [
            'gyaru-oh',
            'milf',
            'netorare',
            'ffm threesome',
            'full color',
          ]),
        },
        {
          field: 'artists',
          expected: ['minamoto'],
          actual: ehClassified.artists,
          passed: deepEqualField(ehClassified.artists, ['minamoto']),
        },
      ],
    };

    // MangaDotTagMapper allowlist filtering case
    const mdTagStart = performance.now();
    const mdTagActual = filterMangaDotTags(
      ['milf', 'gyaru', 'futanari', 'toys', 'creampie', 'latest', 'uncensored'],
      { isHentaiEntry: true }
    );
    const mdExpectedMatched = ['Adult', 'Hentai', 'Doujinshi', 'MILF', 'Gyaru', 'futunari', 'uncensored'];
    const mdExpectedUnmatched = ['toys', 'creampie'];
    const mdTagResult = {
      id: 'mangadot-allowlist-filter',
      suite: 'MangaDotTagMapper',
      name: 'Maps merged flat tags to MangaDot 99-tag allowlist with Adult/Hentai/Doujinshi first',
      input: 'milf, gyaru, futanari, toys, creampie, latest, uncensored',
      passed:
        deepEqualField(mdTagActual.matched, mdExpectedMatched) &&
        deepEqualField(mdTagActual.unmatched, mdExpectedUnmatched),
      durationMs: Number((performance.now() - mdTagStart).toFixed(3)),
      assertions: [
        {
          field: 'matched',
          expected: mdExpectedMatched,
          actual: mdTagActual.matched,
          passed: deepEqualField(mdTagActual.matched, mdExpectedMatched),
        },
        {
          field: 'unmatched',
          expected: mdExpectedUnmatched,
          actual: mdTagActual.unmatched,
          passed: deepEqualField(mdTagActual.unmatched, mdExpectedUnmatched),
        },
      ],
    };

    // ArtistCatalogAggregator cross-source deduplication case
    const artistStart = performance.now();
    const mergedSample = ArtistCatalogAggregator.mergeListings(
      [
        {
          source: 'dlsite',
          sourceId: 'BJ01067399',
          title: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
          titleNative: '妻に黙って即売会に行くんじゃなかった【デジタル特装版】',
          url: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
          coverUrl: 'https://img.dlsite.jp/sample.jpg',
          language: 'Japanese',
          authors: ['みな本'],
          circle: 'みな本',
          tags: ['人妻'],
          identifiers: { dlsiteId: 'BJ01067399' },
        },
        {
          source: 'e-hentai',
          sourceId: '4117167/74486f0b1e',
          title: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [English] [Digital]',
          titleNative: '[みな本] 妻に黙って即売会に行くんじゃなかった [DL版]',
          titleEnglish:
            '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [English] [Digital]',
          url: 'https://e-hentai.org/g/4117167/74486f0b1e/',
          coverUrl: 'https://ehgt.org/thumb.jpg',
          releaseDate: '2025-11-12',
          language: 'English',
          authors: ['minamoto'],
          tags: ['milf', 'cheating'],
          namespacedTags: {
            male: [],
            female: ['milf', 'cheating'],
            mixed: [],
            other: [],
          },
          identifiers: { ehGalleryId: '4117167', ehGalleryToken: '74486f0b1e' },
        },
      ],
      'Minamoto'
    );
    const artistMergedPassed =
      mergedSample.length === 1 &&
      mergedSample[0].sources.length === 2 &&
      mergedSample[0].identifiers.dlsiteId === 'BJ01067399' &&
      mergedSample[0].identifiers.ehGalleryId === '4117167' &&
      deepEqualField(mergedSample[0].previewTags.slice(0, 3), ['Adult', 'Hentai', 'Doujinshi']);
    const artistResult = {
      id: 'artist-catalog-dedup',
      suite: 'ArtistCatalogAggregator',
      name: 'Merges overlapping DLsite & E-Hentai artist works into one canonical catalog entry',
      input: 'DLsite BJ01067399 + E-Hentai 4117167/74486f0b1e',
      passed: artistMergedPassed,
      durationMs: Number((performance.now() - artistStart).toFixed(3)),
      assertions: [
        {
          field: 'mergedCount',
          expected: 1,
          actual: mergedSample.length,
          passed: mergedSample.length === 1,
        },
        {
          field: 'sources',
          expected: ['dlsite', 'e-hentai'],
          actual: mergedSample[0]?.sources,
          passed: deepEqualField(mergedSample[0]?.sources, ['dlsite', 'e-hentai']),
        },
        {
          field: 'languages',
          expected: ['Japanese', 'English'],
          actual: mergedSample[0]?.languages,
          passed: deepEqualField(mergedSample[0]?.languages, ['Japanese', 'English']),
        },
      ],
    };

    // ChapterResolver series grouping & calendar-year guard case
    const chapterStart = performance.now();
    const yearGuard = parseChapterDescriptor('HOT LIMIT 2020');
    const groupedSample = groupEntriesIntoSeries([
      {
        id: 'RJ100001',
        coreTitleKey: 'core:samplevol1',
        displayTitle: 'Sample Anthology Vol. 1',
        coverUrl: 'https://img.dlsite.jp/ch1.jpg',
        releaseDate: '2024-01-10',
        sources: ['dlsite'],
        languages: ['Japanese'],
        identifiers: { dlsiteId: 'RJ100001' },
        creators: { artists: ['Minamoto'] },
        pageCount: 24,
        previewTags: ['Adult', 'Hentai', 'Doujinshi', 'milf'],
        previewNamespacedTags: { male: [], female: ['milf'], mixed: [], other: [] },
        editions: [],
        resolveInput: 'RJ100001',
      },
      {
        id: 'RJ100002',
        coreTitleKey: 'core:samplevol2',
        displayTitle: 'Sample Anthology Vol. 2',
        coverUrl: 'https://img.dlsite.jp/ch2.jpg',
        releaseDate: '2024-03-15',
        sources: ['dlsite', 'e-hentai'],
        languages: ['Japanese', 'English'],
        identifiers: { dlsiteId: 'RJ100002', ehGalleryId: '999002' },
        creators: { artists: ['Minamoto'] },
        pageCount: 28,
        previewTags: ['Adult', 'Hentai', 'Doujinshi', 'netorare'],
        previewNamespacedTags: { male: [], female: ['netorare'], mixed: [], other: [] },
        editions: [],
        resolveInput: 'RJ100002',
      },
      {
        id: 'RJ100003',
        coreTitleKey: 'core:sampleepilogue',
        displayTitle: 'Sample Anthology Epilogue',
        coverUrl: 'https://img.dlsite.jp/ep.jpg',
        releaseDate: '2024-05-01',
        sources: ['e-hentai'],
        languages: ['English'],
        identifiers: { ehGalleryId: '999003' },
        creators: { artists: ['Minamoto'] },
        pageCount: 16,
        previewTags: ['Adult', 'Hentai', 'Doujinshi', 'full color'],
        previewNamespacedTags: { male: [], female: [], mixed: [], other: ['full color'] },
        editions: [],
        resolveInput: 'https://e-hentai.org/g/999003/abc/',
      },
      {
        id: 'RJ202000',
        coreTitleKey: 'core:hotlimit2020',
        displayTitle: 'HOT LIMIT 2020',
        coverUrl: null,
        releaseDate: '2020-08-01',
        sources: ['dlsite'],
        languages: ['Japanese'],
        identifiers: { dlsiteId: 'RJ202000' },
        creators: { artists: ['Minamoto'] },
        previewTags: ['Adult', 'Hentai', 'Doujinshi'],
        previewNamespacedTags: { male: [], female: [], mixed: [], other: [] },
        editions: [],
        resolveInput: 'RJ202000',
      },
    ]);
    const mainSeries = groupedSample.find((g) => g.isMultiChapter);
    const chapterLabels = mainSeries?.chapters.map((c) => c.chapterLabel) ?? [];
    const chapterPassed =
      groupedSample.length === 2 &&
      Boolean(mainSeries) &&
      mainSeries?.baseTitle === 'Sample Anthology' &&
      mainSeries?.coverUrl === 'https://img.dlsite.jp/ch1.jpg' &&
      mainSeries?.totalPages === 68 &&
      deepEqualField(chapterLabels, ['Ch. 1', 'Ch. 2', 'Epilogue']) &&
      mainSeries?.mergedTags.includes('milf') &&
      mainSeries?.mergedTags.includes('netorare') &&
      mainSeries?.mergedTags.includes('full color') &&
      yearGuard.hasExplicitMarker === false &&
      yearGuard.baseTitle === 'HOT LIMIT 2020';
    const chapterResult = {
      id: 'chapter-resolution-grouping',
      suite: 'ChapterResolver',
      name: 'Groups numbered volumes and epilogues into ordered chapters with Ch. 1 cover and merged tags',
      input: 'Sample Anthology Vol. 1, Vol. 2, Epilogue + HOT LIMIT 2020',
      passed: chapterPassed,
      durationMs: Number((performance.now() - chapterStart).toFixed(3)),
      assertions: [
        {
          field: 'seriesGroups.length',
          expected: 2,
          actual: groupedSample.length,
          passed: groupedSample.length === 2,
        },
        {
          field: 'series.chapters',
          expected: ['Ch. 1', 'Ch. 2', 'Epilogue'],
          actual: chapterLabels,
          passed: deepEqualField(chapterLabels, ['Ch. 1', 'Ch. 2', 'Epilogue']),
        },
        {
          field: 'series.coverUrl',
          expected: 'https://img.dlsite.jp/ch1.jpg',
          actual: mainSeries?.coverUrl,
          passed: mainSeries?.coverUrl === 'https://img.dlsite.jp/ch1.jpg',
        },
        {
          field: 'yearGuard(HOT LIMIT 2020)',
          expected: 'HOT LIMIT 2020 (unmarked)',
          actual: `${yearGuard.baseTitle} (${yearGuard.hasExplicitMarker ? 'marked' : 'unmarked'})`,
          passed: yearGuard.hasExplicitMarker === false && yearGuard.baseTitle === 'HOT LIMIT 2020',
        },
      ],
    };

    // MangaUpdatesSourcer base36 slug decode & description cleanup case
    const muStart = performance.now();
    const decodedMuId = MangaUpdatesSourcer.decodeMangaUpdatesId('njeqwry');
    const cleanedMuDesc = MangaUpdatesSourcer.cleanMangaUpdatesDescription(
      '[b]Plot[/b]: A [i]sample[/i] story.<br />Line two.'
    );
    const muPassed =
      decodedMuId === '51239621230' && cleanedMuDesc === 'Plot: A sample story.\nLine two.';
    const muResult = {
      id: 'mangaupdates-slug-decode',
      suite: 'MangaUpdatesSourcer',
      name: 'Decodes base36 series slugs to numeric IDs and strips BBCode/HTML from descriptions',
      input: 'slug: njeqwry + BBCode description',
      passed: muPassed,
      durationMs: Number((performance.now() - muStart).toFixed(3)),
      assertions: [
        {
          field: 'decodeMangaUpdatesId("njeqwry")',
          expected: '51239621230',
          actual: decodedMuId,
          passed: decodedMuId === '51239621230',
        },
        {
          field: 'cleanMangaUpdatesDescription',
          expected: 'Plot: A sample story.\nLine two.',
          actual: cleanedMuDesc,
          passed: cleanedMuDesc === 'Plot: A sample story.\nLine two.',
        },
      ],
    };

    // NHentaiSourcer v2 tag classification case
    const nhStart = performance.now();
    const nhClassified = NHentaiSourcer.classifyV2Tags([
      { type: 'artist', name: 'minamoto' },
      { type: 'group', name: 'minamoto club' },
      { type: 'parody', name: 'original' },
      { type: 'language', name: 'english' },
      { type: 'tag', name: 'milf' },
      { type: 'tag', name: 'full color' },
      { type: 'tag', name: 'sole male' },
    ]);
    const nhPassed =
      deepEqualField(nhClassified.artists, ['minamoto']) &&
      nhClassified.circle === 'minamoto club' &&
      deepEqualField(nhClassified.parodies, ['original']) &&
      deepEqualField(nhClassified.flatTags, ['milf', 'full color', 'sole male']) &&
      deepEqualField(nhClassified.namespacedTags.female, ['milf']) &&
      deepEqualField(nhClassified.namespacedTags.male, ['sole male']) &&
      deepEqualField(nhClassified.namespacedTags.other, ['full color']);
    const nhResult = {
      id: 'nhentai-v2-tag-classification',
      suite: 'NHentaiSourcer',
      name: 'Classifies nhentai v2 typed tags into artists, circle, parodies, and namespaces',
      input: 'artist:minamoto, group:minamoto club, parody:original, tag:milf, full color, sole male',
      passed: nhPassed,
      durationMs: Number((performance.now() - nhStart).toFixed(3)),
      assertions: [
        {
          field: 'artists',
          expected: ['minamoto'],
          actual: nhClassified.artists,
          passed: deepEqualField(nhClassified.artists, ['minamoto']),
        },
        {
          field: 'flatTags',
          expected: ['milf', 'full color', 'sole male'],
          actual: nhClassified.flatTags,
          passed: deepEqualField(nhClassified.flatTags, ['milf', 'full color', 'sole male']),
        },
        {
          field: 'namespacedTags.female',
          expected: ['milf'],
          actual: nhClassified.namespacedTags.female,
          passed: deepEqualField(nhClassified.namespacedTags.female, ['milf']),
        },
      ],
    };

    // MangaDexSourcer chapter deduplication & English preference case
    const mdxStart = performance.now();
    const mdxChapters = MangaDexSourcer.deduplicateChapters([
      {
        id: 'ch-2-ja',
        attributes: {
          volume: '1',
          chapter: '2',
          title: '第二話',
          translatedLanguage: 'ja',
          pages: 22,
          publishAt: '2024-02-01T00:00:00Z',
        },
      },
      {
        id: 'ch-1-en',
        attributes: {
          volume: '1',
          chapter: '1',
          title: 'First Encounter',
          translatedLanguage: 'en',
          pages: 24,
          publishAt: '2024-01-15T00:00:00Z',
        },
      },
      {
        id: 'ch-2-en',
        attributes: {
          volume: '1',
          chapter: '2',
          title: 'Second Encounter',
          translatedLanguage: 'en',
          pages: 22,
          publishAt: '2024-02-03T00:00:00Z',
        },
      },
    ]);
    const mdxPassed =
      mdxChapters.length === 2 &&
      mdxChapters[0].chapterNumber === '1' &&
      mdxChapters[1].chapterNumber === '2' &&
      mdxChapters[1].language === 'English' &&
      mdxChapters[1].title === 'Second Encounter';
    const mdxResult = {
      id: 'mangadex-chapter-dedup',
      suite: 'MangaDexSourcer',
      name: 'Deduplicates MangaDex chapter feeds with English preference and numeric ordering',
      input: 'Ch. 2 (ja), Ch. 1 (en), Ch. 2 (en)',
      passed: mdxPassed,
      durationMs: Number((performance.now() - mdxStart).toFixed(3)),
      assertions: [
        {
          field: 'chapters.length',
          expected: 2,
          actual: mdxChapters.length,
          passed: mdxChapters.length === 2,
        },
        {
          field: 'chapters[1].title',
          expected: 'Second Encounter',
          actual: mdxChapters[1]?.title,
          passed: mdxChapters[1]?.title === 'Second Encounter',
        },
      ],
    };

    const results = [
      ...parserResults,
      tagResult,
      ehTagResult,
      muResult,
      nhResult,
      mdxResult,
      mdTagResult,
      artistResult,
      chapterResult,
      folderResult,
      prefixResult,
    ];
    const passedCount = results.filter((r) => r.passed).length;
    res.json({
      total: results.length,
      passed: passedCount,
      failed: results.length - passedCount,
      durationMs: Number((performance.now() - suiteStart).toFixed(2)),
      results,
    });
  });

  // ---------------------------------------------------------------------------
  // Workstream A7 / B5 / B7 / C8 / C11: Quality, Source Health & Local FTS5 Search
  // ---------------------------------------------------------------------------

  app.get('/api/system/quality', (_req: Request, res: Response) => {
    const corpusPath = path.resolve('data', 'eval', 'labels.json');
    const loadedCorpus = loadLabeledCorpusFile(corpusPath);
    const evalPairs =
      loadedCorpus && loadedCorpus.pairs.length > 0
        ? loadedCorpus.pairs
        : buildSeedLabeledPairs();
    const evalReport = evaluateLinkerCorpus(evalPairs);

    const activeDb = getActiveHubDb();
    res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      politeMode: sharedAdaptiveHostLimiter.isPoliteMode(),
      sources: sharedSourceRegistry.getHealthReports(),
      cache: sharedResponseCache.getStats(),
      singleFlight: sharedSingleFlight.getStats(),
      database: activeDb.getStats(),
      recentParseIssues: getRecentParseIssues(25),
      unmappedTags: activeDb.listTopUnmappedTags(25),
      linkerEval: {
        totalPairs: evalReport.pairwise.total,
        precision: evalReport.pairwise.precision,
        recall: evalReport.pairwise.recall,
        f1: evalReport.pairwise.f1,
        wrongMerges: evalReport.pairwise.wrongMerges,
        borderlineRate: evalReport.pairwise.borderlineRate,
        bcubedF1: evalReport.bcubed.f1,
      },
    });
  });

  app.patch('/api/system/sources/:id/policy', jsonSmall, (req: Request, res: Response) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id.trim().toLowerCase() : '';
    const plugin = sharedSourceRegistry.getPlugin(rawId);
    if (!plugin) {
      res.status(404).json({ ok: false, error: `Unknown source plugin "${rawId}".` });
      return;
    }

    const patch: { enabled?: boolean; minDelayMs?: number; maxConcurrency?: number } = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.minDelayMs === 'number' && Number.isFinite(req.body.minDelayMs)) {
      patch.minDelayMs = req.body.minDelayMs;
    }
    if (typeof req.body?.maxConcurrency === 'number' && Number.isFinite(req.body.maxConcurrency)) {
      patch.maxConcurrency = req.body.maxConcurrency;
    }

    const policy = sharedSourceRegistry.updatePolicy(plugin.id, patch);
    res.json({
      ok: true,
      sourceId: plugin.id,
      policy,
      sources: sharedSourceRegistry.getHealthReports(),
    });
  });

  app.post('/api/system/polite-mode', jsonSmall, (req: Request, res: Response) => {
    const enabled = Boolean(req.body?.enabled);
    sharedAdaptiveHostLimiter.setPoliteMode(enabled);
    res.json({
      ok: true,
      politeMode: sharedAdaptiveHostLimiter.isPoliteMode(),
    });
  });

  app.post('/api/system/db/backup', jsonSmall, (_req: Request, res: Response) => {
    try {
      const activeDb = getActiveHubDb();
      const backupPath = activeDb.createRollingBackup();
      const integrity = activeDb.checkIntegrity();
      res.json({
        ok: true,
        backupCreated: Boolean(backupPath),
        backupName: backupPath ? path.basename(backupPath) : null,
        integrityOk: integrity.ok,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Database backup failed.',
      });
    }
  });

  app.get('/api/search/local', (req: Request, res: Response) => {
    const searchIndex = getActiveSearchIndex();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawLimit = Number(req.query.limit ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 30;
    if (!q) {
      res.json({ ok: true, query: '', totalIndexed: searchIndex.countIndexed(), hits: [] });
      return;
    }
    const hits = searchIndex.search(q, limit);
    res.json({
      ok: true,
      query: q,
      totalIndexed: searchIndex.countIndexed(),
      hits,
    });
  });

  // Consistent JSON error responses for malformed JSON or oversized payloads
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err || typeof err !== 'object') {
      next(err);
      return;
    }
    const statusErr = err as { status?: number; statusCode?: number; type?: string; message?: string };
    const status = statusErr.status ?? statusErr.statusCode;
    if (status === 413 || statusErr.type === 'entity.too.large') {
      res.status(413).json({
        ok: false,
        error: 'Request body exceeds the maximum allowed payload size for this endpoint.',
      });
      return;
    }
    if (status === 400 && statusErr.type === 'entity.parse.failed') {
      res.status(400).json({
        ok: false,
        error: 'Malformed JSON request body.',
      });
      return;
    }
    next(err);
  });

  return app;
}

async function startServer() {
  const parsedPort = Number(process.env.PORT);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
  const host = resolveBindHost();
  const bindSecurity = assertSafeBindConfig(host);

  const resolvedDataDir = process.env.MMH_DATA_DIR?.trim()
    ? path.resolve(process.env.MMH_DATA_DIR.trim())
    : undefined;
  const hubDb = getSharedHubDatabase();
  master.setTelemetryDb(hubDb);
  try {
    migrateLegacyJsonToSqlite(hubDb, resolvedDataDir ? { dataDir: resolvedDataDir } : undefined);
  } catch (err) {
    console.warn('Legacy JSON->SQLite migration skipped:', err instanceof Error ? err.message : err);
  }

  const app = createApiApp({
    dataDir: resolvedDataDir,
    hubDb,
    security: {
      sessionSecret: bindSecurity.sessionSecret,
    },
  });
  const httpServer = http.createServer(app);
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (Boolean(process.env.K_SERVICE) && process.env.NODE_ENV !== 'development');
  const distPath = path.resolve(__dirname, 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const serveStaticDist = isProd && fs.existsSync(distIndexPath);
  let viteServer: { close: () => Promise<void> } | null = null;

  if (!serveStaticDist) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : { server: httpServer },
        ...(disableHmr ? { ws: false as const } : {}),
        watch: disableHmr
          ? null
          : {
              ignored: [
                '**/data/**',
                '**/.cache/**',
                '**/dist/**',
                '**/*.tmp.*',
              ],
            },
      },
      appType: 'spa',
    });
    viteServer = vite;
    if (disableHmr) {
      const noWsViteClientJs = [
        'const sheetsMap = new Map();',
        'const linkSheetsMap = new Map();',
        'if (typeof document !== "undefined") {',
        '  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => sheetsMap.set(el.getAttribute("data-vite-dev-id"), el));',
        '  document.querySelectorAll(\'link[rel="stylesheet"][data-vite-dev-id]\').forEach((el) => linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el));',
        '}',
        'let lastInsertedStyle;',
        'function updateStyle(id, content) {',
        '  if (linkSheetsMap.has(id)) return;',
        '  let style = sheetsMap.get(id);',
        '  if (!style) {',
        '    style = document.createElement("style");',
        '    style.setAttribute("type", "text/css");',
        '    style.setAttribute("data-vite-dev-id", id);',
        '    style.textContent = content;',
        '    if (!lastInsertedStyle) {',
        '      document.head.appendChild(style);',
        '      setTimeout(() => { lastInsertedStyle = undefined; }, 0);',
        '    } else {',
        '      lastInsertedStyle.insertAdjacentElement("afterend", style);',
        '    }',
        '    lastInsertedStyle = style;',
        '  } else if (style.textContent !== content) {',
        '    style.textContent = content;',
        '  }',
        '  sheetsMap.set(id, style);',
        '}',
        'function removeStyle(id) {',
        '  if (linkSheetsMap.has(id)) {',
        '    document.querySelectorAll(`link[rel="stylesheet"][data-vite-dev-id="${CSS.escape(id)}"]`).forEach((el) => el.remove());',
        '    linkSheetsMap.delete(id);',
        '  }',
        '  const style = sheetsMap.get(id);',
        '  if (style) { document.head.removeChild(style); sheetsMap.delete(id); }',
        '}',
        'function createHotContext() {',
        '  return { data: {}, accept() {}, acceptExports() {}, dispose() {}, prune() {}, decline() {}, invalidate() {}, on() {}, off() {}, send() {} };',
        '}',
        'function injectQuery(url, queryToInject) {',
        '  if (url[0] !== "." && url[0] !== "/") return url;',
        '  const pathname = url.replace(/[?#].*$/, "");',
        '  const { search, hash } = new URL(url, "http://vite.dev");',
        '  return `${pathname}?${queryToInject}${search ? "&" + search.slice(1) : ""}${hash || ""}`;',
        '}',
        'class ErrorOverlay extends HTMLElement {}',
        'export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };',
      ].join('\n');

      app.get('/@vite/client', (_req: Request, res: Response) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(noWsViteClientJs);
      });
    }
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).send('Build output is regenerating. Please refresh in a moment.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndexPath, (err) => {
        if (err && !res.headersSent) {
          res.status(503).send('Unable to load application shell. Please refresh in a moment.');
        }
      });
    });
  }

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Port ${port} is already in use on ${host}. Stop the other process or set a different PORT in .env (e.g. PORT=3001).`
      );
    } else if (err.code === 'EACCES') {
      console.error(
        `Permission denied binding to ${host}:${port}. Use a port >= 1024 in .env (e.g. PORT=3000).`
      );
    } else {
      console.error('HTTP server error:', err);
    }
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}, shutting down Manga Metadata Hub...`);
    const forceExitTimer = setTimeout(() => {
      process.exit(1);
    }, 5000);
    forceExitTimer.unref();

    void (async () => {
      try {
        if (viteServer) {
          await viteServer.close();
        }
      } catch (err) {
        console.error('Error closing Vite dev server:', err);
      }
      httpServer.close(() => {
        try {
          closeSharedHubDatabase();
        } catch {
          // ignore close error on shutdown
        }
        clearTimeout(forceExitTimer);
        process.exit(0);
      });
    })();
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  httpServer.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
    const modeLabel = serveStaticDist ? 'production (dist)' : 'development (Vite middleware)';
    const mdStatus = mangaDotClient.getStatus();
    const trStatus = synopsisTranslator.getStatus();

    console.log(`Manga Metadata Hub running in ${modeLabel}`);
    console.log(`  Local URL:  http://${displayHost}:${port}`);
    console.log(
      `  Bind:       ${host}:${port} (${
        bindSecurity.sessionSecret
          ? 'session-secret protected'
          : bindSecurity.isLoopback
            ? 'loopback-only'
            : 'managed Cloud Run ingress'
      })`
    );
    console.log(
      `  MangaDot:   ${
        mdStatus.configured
          ? `configured (${mdStatus.authMode})`
          : 'not configured (set MANGADOT_UPLOAD_TOKEN in .env for live publishing)'
      }`
    );
    console.log(`  Translator: ${trStatus.model} (cache: ${trStatus.cacheDir})`);

    // Pre-warm local ONNX JP->EN translator asynchronously without blocking HTTP readiness
    void synopsisTranslator.warmup();
  });
}

if (process.env.MMH_SKIP_SERVER_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
