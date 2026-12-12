import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const MIN_SESSION_SECRET_LENGTH = 16;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface BindSecurityConfig {
  host: string;
  isLoopback: boolean;
  isManagedCloudRun: boolean;
  sessionSecret: string | null;
}

export interface RequestSecurityOptions {
  /** Additional allowed Host header hostnames (without port), lowercased. */
  allowedHosts?: string[];
  /** Additional allowed Origin header values (e.g. "https://example.com"). */
  allowedOrigins?: string[];
  /** When set, every /api/* request must authenticate with this shared secret. */
  sessionSecret?: string | null;
  /** Trust X-Forwarded-Host when behind managed reverse proxy (e.g. Cloud Run). */
  trustForwardedHost?: boolean;
  /** Allow Cloud Run preview hostnames (*.run.app) when running under K_SERVICE. */
  allowManagedRunAppHosts?: boolean;
  /** Environment override for deterministic unit tests. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Strips brackets and port from a Host header or URL host value.
 * Examples:
 * - "127.0.0.1:3000" -> "127.0.0.1"
 * - "[::1]:3000"     -> "::1"
 * - "localhost"      -> "localhost"
 */
export function extractHostnameFromHostHeader(rawHost: string): string | null {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@]/.test(trimmed)) return null;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) return null;
    const ipv6 = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return ipv6;
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx !== -1) {
    const portPart = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    return trimmed.slice(0, colonIdx);
  }
  return trimmed;
}

/**
 * Normalizes a host[:port] string for same-origin comparison (removes default ports 80/443).
 */
