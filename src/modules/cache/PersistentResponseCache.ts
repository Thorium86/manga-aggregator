import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getSharedHubDatabase, type HubDatabase } from '../db/HubDatabase.ts';

export const DLSITE_PRODUCT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DISCOVERY_PAGE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const CATALOG_SNAPSHOT_FRESH_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const CATALOG_SNAPSHOT_STALE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours SWR window
export const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for 404/not-found entries
export const DEFAULT_MAX_DISK_BYTES = 500 * 1024 * 1024; // 500 MB cap

export interface CachedEnvelope<T> {
  v: 1;
  keyHash: string;
  storedAt: number;
  expiresAt: number;
  staleUntil: number;
  value: T;
  isNegative?: boolean;
  etag?: string;
  lastModified?: string;
}

export interface CacheLookupResult<T> {
  hit: boolean;
  fresh: boolean;
  stale: boolean;
  isNegative?: boolean;
  value?: T;
  storedAt?: number;
  etag?: string;
  lastModified?: string;
}

export interface CacheRuntimeStats {
  backend: 'sqlite' | 'fs';
  memoryEntries: number;
  hits: number;
  misses: number;
  negativeHits: number;
  staleHits: number;
  hitRate: number;
  evictions: number;
}

export interface PersistentResponseCacheOptions {
  db?: HubDatabase | null;
  maxDiskBytes?: number;
  maxMemoryEntries?: number;
}

const DEFAULT_CACHE_ROOT = path.resolve(process.cwd(), '.cache', 'http-cache');
const DEFAULT_MAX_MEMORY_ENTRIES = 600;
const SAFE_NAMESPACE_REGEX = /^[a-z0-9_-]{1,40}$/i;

function sanitizeNamespace(ns: string): string {
  const clean = ns.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  return SAFE_NAMESPACE_REGEX.test(clean) ? clean : 'default';
}

function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

/**
 * Persistent TTL + stale-while-revalidate + negative-caching store with a true-LRU
 * hot memory layer and optional SQLite (`http_cache`) persistence with disk size-cap eviction.
 *
 * Security invariant: never store credentials, cookies, or tokens in cached payloads.
 */
export class PersistentResponseCache {
  private readonly rootDir: string;
  private readonly db: HubDatabase | null;
  private readonly maxDiskBytes: number;
  private readonly maxMemoryEntries: number;
  private readonly memory = new Map<string, CachedEnvelope<unknown>>();

  private hitCount = 0;
  private missCount = 0;
  private negativeHitCount = 0;
  private staleHitCount = 0;
  private evictionCount = 0;
  private writesSinceEvictCheck = 0;

  constructor(rootDir?: string, options?: PersistentResponseCacheOptions) {
    this.rootDir = path.resolve(rootDir || DEFAULT_CACHE_ROOT);
    this.maxDiskBytes = options?.maxDiskBytes ?? DEFAULT_MAX_DISK_BYTES;
    this.maxMemoryEntries = options?.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES;
    // When an explicit rootDir is passed without an explicit db, preserve isolated fs mode (e.g. unit tests).
    if (options?.db !== undefined) {
      this.db = options.db;
    } else if (!rootDir) {
      this.db = getSharedHubDatabase();
    } else {
      this.db = null;
    }
  }

  private resolveEntryPath(namespace: string, keyHash: string): string | null {
    const safeNs = sanitizeNamespace(namespace);
    const nsDir = path.resolve(this.rootDir, safeNs);
    const filePath = path.resolve(nsDir, `${keyHash}.json`);
    const rootWithSep = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : `${this.rootDir}${path.sep}`;
    if (!filePath.startsWith(rootWithSep)) {
      return null;
    }
    return filePath;
  }

