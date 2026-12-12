# AGENTS.md — Manga Metadata Hub Engineering & Architecture Manual

This document is the authoritative engineering reference for AI coding agents and contributors working in **Manga Metadata Hub** (`manga-metadata-hub`). Read the **Non-Negotiable Invariants** and **Verification Workflow** before modifying any file.

For deeper domain specifications, see:
- [`docs/architecture.md`](./docs/architecture.md) — End-to-end metadata synthesis, local ONNX translation, provenance, and missing-info auditing
- [`docs/api-reference.md`](./docs/api-reference.md) — Complete Express `/api/*` HTTP endpoint catalog, payloads, limits, and polling contracts
- [`docs/mangadot-upload-protocol.md`](./docs/mangadot-upload-protocol.md) — MangaDot authentication, `.cbz` synthesis, TUS 1.0.0 upload lifecycle, and 8-way concurrent batch queue
- [`docs/sourcers-parsers-testing.md`](./docs/sourcers-parsers-testing.md) — Title parser grammar, scanlator inference heuristics, sourcer policies, and unit testing guide

---

## 1. Runtime & Technology Stack

- **Runtime**: Node.js `>= 22.14.0` (LTS 22 pinned in `.nvmrc`), native ES Modules (`"type": "module"`).
- **Backend**: Express 4 (`server.ts`) running directly on Node 22 (`node server.ts`) or via `tsx` in development (`npm run dev`), mounting Vite 8 in `middlewareMode` during development and serving `dist/` statically in production.
- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`) + Lucide icons (`lucide-react`) + Motion (`motion`).
- **Local ML Translation**: `@huggingface/transformers` running quantized `Xenova/opus-mt-ja-en` locally in-process via ONNX Runtime, cached under `.cache/models/`.
- **Archive & Scraping Tooling**: `yauzl` (random-access ZIP/CBZ inspection), custom PKZIP 2.0 STORE builder (`ChapterStitcher.ts`), `cheerio` (HTML parsing), `UnifiedHttpClient` (native Node `fetch`), `dotenv`.
- **Testing**: Node built-in test runner (`node --import tsx --test "src/tests/*.test.ts"`, currently 99 passing tests across 10 test suites) plus an in-app diagnostics endpoint (`GET /api/tests`).

---

## 2. Essential Commands & Verification Workflow

Always run these verification steps before completing any code change:

```bash
npm run lint         # TypeScript strict check (tsc --noEmit) — must exit 0
npm test             # Full Node unit test suite (all src/tests/*.test.ts) — must pass 100%
npm run build        # Vite production bundle into dist/ — must succeed cleanly
```

Local run & utility commands:

```bash
npm run dev          # Express + Vite dev middleware on http://localhost:3000
npm run start:prod   # Cross-platform production server (serves dist/ with NODE_ENV=production)
npm start            # Direct `node server.ts` (uses Vite middleware unless NODE_ENV=production + dist/index.html)
npm run cli -- "<title or archive.cbz>"   # Standalone CLI metadata resolver (src/index.ts)
npm run clean        # Cross-platform removal of dist/ and server.js
```

> **Cross-platform rule**: Every npm script and filesystem operation must work on macOS, Linux, and Windows (`cmd.exe` and PowerShell). Never use Unix-only commands (`rm -rf`), unquoted shell globs in `package.json` scripts, or hardcoded `/tmp` paths. Always use `node:path` and `node:fs`.

---

## 3. Non-Negotiable Invariants & Guardrails

Violating any rule below introduces a high-severity regression:

1. **Native Node 22 ESM `.ts` Import Extensions on Backend**:
   - `server.ts`, `src/index.ts`, `src/core/*`, and `src/modules/*` are executed directly by Node 22 (`node server.ts`) without a bundler.
   - **Every relative import** in server/core/module/test files **must include the explicit `.ts` extension** (e.g., `import { MasterClient } from './src/core/MasterClient.ts';`). Extensionless imports work in Vite/React (`src/components/*`, `src/App.tsx`) and `tsx`, but will crash `npm start` / `npm run start:prod`.
2. **MangaDex Strictly Excluded from Description Creation**:
   - MangaDex descriptions typically contain release/chapter notes rather than story summaries.
   - `MasterClient.synthesizeWithContext()` and `ChapterResolver.buildSeriesCanonicalMetadata()` **must never** pick `mangadex` as a description source. DLsite always has top description priority, followed by other non-MangaDex sources (e.g., MangaUpdates). If no non-MangaDex description exists, leave the summary blank.
3. **100% Local ONNX JP→EN Synopsis Translation**:
   - `SynopsisTranslator` runs **locally in-process** using `@huggingface/transformers` (`Xenova/opus-mt-ja-en`, cached in `.cache/models/`).
   - Never replace it with an online translation API or external LLM service.
   - Preserve multi-line/multi-paragraph structure (`\n` and bullet prefixes) and keep chunks `<= 180` characters (`MAX_CHUNK_CHARS`) so MarianMT's 512-token context window never truncates long descriptions.
   - If `descriptionEnglish` still contains CJK characters (`[\u3040-\u30ff\u4e00-\u9faf]`), `MasterClient.ensureEnglishDescription()` must re-translate it.
4. **Missing-Information Audit Rules (`MissingInfoAuditor`)**:
   - Audited fields are strictly: `title`, `source`, `scanlator`, `description`, `cover`, `creators`, `tags`.
   - **Never flag release date (`date`) as missing info** — MangaDot does not require publication dates.
   - Japanese raw chapters (`language === 'ja'`) are exempt from missing-scanlator warnings.
   - Uninferrable scanlators on non-Japanese chapters must remain blank with a needs-review indicator (never invent placeholder group names).
5. **MangaDot Live Uploads API Compliance**:
   - Chapter uploads **must** follow MangaDot's official 3-stage TUS 1.0.0 flow in `MangaDotClient.uploadChapter()`:
     1. Build a deterministic PKZIP 2.0 STORE `.cbz` archive (`ChapterStitcher.buildCbzArchive()`).
     2. `POST /api/uploads/batch/init` (JSON metadata including `manga_id`, `language`, `group_ids`, `type`, `chapters`, optional `scanlator_name`).
     3. `POST /api/tus/` (`Tus-Resumable: 1.0.0`, `Upload-Length`, base64 `Upload-Metadata`) -> stream 20 MB chunks via `PATCH <Location>` (`Content-Type: application/offset+octet-stream`, `Upload-Offset`) with `HEAD` offset recovery on transient `429`/`5xx` failures -> `POST /api/uploads/batch/{batchId}/complete`.
   - `409 Conflict` / duplicate responses must return immediately (`duplicate: true`) without retrying.
   - TUS `Location` headers must be validated via `resolveTrustedMangaDotUrl()` (`https:` + `mangadot.net` only).
6. **Concurrent Catalog Batch Upload Bounds**:
   - `CatalogBatchManager` defaults to and caps concurrency at **8** simultaneous uploads (`DEFAULT_CATALOG_BATCH_CONCURRENCY = 8`, `MAX_CATALOG_BATCH_CONCURRENCY = 8`, `MAX_CATALOG_BATCH_ITEMS = 100`).
   - Retries must be **idempotent**: if an item already created a `mangaId`, retrying switches to `existing-id` / `retryFailedChapters` so duplicate titles are never created on MangaDot.
7. **Server-Side Secret Isolation & SSRF Guards**:
   - All credentials (`MANGADOT_UPLOAD_TOKEN`, `MANGADOT_COOKIES`, `NHENTAI_API_KEY`, `EHENTAI_COOKIES`) are read strictly server-side from `process.env`. Never expose them to React or prefix them with `VITE_`.
   - Server-side cover fetching (`MangaDotClient`) is restricted to `ALLOWED_COVER_HOST_PATTERNS` (HTTPS only, redirect re-validated, 10 MB cap).
   - Server-side gallery acquisition (`AcquisitionEngine`) is restricted to `ALLOWED_ACQUISITION_HOST_PATTERNS` and blocks loopback/private/link-local hosts via `isPrivateOrBlockedHost()`.
8. **Express / Vite Serving Invariant**:
   - In `server.ts`, `isProd` must remain:
     `process.env.NODE_ENV === 'production' || (Boolean(process.env.K_SERVICE) && process.env.NODE_ENV !== 'development')`
   - Static serving must check `fs.existsSync(distIndexPath)` (not just `distPath`) and guard `res.sendFile()` against transient `ENOENT` during rebuilds.
   - Never mount Express inside `vite.config.ts`; Express in `server.ts` always owns the HTTP server and mounts `vite.middlewares` in dev.
   - Keep default `PORT = 3000` and default `HOST = '127.0.0.1'` locally (`0.0.0.0` only under managed `K_SERVICE` or when `MMH_SESSION_SECRET` is configured). Enforce `Host`/`Origin` validation via `createRequestSecurityMiddleware`.
9. **MangaDot Tag Allowlist & Hentai Defaults**:
   - Only tags present in `MANGADOT_ALLOWED_TAGS` may be submitted in `draft.genres`.
   - Non-all-ages/hentai entries prepend `['Adult', 'Hentai', 'Doujinshi']` (`MANGADOT_BASE_GENRES`) to merged flat tags.
10. **No Half-Wired Migrations**:
   - **A module is not done until production code calls it and the thing it replaces is deleted.** Do not leave parallel legacy and replacement layers alive side-by-side without wiring the new layer and removing the old one.

---

## 4. Module-by-Module Deep-Dive Reference

### 4.1 Core Orchestration (`src/core/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/core/MasterClient.ts` | Central metadata orchestrator (`MasterClient`). Entry points: `process(rawInput, opts)`, `processFile(filePath)`, `processBuffer(filename, buffer)`. Executes registered `ISourcerModule`s concurrently via `Promise.allSettled()`, sorts matches strictly by provider priority (`1..5`) then confidence, merges identifiers/creators/altTitles (cap 25)/tags/namespaces/series/relatedWorks/externalChapters, applies MangaDex description exclusion, invokes `ITranslatorModule` when English summary is missing or contains CJK, and appends `description.formatted` via `buildFormattedDescription()`. |
| `src/core/types.ts` | Canonical domain interfaces shared across backend and frontend: `CatalogSourceName`, `ParsedQuery`, `NamespacedTags`, `InternalChapter`, `ExternalChapter`, `RelatedWork`, `SeriesContext`, `SourcerResult`, `SourcerExecutionRecord`, `CanonicalMetadata`, `IParserModule`, `ISourcerModule`, `ITranslatorModule`, `ArtistCatalogListing`, `ArtistCatalogEntry`, `ArtistSeriesGroup`, `ResolvedChapterItem`, `ArtistCatalogResponse`. |

### 4.2 Parsers & Scanlator Inference (`src/modules/parsers/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/modules/parsers/TitleParser.ts` | Implements `IParserModule` (`name = 'default-title-parser'`). Extracts structured tokens from raw filenames, Windows/POSIX paths, and site URLs: DLsite work codes (`RJ`/`BJ`/`VJ`), E-Hentai gallery ID + 10-char hex token, MangaUpdates numeric ID or base36 slug, nhentai ID (`nhentai.net/g/...` or `nh:...`), MangaDex UUID, leading `(Event)` conventions, `[Circle (Artist)]` or `[Artist]`, trailing `(Parody)` hints, language markers, and format flags (`Digital`, `Decensored`, etc.), yielding a clean searchable `cleanTitle`. |
| `src/modules/parsers/ScanlatorInferrer.ts` | Deterministic per-chapter scanlator group inference (`inferScanlator()`, `formatScanlatorSourceLabel()`). Inspects gallery titles, CBZ internal chapter folders, CBZ filenames, secondary titles, and uploader usernames in priority order: (1) explicit credits (`Translated by ...`, `TL: ...`), (2) curly braces `{Group}`, (3) known official publishers (`FAKKU`, `Irodori Comics`, `J18 Publishing`, `Project-H`, `Denpa`, `KUMA`, `2D Market`, `Ghost Ship`, `Seven Seas`, `MangaGamer`, `Kaiten Books`, `DLsite Official`, `H-Market`, `HentaiNexus`, `Koharu`, `Anchira`), (4) non-leading square brackets `[Group]` (higher confidence after language tags), (5) non-ignored uploader username fallback (disabled for Japanese raws and `(Disowned)`/generic uploaders). Filters out known artists, circles, tags, magazines, conventions, languages, and format flags. Returns `inferredName = undefined` when confidence is low so the UI displays a needs-review warning. |

### 4.3 Multi-Source Connectors (`src/modules/sourcers/`)

Sourcers execute concurrently and synthesize in strict ascending `priority` order:

| Priority | Module | Strategy, Rate Limit & Special Rules |
| --- | --- | --- |
| `1` | `DLsiteSourcer.ts` | Highest-trust canonical metadata & synopsis source. Supports direct `RJ`/`BJ`/`VJ` code lookup and keyword search. `extractDLsiteProductSummary()` collects **all** sibling `.work_parts_area` blocks and modern `section.c-productContent` blocks without truncating after the first line. `selectDLsiteEnglishDescription()` rejects 1-line truncated `enData.intro_s` teasers whenever a fuller multi-line Japanese description exists so the local translator translates the full synopsis. Configured in `server.ts` with `minDelayMs: 800, timeoutMs: 12000`. |
| `2` | `EHentaiSourcer.ts` | Resolves direct `/g/<id>/<token>/` URLs via E-Hentai `gdata` API and searches public E-Hentai listings. Classifies namespaced tags (`male`, `female`, `mixed`, `other`, `parody`, `artist`, `group`, `language`) via `ClassifiedEHTags`. Uses optional `EHENTAI_COOKIES` server-side. Configured with `minDelayMs: 1500, timeoutMs: 12000`. |
| `3` | `MangaUpdatesSourcer.ts` | Uses MangaUpdates v1 REST API. Supports direct numeric IDs and base36 slugs (`decodeMangaUpdatesId()`), fuzzy title scoring (`scoreMangaUpdatesTitle()`), BBCode/HTML synopsis cleanup (`cleanMangaUpdatesDescription()`), and author catalog discovery. Configured with `minDelayMs: 500, timeoutMs: 12000`. |
| `4` | `NHentaiSourcer.ts` | Uses nhentai API v2 (optional `NHENTAI_API_KEY` Bearer/header for higher rate limits). Supports direct gallery IDs and fuzzy title scoring (`scoreNHentaiTitle()`). Provides artist/group catalog pagination and tag extraction. Configured with `minDelayMs: 1200, timeoutMs: 12000`. |
| `5` | `MangaDexSourcer.ts` | Uses MangaDex v5 API (`api.mangadex.org`). Supports direct UUID lookup, title search (`scoreMangaDexTitle()`), author/artist works discovery, and indexed external chapter feed (`MdFeedChapterEntity`). **Never used for description synthesis** (filtered out in `MasterClient` and `ChapterResolver`). Configured with `minDelayMs: 350, timeoutMs: 12000`. |

### 4.4 Normalizers & Archive Inspector (`src/modules/normalizers/`, `src/modules/inspectors/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/modules/normalizers/TagNormalizer.ts` | Maps Japanese DLsite/doujin tags to canonical lowercase English tags using a built-in dictionary (`TagNormalizer.normalize()`, `TagNormalizer.getDictionary()`, `TagNormalizer.getDictionarySize()`), passes through clean ASCII tags, and infers namespace buckets (`male` / `female` / `mixed` / `other`) via `TagNormalizer.inferNamespace()`. |
| `src/modules/normalizers/SynopsisTranslator.ts` | Implements `ITranslatorModule` (`name = 'local-onnx-translator'`). Loads `@huggingface/transformers` translation pipeline (`Xenova/opus-mt-ja-en`, overridable via `LOCAL_TRANSLATOR_MODEL` / `LOCAL_TRANSLATOR_CACHE_DIR`). Preserves blank lines and bullet prefixes, splits long Japanese lines via `splitJapaneseLineIntoChunks()` at `<= 180` chars on sentence (`。！？!?…`) and clause (`、,`) boundaries, maintains an in-memory LRU-style cache (cap 500 entries), supports `warmup()` on server boot, and accepts an injectable `runner` for deterministic offline unit tests. |
| `src/modules/inspectors/ArchiveInspector.ts` | Random-access `.cbz`/`.zip` inspection via `yauzl` (`inspectArchive(filePath)`, `inspectBuffer(buffer)`, `segmentEntries(paths)`). Detects internal chapter boundaries from subfolder paths and filename chapter numbering without extracting full image payloads to disk. |

### 4.5 Aggregators (`src/modules/aggregators/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/modules/aggregators/ArtistCatalogAggregator.ts` | Queries all 5 sourcers concurrently for an `artist` or `circle` query, performs alias cross-discovery (`detectedAliases`), deduplicates cross-site editions via `normalizeCoreTitle()` and `cleanDisplayTitle()`, merges preview tags & identifiers into `ArtistCatalogEntry[]`, groups multi-chapter series via `ChapterResolver`, and returns unified pagination cursors (`dlsitePage`, `ehNext`, `nhPage`, `mdOffset`). |
| `src/modules/aggregators/ChapterResolver.ts` | Parses chapter/volume/part/prologue/epilogue/omake markers (`parseChapterDescriptor()`), groups related `ArtistCatalogEntry` items into ordered `ArtistSeriesGroup[]` with manual merge/split override support (`groupEntriesIntoSeries()`), and synthesizes multi-chapter canonical metadata (`buildSeriesCanonicalMetadata()`, strictly enforcing MangaDex description exclusion). |

### 4.6 Upload Pipeline & Missing-Info Auditing (`src/modules/pipeline/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/modules/pipeline/AcquisitionEngine.ts` | Probes (`probeUrl()`) and acquires ordered page buffers from 5 source types: `nhentai`, `e-hentai`, `asmhentai`, `hitomi`, and `local-cbz`. Enforces strict SSRF allowlist (`ALLOWED_ACQUISITION_HOST_PATTERNS`, `isPrivateOrBlockedHost()`), image MIME validation, safety caps (`MAX_PAGES_PER_CHAPTER = 400`, `MAX_IMAGE_BYTES = 15 MB`, `MAX_CHAPTER_BYTES = 120 MB`), Hitomi `gg.js` subdomain resolution (`parseHitomiGgScript()`, `buildHitomiImageUrls()`), ASMHentai HTML scraping (`parseASMHentaiGalleryHtml()`), and in-memory local `.cbz` staging (`stageLocalCbz()`, 30-min TTL, 80 MB total staged pool). Automatically runs `inferScanlator()` during probe/staging. |
| `src/modules/pipeline/ChapterStitcher.ts` | Concatenates multi-segment page streams into continuous zero-padded filenames (`001.jpg`, `002.webp`, ...) via `stitchSegmentPages()` (enforcing 400-page / 120 MB caps), and packages pages into a deterministic PKZIP 2.0 STORE (method 0, IEEE 802.3 CRC-32, UTF-8 bit flag, fixed DOS timestamp) `.cbz` Buffer via `buildCbzArchive()`. |
| `src/modules/pipeline/PipelineOrchestrator.ts` | Stateful single-title background job runner (`startJob()`, `getJob()`, `waitForJob()`, `cancelJob()`, `retryFailedChapters()`). Manages entry creation (`create-new`) or existing manga attachment (`existing-id`), then iterates chapters through `acquiring` -> `stitching` -> `uploading` -> `uploaded`/`failed`/`cancelled`. Uses `AbortController` for clean cancellation, notifies observers (`PipelineJobObserver`) for `CatalogBatchManager`, and prunes completed jobs after 60 minutes. |
| `src/modules/pipeline/CatalogBatchManager.ts` | Bounded concurrent worker pool (`DEFAULT_CATALOG_BATCH_CONCURRENCY = 8`, `MAX_CATALOG_BATCH_CONCURRENCY = 8`, `MAX_CATALOG_BATCH_ITEMS = 100`) for uploading multiple Artist Catalog works simultaneously. Optionally hydrates DLsite-prioritized metadata + local English translation (`hydrateDraftIfNeeded()`) before launching each `PipelineOrchestrator` job. Supports batch-level or single-item cancellation (`cancelBatch(batchId, onlyItemId?)`) and idempotent retries (`retryFailedItems()`) that reuse already-created `mangaId`s. |
| `src/modules/pipeline/MissingInfoAuditor.ts` | Deterministic missing-info auditing across single catalog entries (`auditCatalogEntryMissingInfo()`), grouped series (`auditSeriesMissingInfo()`), individual chapter rows (`auditChapterMissingFields()`), and the live workbench (`auditWorkbenchMissingInfo()`). Audited kinds: `'title' \| 'source' \| 'scanlator' \| 'description' \| 'cover' \| 'creators' \| 'tags'` (**never** release date). Separates narrative summary from Mihon/Source footers via `extractDescriptionSummary()` and flags untranslated CJK descriptions. |
| `src/modules/pipeline/types.ts` | Shared TypeScript interfaces for acquisition probes, chapter drafts, pipeline job states, and catalog batch states. |

### 4.7 MangaDot Publishers (`src/modules/publishers/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `src/modules/publishers/MangaDotClient.ts` | Server-side HTTP client for `https://mangadot.net`. Exposes `getStatus()`, `validateDraft()`, `createEntry()`, `searchExistingTitles()`, `uploadChapter()`, and `encodeTusMetadata()`. Supports `MANGADOT_UPLOAD_TOKEN` (`Authorization: Bearer ...` or `MANGADOT_AUTH_HEADER`) and fallback `MANGADOT_COOKIES` (auto-extracts `csrf_token*` into `X-CSRF-Token` / `MANGADOT_CSRF_HEADER`). Validates cover URLs against `ALLOWED_COVER_HOST_PATTERNS` (including redirect target), packages chapters via `buildCbzArchive()`, and implements MangaDot's 3-stage TUS 1.0.0 upload protocol (20 MB chunks, 900 MB cap, `HEAD` offset recovery, `409` duplicate short-circuit). |
| `src/modules/publishers/MangaDotTagMapper.ts` | Canonical `MANGADOT_ALLOWED_TAGS` allowlist, status/country enums (`MANGADOT_STATUS_OPTIONS`, `MANGADOT_COUNTRY_OPTIONS`), `filterMangaDotTags()`, `sanitizeAllowlistedGenres()`, `buildAllowedSourcesBlock()`, `buildMihonNamespacedTagsTable()`, `buildFormattedDescription()`, `buildMangaDotDraftFromMetadata()`, and `buildMangaDotFormFields()`. |

### 4.8 Server, CLI & Frontend (`server.ts`, `src/index.ts`, `src/App.tsx`, `src/ui/`, `src/state/`, `src/shell/`, `src/features/`, `src/components/`)

| Module | Responsibility & Key Contracts |
| --- | --- |
| `server.ts` | Single Express entry point (24+ `/api/*` endpoints + Vite dev middleware / static `dist/` SPA fallback). Handles per-route JSON size limits, binary `.cbz` raw uploads (`25 MB` cap), configurable `HOST`/`PORT`, `EADDRINUSE`/`EACCES` diagnostics, `SIGINT`/`SIGTERM` graceful shutdown, and non-blocking `synopsisTranslator.warmup()`. |
| `src/index.ts` | Standalone CLI entry point (`npm run cli -- "<input>"` or `node src/index.ts "<input>"`). Registers all 5 sourcers + local `SynopsisTranslator`, detects local `.cbz`/`.zip` paths vs title strings, and prints canonical JSON to stdout. |
| `src/App.tsx` | Top-level SPA root wrapping `<WorkbenchProvider><AppShell><WorkspaceDocuments /></AppShell></WorkbenchProvider>`. Keeps all open workspace tabs mounted via CSS `hidden` toggling so active searches, drafts, and jobs persist across tab switches. |
| `src/ui/*` | Reusable semantic-token design primitives (`Button`, `IconButton`, `SegmentedControl`, `Field`, `Input`, `Select`, `Textarea`, `CopyButton`, `Badge`, `StatusDot`, `Chip`, `EmptyState`, `Skeleton`, `ErrorBanner`, `Panel`, `Section`, `Toolbar`, `SelectionBar`, `Tabs`, `Modal`, `ConfirmDialog`, `SidePanel`, `Popover`, `DataTable`, `SplitPane`, `ResizeHandle`). All modals/drawers route through `src/ui/Overlay.tsx`. Self-hosted fonts (`@fontsource-variable/dm-sans` + `@fontsource-variable/jetbrains-mono`) and semantic CSS tokens in `src/index.css`. |
| `src/state/*` | Central workbench state (`WorkbenchContext.tsx`, `settings.ts`, `jobsTypes.ts`) managing multi-tab documents, Light/Dark/Auto theme, `compact`/`default`/`comfortable` density, persistent layout widths, memory-only session `uploadToken`, unified background jobs registry, activity log, problems list, toasts, and lookup/artist/draft history. |
| `src/shell/*` | IDE-style workbench frame (`AppShell`, `ActivityRail`, `SidePanel`, `WorkspaceTabs`, `DetailsPanel`, `BottomDock`, `StatusBar`, `SettingsDialog`). All capabilities are accessible via visible click/tap controls (zero keyboard shortcuts). Session upload token lives exclusively in `SettingsDialog` → Connections. |
| `src/features/catalog/*` | Decomposed multi-tab Artist/Circle Catalog workspace (`CatalogTab`, `CatalogToolbar`, `CatalogFilterBar`, `CatalogTable`, `CatalogDetailsContent`, `useCatalogCuration`, `useCatalogJobs`, `catalogUtils`). Defaults to a dense sortable/resizable `DataTable` with Grid/Compact alternatives, always-on `SelectionBar`, single `commitCuration` undo/redo choke point, Publish Gate modal, and right-hand `DetailsPanel` keeping Preflight Check, Find Related Series, Bundles, and Chapter Covers strictly in the `Draft & Upload` tab. |
| `src/features/compose/*` | Unified single-title upload & metadata-only entry composer (`ComposeTab`, `PublishSummaryRail`, `TagAllowlistPicker`) with 4-step clickable stepper, inline MangaDot duplicate search, per-draft `localStorage` persistence, and sticky live readiness/publish rail. |
| `src/features/resolve/*` | Unified single-title & bulk metadata resolver (`ResolveTab`) with split-pane layout, per-sourcer status chips, `Overview \| Parse tokens \| Mihon preview \| Canonical JSON \| Sources` views, JSON/CSV export, and direct handoff to Compose or Catalog. |
| `src/features/jobs/*` | Full-screen unified Jobs workspace (`JobsTab`) filtering active, completed, and failed batch uploads, single-title uploads, catalog load-all runs, and local chapter downloads. |
| `src/types/api.ts` | Frontend API response types matching `server.ts` JSON contracts. |
| `src/components/*` | Domain panels and modals (`MangaDotUploadWorkbench`, `MetadataSourcesPanel`, `ChapterTableAndLanesPanel`, `BorderlineLinksReviewPanel`, `CatalogBatchUploadPanel`, `CatalogLocalDownloadBar`, `CatalogLoadAllBar`, `CatalogSeriesCard`, `SeriesPreflightPanel`, `FindRelatedSeriesPanel`, `SeriesBundleStrip`, `SelectiveSourceRegenPanel`, `CurationHistoryPanel`, `PublishGateConfirmModal`, `SeriesUnmergeDialog`, `SeriesMergeWindowModal`, `CompilationSplitModal`, `ArchiveAndTagsView`, `TestRunnerView`, `ArchitectureView`). |

### 4.9 Test Suites (`src/tests/`)

| Test File | Coverage |
| --- | --- |
| `TitleParser.test.ts` & `parserTestCases.ts` | Work codes (`RJ`/`BJ`/`VJ`), E-Hentai/nhentai/MangaUpdates/MangaDex URLs, brackets, conventions, Windows/POSIX paths. |
| `ScanlatorAndDescription.test.ts` | `ScanlatorInferrer` heuristics, DLsite multi-block summary & teaser rejection, MangaDex description exclusion, local ONNX `SynopsisTranslator` chunking & caching. |
| `MangaDot.test.ts` | Tag allowlist mapping, form fields, `buildCbzArchive()` PKZIP CRC-32/EOCD verification, `encodeTusMetadata()`, full `batch/init` -> `TUS POST` -> `TUS PATCH` -> `HEAD` recovery -> `batch/complete` sequence, `409` duplicate handling, and untrusted TUS `Location` rejection. |
| `Pipeline.test.ts` | `AcquisitionEngine` SSRF & Hitomi/ASMHentai parsing, `ChapterStitcher`, `PipelineOrchestrator` cancel/retry, `CatalogBatchManager` 8-way concurrency cap & idempotent retry. |
| `MissingInfoAuditor.test.ts` | Entry, series, chapter, and workbench missing-info audits, Japanese raw scanlator exemption, untranslated CJK detection, and verification that release date is never flagged. |
| `ArtistCatalog.test.ts` & `ChapterResolver.test.ts` | Cross-site deduplication, alias discovery, series grouping, prologue/epilogue/omake sorting, manual overrides. |
| `EHentaiSourcer.test.ts`, `NewSourcers.test.ts`, `ArchiveAndTag.test.ts` | E-Hentai tag classification, MangaUpdates/nhentai/MangaDex scoring & parsing, `ArchiveInspector`, `TagNormalizer`. |

---

## 5. Common Pitfalls & Change Checklists

### Common Pitfalls to Avoid
- **Omitting `.ts` in backend relative imports**: Causes `tsx` and `vite` to pass while `node server.ts` (`npm start` / `npm run start:prod`) crashes at runtime with `ERR_MODULE_NOT_FOUND`.
- **Re-introducing `date` into `MissingInfoAuditor`**: Explicitly rejected by product requirements because MangaDot does not require release dates.
- **Letting MangaDex supply a fallback description**: Always filter `sourceName !== 'mangadex'` when selecting descriptions.
- **Calling `window.alert()` / `window.open()` or adding API key inputs in UI**: Avoid browser popups; keep all secrets strictly in `.env` on the server.
- **Breaking SSRF allowlists**: Any new image/gallery host fetched by `MangaDotClient` or `AcquisitionEngine` must be explicitly allowlisted and validated against `isPrivateOrBlockedHost()`.
- **Using `vite.config.ts` to host API routes**: Keep all backend logic in `server.ts`.

### Checklist: Adding a New Metadata Sourcer
1. Implement `ISourcerModule` in `src/modules/sourcers/<Site>Sourcer.ts` with explicit `.ts` relative imports, polite rate limiting (`minDelayMs`), and timeout guards.
2. Add the source name to `CatalogSourceName` in `src/core/types.ts` if it participates in Artist Catalog discovery.
3. Register the instance in both `server.ts` and `src/index.ts` (and `ArtistCatalogAggregator` if catalog-capable).
4. If the site serves covers fetched by MangaDot entry creation, add its HTTPS image CDN pattern to `ALLOWED_COVER_HOST_PATTERNS` in `MangaDotClient.ts`.
5. Add offline unit tests in `src/tests/` mocking network/HTML fixtures and verify `npm run lint`, `npm test`, and `npm run build`.

### Checklist: Adding or Updating a Server API Route
1. Validate and bound every request body/query/param field before calling domain modules.
2. Return consistent JSON error objects with appropriate HTTP status codes (`400`, `404`, `409`, `502`, `503`).
3. Never echo raw secrets or stack traces in HTTP responses.
4. Update `src/types/api.ts` and `docs/api-reference.md` to stay in sync.
