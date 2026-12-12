import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export const HUB_SCHEMA_VERSION = 1;
const DEFAULT_DB_PATH = path.resolve('.cache', 'hub.db');

export interface SourceCallRecord {
  source: string;
  host: string;
  operation: string;
  status: number;
  ok: boolean;
  cacheHit: boolean;
  durationMs: number;
  errorCode?: string;
  createdAt?: number;
}

export interface SourceTelemetrySummary {
  source: string;
  totalCalls: number;
  okCalls: number;
  errorCalls: number;
  rateLimitedCalls: number;
  cacheHits: number;
  cacheHitRate: number;
  avgDurationMs: number;
  p95DurationMs: number;
  lastCallAt: number | null;
}

export interface HubDatabaseStats {
  dbPath: string;
  schemaVersion: number;
  sizeBytes: number;
  integrityOk: boolean;
  counts: {
    httpCache: number;
    sourceCalls: number;
    creators: number;
    creatorAliases: number;
    editions: number;
    curationOps: number;
    labels: number;
    unmappedTags: number;
    translations: number;
    uploadsLedger: number;
  };
}

/**
 * Swappable SQLite database wrapper built on Node 22's built-in `node:sqlite` (`DatabaseSync`).
 * Enforces WAL mode, foreign keys, busy timeout, parameterized queries, schema migrations via
 * `PRAGMA user_version`, rolling `VACUUM INTO` backups, and `PRAGMA integrity_check`.
 *
 * Security invariant: secrets (MANGADOT_UPLOAD_TOKEN, cookies, API keys) are NEVER stored here.
 */
export class HubDatabase {
  public readonly dbPath: string;
  private db: DatabaseSync;
  private closed = false;

  constructor(dbPath?: string) {
    this.dbPath =
      dbPath === ':memory:'
        ? ':memory:'
        : path.resolve(dbPath || process.env.HUB_DB_PATH?.trim() || DEFAULT_DB_PATH);

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.configurePragmas();
    this.migrate();
  }

  private configurePragmas(): void {
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  public getSchemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version;').get() as { user_version?: number } | undefined;
    return Number(row?.user_version ?? 0);
  }

