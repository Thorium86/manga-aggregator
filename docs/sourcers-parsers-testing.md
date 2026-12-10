# Sourcers, Parsers & Testing Guide

This guide covers the parsing grammar, per-chapter scanlator inference heuristics, multi-source connector contracts, and unit/diagnostic test suites in **Manga Metadata Hub**.

---

## 1. Title Parser Grammar (`TitleParser`)

`src/modules/parsers/TitleParser.ts` normalizes messy filenames, Windows/POSIX paths, work codes, and site URLs into a structured `ParsedQuery`:

### Direct Identifier Extraction
| Site / Format | Accepted Input Patterns | Populated Field |
| --- | --- | --- |
| **DLsite** | `RJ298412`, `RJ01234567`, `BJ123456`, `VJ001234` (case-insensitive) | `workCode` (uppercased) |
| **E-Hentai** | `https://e-hentai.org/g/2551234/abcdef1234/` (or `exhentai.org`) | `ehGalleryId`, `ehGalleryToken` |
| **MangaUpdates** | `mangaupdates.com/series/<slug-or-id>`, `series.html?id=...` | `mangaUpdatesId` |
| **nhentai** | `https://nhentai.net/g/500000/`, `nh:500000` | `nhentaiId` |
| **MangaDex** | `https://mangadex.org/title/<uuid>` | `mangaDexId` |

