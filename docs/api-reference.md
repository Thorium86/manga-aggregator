# Server HTTP API Reference

All backend routes are served by Express in `server.ts` under `/api/*` (default `http://localhost:3000`).

- **Default JSON body limit**: `256kb` (expanded to `15mb` on `/api/mangadot/create`, `/api/pipeline/start`, and `/api/pipeline/batch/start` to support base64 cover uploads and large chapter queues).
- **Binary archive limit**: `25 MB` (`MAX_ARCHIVE_BYTES`) on `/api/archive/inspect` and `/api/pipeline/stage-cbz`.
- **String input limit**: `500` characters (`MAX_INPUT_LENGTH`) on single-input endpoints.
- **Error format**: JSON `{ "error": "..." }` (or `{ "ok": false, "error": "..." }` on MangaDot/pipeline/translate routes).

---

## 1. System & Diagnostics

### `GET /api/info`
Returns loaded parser metadata, priority-ordered sourcer registry, tag dictionary size, local ONNX translator status, and server limits.

**Response (`200 OK`)**
```json
{
  "parser": "default-title-parser",
  "sourcers": [
    { "name": "dlsite", "priority": 1 },
    { "name": "e-hentai", "priority": 2 },
    { "name": "mangaupdates", "priority": 3 },
    { "name": "nhentai", "priority": 4 },
    { "name": "mangadex", "priority": 5 }
  ],
  "tagDictionarySize": 180,
  "translator": {
    "engine": "local-onnx",
    "model": "Xenova/opus-mt-ja-en",
    "cacheDir": "/path/to/.cache/models",
    "ready": true,
    "loading": false
  },
  "limits": {
    "maxInputLength": 500,
    "maxParseBatch": 25,
    "maxResolveBatch": 10,
    "maxArchiveMb": 25
  }
}
```

### `GET /api/tests`
Runs the built-in synchronous diagnostics suite (parser cases, tag normalization, E-Hentai tag classification, MangaUpdates/nhentai/MangaDex scoring, MangaDot tag mapping, artist catalog deduplication, chapter resolution, and folder segmentation).

**Response (`200 OK`)**: `{ total, passed, failed, durationMs, results[] }`.

---

## 2. Parsing, Resolution & Local Translation

### `POST /api/parse`
Parses a raw filename, path, work code, or supported URL without making network requests.

- **Body**: `{ "rawInput": string }` (1–500 chars)
- **Response (`200 OK`)**: `{ "parsed": ParsedQuery, "durationMs": number }`
- **Errors**: `400` if `rawInput` is empty or exceeds 500 chars.

### `POST /api/resolve`
Executes the full `MasterClient` pipeline: parse -> concurrent 5-source lookup -> priority synthesis -> local ONNX JP→EN synopsis translation -> formatted description.

- **Body**: `{ "rawInput": string }` (1–500 chars)
- **Response (`200 OK`)**: `{ "metadata": CanonicalMetadata, "durationMs": number }`
- **Errors**: `400` invalid input, `500` unexpected resolution failure.

### `POST /api/translate`
Translates Japanese text to English using the local in-process ONNX `SynopsisTranslator`.

- **Body**: `{ "text": string }` (1–12,000 chars)
- **Response (`200 OK`)**: `{ "ok": true, "translated": string }`
- **Errors**: `400` empty or > 12,000 chars, `502` translator failure or empty output.

### `POST /api/batch`
Runs batch parsing or sequential live resolution.

- **Body**:
  ```json
  {
    "mode": "parse",
    "inputs": ["[Circle] Title 1", "RJ298412"]
  }
  ```
  - `mode`: `"parse"` (default, max **25** items) or `"resolve"` (sequential to respect sourcer rate limits, max **10** items).
- **Response (`200 OK`)**:
  - `parse` mode: `{ mode: "parse", durationMs, items: [{ input, parsed }] }`
  - `resolve` mode: `{ mode: "resolve", durationMs, items: [{ input, metadata, durationMs }] }`
- **Errors**: `400` invalid array, batch cap exceeded, or invalid item.

---

## 3. Artist Catalog Discovery

### `POST /api/artist/works`
Queries all 5 sourcers for an artist or circle, merges cross-site editions, detects creator aliases, and groups chapters into series.

- **Body**:
  ```json
  {
    "query": "Minamoto",
    "scope": "artist",
    "isLoadMore": false,
    "dlsitePage": 1,
    "ehNext": "2981234",
    "nhPage": 1,
    "mdOffset": 0,
    "dlsiteCreatorId": "RG12345",
    "muAuthorId": "12345",
    "mdAuthorId": "00000000-0000-0000-0000-000000000000",
    "aliases": ["みなもと"]
  }
  ```
  - `query` (required): 2–120 chars.
  - `scope`: `"artist"` (default) or `"circle"`.
  - Pagination & pinned creator IDs are optional and validated (`dlsitePage` 1–20, `nhPage` 1–20, `mdOffset` 0–1000, `ehNext` digits 1–12, `dlsiteCreatorId` `^(AJ|RG|BG)\d+$`, `muAuthorId` digits 1–16, `mdAuthorId` UUID, `aliases` up to 4 strings of 2–60 chars).