  private migrate(): void {
    const currentVersion = this.getSchemaVersion();
    if (currentVersion >= HUB_SCHEMA_VERSION) return;

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      if (currentVersion < 1) {
        this.applyMigrationV1();
      }
      this.db.exec(`PRAGMA user_version = ${HUB_SCHEMA_VERSION};`);
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  private applyMigrationV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS http_cache (
        namespace TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        body_json TEXT NOT NULL,
        status INTEGER NOT NULL DEFAULT 200,
        etag TEXT,
        last_modified TEXT,
        is_negative INTEGER NOT NULL DEFAULT 0,
        byte_size INTEGER NOT NULL DEFAULT 0,
        stored_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_access INTEGER NOT NULL,
        PRIMARY KEY (namespace, cache_key)
      );
      CREATE INDEX IF NOT EXISTS idx_http_cache_expires ON http_cache(expires_at);
      CREATE INDEX IF NOT EXISTS idx_http_cache_lru ON http_cache(last_access);

      CREATE TABLE IF NOT EXISTS source_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        host TEXT NOT NULL,
        operation TEXT NOT NULL,
        status INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL,
        error_code TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_source_calls_source_time ON source_calls(source, created_at DESC);

      CREATE TABLE IF NOT EXISTS creators (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('artist', 'circle')),
        canonical_name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_creators_norm ON creators(normalized_name);

      CREATE TABLE IF NOT EXISTS creator_aliases (
        creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
        alias TEXT NOT NULL,
        normalized_alias TEXT NOT NULL,
        source TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.8,
        human_confirmed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (creator_id, normalized_alias)
      );
      CREATE INDEX IF NOT EXISTS idx_creator_aliases_norm ON creator_aliases(normalized_alias);

      CREATE TABLE IF NOT EXISTS artist_in_circle (
        artist_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
        circle_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.8,
        human_confirmed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (artist_id, circle_id)
      );

      CREATE TABLE IF NOT EXISTS editions (
        edition_key TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        title TEXT NOT NULL,
        title_native TEXT NOT NULL DEFAULT '',
        title_english TEXT NOT NULL DEFAULT '',
        normalized_title TEXT NOT NULL DEFAULT '',
        creators_text TEXT NOT NULL DEFAULT '',
        tags_text TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT '',
        page_count INTEGER,
        release_date TEXT,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_editions_source ON editions(source, source_id);
      CREATE INDEX IF NOT EXISTS idx_editions_norm ON editions(normalized_title);

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        edition_key UNINDEXED,
        title,
        title_native,
        title_english,
        creators_text,
        tags_text,
        source_id,
        tokenize = 'trigram'
      );

      CREATE TABLE IF NOT EXISTS curation_ops (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        catalog_key TEXT NOT NULL,
        seq INTEGER NOT NULL,
        op_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        inverse_of INTEGER,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_curation_ops_catalog ON curation_ops(catalog_key, seq ASC);

      CREATE TABLE IF NOT EXISTS labels (
        id TEXT PRIMARY KEY,
        a_key TEXT NOT NULL,
        b_key TEXT NOT NULL,
        label TEXT NOT NULL CHECK (label IN ('same', 'different')),
        origin TEXT NOT NULL,
        category TEXT,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_labels_origin ON labels(origin);

      CREATE TABLE IF NOT EXISTS tag_map (
        raw_tag TEXT PRIMARY KEY,
        canonical_tag TEXT NOT NULL,
        namespace TEXT NOT NULL DEFAULT 'other',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tag_unmapped (
        raw_tag TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 1,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS translations (
        source_hash TEXT PRIMARY KEY,
        source_text TEXT NOT NULL,
        translated_text TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cover_hashes (
        url TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        dhash TEXT,
        width INTEGER,
        height INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        progress_json TEXT NOT NULL DEFAULT '{}',
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS job_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        level TEXT NOT NULL DEFAULT 'info',
        message TEXT NOT NULL,
        data_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS uploads_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        manga_id TEXT NOT NULL,
        chapter_number TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'en',
        cbz_sha256 TEXT,
        source_url TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  public prepare(sql: string) {
    return this.db.prepare(sql);
  }

  public run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }

  public get<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  public all<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Telemetry & Quality Helpers
  // ---------------------------------------------------------------------------

  public recordSourceCall(record: SourceCallRecord): void {
    this.run(
      `INSERT INTO source_calls (source, host, operation, status, ok, cache_hit, duration_ms, error_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.source,
      record.host,
      record.operation,
      record.status,
      record.ok ? 1 : 0,
      record.cacheHit ? 1 : 0,
      Math.max(0, Math.round(record.durationMs)),
      record.errorCode ?? null,
      record.createdAt ?? Date.now()
    );
  }

  public getSourceTelemetry(windowMs = 24 * 60 * 60 * 1000): SourceTelemetrySummary[] {
    const cutoff = Date.now() - Math.max(1000, windowMs);
    const rows = this.all<{
      source: string;
      status: number;
      ok: number;
      cache_hit: number;
      duration_ms: number;
      created_at: number;
    }>(
      `SELECT source, status, ok, cache_hit, duration_ms, created_at
       FROM source_calls
       WHERE created_at >= ?
       ORDER BY created_at DESC
       LIMIT 5000`,
      cutoff
    );

    const bySource = new Map<
      string,
      {
        total: number;
        ok: number;
        errors: number;
        rateLimited: number;
        cacheHits: number;
        durations: number[];
        lastCallAt: number | null;
      }
    >();

    for (const r of rows) {
      let bucket = bySource.get(r.source);
      if (!bucket) {
        bucket = {
          total: 0,
          ok: 0,
          errors: 0,
          rateLimited: 0,
          cacheHits: 0,
          durations: [],
          lastCallAt: null,
        };
        bySource.set(r.source, bucket);
      }
      bucket.total += 1;
      if (r.ok === 1) bucket.ok += 1;
      else bucket.errors += 1;
      if (r.status === 429) bucket.rateLimited += 1;
      if (r.cache_hit === 1) bucket.cacheHits += 1;
      bucket.durations.push(r.duration_ms);
      if (bucket.lastCallAt === null || r.created_at > bucket.lastCallAt) {
        bucket.lastCallAt = r.created_at;
      }
    }

    const out: SourceTelemetrySummary[] = [];
    for (const [source, b] of bySource.entries()) {
      b.durations.sort((x, y) => x - y);
      const sum = b.durations.reduce((acc, v) => acc + v, 0);
      const p95Idx = Math.min(b.durations.length - 1, Math.floor(b.durations.length * 0.95));
      out.push({
        source,
        totalCalls: b.total,
        okCalls: b.ok,
        errorCalls: b.errors,
        rateLimitedCalls: b.rateLimited,
        cacheHits: b.cacheHits,
        cacheHitRate: b.total > 0 ? Number((b.cacheHits / b.total).toFixed(4)) : 0,
        avgDurationMs: b.durations.length > 0 ? Math.round(sum / b.durations.length) : 0,
        p95DurationMs: b.durations.length > 0 ? b.durations[p95Idx] : 0,
        lastCallAt: b.lastCallAt,
      });
    }
    return out.sort((a, b) => a.source.localeCompare(b.source));
  }

  public recordUnmappedTag(rawTag: string, source: string): void {
    const clean = rawTag.trim();
    if (!clean) return;
    const now = Date.now();
    this.run(
      `INSERT INTO tag_unmapped (raw_tag, source, seen_count, last_seen_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(raw_tag) DO UPDATE SET
         seen_count = seen_count + 1,
         last_seen_at = excluded.last_seen_at`,
      clean,
      source,
      now
    );
  }

  public listTopUnmappedTags(limit = 30): Array<{ rawTag: string; source: string; seenCount: number; lastSeenAt: number }> {
    const rows = this.all<{
      raw_tag: string;
      source: string;
      seen_count: number;
      last_seen_at: number;
    }>(
      `SELECT raw_tag, source, seen_count, last_seen_at
       FROM tag_unmapped
       ORDER BY seen_count DESC, last_seen_at DESC
       LIMIT ?`,
      Math.max(1, Math.min(200, limit))
    );
    return rows.map((r) => ({
      rawTag: r.raw_tag,
      source: r.source,
      seenCount: r.seen_count,
      lastSeenAt: r.last_seen_at,
    }));
  }

  public getKv<T>(key: string): T | null {
    const row = this.get<{ value_json: string }>('SELECT value_json FROM workspace_kv WHERE key = ?', key);
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setKv(key: string, value: unknown): void {
    this.run(
      `INSERT INTO workspace_kv (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      Date.now()
    );
  }

  // ---------------------------------------------------------------------------
  // Backups & Integrity (Workstream B7)
  // ---------------------------------------------------------------------------

  public checkIntegrity(): { ok: boolean; messages: string[] } {
    const rows = this.all<{ integrity_check?: string }>('PRAGMA integrity_check;');
    const messages = rows.map((r) => String(r.integrity_check ?? ''));
    const ok = messages.length === 1 && messages[0].toLowerCase() === 'ok';
    return { ok, messages };
  }

  public createRollingBackup(backupDir?: string, keepLast = 7): string | null {
    if (this.dbPath === ':memory:') return null;
    const targetDir = path.resolve(backupDir || path.join(path.dirname(this.dbPath), 'backups'));
    fs.mkdirSync(targetDir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const targetFile = path.join(targetDir, `hub-${stamp}.db`);
    const escapedPath = targetFile.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escapedPath}';`);

    // Prune older rolling backups
    const files = fs
      .readdirSync(targetDir)
      .filter((f) => f.startsWith('hub-') && f.endsWith('.db'))
      .sort();
    while (files.length > keepLast) {
      const oldest = files.shift()!;
      try {
        fs.unlinkSync(path.join(targetDir, oldest));
      } catch {
        // ignore cleanup error
      }
    }

    return targetFile;
  }

  public getStats(): HubDatabaseStats {
    const countOf = (table: string): number => {
      const row = this.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${table}`);
      return Number(row?.cnt ?? 0);
    };
    const sizeBytes =
      this.dbPath !== ':memory:' && fs.existsSync(this.dbPath)
        ? fs.statSync(this.dbPath).size
        : 0;
    const integrity = this.checkIntegrity();

    return {
      dbPath: this.dbPath,
      schemaVersion: this.getSchemaVersion(),
      sizeBytes,
      integrityOk: integrity.ok,
      counts: {
        httpCache: countOf('http_cache'),
        sourceCalls: countOf('source_calls'),
        creators: countOf('creators'),
        creatorAliases: countOf('creator_aliases'),
        editions: countOf('editions'),
        curationOps: countOf('curation_ops'),
        labels: countOf('labels'),
        unmappedTags: countOf('tag_unmapped'),
        translations: countOf('translations'),
        uploadsLedger: countOf('uploads_ledger'),
      },
    };
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

let sharedDbInstance: HubDatabase | null = null;

export function getSharedHubDatabase(): HubDatabase {
  if (!sharedDbInstance) {
    sharedDbInstance = new HubDatabase();
  }
  return sharedDbInstance;
}

export function closeSharedHubDatabase(): void {
  if (sharedDbInstance) {
    sharedDbInstance.close();
    sharedDbInstance = null;
  }
}
