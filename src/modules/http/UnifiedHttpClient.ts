import { performance } from 'node:perf_hooks';
import {
  NEGATIVE_CACHE_TTL_MS,
  PersistentResponseCache,
  sharedResponseCache,
} from '../cache/PersistentResponseCache.ts';
import { getSharedHubDatabase, type HubDatabase } from '../db/HubDatabase.ts';
import {
  AdaptiveHostLimiter,
  sharedAdaptiveHostLimiter,
  type HostLimiterPolicy,
  type RequestPriority,
} from './AdaptiveHostLimiter.ts';
import { SingleFlight, sharedSingleFlight } from './SingleFlight.ts';
import { safeFetchWithRedirects } from './ssrfGuard.ts';

export interface UnifiedHttpRequestOptions {
  source: string;
  operation: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  priority?: RequestPriority;
  limiterPolicy?: HostLimiterPolicy;
  cache?: {
    namespace: string;
    key: string;
    ttlMs: number;
    staleTtlMs?: number;
    negativeTtlMs?: number;
  };
  coalesceKey?: string;
  signal?: AbortSignal;
  validateUrl?: (rawUrl: string) => URL | null;
  fetchImpl?: typeof fetch;
  dnsLookup?:
    | ((host: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>)
    | null;
}

export interface UnifiedHttpResponse {
  status: number;
  ok: boolean;
  text: string;
  headers: Record<string, string>;
  fromCache: boolean;
  isNegativeCacheHit: boolean;
  durationMs: number;
}

function defaultPublicHttpsValidator(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Workstream C2 unified HTTP middleware stack combining:
 * 1. SSRF host/DNS/manual-redirect/streaming-size guard
 * 2. TTL + ETag conditional (`If-None-Match`) + negative caching
 * 3. Ref-counted abort-safe SingleFlight request coalescing
 * 4. Adaptive AIMD host limiter + priority lane + circuit breaker
 * 5. SQLite `source_calls` telemetry recording
 */
export class UnifiedHttpClient {
  private readonly cache: PersistentResponseCache | null;
  private readonly limiter: AdaptiveHostLimiter;
  private readonly singleFlight: SingleFlight;
  private readonly explicitDb: HubDatabase | null | undefined;
  private readonly defaultFetchImpl?: typeof fetch;
  private readonly defaultDnsLookup?:
    | ((host: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>)
    | null;

  constructor(options?: {
    cache?: PersistentResponseCache | null;
    limiter?: AdaptiveHostLimiter;
    singleFlight?: SingleFlight;
    db?: HubDatabase | null;
    fetchImpl?: typeof fetch;
    dnsLookup?:
      | ((host: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>)
      | null;
  }) {
    this.cache = options?.cache !== undefined ? options.cache : sharedResponseCache;
    this.limiter = options?.limiter ?? sharedAdaptiveHostLimiter;
    this.singleFlight = options?.singleFlight ?? sharedSingleFlight;
    this.explicitDb = options?.db;
    this.defaultFetchImpl = options?.fetchImpl;
    this.defaultDnsLookup = options?.dnsLookup;
  }

  private getDb(): HubDatabase | null {
    if (this.explicitDb !== undefined) return this.explicitDb;
    return getSharedHubDatabase();
  }

  public async requestText(
    rawUrl: string,
    options: UnifiedHttpRequestOptions
  ): Promise<UnifiedHttpResponse> {
    const startedAt = performance.now();
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();

    // 1. Check cache (including negative cache and ETag capture)
    let conditionalEtag: string | undefined;
    if (this.cache && options.cache) {
      const lookup = this.cache.get<string>(options.cache.namespace, options.cache.key);
      if (lookup.hit) {
        const durationMs = Math.round(performance.now() - startedAt);
        this.getDb()?.recordSourceCall({
          source: options.source,
          host,
          operation: options.operation,
          status: lookup.isNegative ? 404 : 200,
          ok: !lookup.isNegative,
          cacheHit: true,
          durationMs,
        });
        return {
          status: lookup.isNegative ? 404 : 200,
          ok: !lookup.isNegative,
          text: lookup.value ?? '',
          headers: {},
          fromCache: true,
          isNegativeCacheHit: Boolean(lookup.isNegative),
          durationMs,
        };
      }
      conditionalEtag = lookup.etag;
    }

    const executeUpstream = async (flightSignal: AbortSignal): Promise<UnifiedHttpResponse> => {
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      if (conditionalEtag && !headers['If-None-Match']) {
        headers['If-None-Match'] = conditionalEtag;
      }

      const fetchTask = async (): Promise<UnifiedHttpResponse> => {
        const res = await safeFetchWithRedirects(rawUrl, {
          method: options.method ?? 'GET',
          headers,
          body: options.body,
          maxBytes: options.maxBytes ?? 15 * 1024 * 1024,
          timeoutMs: options.timeoutMs ?? 15_000,
          signal: flightSignal,
          validateUrl: options.validateUrl ?? defaultPublicHttpsValidator,
          fetchImpl: options.fetchImpl ?? this.defaultFetchImpl,
          dnsLookup: options.dnsLookup !== undefined ? options.dnsLookup : this.defaultDnsLookup,
        });

        const responseHeaders: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          responseHeaders[k.toLowerCase()] = v;
        });

        // 304 Not Modified: refresh stale cache entry if available
        if (res.status === 304 && this.cache && options.cache) {
          const staleLookup = this.cache.get<string>(options.cache.namespace, options.cache.key, {
            allowStale: true,
          });
          if (staleLookup.value !== undefined) {
            this.cache.set(
              options.cache.namespace,
              options.cache.key,
              staleLookup.value,
              options.cache.ttlMs,
              options.cache.staleTtlMs,
              { etag: responseHeaders.etag ?? conditionalEtag, status: 200 }
            );
            return {
              status: 200,
              ok: true,
              text: staleLookup.value,
              headers: responseHeaders,
              fromCache: true,
              isNegativeCacheHit: false,
              durationMs: Math.round(performance.now() - startedAt),
            };
          }
        }

        if (res.status === 429 || res.status >= 500) {
          const err = new Error(`Upstream HTTP ${res.status} from ${host}`) as Error & {
            status: number;
            response: { status: number; headers: Record<string, string> };
          };
          err.status = res.status;
          err.response = { status: res.status, headers: responseHeaders };
          throw err;
        }

        const text = res.bytes.toString('utf8');
        if (this.cache && options.cache) {
          if (res.ok) {
            this.cache.set(
              options.cache.namespace,
              options.cache.key,
              text,
              options.cache.ttlMs,
              options.cache.staleTtlMs,
              {
                etag: responseHeaders.etag,
                lastModified: responseHeaders['last-modified'],
                status: res.status,
              }
            );
          } else if (res.status === 404) {
            this.cache.setNegative(
              options.cache.namespace,
              options.cache.key,
              options.cache.negativeTtlMs ?? NEGATIVE_CACHE_TTL_MS
            );
          }
        }

        return {
          status: res.status,
          ok: res.ok,
          text,
          headers: responseHeaders,
          fromCache: false,
          isNegativeCacheHit: false,
          durationMs: Math.round(performance.now() - startedAt),
        };
      };

      try {
        const result = await this.limiter.execute(host, fetchTask, {
          priority: options.priority ?? 'interactive',
          policy: options.limiterPolicy,
          signal: flightSignal,
        });
        this.getDb()?.recordSourceCall({
          source: options.source,
          host,
          operation: options.operation,
          status: result.status,
          ok: result.ok,
          cacheHit: result.fromCache,
          durationMs: result.durationMs,
        });
        return result;
      } catch (err) {
        const durationMs = Math.round(performance.now() - startedAt);
        const status =
          typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : 0;
        const code = err instanceof Error ? err.name : 'UnknownError';
        this.getDb()?.recordSourceCall({
          source: options.source,
          host,
          operation: options.operation,
          status,
          ok: false,
          cacheHit: false,
          durationMs,
          errorCode: code,
        });
        throw err;
      }
    };

    if (options.coalesceKey) {
      return this.singleFlight.do(options.coalesceKey, executeUpstream, options.signal);
    }

    const controller = new AbortController();
    const signal = options.signal ?? controller.signal;
    return executeUpstream(signal);
  }
}

export const sharedUnifiedHttpClient = new UnifiedHttpClient();
