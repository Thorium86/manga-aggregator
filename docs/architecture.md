# Architecture & Metadata Pipeline Guide

This guide explains how **Manga Metadata Hub** turns raw filenames, gallery URLs, local `.cbz` archives, and artist/circle names into canonical, publish-ready metadata with provenance tracking, local neural translation, and missing-information auditing.

---

## 1. High-Level System Architecture

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         React 19 SPA (Browser)                            │
│  Artist Catalog • Pipeline Workbench • Inspector • Create Entry • Tools   │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ HTTP JSON / Binary .cbz (/api/*)
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                     Express 4 Server (server.ts)                          │
│  Dev: Vite 8 middlewareMode      │  Prod: Static dist/ + SPA fallback     │
└───┬───────────────────────┬──────┴───────────────┬────────────────────────┘
    │                       │                      │
    ▼                       ▼                      ▼
┌───────────────────┐ ┌────────────────────┐ ┌──────────────────────────────┐
│   MasterClient    │ │ ArtistCatalog-     │ │ Upload Pipeline              │
│                   │ │ Aggregator         │ │ • AcquisitionEngine          │
│ 1. TitleParser    │ │ • 5 Sourcers       │ │ • ChapterStitcher (.cbz)     │
│ 2. ArchiveInspect │ │ • Alias Expansion  │ │ • PipelineOrchestrator       │
│ 3. 5 Sourcers     │ │ • Cross-Site Dedup │ │ • CatalogBatchManager (8x)   │
│ 4. TagNormalizer  │ │ • ChapterResolver  │ │ • MangaDotClient (TUS 1.0.0) │
│ 5. Local ONNX     │ │ • MissingInfoAudit │ │ • MangaDotTagMapper          │
│    Translator     │ └────────────────────┘ └──────────────────────────────┘
└───────────────────┘
```

### Server Runtime Modes
`server.ts` serves both the API and the React frontend from a single port (`PORT`, default `3000`):
- **Development (`npm run dev` or `NODE_ENV=development`)**: Mounts Vite in `middlewareMode` so source changes are compiled on the fly without requiring `dist/`. Even when Cloud Run sets `K_SERVICE`, `NODE_ENV=development` keeps Vite middleware active.
- **Production (`npm run build && npm run start:prod`)**: Serves `dist/` statically when `dist/index.html` exists and falls back to `dist/index.html` for SPA routes, with safe `503` recovery if `dist/index.html` is transiently absent during a rebuild.
- **Graceful Shutdown**: Handles `SIGINT` and `SIGTERM` by closing the Vite dev server (if active) and draining the HTTP server cleanly before exiting.

---

## 2. Single-Work Metadata Resolution Pipeline

When `POST /api/resolve`, `POST /api/archive/inspect?resolve=true`, or `npm run cli` runs, `MasterClient` executes a deterministic 6-stage pipeline:

```
Raw Input / .cbz Archive
         │
         ▼
┌─────────────────────────────────────────┐
│ 1. ArchiveInspector (optional .cbz/zip) │  Random-access ZIP central directory
│    + TitleParser                        │  -> InternalChapter[] + ParsedQuery
└────────────────────┬────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────┐
│ 2. Concurrent Sourcer Fan-Out           │  Promise.allSettled() across 5 sites:
│    DLsite(1) · E-Hentai(2) · MU(3)      │  each records status + durationMs
│    nhentai(4) · MangaDex(5)             │  into sourcerResponses[]
└────────────────────┬────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────┐
│ 3. Priority-Ordered Synthesis           │  Sort strictly by provider priority,
│    Identifiers · Creators · Alt Titles  │  then confidence; merge taxonomies
│    Tags · Namespaces · Series · Links   │  and pick field winners
└────────────────────┬────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────┐
│ 4. Description Selection                │  DLsite first -> other non-MangaDex
│    (MangaDex Strictly Excluded)         │  -> blank if only MangaDex had text
└────────────────────┬────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────┐
│ 5. Local ONNX JP -> EN Translation      │  Triggers when English is empty or
│    (Xenova/opus-mt-ja-en in-process)    │  still contains CJK characters
└────────────────────┬────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────┐
│ 6. Formatted Description & Output       │  Appends Mihon namespaced tag table
│    -> CanonicalMetadata                 │  & allowlisted Source links footer
└─────────────────────────────────────────┘
```

### Provider Priority & Conflict Resolution
Matched `SourcerResult` objects are sorted strictly by ascending provider `priority`, breaking ties by descending `confidence`:

| Priority | Source | Primary Strengths |
| --- | --- | --- |
| `1` | `dlsite` | Canonical Japanese/English titles, full multi-line synopses, circle/artist credits, release date, series order & related works, high-res covers. |
| `2` | `e-hentai` | Rich namespaced tags (`male`, `female`, `mixed`, `other`), gallery IDs/tokens, uploader credits. |
| `3` | `mangaupdates` | Commercial tankoubon/anthology synopses, creators, alt titles, MU series IDs. |
| `4` | `nhentai` | Direct 5–6 digit gallery lookup, parodies, characters, artists, English tags, page counts. |
| `5` | `mangadex` | Commercial/serialized chapters (`externalChapters`), alt titles, demographic/status metadata. **Never used for descriptions.** |

### Field Synthesis Rules
- **Identifiers**: First non-undefined value per identifier key (`dlsiteId`, `ehGalleryId`, `ehGalleryToken`, `mangaUpdatesId`, `nhentaiId`, `mangaDexId`, `anilistId`) wins in priority order.
- **Titles**: `display` prefers `primary.titleEnglish || nativeTitle`. `altTitles` collects unique variants across all matched sourcers (case-insensitive deduplication, capped at 25, excluding exact duplicates of `display` and `native`).
- **Tags & Namespaces**:
  - Sources with structured `namespacedTags` (e.g., E-Hentai) populate `male`, `female`, `mixed`, and `other` directly.
  - Unnamespaced sources (e.g., DLsite Japanese tags) pass through `TagNormalizer.normalize()`, mapping Japanese tags to canonical English via the built-in dictionary and retaining original Japanese strings in `nativeTags`.
  - Remaining flat English tags are routed into namespace buckets via `TagNormalizer.inferNamespace()`.
  - Unless `ageRating` matches an explicit non-hentai rating (`All Ages`, `R15`, `General`, `Safe`, `Suggestive`), `['Adult', 'Hentai', 'Doujinshi']` are prepended as the first three flat tags.
- **Provenance (`sourcerResponses`)**: Every sourcer execution—whether `matched`, `unmatched`, `skipped`, or `error`—is preserved with its `priority`, `durationMs`, and raw `result` or `error` so the UI (`MetadataSourcesPanel`) can display per-source breakdowns, field winners, and source URLs.

---

## 3. Description Synthesis & Local ONNX Translation

### Why MangaDex Is Excluded from Descriptions
MangaDex entries for doujinshi and adult manga frequently contain release notes, chapter counts, or scanlator notices rather than story descriptions. Therefore:
1. `MasterClient.synthesizeWithContext()` filters out `sourceName === 'mangadex'` before choosing a description.
2. `ChapterResolver.buildSeriesCanonicalMetadata()` applies the same rule when aggregating multi-chapter series descriptions.
3. DLsite (`dlsite`) is always prioritized over other eligible sources (such as MangaUpdates).
4. Within `DLsiteSourcer`, `extractDLsiteProductSummary()` concatenates **all** sibling `.work_parts_area` and `section.c-productContent` blocks so multi-paragraph synopses are never truncated at line 1, and `selectDLsiteEnglishDescription()` rejects 1-line truncated English teasers (`enData.intro_s`) whenever a fuller multi-line Japanese description exists.
5. If no non-MangaDex source has description text, the narrative summary stays blank (so the user and `MissingInfoAuditor` see that a description is genuinely missing).

### Local In-Process ONNX Translation (`SynopsisTranslator`)
Translation executes **100% locally on CPU** via `@huggingface/transformers` (`Xenova/opus-mt-ja-en`) with zero external translation API calls:
- **Warmup & Disk Cache**: On server startup, `synopsisTranslator.warmup()` asynchronously initializes the pipeline and caches ONNX weights in `LOCAL_TRANSLATOR_CACHE_DIR` (default `.cache/models/`). Subsequent boots reuse disk weights offline.
- **Line & Bullet Preservation**: Input text is split by `\n`. Empty lines stay intact; bullet prefixes (`・`, `●`, `■`, `-`, `*`, etc.) are stripped before translation and re-attached afterward; lines without CJK characters pass through untouched.
- **Context-Window Safe Chunking**: `splitJapaneseLineIntoChunks()` bounds each chunk to `<= 180` characters (`MAX_CHUNK_CHARS`) along Japanese/Latin sentence punctuation (`。！？!?…`) and falls back to clause delimiters (`、,`) so MarianMT's 512-token window never clips long paragraphs.
- **CJK Safety Guard**: If a sourcer provides a `descriptionEnglish` field that still contains Japanese/CJK characters, `MasterClient.ensureEnglishDescription()` automatically routes the fuller text through `SynopsisTranslator`.
- **In-Memory Cache**: Up to 500 previously translated texts are cached in memory (`MAX_CACHE_ENTRIES = 500`).

---

## 4. Artist Catalog Aggregation & Series Grouping

When searching by artist or circle (`POST /api/artist/works`):
1. **Concurrent Discovery & Alias Expansion**: `ArtistCatalogAggregator` queries all 5 sourcers concurrently, detects alternate Japanese/Romanized creator aliases (`detectedAliases`), and tracks per-source pagination cursors (`dlsitePage`, `ehNext`, `nhPage`, `mdOffset`).
2. **Cross-Site Edition Deduplication**: Listings across sites are normalized via `normalizeCoreTitle()` (stripping brackets, events, language flags, and punctuation) and merged into unified `ArtistCatalogEntry` records containing all matching `editions[]`.
3. **Chapter & Series Resolution (`ChapterResolver`)**:
   - `parseChapterDescriptor()` identifies chapter numbers, volumes, parts, prologues, epilogues, extras, and omake markers.
   - `groupEntriesIntoSeries()` groups related entries sharing a normalized base title into ordered `ArtistSeriesGroup` objects (`prologue` -> `main` chapters in numeric order -> `epilogue` -> `extra` -> `omake`), while honoring user manual overrides (`forcedMerges`, `forcedSplits`).
4. **Metadata Sources Tab (`MetadataSourcesPanel`)**: Opening any work or series detail drawer in `ArtistCatalogView` displays per-source metadata cards, field winners (title, creators, description source + local translation status, cover, tags), execution timings, and direct links to each upstream listing.

---

## 5. Missing-Information Auditing (`MissingInfoAuditor`)

`MissingInfoAuditor` runs deterministically across catalog cards, grouped series, chapter rows, and the MangaDot Upload Workbench to surface incomplete metadata before upload.

### Audited Field Matrix

| Kind | Label | Severity | Condition Triggering Indicator |
| --- | --- | --- | --- |
| `title` | Title / Ch. # / Manga ID | `error` | Blank title, blank chapter number, or blank target Manga ID (in `existing-id` mode). |
| `source` | Source / Chapters | `error` | Zero queued chapters or any chapter with 0 attached gallery/CBZ segments. |
| `cover` | Cover | `error` | Missing cover URL (and no local cover upload) or cover image failed to load. |
| `tags` | Tags / Genres | `warning` / `error` | Zero indexed tags in catalog (`warning`) or zero allowlisted MangaDot genres selected in workbench (`error`). |
| `scanlator` | Scanlator | `warning` | Non-Japanese (`language !== 'ja'`) chapter with blank `scanlationGroup`. Japanese raws are exempt. |
| `description` | Description | `warning` | No valid English summary (after stripping the `---` Mihon/Source footer via `extractDescriptionSummary()`), untranslated CJK text in summary, or unresolved catalog entry lacking both DLsite and MangaUpdates listings. |
| `creators` | Artist/Circle | `warning` | Both artist and circle/author fields are empty. |

> **Explicit Exclusion — Release Date**: Release date (`date`) is intentionally **not** audited by `MissingInfoAuditor` because MangaDot does not require publication dates.

Both `ArtistCatalogView` and `MangaDotUploadWorkbench` expose a dedicated **Missing Info** filter button that isolates entries or chapters with one or more audited issues, paired with concise badge indicators summarizing the exact missing fields.
