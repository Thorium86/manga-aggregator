# MangaDot Upload & TUS 1.0.0 Protocol Guide

This guide documents how **Manga Metadata Hub** authenticates with `https://mangadot.net`, creates title entries, synthesizes `.cbz` archives, executes MangaDot's official TUS 1.0.0 Uploads API, and orchestrates 8-way concurrent batch uploads.

---

## 1. Authentication & Security Boundaries

All MangaDot requests originate strictly from the Express server (`src/modules/publishers/MangaDotClient.ts`). Credentials are never sent to the browser.

### Supported Auth Modes (`MangaDotClient.getStatus().authMode`)
1. **`upload-token` (Recommended)**:
   - Set `MANGADOT_UPLOAD_TOKEN` in `.env` (generated at `https://mangadot.net/settings/upload-tokens`).
   - Sent as `Authorization: Bearer <token>` (or `<MANGADOT_AUTH_HEADER>: <token>` if an alphanumeric/hyphen header name is explicitly configured).
2. **`session-cookie` (Fallback)**:
   - Set `MANGADOT_COOKIES` in `.env` to a browser `Cookie` header string.
   - Automatically extracts any `csrf_token*` cookie and attaches it as `X-CSRF-Token` (overridable via `MANGADOT_CSRF_HEADER`).
3. **`none`**:
   - Server starts normally for metadata inspection, artist catalog discovery, and dry-run drafting; live publish/upload calls return HTTP `503`.

### Endpoint Path Overrides
Optional env overrides must begin with `/api/`, contain no `..`, and contain no whitespace (invalid values safely fall back to defaults):

| Env Variable | Default Path | Purpose |
| --- | --- | --- |
| `MANGADOT_CREATE_PATH` | `/api/manga/create-from-mangabaka` | Create title entry + cover upload |
| `MANGADOT_BATCH_INIT_PATH` | `/api/uploads/batch/init` | Initialize chapter upload batch |
| `MANGADOT_TUS_PATH` | `/api/tus/` | TUS 1.0.0 resumable `.cbz` upload endpoint |
| `MANGADOT_BATCH_COMPLETE_PATH` | `/api/uploads/batch/{batchId}/complete` | Finalize upload batch |

---

## 2. Title Entry Creation & Cover Handling

Before uploading chapters for a new title (`targetMode: "create-new"`):

1. **Draft Validation (`MangaDotClient.validateDraft()`)**:
   - `title`: required, <= 300 chars.
   - `description`: <= 10,000 chars.
   - `status`: must be one of `Completed`, `Ongoing`, `Hiatus`, `Cancelled`.
   - `country_of_origin`: must be one of `JP`, `KR`, `CN`, `EN`.
   - `genres`: at least 1 tag, all strictly within `MANGADOT_ALLOWED_TAGS` (`MangaDotTagMapper.ts`).
   - `source_url`: empty or valid `http:`/`https:` URL.
   - `anilist_id`, `mangaupdates_id`, `mangabaka_id`: empty or `/^[a-zA-Z0-9_-]{1,64}$/`.
2. **Cover Resolution (`resolveCoverBytes()`)**:
   - Either decodes a user-uploaded base64 image (`coverUpload`: JPEG, PNG, WebP, GIF, or AVIF, max **10 MB**), OR
   - Fetches `draft.coverUrl` server-side **only** if the initial URL and final post-redirect URL match `ALLOWED_COVER_HOST_PATTERNS` (`*.dlsite.jp`, `*.dlsite.com`, `*.ehgt.org`, `s.exhentai.org`, `*.mangaupdates.com`, `*.mangadex.org`, `t/i*.nhentai.net`, `*.asmhentai.com`, `*.mangadot.net`, HTTPS only, no credentials, max **10 MB**, 15s timeout).
3. **Submission**:
   - Sends `multipart/form-data` with fields from `buildMangaDotFormFields()` plus `cover_file` to `POST https://mangadot.net/api/manga/create-from-mangabaka` (30s timeout).
   - Extracts the created `mangaId` from `manga.id`, `id`, `manga_id`, or `data.id`.

---

## 3. Page Acquisition, Stitching & PKZIP `.cbz` Synthesis

```
Multi-Segment Chapter Sources
(nhentai · E-Hentai · ASMHentai · Hitomi · Staged Local CBZ)
                       │
                       ▼
┌─────────────────────────────────────────────┐
│ AcquisitionEngine                           │  SSRF host allowlist + private IP block
│ Downloads ordered page buffers per segment  │  Per-image cap: 15 MB | MIME check
└──────────────────────┬──────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────┐
│ ChapterStitcher.stitchSegmentPages()        │  Continuous zero-padded numbering:
│ Concatenates segment streams in order       │  001.jpg, 002.webp, ...
│                                             │  Caps: 400 pages / 120 MB per chapter
└──────────────────────┬──────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────┐
│ ChapterStitcher.buildCbzArchive()           │  PKZIP 2.0 STORE (method 0, no re-zip)
│ Writes Local Headers + Central Dir + EOCD   │  IEEE 802.3 CRC-32 · UTF-8 flag · Fixed DOS date
└─────────────────────────────────────────────┘
```

### Why PKZIP 2.0 STORE (Method 0)?
Manga pages (JPEG, PNG, WebP, AVIF) are already compressed. Using STORE mode avoids CPU overhead from re-compressing compressed images, produces deterministic output (fixed DOS timestamp `2025-01-01 00:00:00`), sets the UTF-8 filename flag (`0x0800`), sanitizes path traversal sequences, and guarantees compatibility with MangaDot's `.cbz` parser.