- **Response (`200 OK`)**: `ArtistCatalogResponse` (`entries`, `seriesGroups`, `detectedAliases`, `sourcers`, `hasMore`, `nextCursors`, `durationMs`).
- **Errors**: `400` invalid query length, `500` discovery failure.

---

## 4. Tag Normalization & Archive Inspection

### `POST /api/tags/normalize`
Normalizes Japanese and English tags via `TagNormalizer` and reports per-tag mapping origin.

- **Body**: `{ "tags": string[] }` (1–100 tags, each <= 100 chars)
- **Response (`200 OK`)**:
  ```json
  {
    "englishTags": ["sole female", "full color"],
    "nativeTags": ["フルカラー"],
    "mappings": [
      { "native": "フルカラー", "english": "full color", "source": "dictionary" }
    ],
    "dictionarySize": 180
  }
  ```
  `mappings[].source` is `"dictionary"`, `"ascii-passthrough"`, or `"unmapped"`.

### `POST /api/archive/segment`
Simulates internal chapter segmentation from a list of archive paths without uploading a binary file.

- **Body**: `{ "filename"?: string, "entries": string[] }` (1–5,000 entries, each <= 500 chars)
- **Response (`200 OK`)**: `{ filename, parsed, chapters, totalPages, entryCount, durationMs }`.

### `POST /api/archive/inspect`
Inspects an uploaded binary `.cbz` or `.zip` archive in memory via random-access ZIP central directory reading.

- **Headers**:
  - `Content-Type`: `application/zip`, `application/x-cbz`, or `application/octet-stream`
  - `X-Archive-Filename`: URL-encoded or plain archive filename (sanitized to basename, max 500 chars)
- **Query Params**: `?resolve=true` (optional — runs full `MasterClient.processBuffer()` in addition to chapter inspection)
- **Body**: Raw binary buffer (max **25 MB**)
- **Response (`200 OK`)**:
  - Inspect mode: `{ filename, mode: "inspect", parsed, chapters, totalPages, durationMs }`
  - Resolve mode (`?resolve=true`): `{ filename, mode: "resolve", metadata, chapters, totalPages, durationMs }`
- **Errors**: `400` missing/invalid binary ZIP buffer.

---

## 5. MangaDot Publishing & Presence

### `GET /api/mangadot/status`
Reports server-side MangaDot auth configuration (without leaking secrets) and active endpoint paths.

**Response (`200 OK`)**: `MangaDotConfigStatus` (`configured`, `authMode`: `"upload-token" | "session-cookie" | "none"`, `createPath`, `endpointUrl`, `chapterUploadPath`, `batchInitPath`, `batchCompletePath`, `chapterFileField`, `allowedTagsCount`, `allowedTags`).

### `GET /api/mangadot/search?q=<query>`
Searches existing MangaDot titles (`q`: 2–500 chars) via `https://mangadot.net/api/search`.

- **Response (`200 OK`)**: `{ ok: true, statusCode: 200, results: MangaDotSearchMatch[] }`

### `POST /api/mangadot/create`
Creates a new MangaDot title entry (multipart form + fetched or uploaded cover image). Body limit: `15mb`.

- **Body**:
  ```json
  {
    "draft": {
      "title": "Example Title",
      "description": "English synopsis...",
      "status": "Completed",
      "country_of_origin": "JP",
      "genres": ["Adult", "Hentai", "Doujinshi"],
      "alt_titles": [],
      "authors": "Artist Name",
      "artists": "Artist Name",
      "anilist_id": "",
      "mangaupdates_id": "",
      "mangabaka_id": "",
      "source_url": "https://www.dlsite.com/...",
      "scanlator": "",
      "coverUrl": "https://img.dlsite.jp/..."
    },
    "coverUpload": {
      "filename": "cover.jpg",
      "mimeType": "image/jpeg",
      "dataBase64": "..."
    }
  }
  ```
  `coverUpload` is optional when `draft.coverUrl` points to an allowlisted HTTPS host.
- **Response**: Returns `MangaDotCreateResult` with HTTP `200` on success, or upstream/validation status (`400`, `502`, `503`, etc.) on error.

### `POST /api/mangadot/batch-presence`
Checks whether 1–15 Artist Catalog titles already exist on MangaDot using normalized title comparison.

- **Body**: `{ "items": [{ "id": string, "title": string }] }` (1–15 items)
- **Response (`200 OK`)**: `{ "ok": true, "matches": { [id]: { id, title, url } | null } }`.