function normalizeHostWithPort(rawHost: string, protocol?: string): string | null {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@]/.test(trimmed)) return null;

  try {
    const proto = protocol === 'https:' ? 'https' : 'http';
    const parsed = new URL(`${proto}://${trimmed}`);
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Returns true if the bind address or hostname refers exclusively to the local loopback interface.
 */
export function isLoopbackHost(host: string): boolean {
  const clean = host.trim().toLowerCase();
  if (!clean) return false;
  if (LOOPBACK_HOSTS.has(clean)) return true;
  // IPv4 127.0.0.0/8 loopback range
  if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Resolves the network bind interface:
 * - Respects explicit `HOST` env var when set
 * - Defaults to `0.0.0.0` ONLY inside managed Cloud Run (`K_SERVICE`) where container ingress requires it
 * - Defaults to `127.0.0.1` everywhere else (local development & self-hosted runs)
 */
export function resolveBindHost(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.HOST?.trim();
  if (explicit) return explicit;
  if (env.K_SERVICE) return '0.0.0.0';
  return '127.0.0.1';
}

/**
 * Validates that binding to `host` obeys network safety policy:
 * - Loopback binds (`127.0.0.1`, `localhost`, `::1`) are allowed without a session secret
 *   (and still honor `MMH_SESSION_SECRET` if configured).
 * - Non-loopback binds (e.g. `0.0.0.0` or LAN IP) outside managed Cloud Run REQUIRE
 *   `MMH_SESSION_SECRET` (at least 16 characters) so unauthenticated LAN/WAN clients cannot
 *   invoke publish or write routes.
 */
export function assertSafeBindConfig(
  host: string,
  env: NodeJS.ProcessEnv = process.env
): BindSecurityConfig {
  const cleanHost = host.trim();
  const isLoopback = isLoopbackHost(cleanHost);
  const isManagedCloudRun = Boolean(env.K_SERVICE);
  const rawSecret = env.MMH_SESSION_SECRET?.trim() || '';

  if (rawSecret && rawSecret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `MMH_SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters long.`
    );
  }

  if (!isLoopback && !isManagedCloudRun && !rawSecret) {
    throw new Error(
      `Refusing to bind to non-loopback address "${cleanHost}" without MMH_SESSION_SECRET. ` +
        `Use HOST=127.0.0.1 for local-only access, or set a strong MMH_SESSION_SECRET (>= ${MIN_SESSION_SECRET_LENGTH} chars) in .env.`
    );
  }

  return {
    host: cleanHost,
    isLoopback,
    isManagedCloudRun,
    sessionSecret: rawSecret || null,
  };
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseAppUrlOrigin(rawUrl: string | undefined): { host: string; origin: string } | null {
  if (!rawUrl?.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return {
      host: parsed.hostname.toLowerCase(),
      origin: parsed.origin.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function timingSafeSecretEqual(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function extractRequestSecret(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  const headerSecret = req.headers['x-mmh-session-secret'];
  if (typeof headerSecret === 'string' && headerSecret.trim()) {
    return headerSecret.trim();
  }
  return null;
}

/**
 * Express middleware that:
 * 1. Validates the `Host` header against loopback + explicit allowlist (mitigates DNS rebinding / LAN exposure).
 * 2. Validates the `Origin` header on requests that include it (blocks cross-origin CSRF / foreign browser origins).
 * 3. Rejects `Sec-Fetch-Site: cross-site` calls to `/api/*` unless explicitly allowlisted.
 * 4. Enforces `MMH_SESSION_SECRET` on `/api/*` when configured or required for non-loopback binds.
 */
export function createRequestSecurityMiddleware(
  options: RequestSecurityOptions = {}
): RequestHandler {
  const env = options.env ?? process.env;
  const isManagedCloudRun = Boolean(env.K_SERVICE);
  const trustForwardedHost = options.trustForwardedHost ?? isManagedCloudRun;
  const allowManagedRunAppHosts = options.allowManagedRunAppHosts ?? isManagedCloudRun;

  const allowedHosts = new Set<string>();
  const allowedOrigins = new Set<string>();

  for (const h of parseCsvList(env.ALLOWED_HOSTS)) {
    const extracted = extractHostnameFromHostHeader(h);
    if (extracted) allowedHosts.add(extracted);
  }
  for (const h of options.allowedHosts ?? []) {
    const extracted = extractHostnameFromHostHeader(h);
    if (extracted) allowedHosts.add(extracted);
  }

  for (const o of parseCsvList(env.ALLOWED_ORIGINS)) {
    try {
      const parsed = new URL(o);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedOrigins.add(parsed.origin.toLowerCase());
        allowedHosts.add(parsed.hostname.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
  }
  for (const o of options.allowedOrigins ?? []) {
    try {
      const parsed = new URL(o);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedOrigins.add(parsed.origin.toLowerCase());
        allowedHosts.add(parsed.hostname.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
  }

  const appUrlInfo = parseAppUrlOrigin(env.APP_URL);
  if (appUrlInfo) {
    allowedHosts.add(appUrlInfo.host);
    allowedOrigins.add(appUrlInfo.origin);
  }

  const configuredSecret =
    options.sessionSecret !== undefined
      ? options.sessionSecret?.trim() || null
      : env.MMH_SESSION_SECRET?.trim() || null;

  const isHostAllowed = (hostname: string): boolean => {
    if (isLoopbackHost(hostname)) return true;
    if (allowedHosts.has(hostname)) return true;
    if (allowManagedRunAppHosts && /^[a-z0-9-]+\.run\.app$/i.test(hostname)) {
      return true;
    }
    return false;
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const rawForwardedHost =
      trustForwardedHost && typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
        : undefined;
    const rawHostHeader = rawForwardedHost || (typeof req.headers.host === 'string' ? req.headers.host : '');

    if (!rawHostHeader) {
      res.status(400).json({ ok: false, error: 'Missing Host header.' });
      return;
    }

    const hostname = extractHostnameFromHostHeader(rawHostHeader);
    if (!hostname || !isHostAllowed(hostname)) {
      res.status(403).json({
        ok: false,
        error: 'Forbidden Host header.',
      });
      return;
    }

    const isApiRoute = req.path === '/api' || req.path.startsWith('/api/');

    // Check Origin header when present (blocks foreign origins & sandboxed "null" origins)
    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin === 'string' && rawOrigin.trim().length > 0) {
      const trimmedOrigin = rawOrigin.trim();
      let originAllowed = false;

      if (trimmedOrigin !== 'null') {
        try {
          const parsedOrigin = new URL(trimmedOrigin);
          if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
            const originLower = parsedOrigin.origin.toLowerCase();
            if (allowedOrigins.has(originLower)) {
              originAllowed = true;
            } else {
              const expectedHost = normalizeHostWithPort(rawHostHeader, parsedOrigin.protocol);
              const originHost = parsedOrigin.host.toLowerCase();
              if (expectedHost && originHost === expectedHost) {
                originAllowed = true;
              }
            }
          }
        } catch {
          originAllowed = false;
        }
      }

      if (!originAllowed) {
        res.status(403).json({
          ok: false,
          error: 'Forbidden cross-origin request.',
        });
        return;
      }
    } else if (isApiRoute) {
      // Block browser cross-site API requests that omit Origin (e.g. certain form/navigation vectors)
      const secFetchSite =
        typeof req.headers['sec-fetch-site'] === 'string'
          ? req.headers['sec-fetch-site'].trim().toLowerCase()
          : '';
      if (secFetchSite === 'cross-site') {
        res.status(403).json({
          ok: false,
          error: 'Forbidden cross-site API request.',
        });
        return;
      }
    }

    // Enforce shared session secret on /api/* when active
    if (configuredSecret && isApiRoute) {
      const provided = extractRequestSecret(req);
      if (!provided || !timingSafeSecretEqual(provided, configuredSecret)) {
        res.status(401).json({
          ok: false,
          error: 'Authentication required. Provide Authorization: Bearer <MMH_SESSION_SECRET> or X-MMH-Session-Secret.',
        });
        return;
      }
    }

    next();
  };
}
