import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type VcrMode = 'replay' | 'record' | 'passthrough';

export interface VcrInteraction {
  key: string;
  method: string;
  url: string;
  requestBodyHash?: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  recordedAt: string;
}

export interface VcrCassette {
  version: 1;
  name: string;
  interactions: VcrInteraction[];
}

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-csrf-token',
  'proxy-authorization',
  'x-auth-token',
]);

const SENSITIVE_QUERY_PARAMS = new Set([
  'api_key',
  'apikey',
  'token',
  'key',
  'passhash',
  'ipb_pass_hash',
  'ipb_member_id',
  'secret',
  'signature',
]);

/**
 * Scrubs sensitive authentication query parameters from a URL before cassette storage or lookup.
 */
export function scrubUrlForVcr(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Removes sensitive cookies, auth tokens, and CSRF headers before saving cassettes to disk.
 */
export function scrubHeadersForVcr(
  headers: Record<string, string> | Headers
): Record<string, string> {
  const out: Record<string, string> = {};
  const entries =
    headers instanceof Headers ? Array.from(headers.entries()) : Object.entries(headers);
  for (const [k, v] of entries) {
    const lower = k.toLowerCase();
    if (SENSITIVE_HEADER_NAMES.has(lower)) continue;
    out[lower] = v;
  }
  return out;
}

/**
 * Scrubs obvious bearer tokens or cookie values embedded in response bodies.
 */
export function scrubBodyForVcr(body: string): string {
  return body
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/(ipb_pass_hash|ipb_member_id|csrf_token|session_id)=[^;\s"'&]+/gi, '$1=[REDACTED]');
}

export function computeVcrKey(method: string, rawUrl: string, body?: string): string {
  const normalizedUrl = scrubUrlForVcr(rawUrl);
  const bodyHash = body ? crypto.createHash('sha256').update(body).digest('hex').slice(0, 12) : '';
  return `${method.toUpperCase()} ${normalizedUrl}${bodyHash ? `#${bodyHash}` : ''}`;
}

/**
 * Deterministic HTTP record/replay cassette runner.
 * Default mode is `'replay'` so CI and unit tests never hit live external websites.
 */
export class VcrCassetteStore {
  public readonly mode: VcrMode;
  public readonly cassettePath: string;
  private interactions = new Map<string, VcrInteraction>();
  private dirty = false;

  constructor(options: { cassettePath: string; mode?: VcrMode }) {
    this.cassettePath = path.resolve(options.cassettePath);
    const envMode = process.env.VCR_MODE?.trim().toLowerCase();
    this.mode =
      options.mode ??
      (envMode === 'record' || envMode === 'passthrough' || envMode === 'replay'
        ? envMode
        : 'replay');

    if (fs.existsSync(this.cassettePath)) {
      const parsed = JSON.parse(fs.readFileSync(this.cassettePath, 'utf8')) as VcrCassette;
      for (const item of parsed.interactions ?? []) {
        this.interactions.set(item.key, item);
      }
    }
  }

  public addFixture(input: {
    method: string;
    url: string;
    requestBody?: string;
    status: number;
    headers?: Record<string, string>;
    body: string;
  }): void {
    const key = computeVcrKey(input.method, input.url, input.requestBody);
    const scrubbedHeaders = scrubHeadersForVcr(input.headers ?? {});
    const scrubbedBody = scrubBodyForVcr(input.body);
    this.interactions.set(key, {
      key,
      method: input.method.toUpperCase(),
      url: scrubUrlForVcr(input.url),
      requestBodyHash: input.requestBody
        ? crypto.createHash('sha256').update(input.requestBody).digest('hex').slice(0, 12)
        : undefined,
      status: input.status,
      headers: scrubbedHeaders,
      body: scrubbedBody,
      recordedAt: new Date().toISOString(),
    });
    this.dirty = true;
  }

  public createFetch(upstreamFetch: typeof fetch = fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const bodyStr = typeof init?.body === 'string' ? init.body : undefined;
      const key = computeVcrKey(method, url, bodyStr);

      if (this.mode === 'passthrough') {
        return upstreamFetch(input, init);
      }

      const cached = this.interactions.get(key);
      if (cached) {
        return new Response(cached.body, {
          status: cached.status,
          headers: cached.headers,
        });
      }

      if (this.mode === 'replay') {
        throw new Error(`VCR replay miss (offline test mode): no fixture recorded for "${key}"`);
      }

      const liveRes = await upstreamFetch(input, init);
      const rawText = await liveRes.text();
      const scrubbedHeaders = scrubHeadersForVcr(liveRes.headers);
      const scrubbedBody = scrubBodyForVcr(rawText);

      this.interactions.set(key, {
        key,
        method,
        url: scrubUrlForVcr(url),
        requestBodyHash: bodyStr
          ? crypto.createHash('sha256').update(bodyStr).digest('hex').slice(0, 12)
          : undefined,
        status: liveRes.status,
        headers: scrubbedHeaders,
        body: scrubbedBody,
        recordedAt: new Date().toISOString(),
      });
      this.dirty = true;
      return new Response(scrubbedBody, {
        status: liveRes.status,
        headers: scrubbedHeaders,
      });
    }) as typeof fetch;
  }

  public save(): void {
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.cassettePath), { recursive: true });
    const payload: VcrCassette = {
      version: 1,
      name: path.basename(this.cassettePath, '.json'),
      interactions: Array.from(this.interactions.values()),
    };
    const tmp = `${this.cassettePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.cassettePath);
    this.dirty = false;
  }

  public size(): number {
    return this.interactions.size;
  }
}
