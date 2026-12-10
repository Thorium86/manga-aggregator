import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DLSITE_PRODUCT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DISCOVERY_PAGE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const CATALOG_SNAPSHOT_FRESH_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const CATALOG_SNAPSHOT_STALE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours SWR window

export interface CachedEnvelope<T> {
  v: 1;
  keyHash: string;
  storedAt: number;
  expiresAt: number;
  staleUntil: number;
  value: T;
}

export interface CacheLookupResult<T> {
  hit: boolean;
  fresh: boolean;
  stale: boolean;
  value?: T;
  storedAt?: number;
}

const DEFAULT_CACHE_ROOT = path.resolve(process.cwd(), '.cache', 'http-cache');
const MAX_MEMORY_ENTRIES = 600;
const SAFE_NAMESPACE_REGEX = /^[a-z0-9_-]{1,40}$/i;

function sanitizeNamespace(ns: string): string {
  const clean = ns.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  return SAFE_NAMESPACE_REGEX.test(clean) ? clean : 'default';
}

function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

/**
 * Persistent disk-backed TTL + stale-while-revalidate cache with an in-memory LRU hot layer.
 * Cache filenames are strictly SHA-256 hashes confined inside the configured cache root.
 * Never store credentials, cookies, or tokens in cached payloads.
 */
export class PersistentResponseCache {
  private readonly rootDir: string;
  private readonly memory = new Map<string, CachedEnvelope<unknown>>();

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(rootDir || DEFAULT_CACHE_ROOT);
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
    } else if (this.memory.size >= MAX_MEMORY_ENTRIES) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) {
        this.memory.delete(oldest);
      }
    }
    this.memory.set(memKey, env);
  }

  public get<T>(namespace: string, key: string, options?: { allowStale?: boolean }): CacheLookupResult<T> {
    const keyHash = hashKey(key);
    const memKey = `${sanitizeNamespace(namespace)}:${keyHash}`;
    const now = Date.now();
    const allowStale = Boolean(options?.allowStale);

    let env = this.memory.get(memKey) as CachedEnvelope<T> | undefined;

    if (!env) {
      const filePath = this.resolveEntryPath(namespace, keyHash);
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
      return { hit: false, fresh: false, stale: false };
    }

    if (now <= env.expiresAt) {
      return { hit: true, fresh: true, stale: false, value: env.value, storedAt: env.storedAt };
    }

    if (allowStale && now <= env.staleUntil) {
      return { hit: true, fresh: false, stale: true, value: env.value, storedAt: env.storedAt };
    }

    return { hit: false, fresh: false, stale: false };
  }

  public set<T>(
    namespace: string,
    key: string,
    value: T,
    ttlMs: number,
    staleTtlMs?: number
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
    };

    this.putMemory(memKey, env);

    const filePath = this.resolveEntryPath(safeNs, keyHash);
    if (!filePath) return;

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(env), 'utf8');
    } catch {
      // Non-fatal if cache cannot be written to disk
    }
  }

  public delete(namespace: string, key: string): void {
    const keyHash = hashKey(key);
    const safeNs = sanitizeNamespace(namespace);
    this.memory.delete(`${safeNs}:${keyHash}`);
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
}

export const sharedResponseCache = new PersistentResponseCache();
