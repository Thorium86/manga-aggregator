import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { isSafeRegexPattern } from '../modules/compiler/overrideStore.ts';
import {
  assertUrlResolvesPublic,
  detectImageMagic,
  isPrivateIp,
  isPrivateOrBlockedHost,
  ResponseTooLargeError,
  safeFetchWithRedirects,
  SSRFBlockedError,
} from '../modules/http/ssrfGuard.ts';
import {
  assertSafeBindConfig,
  isLoopbackHost,
  resolveBindHost,
} from '../modules/http/requestSecurity.ts';
import { HubDatabase } from '../modules/db/HubDatabase.ts';

process.env.MMH_SKIP_SERVER_LISTEN = '1';

describe('Phase 0 Security Hardening — ReDoS & SSRF Guards', () => {
  describe('isSafeRegexPattern', () => {
    it('accepts safe practical regex patterns', () => {
      assert.equal(isSafeRegexPattern('^ch\\.?\\s*\\d+$'), true);
      assert.equal(isSafeRegexPattern('(vol|volume)\\s*\\d+'), true);
      assert.equal(isSafeRegexPattern('^(?:prologue|epilogue|omake)$'), true);
      assert.equal(isSafeRegexPattern('part\\s+[a-z0-9]+'), true);
    });

    it('rejects nested quantifiers and catastrophic backtracking patterns', () => {
      assert.equal(isSafeRegexPattern('(a+)+'), false);
      assert.equal(isSafeRegexPattern('(a*)*'), false);
      assert.equal(isSafeRegexPattern('((a)b+)+'), false);
      assert.equal(isSafeRegexPattern('(a|a)+'), false);
      assert.equal(isSafeRegexPattern('(a|ab)+'), false);
      assert.equal(isSafeRegexPattern('([a-z]|a)+'), false);
      assert.equal(isSafeRegexPattern('(a|)+'), false);
      assert.equal(isSafeRegexPattern('(.*a){2,}'), false);
      assert.equal(isSafeRegexPattern('(a)\\1+'), false);
      assert.equal(isSafeRegexPattern('.*.*foo'), false);
      assert.equal(isSafeRegexPattern('a'.repeat(200)), false);
    });
  });

  describe('isPrivateIp and isPrivateOrBlockedHost', () => {
    it('blocks private IPv4, loopback, metadata, CGNAT, and obfuscated numeric hosts', () => {
      for (const host of [
        '127.0.0.1',
        '10.0.0.1',
        '172.16.0.5',
        '172.31.255.254',
        '192.168.1.1',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '224.0.0.1',
        'localhost',
        'sub.localhost',
        'metadata.google.internal',
        '127.1',
        '0177.0.0.1',
        '0x7f000001',
        '2130706433',
      ]) {
        assert.equal(isPrivateOrBlockedHost(host), true, `Expected ${host} to be blocked`);
      }
    });

    it('blocks private IPv6 literals including IPv4-mapped IPv6', () => {
      for (const ip of [
        '::1',
        '::',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:169.254.169.254',
        '::ffff:10.0.0.5',
        'fc00::1',
        'fd12:3456:789a::1',
        'fe80::1',
        'ff02::1',
        '[::1]',
        '[::ffff:127.0.0.1]',
      ]) {
        assert.equal(isPrivateIp(ip), true, `Expected ${ip} to be private IP`);
        assert.equal(isPrivateOrBlockedHost(ip), true, `Expected ${ip} to be blocked host`);
      }
    });

    it('does NOT falsely block public domains starting with fc or fd', () => {
      assert.equal(isPrivateOrBlockedHost('fc2.com'), false);
      assert.equal(isPrivateOrBlockedHost('fd.example.com'), false);
      assert.equal(isPrivateOrBlockedHost('img.dlsite.jp'), false);
      assert.equal(isPrivateIp('8.8.8.8'), false);
      assert.equal(isPrivateIp('2606:4700:4700::1111'), false);
      assert.equal(isPrivateIp('::ffff:8.8.8.8'), false);
    });
  });

  describe('DNS rebinding & manual redirect SSRF defense', () => {
    it('blocks when DNS resolves a public hostname to a private IP', async () => {
      await assert.rejects(
        () =>
          assertUrlResolvesPublic(new URL('https://img.dlsite.jp/test.jpg'), async () => [
            { address: '127.0.0.1', family: 4 },
          ]),
        SSRFBlockedError
      );
      await assert.rejects(
        () =>
          assertUrlResolvesPublic(new URL('https://img.dlsite.jp/test.jpg'), async () => [
            { address: '::ffff:169.254.169.254', family: 6 },
          ]),
        SSRFBlockedError
      );
    });

    it('blocks redirects to untrusted or private destinations before connecting', async () => {
      let calledCount = 0;
      const mockFetch = (async (input: RequestInfo | URL) => {
        calledCount += 1;
        const url = String(input);
        if (url.includes('img.dlsite.jp')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          });
        }
        throw new Error('Should never contact redirect target!');
      }) as typeof fetch;

      await assert.rejects(
        () =>
          safeFetchWithRedirects('https://img.dlsite.jp/cover.jpg', {
            maxBytes: 1024,
            validateUrl: (u) => {
              const parsed = new URL(u);
              return parsed.hostname === 'img.dlsite.jp' ? parsed : null;
            },
            fetchImpl: mockFetch,
            dnsLookup: async () => [{ address: '203.0.114.10', family: 4 }],
          }),
        SSRFBlockedError
      );
      assert.equal(calledCount, 1);
    });

    it('enforces streaming byte cap without buffering oversized bodies', async () => {
      const chunks = [new Uint8Array(600), new Uint8Array(600), new Uint8Array(600)];
      let produced = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced >= chunks.length) {
            controller.close();
            return;
          }
          controller.enqueue(chunks[produced++]);
        },
      });
      const mockFetch = (async () =>
        new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as typeof fetch;

      await assert.rejects(
        () =>
          safeFetchWithRedirects('https://img.dlsite.jp/huge.jpg', {
            maxBytes: 1000,
            validateUrl: (u) => new URL(u),
            fetchImpl: mockFetch,
            dnsLookup: async () => [{ address: '203.0.114.10', family: 4 }],
          }),
        ResponseTooLargeError
      );
    });

    it('validates image magic bytes accurately', () => {
      assert.equal(detectImageMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), 'image/jpeg');
      assert.equal(
        detectImageMagic(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        'image/png'
      );
      assert.equal(
        detectImageMagic(Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary')),
        'image/webp'
      );
      assert.equal(detectImageMagic(Buffer.from('<html>not an image</html>', 'utf8')), null);
    });
  });

  describe('Network bind policy, Host/Origin middleware, and session auth', () => {
    it('defaults HOST to 127.0.0.1 locally and requires MMH_SESSION_SECRET for non-loopback binds', () => {
      assert.equal(resolveBindHost({}), '127.0.0.1');
      assert.equal(resolveBindHost({ K_SERVICE: 'mmh-preview' }), '0.0.0.0');
      assert.equal(resolveBindHost({ HOST: '192.168.1.50' }), '192.168.1.50');

      assert.equal(isLoopbackHost('127.0.0.1'), true);
      assert.equal(isLoopbackHost('localhost'), true);
      assert.equal(isLoopbackHost('::1'), true);
      assert.equal(isLoopbackHost('0.0.0.0'), false);
      assert.equal(isLoopbackHost('192.168.1.10'), false);

      const localCfg = assertSafeBindConfig('127.0.0.1', {});
      assert.equal(localCfg.isLoopback, true);
      assert.equal(localCfg.sessionSecret, null);

      assert.throws(
        () => assertSafeBindConfig('0.0.0.0', {}),
        /Refusing to bind to non-loopback address/
      );
      assert.throws(
        () => assertSafeBindConfig('192.168.1.50', {}),
        /Refusing to bind to non-loopback address/
      );
      assert.throws(
        () => assertSafeBindConfig('0.0.0.0', { MMH_SESSION_SECRET: 'too-short' }),
        /at least 16 characters/
      );

      const lanCfg = assertSafeBindConfig('0.0.0.0', {
        MMH_SESSION_SECRET: 'super-secret-token-value-1234',
      });
      assert.equal(lanCfg.isLoopback, false);
      assert.equal(lanCfg.sessionSecret, 'super-secret-token-value-1234');
    });

    it('refuses foreign Host headers, foreign Origins, and unauthenticated API calls when session secret is set', async () => {
      const { createApiApp } = await import('../../server.ts');
      const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-sec-test-'));
      const hubDb = new HubDatabase(':memory:');
      const secret = 'test-session-secret-0123456789';

      const app = createApiApp({
        dataDir: tmpDataDir,
        hubDb,
        security: {
          sessionSecret: secret,
          env: {},
        },
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const { port } = server.address() as AddressInfo;

      const rawHttpGet = (headers: Record<string, string>) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port,
              path: '/api/info',
              method: 'GET',
              headers,
            },
            (res) => {
              let data = '';
              res.on('data', (chunk) => {
                data += String(chunk);
              });
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
            }
          );
          req.on('error', reject);
          req.end();
        });

      try {
        // 1. Foreign Host header (DNS rebinding / remote device) is refused with 403
        const foreignHost = await rawHttpGet({ Host: 'evil.example:3000' });
        assert.equal(foreignHost.status, 403);

        // 2. Foreign Origin header is refused with 403
        const foreignOrigin = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          Origin: 'https://evil.example',
          Authorization: `Bearer ${secret}`,
        });
        assert.equal(foreignOrigin.status, 403);

        // 3. Sandboxed "null" Origin is refused with 403
        const nullOrigin = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          Origin: 'null',
          Authorization: `Bearer ${secret}`,
        });
        assert.equal(nullOrigin.status, 403);

        // 4. Cross-site Sec-Fetch-Site without Origin is refused with 403
        const crossSite = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          'Sec-Fetch-Site': 'cross-site',
          Authorization: `Bearer ${secret}`,
        });
        assert.equal(crossSite.status, 403);

        // 5. Missing session secret returns 401
        const missingAuth = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
        });
        assert.equal(missingAuth.status, 401);

        // 6. Wrong session secret returns 401
        const wrongAuth = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          Authorization: 'Bearer wrong-secret-value-000000000',
        });
        assert.equal(wrongAuth.status, 401);

        // 7. Valid loopback Host + same-origin + Bearer secret succeeds
        const okBearer = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          Authorization: `Bearer ${secret}`,
        });
        assert.equal(okBearer.status, 200);

        // 8. Valid X-MMH-Session-Secret header also succeeds
        const okHeader = await rawHttpGet({
          Host: `127.0.0.1:${port}`,
          'X-MMH-Session-Secret': secret,
        });
        assert.equal(okHeader.status, 200);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
        hubDb.close();
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
      }
    });
  });
});