---

## 6. Single-Title Upload Pipeline (`/api/pipeline/*`)

### `POST /api/pipeline/probe`
Probes 1–30 gallery URLs or IDs (`nhentai`, `e-hentai`, `asmhentai`, `hitomi`) concurrently to retrieve title, cover, page count, language, uploader, and inferred scanlator.

- **Body**: `{ "urls": string[] }` (1–30 entries)
- **Response (`200 OK`)**: `{ "ok": true, "results": AcquisitionProbeResult[] }`.

### `POST /api/pipeline/stage-cbz`
Stages a binary `.cbz`/`.zip` archive (max **25 MB**) in server memory (30-min TTL, 80 MB total staged pool) and returns a `cbzToken` plus detected internal chapters (each with inferred scanlator candidates).

- **Headers**: `Content-Type: application/zip | application/x-cbz | application/octet-stream`, `X-Archive-Filename`
- **Response (`200 OK`)**: `{ ok: true, filename, cbzToken, totalPages, chapters }`.

### `POST /api/pipeline/start`
Starts an asynchronous single-title upload job (`create-new` or `existing-id`) with 1–100 chapters. Body limit: `15mb`.

- **Body**:
  ```json
  {
    "targetMode": "create-new",
    "existingMangaId": "",
    "draft": { "...": "required when targetMode === 'create-new'" },
    "coverUpload": { "...": "optional" },
    "chapters": [
      {
        "id": "ch-1",
        "chapterNumber": "1",
        "volume": "",
        "title": "Chapter 1",
        "language": "en",
        "scanlationGroup": "Example Scans",
        "segments": [
          {
            "id": "seg-1",
            "sourceType": "nhentai",
            "sourceId": "500000",
            "sourceUrl": "https://nhentai.net/g/500000/"
          }
        ]
      }
    ]
  }
  ```
  - Valid `segments[].sourceType`: `"nhentai" | "e-hentai" | "asmhentai" | "hitomi" | "local-cbz"`.
  - When `targetMode === "existing-id"`, `existingMangaId` must match `/^[a-zA-Z0-9_-]{1,64}$/`.
- **Response (`200 OK`)**: `{ "ok": true, "job": PipelineJobState }` (poll via `GET /api/pipeline/jobs/:jobId`).

### `GET /api/pipeline/jobs/:jobId`
Polls live status of a single-title pipeline job (`jobId` hex 10–40 chars). Jobs expire 60 minutes after completion.

- **Response (`200 OK`)**: `{ "ok": true, "job": PipelineJobState }` (`404` if unknown/expired).

### `POST /api/pipeline/jobs/:jobId/cancel`
Aborts a running job via its `AbortController` and marks remaining chapters `cancelled`.

### `POST /api/pipeline/jobs/:jobId/retry`
Re-runs only failed/cancelled chapters in a completed/partial/failed job, reusing the already-created `mangaId`.

---

## 7. Concurrent Artist Catalog Batch Pipeline (`/api/pipeline/batch/*`)

### `POST /api/pipeline/batch/start`
Starts a concurrent worker pool uploading 1–100 catalog works simultaneously. Body limit: `15mb`.

- **Body**:
  ```json
  {
    "concurrency": 8,
    "items": [
      {
        "itemId": "entry-1",
        "recordKey": "series:1",
        "title": "Work Title",
        "coverUrl": "https://img.dlsite.jp/...",
        "targetMode": "create-new",
        "existingMangaId": "",
        "hydrateMetadata": true,
        "resolveInputs": ["RJ298412"],
        "draft": { "...": "required when targetMode === 'create-new'" },
        "chapters": [ "..." ]
      }
    ]
  }
  ```
  - `concurrency`: Clamped to `1..8` (default **8**).
  - `hydrateMetadata`: When `true` on `create-new` items, resolves up to 2 `resolveInputs` server-side via `MasterClient` (DLsite-prioritized + local English translation) and merges the result into `draft` before entry creation.
- **Response (`200 OK`)**: `{ "ok": true, "batch": CatalogBatchState }`.

### `GET /api/pipeline/batch/:batchId`
Polls aggregate batch counters (`activeCount`, `queuedCount`, `completedCount`, `partialCount`, `failedCount`, `cancelledCount`) and per-item progress.

### `POST /api/pipeline/batch/:batchId/cancel`
Cancels either the entire batch or a single work within the batch.

- **Body (optional)**: `{ "itemId": "entry-1" }` (omitting `itemId` cancels the entire batch).

### `POST /api/pipeline/batch/:batchId/retry`
Concurrently retries only `failed`, `partial`, `cancelled`, or `queued` items in the batch, preserving any already-created `mangaId`s so works are never duplicated.
