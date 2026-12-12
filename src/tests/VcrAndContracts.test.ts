import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scrubBodyForVcr,
  scrubHeadersForVcr,
  scrubUrlForVcr,
  VcrCassetteStore,
} from '../testing/vcr.ts';
import {
  buildSeedLabeledPairs,
  extractLabeledPairsFromOverrides,
  makeFixtureEdition,
} from '../eval/labels.ts';
import {
  compareEvalReports,
  evaluateLinkerCorpus,
  formatEvalReportMarkdown,
} from '../eval/linkerEval.ts';

describe('Workstream A1/A2/A4 — Label Extraction, Eval Harness & VCR Record/Replay', () => {
  describe('VCR secret scrubbing and replay-only isolation', () => {
    it('scrubs cookies, auth headers, and API keys from URLs, headers, and bodies', () => {
      const scrubbedUrl = scrubUrlForVcr(
        'https://api.example.org/v2/search?q=test&api_key=supersecret123&token=tok999'
      );
      assert.ok(!scrubbedUrl.includes('supersecret123'));
      assert.ok(!scrubbedUrl.includes('tok999'));
      assert.ok(scrubbedUrl.includes('REDACTED'));

      const scrubbedHeaders = scrubHeadersForVcr({
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-xyz',
        Cookie: 'ipb_member_id=123; ipb_pass_hash=abcdef',
        'Set-Cookie': 'session=abc',
        'X-API-Key': 'secret-key',
      });
      assert.equal(scrubbedHeaders['content-type'], 'application/json');
      assert.equal(scrubbedHeaders.authorization, undefined);
      assert.equal(scrubbedHeaders.cookie, undefined);
      assert.equal(scrubbedHeaders['set-cookie'], undefined);
      assert.equal(scrubbedHeaders['x-api-key'], undefined);

      const scrubbedBody = scrubBodyForVcr(
        '{"auth":"Bearer abc.def.ghi","cookie":"ipb_pass_hash=deadbeef; csrf_token=12345"}'
      );
      assert.ok(!scrubbedBody.includes('abc.def.ghi'));
      assert.ok(!scrubbedBody.includes('deadbeef'));
      assert.ok(!scrubbedBody.includes('12345'));
    });

    it('replays recorded fixtures deterministically and fails on unrecorded URLs in replay mode', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-vcr-'));
      const cassettePath = path.join(tmpDir, 'sourcer-contracts.json');
      try {
        const writer = new VcrCassetteStore({ cassettePath, mode: 'record' });
        writer.addFixture({
          method: 'GET',
          url: 'https://api.mangadex.org/manga?title=test',
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'secret=should-be-stripped',
          },
          body: JSON.stringify({ data: [{ id: 'uuid-1', attributes: { title: { en: 'Test' } } }] }),
        });
        writer.addFixture({
          method: 'GET',
          url: 'https://api.e-hentai.org/api.php?rate_limit=1',
          status: 429,
          headers: { 'retry-after': '30', 'content-type': 'text/plain' },
          body: 'Too Many Requests',
        });
        writer.addFixture({
          method: 'GET',
          url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ999999.html',
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: '<html><body><div class="malformed">no title</div></body></html>',
        });
        writer.save();

        // Reload in replay mode (offline default)
        const reader = new VcrCassetteStore({ cassettePath, mode: 'replay' });
        const vcrFetch = reader.createFetch();

        const okRes = await vcrFetch('https://api.mangadex.org/manga?title=test');
        assert.equal(okRes.status, 200);
        assert.equal(okRes.headers.get('set-cookie'), null);
        const okJson = (await okRes.json()) as { data: Array<{ id: string }> };
        assert.equal(okJson.data[0].id, 'uuid-1');

        const rateLimitedRes = await vcrFetch('https://api.e-hentai.org/api.php?rate_limit=1');
        assert.equal(rateLimitedRes.status, 429);
        assert.equal(rateLimitedRes.headers.get('retry-after'), '30');

        const malformedRes = await vcrFetch(
          'https://www.dlsite.com/maniax/work/=/product_id/RJ999999.html'
        );
        assert.equal(malformedRes.status, 200);

        await assert.rejects(
          () => vcrFetch('https://unrecorded.example.org/live-call'),
          /VCR replay miss/
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('Label extraction and evaluation harness', () => {
    it('extracts labeled pairs from borderlineDecisions and forcedMerges', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ300001',
        title: '夕焼けの教室',
        authors: ['Mika'],
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '300001',
        title: '[Mika] Yuuyake no Kyoushitsu [English]',
        titleNative: '[Mika] 夕焼けの教室',
        language: 'English',
        authors: ['Mika'],
      });
      const c = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '300002',
        title: '[Mika] Morning Library [English]',
        language: 'English',
        authors: ['Mika'],
      });

      const editionsByKey = new Map([
        [a.editionKey, a],
        [b.editionKey, b],
        [c.editionKey, c],
      ]);

      const pairs = extractLabeledPairsFromOverrides(
        {
          forcedMerges: [[a.editionKey, b.editionKey]],
          forcedSplits: [],
          borderlineDecisions: {
            [`${a.editionKey}::${c.editionKey}`]: 'rejected',
          },
        },
        editionsByKey
      );

      assert.equal(pairs.length, 2);
      const mergePair = pairs.find((p) => p.origin === 'forced-merge');
      const splitPair = pairs.find((p) => p.origin === 'borderline-decision');
      assert.equal(mergePair?.label, 'same');
      assert.equal(splitPair?.label, 'different');
    });

    it('evaluates seed corpus with zero wrong merges and formats Markdown + baseline diff', () => {
      const seed = buildSeedLabeledPairs();
      const report = evaluateLinkerCorpus(seed);
      assert.equal(report.pairwise.total, seed.length);
      assert.equal(report.pairwise.wrongMerges, 0);
      assert.ok(report.pairwise.precision === 1);
      assert.ok(report.pairwise.f1 >= 0.85, `Expected seed F1 >= 0.85, got ${report.pairwise.f1}`);
      assert.ok(report.bcubed.precision === 1);

      const diff = compareEvalReports(report, report);
      assert.equal(diff.regressed, false);
      assert.equal(diff.wrongMergesDelta, 0);

      const md = formatEvalReportMarkdown(report, diff);
      assert.ok(md.includes('# Linker Evaluation Report'));
      assert.ok(md.includes('B-cubed'));
    });
  });
});