  private putMemory(memKey: string, env: CachedEnvelope<unknown>): void {
    if (this.memory.has(memKey)) {
      this.memory.delete(memKey);
    } else if (this.memory.size >= this.maxMemoryEntries) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) {
        this.memory.delete(oldest);
        this.evictionCount += 1;
      }
    }
    this.memory.set(memKey, env);
  }

  private touchMemory(memKey: string, env: CachedEnvelope<unknown>): void {
    // True LRU promotion: delete + re-insert at Map tail
    this.memory.delete(memKey);
    this.memory.set(memKey, env);
  }

  public get<T>(
    namespace: string,
    key: string,
    options?: { allowStale?: boolean }
  ): CacheLookupResult<T> {
    const safeNs = sanitizeNamespace(namespace);
    const keyHash = hashKey(key);
    const memKey = `${safeNs}:${keyHash}`;
    const now = Date.now();
    const allowStale = Boolean(options?.allowStale);

    let env = this.memory.get(memKey) as CachedEnvelope<T> | undefined;

    if (env) {
      this.touchMemory(memKey, env);
    } else if (this.db) {
      try {
        const row = this.db.get<{
          body_json: string;
          etag: string | null;
          last_modified: string | null;
          is_negative: number;
          stored_at: number;
          expires_at: number;
        }>(
          `SELECT body_json, etag, last_modified, is_negative, stored_at, expires_at
           FROM http_cache
           WHERE namespace = ? AND cache_key = ?`,
          safeNs,
          keyHash
        );
        if (row) {
          const parsed = JSON.parse(row.body_json) as CachedEnvelope<T>;
          if (parsed && parsed.v === 1 && parsed.keyHash === keyHash) {
            env = {
              ...parsed,
              isNegative: row.is_negative === 1 || parsed.isNegative,
              etag: row.etag ?? parsed.etag,
              lastModified: row.last_modified ?? parsed.lastModified,
            };
            this.putMemory(memKey, env);
            this.db.run(
              'UPDATE http_cache SET last_access = ? WHERE namespace = ? AND cache_key = ?',
              now,
              safeNs,
              keyHash
            );
          }
        }
      } catch {
        // Ignore corrupted SQLite cache entry
      }
    } else {
      const filePath = this.resolveEntryPath(safeNs, keyHash);
      if (filePath && fs.existsSync(filePath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CachedEnvelope<T>;
          if (parsed && parsed.v === 1 && parsed.keyHash === keyHash) {
            env = parsed;
            this.putMemory(memKey, parsed);
          }
        } catch {
          // Ignore corrupted cache file
        }
      }
    }

    if (!env) {
      this.missCount += 1;
      return { hit: false, fresh: false, stale: false };
    }

    if (now <= env.expiresAt) {
      this.hitCount += 1;
      if (env.isNegative) this.negativeHitCount += 1;
      return {
        hit: true,
        fresh: true,
        stale: false,
        isNegative: Boolean(env.isNegative),
        value: env.isNegative ? undefined : env.value,
        storedAt: env.storedAt,
        etag: env.etag,
        lastModified: env.lastModified,
      };
    }

    if (allowStale && !env.isNegative && now <= env.staleUntil) {
      this.hitCount += 1;
      this.staleHitCount += 1;
      return {
        hit: true,
        fresh: false,
        stale: true,
        isNegative: false,
        value: env.value,
        storedAt: env.storedAt,
        etag: env.etag,
        lastModified: env.lastModified,
      };
    }

    this.missCount += 1;
    return {
      hit: false,
      fresh: false,
      stale: false,
      etag: env.etag,
      lastModified: env.lastModified,
    };
  }

  public set<T>(
    namespace: string,
    key: string,
    value: T,
    ttlMs: number,
    staleTtlMs?: number,
    meta?: { etag?: string; lastModified?: string; isNegative?: boolean; status?: number }
  ): void {
    const keyHash = hashKey(key);
    const safeNs = sanitizeNamespace(namespace);
    const memKey = `${safeNs}:${keyHash}`;
    const now = Date.now();
    const effectiveTtl = Math.max(1000, Math.floor(ttlMs));
    const effectiveStale = Math.max(effectiveTtl, Math.floor(staleTtlMs ?? effectiveTtl));

    const env: CachedEnvelope<T> = {
      v: 1,
      keyHash,
      storedAt: now,
      expiresAt: now + effectiveTtl,
      staleUntil: now + effectiveStale,
      value,
      ...(meta?.isNegative ? { isNegative: true } : {}),
      ...(meta?.etag ? { etag: meta.etag } : {}),
      ...(meta?.lastModified ? { lastModified: meta.lastModified } : {}),
    };

    this.putMemory(memKey, env);

    const serialized = JSON.stringify(env);

    if (this.db) {
      try {
        const byteSize = Buffer.byteLength(serialized, 'utf8');
        this.db.run(
          `INSERT INTO http_cache (
             namespace, cache_key, body_json, status, etag, last_modified,
             is_negative, byte_size, stored_at, expires_at, last_access
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(namespace, cache_key) DO UPDATE SET
             body_json = excluded.body_json,
             status = excluded.status,
             etag = excluded.etag,
             last_modified = excluded.last_modified,
             is_negative = excluded.is_negative,
             byte_size = excluded.byte_size,
             stored_at = excluded.stored_at,
             expires_at = excluded.expires_at,
             last_access = excluded.last_access`,
          safeNs,
          keyHash,
          serialized,
          meta?.status ?? (meta?.isNegative ? 404 : 200),
          meta?.etag ?? null,
          meta?.lastModified ?? null,
          meta?.isNegative ? 1 : 0,
          byteSize,
          now,
          env.expiresAt,
          now
        );
        this.writesSinceEvictCheck += 1;
        if (this.writesSinceEvictCheck >= 25) {
          this.writesSinceEvictCheck = 0;
          this.evictIfOverCap();
        }
      } catch {
        // Non-fatal if cache cannot be written
      }
      return;
    }

    const filePath = this.resolveEntryPath(safeNs, keyHash);
    if (!filePath) return;

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, serialized, 'utf8');
    } catch {
      // Non-fatal if cache cannot be written to disk
    }
  }

  /**
   * Stores a short-lived negative cache entry (e.g. 404 or confirmed not-found)
   * so repeated queries do not hammer upstream sites.
   */
  public setNegative(namespace: string, key: string, ttlMs = NEGATIVE_CACHE_TTL_MS): void {
    this.set<null>(namespace, key, null, ttlMs, ttlMs, { isNegative: true, status: 404 });
  }

  /**
   * Prunes expired entries and, if SQLite cache exceeds `maxDiskBytes`, evicts the least-recently-used
   * entries down to 80% of the cap.
   */
  public evictIfOverCap(): { deletedExpired: number; deletedLru: number } {
    if (!this.db) return { deletedExpired: 0, deletedLru: 0 };
    const now = Date.now();
    const expiredRes = this.db.run(
      'DELETE FROM http_cache WHERE expires_at < ? AND is_negative = 1',
      now
    );
    const deletedExpired = Number(expiredRes.changes ?? 0);

    const totalRow = this.db.get<{ total: number | null }>(
      'SELECT SUM(byte_size) AS total FROM http_cache'
    );
    const totalBytes = Number(totalRow?.total ?? 0);
    if (totalBytes <= this.maxDiskBytes) {
      return { deletedExpired, deletedLru: 0 };
    }

    const targetBytes = Math.floor(this.maxDiskBytes * 0.8);
    let reclaimed = 0;
    let deletedLru = 0;
    const candidates = this.db.all<{ namespace: string; cache_key: string; byte_size: number }>(
      'SELECT namespace, cache_key, byte_size FROM http_cache ORDER BY last_access ASC LIMIT 500'
    );
    this.db.transaction(() => {
      const delStmt = this.db!.prepare(
        'DELETE FROM http_cache WHERE namespace = ? AND cache_key = ?'
      );
      for (const row of candidates) {
        if (totalBytes - reclaimed <= targetBytes) break;
        delStmt.run(row.namespace, row.cache_key);
        this.memory.delete(`${row.namespace}:${row.cache_key}`);
        reclaimed += row.byte_size;
        deletedLru += 1;
      }
    });

    this.evictionCount += deletedLru;
    return { deletedExpired, deletedLru };
  }

  public delete(namespace: string, key: string): void {
    const keyHash = hashKey(key);
    const safeNs = sanitizeNamespace(namespace);
    this.memory.delete(`${safeNs}:${keyHash}`);
    if (this.db) {
      this.db.run('DELETE FROM http_cache WHERE namespace = ? AND cache_key = ?', safeNs, keyHash);
      return;
    }
    const filePath = this.resolveEntryPath(safeNs, keyHash);
    if (filePath && fs.existsSync(filePath)) {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {
        // ignore
      }
    }
  }

  public clearMemory(): void {
    this.memory.clear();
  }

  public getStats(): CacheRuntimeStats {
    const total = this.hitCount + this.missCount;
    return {
      backend: this.db ? 'sqlite' : 'fs',
      memoryEntries: this.memory.size,
      hits: this.hitCount,
      misses: this.missCount,
      negativeHits: this.negativeHitCount,
      staleHits: this.staleHitCount,
      hitRate: total > 0 ? Number((this.hitCount / total).toFixed(4)) : 0,
      evictions: this.evictionCount,
    };
  }
}

export const sharedResponseCache = new PersistentResponseCache();
