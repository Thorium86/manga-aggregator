import dns from 'node:dns';
import net from 'node:net';

export class SSRFBlockedError extends Error {
  public readonly host: string;
  public readonly address?: string;

  constructor(message: string, host: string, address?: string) {
    super(message);
    this.name = 'SSRFBlockedError';
    this.host = host;
    this.address = address;
  }
}

export class ResponseTooLargeError extends Error {
  public readonly maxBytes: number;
  public readonly receivedBytes: number;

  constructor(maxBytes: number, receivedBytes: number) {
    super(`Response exceeded maximum allowed size of ${maxBytes} bytes.`);
    this.name = 'ResponseTooLargeError';
    this.maxBytes = maxBytes;
    this.receivedBytes = receivedBytes;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  '169.254.169.254',
]);

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT RFC6598
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;
  return false;
}

/**
 * Expands a valid IPv6 literal into 8 16-bit integer hextets.
 * Handles embedded dotted-quad IPv4 suffixes (e.g. `::ffff:127.0.0.1`).
 */
function expandIpv6ToHextets(rawIp: string): number[] | null {
  const withoutZone = rawIp.split('%')[0].toLowerCase();
  if (!withoutZone) return null;

  let ipv6Body = withoutZone;
  let embeddedIpv4Hextets: [number, number] | null = null;

  const lastColon = withoutZone.lastIndexOf(':');
  if (lastColon !== -1 && withoutZone.slice(lastColon + 1).includes('.')) {
    const v4Part = withoutZone.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    embeddedIpv4Hextets = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    ipv6Body = withoutZone.slice(0, lastColon);
    if (ipv6Body.endsWith(':')) {
      // Preserve `::` shorthand when the IPv4 followed `::` directly
      ipv6Body = `${ipv6Body}`;
    }
  }

  const doubleColonParts = ipv6Body.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  const targetTotal = embeddedIpv4Hextets ? 6 : 8;
  let hextets: number[];

  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]);
    const right = parseSide(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = targetTotal - (left.length + right.length);
    if (missing < 1) return null;
    hextets = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseSide(doubleColonParts[0]);
    if (!full || full.length !== targetTotal) return null;
    hextets = full;
  }

  if (embeddedIpv4Hextets) {
    hextets.push(embeddedIpv4Hextets[0], embeddedIpv4Hextets[1]);
  }
  return hextets.length === 8 ? hextets : null;
}

/**
 * Checks whether an IPv4 or IPv6 literal address belongs to a loopback,
 * private, link-local, carrier-grade NAT, multicast, documentation, or
 * unspecified range. Never treats domain names as IP literals.
 */
