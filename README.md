# Manga Metadata Hub

Full-stack TypeScript metadata resolver, artist catalog aggregator, local JP→EN ONNX synopsis translator, and MangaDot batch upload workbench.

## Documentation

| Document | Description |
| --- | --- |
| [`AGENTS.md`](./AGENTS.md) | Comprehensive module-by-module AI coding agent manual, domain invariants, security boundaries, and change checklists. |
| [`docs/architecture.md`](./docs/architecture.md) | System architecture, 5-source metadata priority & provenance, local ONNX translation, series grouping, and missing-info auditing. |
| [`docs/api-reference.md`](./docs/api-reference.md) | Complete Express `/api/*` HTTP endpoint reference, validation limits, payloads, and job/batch polling contracts. |
| [`docs/mangadot-upload-protocol.md`](./docs/mangadot-upload-protocol.md) | MangaDot authentication, cover fetching, deterministic PKZIP `.cbz` builder, TUS 1.0.0 upload sequence, and 8-way concurrent batch queue. |
| [`docs/sourcers-parsers-testing.md`](./docs/sourcers-parsers-testing.md) | Title parser grammar, per-chapter scanlator inference heuristics, sourcer extension guide, and unit testing handbook. |

## Workbench Interface

The frontend is organized as a multi-tab desktop workbench with an activity rail, collapsible context sidebar, docked right-hand details inspector, bottom Jobs/Activity/Problems dock, and status bar:

- **Catalog**: Open multiple artist/circle tabs concurrently with a dense sortable/resizable table (or Grid/Compact views), bulk selection bar, merge/split/unmerge curation with Undo/Redo history, preflight verification, and 8-way concurrent batch uploads.
- **Compose**: Unified entry creation and chapter upload composer with a sticky live readiness/publish summary rail, MangaDot duplicate lookup, and optional metadata-only mode.
- **Resolve**: Split-pane single and bulk metadata resolver with per-sourcer timings, parse tokens, Mihon description preview, and JSON/CSV export.
- **Jobs, Archives & System**: Unified live job tracker across all tabs, CBZ/ZIP archive segmentation and JP→EN tag normalizer, verification test runner, and Settings (Light/Dark/Auto theme, Compact/Default/Comfortable density, and session-only MangaDot upload token under **Settings → Connections**).

## Prerequisites

- **Node.js `>= 22.14.0`** (LTS 22 recommended; see `.nvmrc`)
- **npm** (included with Node.js)

Check your local versions:

```bash
node -v
npm -v
```

## Quick Start

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env`:

   - **macOS / Linux:**
     ```bash
     cp .env.example .env
     ```
   - **Windows (PowerShell):**
     ```powershell
     Copy-Item .env.example .env
     ```
   - **Windows (Command Prompt):**
     ```cmd
     copy .env.example .env
     ```

   Open `.env` and set `MANGADOT_UPLOAD_TOKEN` if you plan to publish titles or upload `.cbz` chapters to MangaDot. Everything else is optional and works out of the box.

3. **Start the local development server**

   ```bash
   npm run dev
   ```

   Open `http://localhost:3000` in your browser. Press `Ctrl+C` to stop the server cleanly.

## Production Build & Run

To build the React frontend and serve it statically from Express (no Vite dev middleware):

```bash
npm run build
npm run start:prod
```

You can also run `NODE_ENV=production node server.ts` on macOS/Linux (or `$env:NODE_ENV="production"; npm start` in PowerShell).

## Environment Variables

All secrets are read strictly server-side from `.env` and are never exposed to the browser bundle.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP port for Express & Vite middleware. |
| `HOST` | No | `0.0.0.0` | Bind interface. Set to `127.0.0.1` to restrict access strictly to your machine. |
| `MANGADOT_UPLOAD_TOKEN` | For live uploads | — | MangaDot upload token from `https://mangadot.net/settings/upload-tokens`. |
| `MANGADOT_COOKIES` | Optional fallback | — | Browser session `Cookie` header if not using an upload token. |
| `MANGADOT_CREATE_PATH` | No | `/api/manga/create-from-mangabaka` | Override for MangaDot title-creation endpoint. |
| `MANGADOT_BATCH_INIT_PATH` | No | `/api/uploads/batch/init` | Override for MangaDot batch upload initialization endpoint. |
| `MANGADOT_TUS_PATH` | No | `/api/tus/` | Override for MangaDot TUS 1.0.0 upload endpoint. |
| `MANGADOT_BATCH_COMPLETE_PATH` | No | `/api/uploads/batch/{batchId}/complete` | Override for MangaDot batch completion endpoint. |
| `NHENTAI_API_KEY` | No | — | Optional nhentai API v2 key for higher rate limits. |
| `EHENTAI_COOKIES` | No | — | Optional E-Hentai cookies (`ipb_member_id=...; ipb_pass_hash=...`) for reliable gallery page acquisition. |
| `LOCAL_TRANSLATOR_MODEL` | No | `Xenova/opus-mt-ja-en` | Local Hugging Face / Transformers.js ONNX model ID for Japanese→English synopsis translation. |
| `LOCAL_TRANSLATOR_CACHE_DIR` | No | `.cache/models` | Local directory where ONNX model weights are cached on disk. |

## Local Neural Translation Cache

Japanese descriptions are translated **locally in-process** using `@huggingface/transformers` (ONNX Runtime) rather than an external translation API.

- On the first run, the server warms up `Xenova/opus-mt-ja-en` in the background and caches the model weights under `.cache/models/` (git-ignored).
- Subsequent restarts load directly from `.cache/models/` with no re-download.

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Runs Express + Vite dev middleware on `http://localhost:3000`. |
| `npm run build` | Builds the production frontend bundle into `dist/`. |
| `npm run start` | Runs `node server.ts` directly (serves `dist/` when `NODE_ENV=production`, otherwise Vite middleware). |
| `npm run start:prod` | Cross-platform production server start (`NODE_ENV=production`). |
| `npm run cli -- "<title or archive.cbz>"` | Runs the standalone metadata resolver CLI against a title string or local `.cbz`/`.zip` archive. |
| `npm test` | Runs the full Node unit test suite across `src/tests/*.test.ts`. |
| `npm run lint` | Runs TypeScript typechecking (`tsc --noEmit`). |
| `npm run clean` | Removes `dist/` and temporary build output (cross-platform). |

## Troubleshooting

- **Port 3000 already in use**: Set `PORT=3001` in `.env` and restart `npm run dev`.
- **Node version error when running `npm start`**: Ensure Node.js `>= 22.14.0` is active (`node -v`). Native TypeScript execution in `node server.ts` requires Node 22.
- **MangaDot uploads disabled**: Confirm `MANGADOT_UPLOAD_TOKEN` is set in `.env` (not `.env.example`) and restart the server. The startup log prints whether MangaDot auth is configured.