### Filename & Bracket Token Extraction
Given a standard doujinshi/manga filename such as:
```
(C99) [Circle Name (Artist Name)] Main Title [English] [Digital] (Parody) [RJ298412].cbz
```
1. Strips directory prefixes (both `/` and `\`) and file extensions (`.cbz`, `.zip`, `.rar`, `.pdf`).
2. Normalizes full-width Japanese brackets (`【...】`, `（...）`) alongside ASCII brackets (`[...]`, `(...)`).
3. Extracts leading convention/event tags (`C99`, `Comiket 100`, `Comic1☆18`, `Reitaisai`, etc.) into `event`.
4. Extracts `[Circle (Artist)]` into `circle` + `artist`, or standalone `[Artist]` into `artist`.
5. Extracts known format/quality flags (`Digital`, `Decensored`, `Uncensored`, `Colorized`, `DL版`, etc.) into `flags[]` and language hints (`English`, `Chinese`, `Japanese`, etc.) into `language`.
6. Extracts trailing `(Parody)` into `parodyHint`.
7. Produces a stripped, searchable `cleanTitle`.

---

## 2. Per-Chapter Scanlator Inference (`ScanlatorInferrer`)

`src/modules/parsers/ScanlatorInferrer.ts` deterministically infers who translated each chapter from gallery titles, tags, uploader metadata, and `.cbz` filenames/internal folder names.

### Signal Priority Ladder
1. **Explicit Credit Phrases (`source: 'credit'`, `confidence: 'high'`)**:
   - Matches `Translated by <Group>`, `Scanlated by <Group>`, `TL'd by <Group>`, `Typeset by <Group>`, `TL: <Group>`, `Scanlator: <Group>`.
2. **Curly Braces `{Group}` (`source: 'title-bracket' | 'cbz-name'`, `confidence: 'high'`)**:
   - Highest-signal convention on E-Hentai and nhentai gallery titles (e.g., `{SomeScans}`).
3. **Official English Publishers (`source: 'official'`, `confidence: 'high'`)**:
   - Canonicalizes known publishers anywhere in brackets/parentheses: `FAKKU`, `Irodori Comics`, `J18 Publishing`, `Project-H`, `Denpa`, `KUMA`, `2D Market`, `Ghost Ship`, `Seven Seas`, `MangaGamer`, `Kaiten Books`, `DLsite Official`, `H-Market`, `HentaiNexus`, `Koharu`, `Anchira`.
4. **Non-Leading Square Brackets `[Group]` (`source: 'title-bracket' | 'cbz-name'`)**:
   - Skips the leading `[Circle (Artist)]` author slot.
   - Splits compound brackets on `|` or `/` (e.g., `[SomeScans | Digital]`).
   - Assigns `high` confidence if positioned after an explicit language bracket (e.g., `[English] [SomeScans]`), otherwise `medium`.
   - Ignores CJK-only tokens when the target language is English (typically JP event/imprint notes).
5. **Uploader Username Fallback (`source: 'uploader'`)**:
   - Used as `medium` confidence when a translated work has no bracketed scanlator, or retained as a `low` quick-pick candidate when a group was already found.
   - **Never** used for Japanese raws (`language === 'ja'`) or generic/disowned uploaders (`(Disowned)`, `anonymous`, `unknown`, `admin`, numeric IDs).

### Noise Filtering & Needs-Review Behavior
- Automatically excludes known `artists`, `circles`, `knownTags`, language names, translation status markers (`Translated`, `Raw`, `Fixed`, `Rewrite`), resolution/format flags (`Digital`, `Decensored`, `4K`, `x3200`), chapter/page markers, conventions, dates, major Japanese manga magazines (`Comic Kairakuten`, `Comic Bavel`, `Comic X-Eros`, etc.), work codes (`RJ`/`BJ`/`VJ`), and site names.
- If no `high` or `medium` candidate is found, `inferScanlator()` returns `inferredName: undefined` (leaving the field blank so `MissingInfoAuditor` and the UI highlight it with a needs-review indicator).

---

## 3. Metadata Sourcers & Extension Guide

All sourcers implement `ISourcerModule` (`src/core/types.ts`):

```ts
export interface ISourcerModule {
  name: string;
  priority: number; // Lower ranks higher during synthesis
  canHandle(query: ParsedQuery): boolean;
  resolve(query: ParsedQuery): Promise<SourcerResult | null>;
}
```

### Active Sourcer Matrix (Registered in `server.ts` & `src/index.ts`)

| Priority | Class | `name` | Rate Limit (`server.ts`) | Special Behavior |
| --- | --- | --- | --- | --- |
| `1` | `DLsiteSourcer` | `dlsite` | `800ms` | Direct RJ/BJ/VJ + keyword search; collects all sibling `.work_parts_area` / `section.c-productContent` blocks; rejects 1-line `enData.intro_s` teasers when fuller JP text exists. |
| `2` | `EHentaiSourcer` | `e-hentai` | `1500ms` | Direct `gdata` API + public search; classifies tags into `male`/`female`/`mixed`/`other` namespaces; optional `EHENTAI_COOKIES`. |
| `3` | `MangaUpdatesSourcer` | `mangaupdates` | `500ms` | MU v1 REST API; decodes base36 slugs (`decodeMangaUpdatesId()`); cleans BBCode/HTML synopses. |
| `4` | `NHentaiSourcer` | `nhentai` | `1200ms` | nhentai API v2; optional `NHENTAI_API_KEY` for higher rate limits; fuzzy title scoring. |
| `5` | `MangaDexSourcer` | `mangadex` | `350ms` | MangaDex v5 API; populates `externalChapters` feed; **excluded from description synthesis**. |

### Adding a New Sourcer Safely
1. Create `src/modules/sourcers/<Site>Sourcer.ts` implementing `ISourcerModule` with explicit `.ts` extensions on relative imports, polite per-request pacing (`minDelayMs`), and `AbortSignal.timeout()` guards.
2. Add the source identifier to `CatalogSourceName` in `src/core/types.ts` if it supports artist catalog search.
3. Register the sourcer in `server.ts` and `src/index.ts` (and wire it into `ArtistCatalogAggregator` if catalog-capable).
4. If the site hosts cover images used by MangaDot entry creation, add its HTTPS CDN regex to `ALLOWED_COVER_HOST_PATTERNS` in `src/modules/publishers/MangaDotClient.ts`.
5. Add offline fixture-based unit tests in `src/tests/` covering parsing, scoring, and error handling.

---

## 4. Testing Strategy & Suites

### Running Tests Locally

```bash
npm test          # Runs all src/tests/*.test.ts via Node 22 built-in test runner + tsx
npm run lint      # TypeScript strict validation (tsc --noEmit)
npm run build     # Verifies production Vite client bundle
```

Run a single test file while iterating:
```bash
node --import tsx --test src/tests/MangaDot.test.ts
```

### Unit Test Suite Inventory (99 Passing Tests)

| Test File | What It Verifies |
| --- | --- |
| `TitleParser.test.ts` + `parserTestCases.ts` | Work codes (`RJ`/`BJ`/`VJ`), full-width brackets, conventions, Windows paths, and E-Hentai/nhentai/MU/MangaDex URL parsing. |
| `ScanlatorAndDescription.test.ts` | `ScanlatorInferrer` credits/braces/official publishers/uploader/CBZ heuristics, DLsite multi-block extraction & teaser rejection, MangaDex description exclusion, and `SynopsisTranslator` chunking + caching. |
| `MangaDot.test.ts` | Tag allowlist filtering, `buildCbzArchive()` PKZIP binary/CRC-32 integrity, `encodeTusMetadata()`, full `batch/init` -> `TUS POST` -> `TUS PATCH` -> `HEAD` offset recovery -> `batch/complete` flow, `409` duplicate short-circuit, and untrusted TUS `Location` rejection. |
| `Pipeline.test.ts` | `AcquisitionEngine` SSRF/private-host blocking, Hitomi `gg.js` & ASMHentai HTML parsing, `ChapterStitcher` numbering & limits, `PipelineOrchestrator` cancel/retry, and `CatalogBatchManager` 8-way concurrency enforcement + idempotent retries. |
| `MissingInfoAuditor.test.ts` | Catalog entry, series, chapter row, and workbench missing-info audits, Japanese raw scanlator exemption, CJK description detection, and confirmation that release date is never flagged. |
| `ArtistCatalog.test.ts` & `ChapterResolver.test.ts` | Cross-site deduplication, alias discovery, chapter sorting (prologue/main/epilogue/extra/omake), manual merge/split overrides, and series canonical synthesis. |
| `EHentaiSourcer.test.ts` | E-Hentai namespaced tag classification and metadata extraction. |
| `NewSourcers.test.ts` | MangaUpdates base36 decoding & description cleanup, nhentai scoring, and MangaDex scoring/feed mapping. |
| `ArchiveAndTag.test.ts` | `ArchiveInspector` folder/filename chapter segmentation and `TagNormalizer` JP→EN dictionary & namespace inference. |

### Writing Deterministic Offline Tests
- **Never depend on live external websites** inside `src/tests/*.test.ts`. Stub `globalThis.fetch` (restoring it in `afterEach` / `try...finally`), pass an injectable `runner` into `SynopsisTranslator`, or pass mock `AcquisitionEngine` / `MangaDotClient` instances into `PipelineOrchestrator` and `CatalogBatchManager`.
- **In-App Diagnostics**: The **Tools -> Unit Tests** tab calls `GET /api/tests`, which executes synchronous smoke assertions against live parser, normalizer, tag mapper, aggregator, and chapter resolver instances directly inside the running server.