export function isPrivateIp(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;

  const bareForIpCheck = clean.split('%')[0];
  const version = net.isIP(bareForIpCheck);
  if (version === 4) {
    const octets = parseIpv4Octets(bareForIpCheck);
    if (!octets) return true;
    return isPrivateIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }

  if (version === 6) {
    const h = expandIpv6ToHextets(clean);
    if (!h) return true;

    const allZeroPrefix6 =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    // :: (unspecified) and ::1 (loopback)
    if (allZeroPrefix6 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
      return true;
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 (covers both ::ffff:127.0.0.1 and ::ffff:7f00:1)
    if (
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0xffff
    ) {
      return isPrivateIpv4Octets(
        (h[6] >> 8) & 0xff,
        h[6] & 0xff,
        (h[7] >> 8) & 0xff,
        h[7] & 0xff
      );
    }

    // Deprecated IPv4-compatible IPv6 ::/96 (excluding :: and ::1 handled above)
    if (allZeroPrefix6) {
      return isPrivateIpv4Octets(
        (h[6] >> 8) & 0xff,
        h[6] & 0xff,
        (h[7] >> 8) & 0xff,
        h[7] & 0xff
      );
    }

    // NAT64 well-known prefix 64:ff9b::/96
    if (
      h[0] === 0x0064 &&
      h[1] === 0xff9b &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0
    ) {
      return isPrivateIpv4Octets(
        (h[6] >> 8) & 0xff,
        h[6] & 0xff,
        (h[7] >> 8) & 0xff,
        h[7] & 0xff
      );
    }

    // Unique local fc00::/7 (fc00..fdff)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 (fe80..febf)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // Site-local deprecated fec0::/10
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((h[0] & 0xff00) === 0xff00) return true;
    // Discard-only 100::/64
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // Documentation 2001:db8::/32
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

    return false;
  }

  return false;
}

/**
 * Detects obfuscated numeric IPv4 forms (decimal integer, hex, octal, or shorthand dotted forms
 * such as `127.1`, `0177.0.0.1`, `0x7f000001`, `2130706433`) that URL parsers or OS resolvers may accept.
 */
function isSuspiciousNumericHost(host: string): boolean {
  if (/^\d+$/.test(host)) return true; // pure decimal integer IP
  if (/^0x[0-9a-f]+$/i.test(host)) return true; // hex integer IP
  const parts = host.split('.');
  if (parts.length >= 2 && parts.length <= 4) {
    const allNumericLike = parts.every((p) => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(p));
    if (allNumericLike) {
      // Standard decimal IPv4 is handled by isPrivateIp; anything with octal/hex/short parts is suspicious
      if (parts.length !== 4) return true;
      if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether a hostname or IP literal is a loopback, link-local, private,
 * metadata, or obfuscated numeric host that must never be contacted by server-side fetches.
 *
 * Unlike naive string prefix checks, valid public domains starting with `fc`/`fd`
 * (such as `fc2.com` or `fd.example.com`) are NOT falsely blocked.
 */
export function isPrivateOrBlockedHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!clean) return true;

  if (BLOCKED_HOSTNAMES.has(clean)) return true;
  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (clean.endsWith(suffix)) return true;
  }

  const bare = clean.split('%')[0];
  if (net.isIP(bare) !== 0) {
    return isPrivateIp(clean);
  }

  if (isSuspiciousNumericHost(clean)) {
    return true;
  }

  return false;
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

/**
 * DNS lookup function suitable for `http.Agent` / `https.Agent` `lookup` option.
 * Validates every resolved IP address against `isPrivateIp` before a TCP socket connects,
 * preventing DNS-rebinding SSRF attacks.
 */
export function safeLookup(
  hostname: string,
  options: dns.LookupOptions | number,
  callback: LookupCallback
): void {
  const opts: dns.LookupOptions =
    typeof options === 'number' ? { family: options } : { ...options };

  if (isPrivateOrBlockedHost(hostname)) {
    const err = new SSRFBlockedError(
      `Blocked connection to private or restricted host "${hostname}".`,
      hostname
    ) as NodeJS.ErrnoException;
    err.code = 'ESSRF_BLOCKED';
    callback(err, '');
    return;
  }

  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) {
      callback(err, opts.all ? [] : '');
      return;
    }

    const list = Array.isArray(addresses) ? addresses : [];
    if (list.length === 0) {
      const emptyErr = new Error(`DNS lookup returned no addresses for "${hostname}".`) as NodeJS.ErrnoException;
      emptyErr.code = 'ENOTFOUND';
      callback(emptyErr, opts.all ? [] : '');
      return;
    }

    for (const entry of list) {
      if (isPrivateIp(entry.address)) {
        const blocked = new SSRFBlockedError(
          `Blocked connection: "${hostname}" resolved to private/restricted IP ${entry.address}.`,
          hostname,
          entry.address
        ) as NodeJS.ErrnoException;
        blocked.code = 'ESSRF_BLOCKED';
        callback(blocked, opts.all ? [] : '');
        return;
      }
    }

    if (opts.all) {
      callback(null, list);
    } else {
      callback(null, list[0].address, list[0].family);
    }
  });
}

/**
 * Verifies that a URL's hostname is neither blocked nor resolves via DNS to any
 * private/loopback/link-local IP address.
 */
export async function assertUrlResolvesPublic(
  url: URL,
  lookupFn: (
    host: string,
    opts: { all: true }
  ) => Promise<Array<{ address: string; family: number }>> = (host, opts) =>
    dns.promises.lookup(host, opts)
): Promise<void> {
  const host = url.hostname.toLowerCase();
  if (isPrivateOrBlockedHost(host)) {
    throw new SSRFBlockedError(
      `Blocked outbound request to private or restricted host "${host}".`,
      host
    );
  }

  const bare = host.replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIP(bare) !== 0) {
    if (isPrivateIp(bare)) {
      throw new SSRFBlockedError(
        `Blocked outbound request to private IP "${bare}".`,
        host,
        bare
      );
    }
    return;
  }

  const resolved = await lookupFn(host, { all: true });
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new SSRFBlockedError(`DNS lookup returned no addresses for "${host}".`, host);
  }
  for (const record of resolved) {
    if (isPrivateIp(record.address)) {
      throw new SSRFBlockedError(
        `Blocked outbound request: "${host}" resolved to private IP ${record.address}.`,
        host,
        record.address
      );
    }
  }
}

