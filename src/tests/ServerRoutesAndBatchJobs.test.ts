import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { CanonicalMetadata } from '../core/types.ts';
import { HubDatabase } from '../modules/db/HubDatabase.ts';
import {
  BatchResolveManager,
  type BatchResolveJobState,
} from '../modules/pipeline/BatchResolveManager.ts';

// Prevent server.ts from binding port 3000 when imported by unit tests
process.env.MMH_SKIP_SERVER_LISTEN = '1';

function makeStubMetadata(input: string): CanonicalMetadata {
  return {
    status: 'matched',
    parseContext: {
      rawInput: input,
      cleanTitle: input,
      flags: [],
    },
    title: {
      display: input,
      native: input,
      english: input,
      altTitles: [],
    },
    identifiers: {},
    creators: { artists: [] },
    description: { native: '' },
    releaseDate: null,
    ageRating: null,
    coverUrl: null,
    taxonomies: {
      parodies: [],
      tags: [],
      namespacedTags: { male: [], female: [], mixed: [], other: [] },
      nativeTags: [],
    },
    series: {
      chapters: [],
      externalChapters: [],
      relatedWorks: [],
    },
    sourceUrls: [],
    sourcerResponses: [],
    errors: [],
  };
}

async function withTestServer(
  options: { batchResolver?: (input: string) => Promise<CanonicalMetadata> },
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { createApiApp } = await import('../../server.ts');
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-routes-test-'));
  const hubDb = new HubDatabase(':memory:');
  const app = createApiApp({ ...options, dataDir: tmpDataDir, hubDb });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    hubDb.close();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
}

describe('Express per-route JSON limits & /api/batch background job system', () => {
  it('accepts >256kb JSON bodies on the 4 large routes and rejects >256kb with JSON 413 on small routes', async () => {
    await withTestServer({}, async (baseUrl) => {
      const largePadding = 'A'.repeat(420 * 1024);

      // 1. Small route (/api/parse) MUST reject a 420 KB body with 413 JSON
      const smallRes = await fetch(`${baseUrl}/api/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: largePadding }),
      });
      assert.equal(smallRes.status, 413, 'Small route must enforce 256kb limit');
      const smallBody = (await smallRes.json()) as { ok?: boolean; error?: string };
      assert.equal(smallBody.ok, false);

      // 2. /api/mangadot/create MUST accept >256kb body (validation 400 proves parser succeeded, not 413)
      const createRes = await fetch(`${baseUrl}/api/mangadot/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: largePadding }),
      });
      assert.notEqual(createRes.status, 413, '/api/mangadot/create must accept >256kb bodies');
      assert.equal(createRes.status, 400);

      // 3. /api/pipeline/start MUST accept >256kb body
      const pipeRes = await fetch(`${baseUrl}/api/pipeline/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: largePadding }),
      });
      assert.notEqual(pipeRes.status, 413, '/api/pipeline/start must accept >256kb bodies');
      assert.equal(pipeRes.status, 400);

      // 4. /api/pipeline/batch/start MUST accept >256kb body
      const batchStartRes = await fetch(`${baseUrl}/api/pipeline/batch/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: largePadding }),
      });
      assert.notEqual(
        batchStartRes.status,
        413,
        '/api/pipeline/batch/start must accept >256kb bodies'
      );
      assert.equal(batchStartRes.status, 400);

      // 5. /api/pipeline/local-download/start MUST accept >256kb body
      const localDlRes = await fetch(`${baseUrl}/api/pipeline/local-download/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: largePadding }),
      });
      assert.notEqual(
        localDlRes.status,
        413,
        '/api/pipeline/local-download/start must accept >256kb bodies'
      );
      assert.equal(localDlRes.status, 400);
    });
  });

  it('BatchResolveManager isolates throwing lookups without unhandled rejections and supports cancellation', async () => {
    // Error isolation test
    const manager = new BatchResolveManager(async (input) => {
      if (input.includes('BOOM')) {
        throw new Error('Upstream sourcer crashed');
      }
      return makeStubMetadata(input);
    });

    const started = manager.startJob(['Work A', 'Work BOOM', 'Work C']);
    assert.equal(started.status, 'running');
    assert.equal(started.totalItems, 3);

    const finished = await manager.waitForJob(started.jobId);
    assert.ok(finished);
    assert.equal(finished!.status, 'partial');
    assert.equal(finished!.completedItems, 2);
    assert.equal(finished!.failedItems, 1);
    assert.equal(finished!.items[1].status, 'failed');
    assert.equal(finished!.items[1].error, 'Upstream sourcer crashed');
    assert.equal(finished!.items[2].status, 'completed');

    // Cancellation test
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    const cancelManager = new BatchResolveManager(async (input) => {
      calls += 1;
      if (calls === 1) await firstGate;
      return makeStubMetadata(input);
    });

    const job2 = cancelManager.startJob(['Item 1', 'Item 2', 'Item 3']);
    const cancelled = cancelManager.cancelJob(job2.jobId);
    assert.ok(cancelled);
    assert.equal(cancelled!.status, 'cancelled');
    releaseFirst();
    const final2 = await cancelManager.waitForJob(job2.jobId);
    assert.ok(final2);
    assert.equal(final2!.status, 'cancelled');
    assert.equal(calls, 1, 'Cancelled job must not start subsequent queued lookups');
  });

  it('POST /api/batch in resolve mode launches a pollable & cancellable background job and never leaks rejections', async () => {
    await withTestServer(
      {
        batchResolver: async (input) => {
          if (input === 'FAIL_ME') {
            throw new Error('Simulated master.process failure');
          }
          return makeStubMetadata(input);
        },
      },
      async (baseUrl) => {
        // Parse mode remains synchronous
        const parseRes = await fetch(`${baseUrl}/api/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'parse', inputs: ['[Artist] Sample Title'] }),
        });
        assert.equal(parseRes.status, 200);
        const parseData = (await parseRes.json()) as { mode: string; items: unknown[] };
        assert.equal(parseData.mode, 'parse');
        assert.equal(parseData.items.length, 1);

        // Resolve mode returns 202 + jobId immediately
        const startRes = await fetch(`${baseUrl}/api/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'resolve', inputs: ['Good Title', 'FAIL_ME'] }),
        });
        assert.equal(startRes.status, 202);
        const startData = (await startRes.json()) as {
          ok: boolean;
          jobId: string;
          job: { status: string };
        };
        assert.equal(startData.ok, true);
        assert.ok(startData.jobId);

        // Poll until terminal
        let finalJob: BatchResolveJobState | null = null;
        for (let i = 0; i < 30; i++) {
          const pollRes = await fetch(`${baseUrl}/api/batch/jobs/${startData.jobId}`);
          assert.equal(pollRes.status, 200);
          const pollData = (await pollRes.json()) as { ok: boolean; job: BatchResolveJobState };
          if (pollData.job && pollData.job.status !== 'running') {
            finalJob = pollData.job;
            break;
          }
          await new Promise((r) => setTimeout(r, 20));
        }

        assert.ok(finalJob, 'Background batch resolve job should finish');
        assert.equal(finalJob.status, 'partial');
        assert.equal(finalJob.completedItems, 1);
        assert.equal(finalJob.failedItems, 1);
        assert.equal(finalJob.items[1].status, 'failed');
        assert.match(finalJob.items[1].error || '', /Simulated master\.process failure/);
      }
    );
  });
});