---

## 4. Official MangaDot Uploads API (3-Stage TUS 1.0.0 Sequence)

`MangaDotClient.uploadChapter()` complies strictly with `https://mangadot.net/api/docs#tag/uploads`:

```
MangaDotClient                                            mangadot.net
      │                                                         │
      │  1. POST /api/uploads/batch/init (JSON)                 │
      │     { manga_id, language, group_ids, type,              │
      │       chapters: [{ chapter_number, volume_number,       │
      │                    chapter_title }], scanlator_name? }  │
      ├────────────────────────────────────────────────────────►│
      │◄─────────────────────────── 200 { batch_id: "..." } ────┤
      │                                                         │
      │  2. POST /api/tus/                                      │
      │     Tus-Resumable: 1.0.0                                │
      │     Upload-Length: <cbzBytes>                           │
      │     Upload-Metadata: key <base64(val)>,...              │
      ├────────────────────────────────────────────────────────►│
      │◄───────────────── 201 Created + Location: <url> ────────┤
      │  (Validate Location is https://mangadot.net/...)        │
      │                                                         │
      │  3. Loop while offset < cbzBytes (20 MB chunks):        │
      │     PATCH <Location>                                    │
      │     Tus-Resumable: 1.0.0                                │
      │     Upload-Offset: <offset>                             │
      │     Content-Type: application/offset+octet-stream       │
      ├────────────────────────────────────────────────────────►│
      │◄───────────────── 204 No Content + Upload-Offset ───────┤
      │                                                         │
      │  [On 429 / 5xx / network error]:                        │
      │     Sleep (1s, then 3s) -> HEAD <Location>              │
      │     Recover server Upload-Offset and resume PATCH       │
      │                                                         │
      │  4. POST /api/uploads/batch/{batchId}/complete          │
      ├────────────────────────────────────────────────────────►│
      │◄─────────────────────────── 200 { chapter_id? } ────────┤
```

### TUS `Upload-Metadata` Keys (`encodeTusMetadata()`)
Every non-empty key is encoded as `key <base64(utf8Value)>`, comma-delimited:
- `manga_id`, `chapter_number`, `language`, `group_ids` (JSON array), `group_id`, `upload_type` (`"chapter"` or `"volume"`), `stitch_spreads` (`"1"` or `"0"`), `batch_id`, `name`, `filename`, `type` (`"application/zip"`), `filetype` (`"application/zip"`), plus optional `volume_number`, `chapter_title`, `scanlator_name`.

### Error, Retry & Safety Semantics
- **File Size Limit**: Rejects `.cbz` archives exceeding MangaDot's **900 MB** (`MAX_TUS_FILE_BYTES`) limit with HTTP `413`.
- **Chunk Size & Timeout**: Streams **20 MB** (`TUS_CHUNK_SIZE`) chunks with a 120s timeout per `PATCH`.
- **Resumable Recovery**: On transient status codes (`429`, `500`, `502`, `503`, `504`) or network errors, waits `1s` then `3s` (abort-aware) and issues `HEAD <Location>` (`Tus-Resumable: 1.0.0`) to recover the authoritative `Upload-Offset` from MangaDot before resuming.
- **Duplicate Short-Circuit (`409 Conflict`)**: If `POST /api/tus/` or `PATCH` returns HTTP `409` or a body matching `/already uploaded|duplicate/i`, `uploadChapter()` immediately returns `{ ok: false, statusCode: 409, duplicate: true }` without retrying.
- **Untrusted Location Protection**: `resolveTrustedMangaDotUrl()` rejects any TUS `Location` header that does not resolve to `https://mangadot.net`.
- **Batch Completion**: `POST /api/uploads/batch/{batchId}/complete` is executed best-effort after all bytes are accepted, matching MangaDot's official web uploader behavior.

---

## 5. Single-Title vs. Concurrent Catalog Batch Orchestration

### Single-Title Pipeline (`PipelineOrchestrator`)
- Manages one title + 1–100 sequential chapters (`acquiring` -> `stitching` -> `uploading` -> `uploaded` / `failed` / `cancelled`).
- Supports `AbortController`-backed cancellation (`POST /api/pipeline/jobs/:jobId/cancel`) and chapter-level retries (`POST /api/pipeline/jobs/:jobId/retry`) that skip already-uploaded chapters and preserve the created `mangaId`.
- Retains completed job state in memory for **60 minutes**.

### Concurrent Artist Catalog Batch Queue (`CatalogBatchManager`)
- Runs up to **8** independent work uploads simultaneously (`DEFAULT_CATALOG_BATCH_CONCURRENCY = 8`, `MAX_CATALOG_BATCH_CONCURRENCY = 8`, up to **100** works per batch).
- For `create-new` items with `hydrateMetadata: true`, each worker optionally resolves rich DLsite-prioritized metadata + local English translation (`MasterClient.process()`) right before entry creation, soft-falling back to the catalog draft if a metadata site is transiently unreachable.
- **Idempotent Retries**: Once a work creates its MangaDot entry, `CatalogBatchManager` records its `mangaId` and flips the item's `targetMode` to `'existing-id'`. Calling `POST /api/pipeline/batch/:batchId/retry` re-runs only failed/partial/cancelled items (and failed chapters within them) without ever creating duplicate MangaDot titles.
- Supports cancelling either a single item (`{ itemId }`) or the entire batch (`POST /api/pipeline/batch/:batchId/cancel`).
