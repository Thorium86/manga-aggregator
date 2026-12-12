import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Database,
  HardDriveDownload,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { Badge, Button, Input, StatusDot } from '../ui';

interface SourceHealthItem {
  id: string;
  displayName: string;
  priority: number;
  hosts: string[];
  enabled: boolean;
  status:
    | 'healthy'
    | 'degraded'
    | 'rate-limited'
    | 'down'
    | 'breaking-change-suspected'
    | 'disabled';
  capabilities: {
    directId: boolean;
    keywordSearch: boolean;
    artistCatalog: boolean;
    batchLookup: boolean;
    descriptionTrusted: boolean;
  };
  telemetry: {
    totalCalls: number;
    okCalls: number;
    errorCalls: number;
    rateLimitedCalls: number;
    cacheHits: number;
    cacheHitRate: number;
    avgDurationMs: number;
    p95DurationMs: number;
    lastCallAt: number | null;
  };
  limiter: {
    circuitState: 'closed' | 'open' | 'half-open';
    currentDelayMs: number;
    consecutiveFailures: number;
    cooldownRemainingMs: number;
    circuitRemainingMs: number;
  };
  recentParseIssuesCount: number;
}

interface QualityPayload {
  ok: boolean;
  generatedAt: string;
  politeMode: boolean;
  sources: SourceHealthItem[];
  cache: {
    backend: 'sqlite' | 'fs';
    memoryEntries: number;
    hits: number;
    misses: number;
    negativeHits: number;
    staleHits: number;
    hitRate: number;
    evictions: number;
  };
  singleFlight: {
    inFlight: number;
    coalescedCount: number;
  };
  database: {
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
  };
  recentParseIssues: Array<{
    source: string;
    schema: string;
    path: string;
    message: string;
    recordedAt: number;
  }>;
  unmappedTags: Array<{
    rawTag: string;
    source: string;
    seenCount: number;
    lastSeenAt: number;
  }>;
  linkerEval: {
    totalPairs: number;
    precision: number;
    recall: number;
    f1: number;
    wrongMerges: number;
    borderlineRate: number;
    bcubedF1: number;
  };
}

interface LocalSearchHit {
  editionKey: string;
  source: string;
  sourceId: string;
  title: string;
  titleNative: string;
  titleEnglish: string;
  creatorsText: string;
  language: string;
  pageCount: number | null;
  releaseDate: string | null;
  matchKind: 'fts5-trigram' | 'short-like';
}