/**
 * Inspects the first bytes of a buffer to verify whether it matches a supported image format.
 * Returns canonical MIME type or `null` if magic bytes do not match a known image signature.
 */
export function detectImageMagic(buf: Buffer): string | null {
  if (!buf || buf.length < 4) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // AVIF / ISOBMFF: ....ftyp(avif|avis|mif1|msf1)
  if (
    buf.length >= 12 &&
    buf[4] === 0x66 &&
    buf[5] === 0x74 &&
    buf[6] === 0x79 &&
    buf[7] === 0x70
  ) {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'msf1') {
      return 'image/avif';
    }
  }
  // BMP: 42 4D
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }

  return null;
}

/**
 * Reads a Web `ReadableStream` up to `maxBytes`, aborting and canceling the stream
 * immediately if the payload exceeds `maxBytes` without buffering unbounded data in memory.
 */
export async function readResponseWithByteCap(
  response: Response,
  maxBytes: number
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel errors
      }
      throw new ResponseTooLargeError(maxBytes, declared);
    }
  }

  if (!response.body) {
    const fallback = Buffer.from(await response.arrayBuffer());
    if (fallback.length > maxBytes) {
      throw new ResponseTooLargeError(maxBytes, fallback.length);
    }
    return fallback;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel('Response exceeded maximum byte cap');
        } catch {
          // ignore
        }
        throw new ResponseTooLargeError(maxBytes, total);
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return Buffer.concat(chunks, total);
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  method?: string;
  body?: BodyInit | null;
  maxBytes: number;
  maxRedirects?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Must return a validated URL or null to reject the initial URL or any redirect target. */
  validateUrl: (rawUrl: string) => URL | null;
  /** Optional custom fetch implementation (for deterministic tests / VCR). */
  fetchImpl?: typeof fetch;
  /** Optional custom DNS resolver (for tests). Set to null to skip live DNS check when mocked. */
  dnsLookup?:
    | ((host: string, opts: { all: true }) => Promise<Array<{ address: string; family: number }>>)
    | null;
}

export interface SafeFetchResult {
  status: number;
  ok: boolean;
  finalUrl: URL;
  headers: Headers;
  bytes: Buffer;
  redirectCount: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Performs an HTTP fetch with:
 * - Allowlist + private-host validation on the initial URL and EVERY redirect hop (`redirect: 'manual'`)
 * - Pre-connect DNS resolution check against private/loopback/link-local IPs
 * - Streaming byte cap enforcement before buffering into memory
 */
export async function safeFetchWithRedirects(
  rawUrl: string,
  options: SafeFetchOptions
): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  let currentUrl = options.validateUrl(rawUrl);
  if (!currentUrl) {
    throw new SSRFBlockedError(`URL is not permitted by allowlist: ${rawUrl}`, rawUrl);
  }

  let method = (options.method ?? 'GET').toUpperCase();
  let body = options.body;
  let redirectCount = 0;

  while (true) {
    if (options.dnsLookup !== null) {
      await assertUrlResolvesPublic(currentUrl, options.dnsLookup);
    } else if (isPrivateOrBlockedHost(currentUrl.hostname)) {
      throw new SSRFBlockedError(
        `Blocked outbound request to private or restricted host "${currentUrl.hostname}".`,
        currentUrl.hostname
      );
    }

    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);

    const response = await fetchImpl(currentUrl.toString(), {
      method,
      headers: options.headers,
      body,
      redirect: 'manual',
      signal,
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      if (!location) {
        return {
          status: response.status,
          ok: false,
          finalUrl: currentUrl,
          headers: response.headers,
          bytes: Buffer.alloc(0),
          redirectCount,
        };
      }
      redirectCount += 1;
      if (redirectCount > maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
      }

      let resolvedNext: string;
      try {
        resolvedNext = new URL(location, currentUrl).toString();
      } catch {
        throw new SSRFBlockedError(`Invalid redirect location: ${location}`, location);
      }

      const validatedNext = options.validateUrl(resolvedNext);
      if (!validatedNext) {
        throw new SSRFBlockedError(
          `Blocked redirect to untrusted URL: ${resolvedNext}`,
          resolvedNext
        );
      }

      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }

      currentUrl = validatedNext;
      continue;
    }

    const bytes = await readResponseWithByteCap(response, options.maxBytes);
    return {
      status: response.status,
      ok: response.ok,
      finalUrl: currentUrl,
      headers: response.headers,
      bytes,
      redirectCount,
    };
  }
}