function statusTone(status: SourceHealthItem['status']): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (status) {
    case 'healthy':
      return 'ok';
    case 'degraded':
    case 'rate-limited':
    case 'breaking-change-suspected':
      return 'warn';
    case 'down':
      return 'danger';
    case 'disabled':
    default:
      return 'neutral';
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const QualityHealthView: React.FC = () => {
  const [data, setData] = useState<QualityPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busySource, setBusySource] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<LocalSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const loadQuality = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/system/quality');
      const json = (await res.json()) as QualityPayload;
      if (!res.ok || !json.ok) {
        throw new Error('Failed to load quality and source health diagnostics.');
      }
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch diagnostics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuality();
  }, [loadQuality]);

  const toggleSourceEnabled = async (source: SourceHealthItem) => {
    setBusySource(source.id);
    try {
      const res = await fetch(`/api/system/sources/${encodeURIComponent(source.id)}/policy`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !source.enabled }),
      });
      if (res.ok) {
        await loadQuality();
      }
    } finally {
      setBusySource(null);
    }
  };

  const togglePoliteMode = async () => {
    if (!data) return;
    await fetch('/api/system/polite-mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !data.politeMode }),
    });
    await loadQuality();
  };

  const runBackup = async () => {
    setBackupMessage('Creating SQLite backup...');
    try {
      const res = await fetch('/api/system/db/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const json = (await res.json()) as {
        ok: boolean;
        backupName?: string | null;
        integrityOk?: boolean;
        error?: string;
      };
      if (json.ok) {
        setBackupMessage(
          json.backupName
            ? `Backup saved (${json.backupName}) · integrity ${json.integrityOk ? 'OK' : 'CHECK'}`
            : 'Integrity check passed.'
        );
      } else {
        setBackupMessage(json.error || 'Backup failed.');
      }
    } catch {
      setBackupMessage('Backup request failed.');
    }
  };

  const runLocalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    setSearching(true);
    try {
      const res = await fetch(`/api/search/local?q=${encodeURIComponent(q)}&limit=30`);
      const json = (await res.json()) as { ok: boolean; hits?: LocalSearchHit[] };
      setSearchHits(Array.isArray(json.hits) ? json.hits : []);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[16px] font-semibold text-fg flex items-center gap-2">
            <Activity className="w-4 h-4 text-accent" />
            Quality &amp; Source Health
          </h1>
          <p className="text-[12px] text-fg-muted mt-0.5">
            Linker evaluation accuracy, per-source pacing/circuit health, SQLite storage, and local
            FTS5 edition search.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {data && (
            <Button
              variant={data.politeMode ? 'primary' : 'secondary'}
              size="sm"
              onClick={togglePoliteMode}
            >
              Polite Mode: {data.politeMode ? 'On (2x delay)' : 'Off'}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            icon={<HardDriveDownload className="w-3.5 h-3.5" />}
            onClick={runBackup}
          >
            Backup DB
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={loadQuality}
          >
            Refresh
          </Button>
        </div>
      </div>

      {backupMessage && (
        <div className="px-3 py-2 rounded border border-line bg-raised text-[12px] text-fg font-mono">
          {backupMessage}
        </div>
      )}

      {error && (
        <div className="px-3 py-2 rounded border border-danger/40 bg-danger/10 text-[12px] text-danger">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-md border border-line bg-panel space-y-1">
              <div className="text-[11px] uppercase tracking-wide text-fg-muted">
                Linker Quality ({data.linkerEval.totalPairs} pairs)
              </div>
              <div className="text-[18px] font-mono font-semibold text-fg tabular-nums">
                F1 {(data.linkerEval.f1 * 100).toFixed(1)}%
              </div>
              <div className="text-[11px] text-fg-muted font-mono tabular-nums">
                P {(data.linkerEval.precision * 100).toFixed(0)}% · R{' '}
                {(data.linkerEval.recall * 100).toFixed(0)}% · Wrong merges:{' '}
                <span className={data.linkerEval.wrongMerges === 0 ? 'text-ok' : 'text-danger'}>
                  {data.linkerEval.wrongMerges}
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-line bg-panel space-y-1">
              <div className="text-[11px] uppercase tracking-wide text-fg-muted">
                Response Cache ({data.cache.backend.toUpperCase()})
              </div>
              <div className="text-[18px] font-mono font-semibold text-fg tabular-nums">
                {(data.cache.hitRate * 100).toFixed(1)}% hit
              </div>
              <div className="text-[11px] text-fg-muted font-mono tabular-nums">
                {data.cache.hits} hits · {data.cache.misses} misses · {data.cache.negativeHits} neg
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-line bg-panel space-y-1">
              <div className="text-[11px] uppercase tracking-wide text-fg-muted flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5" />
                SQLite Store (v{data.database.schemaVersion})
              </div>
              <div className="text-[18px] font-mono font-semibold text-fg tabular-nums">
                {formatBytes(data.database.sizeBytes)}
              </div>
              <div className="text-[11px] text-fg-muted font-mono tabular-nums flex items-center gap-1.5">
                {data.database.integrityOk ? (
                  <ShieldCheck className="w-3.5 h-3.5 text-ok" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5 text-danger" />
                )}
                <span>
                  {data.database.counts.editions} editions · {data.database.counts.creators} creators
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-line bg-panel space-y-1">
              <div className="text-[11px] uppercase tracking-wide text-fg-muted">
                Request Coalescing &amp; Drift
              </div>
              <div className="text-[18px] font-mono font-semibold text-fg tabular-nums">
                {data.singleFlight.coalescedCount} coalesced
              </div>
              <div className="text-[11px] text-fg-muted font-mono tabular-nums">
                Parse warnings: {data.recentParseIssues.length} · Unmapped tags:{' '}
                {data.database.counts.unmappedTags}
              </div>
            </div>
          </div>

          {/* Source Registry Health & Kill Switches */}
          <div className="rounded-md border border-line bg-panel overflow-hidden">
            <div className="px-4 py-2.5 border-b border-line flex items-center justify-between">
              <h2 className="text-[13px] font-semibold text-fg">
                Source Plugins &amp; Adaptive Circuit Health
              </h2>
              <span className="text-[11px] text-fg-muted font-mono">
                {data.sources.filter((s) => s.enabled).length}/{data.sources.length} enabled
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-line bg-raised/60 text-[11px] text-fg-muted">
                    <th className="px-3 py-2 font-medium">Source</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Calls (24h)</th>
                    <th className="px-3 py-2 font-medium">Avg / P95</th>
                    <th className="px-3 py-2 font-medium">Circuit / Delay</th>
                    <th className="px-3 py-2 font-medium">Capabilities</th>
                    <th className="px-3 py-2 font-medium text-right">Policy</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.sources.map((src) => (
                    <tr key={src.id} className="hover:bg-hover/40">
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-fg">{src.displayName}</div>
                        <div className="text-[11px] text-fg-muted font-mono">
                          P{src.priority} · {src.hosts[0] || src.id}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusDot
                          tone={statusTone(src.status)}
                          label={src.status}
                          className="text-[11px] capitalize"
                        />
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-[11px]">
                        <div>
                          {src.telemetry.totalCalls} total · {src.telemetry.errorCalls} err
                        </div>
                        <div className="text-fg-muted">
                          429s: {src.telemetry.rateLimitedCalls} · cache{' '}
                          {(src.telemetry.cacheHitRate * 100).toFixed(0)}%
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-[11px]">
                        {src.telemetry.avgDurationMs}ms / {src.telemetry.p95DurationMs}ms
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-[11px]">
                        <div>{src.limiter.circuitState}</div>
                        <div className="text-fg-muted">{src.limiter.currentDelayMs}ms pace</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {src.capabilities.batchLookup && <Badge tone="info">25x Batch</Badge>}
                          {src.capabilities.descriptionTrusted ? (
                            <Badge tone="ok">Synopsis</Badge>
                          ) : (
                            <Badge tone="neutral">No Synopsis</Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <Button
                          variant={src.enabled ? 'secondary' : 'primary'}
                          size="sm"
                          disabled={busySource === src.id}
                          onClick={() => toggleSourceEnabled(src)}
                        >
                          {src.enabled ? 'Disable' : 'Enable'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Local Offline FTS5 Search */}
          <div className="rounded-md border border-line bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[13px] font-semibold text-fg">
                  Local SQLite FTS5 Edition Search
                </h2>
                <p className="text-[11px] text-fg-muted">
                  Instant offline search across {data.database.counts.editions} indexed editions
                  (supports full trigram matching plus 1–2 char CJK queries like お肉).
                </p>
              </div>
            </div>

            <form onSubmit={runLocalSearch} className="flex items-center gap-2">
              <div className="flex-1">
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search local titles, RJ codes, creators, or 1–2 char CJK..."
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                icon={<Search className="w-3.5 h-3.5" />}
                disabled={searching}
              >
                {searching ? 'Searching...' : 'Search'}
              </Button>
            </form>

            {searchHits.length > 0 && (
              <div className="divide-y divide-line border border-line rounded overflow-hidden">
                {searchHits.map((hit) => (
                  <div
                    key={hit.editionKey}
                    className="px-3 py-2 bg-raised/40 flex items-center justify-between gap-3 text-[12px]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-fg truncate">{hit.title}</div>
                      <div className="text-[11px] text-fg-muted truncate font-mono">
                        {hit.source} · {hit.sourceId}
                        {hit.creatorsText ? ` · ${hit.creatorsText}` : ''}
                      </div>
                    </div>
                    <Badge tone="neutral">{hit.matchKind}</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
