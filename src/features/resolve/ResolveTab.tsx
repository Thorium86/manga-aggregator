import React, { useEffect, useRef, useState } from 'react';
import {
  Code2,
  Database,
  Download,
  FileText,
  ImageOff,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Send,
  Square,
  UserSearch,
} from 'lucide-react';
import type { CanonicalMetadata } from '../../core/types';
import {
  isSafeHttpUrl,
  type BatchParseItem,
  type BatchResolveJobState,
  type ResolveResponse,
} from '../../types/api';
import { MetadataSourcesPanel } from '../../components/MetadataSourcesPanel';
import { useWorkbench } from '../../state/WorkbenchContext';
import {
  loadPersistedResolve,
  savePersistedResolve,
} from '../../state/persistenceClient';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  ErrorBanner,
  Input,
  SegmentedControl,
  Tabs,
  Textarea,
  Toolbar,
} from '../../ui';

export interface ResolveTabProps {
  tabId: string;
  initialInput?: string;
  initialMode?: 'single' | 'bulk';
}

const SAMPLE_INPUTS = [
  '(C103) [Hatake no Oniku (Minamoto)] Sample Title [English] [DLsite RJ01134567]',
  'RJ01000001',
  'https://nhentai.net/g/450000/',
];

type SingleSubTab = 'overview' | 'tokens' | 'json' | 'mihon' | 'sources';

interface PersistedResolveState {
  mode: 'single' | 'bulk';
  input: string;
  subTab: SingleSubTab;
  result: ResolveResponse | null;
  bulkText: string;
  bulkOp: 'parse' | 'resolve';
  bulkParseItems: BatchParseItem[];
  bulkJob: BatchResolveJobState | null;
  savedAt?: string;
}

function formatResolveSavedAge(iso: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export const ResolveTab: React.FC<ResolveTabProps> = ({
  tabId,
  initialInput = '',
  initialMode = 'single',
}) => {
  const {
    lookupHistory,
    recordLookupEntry,
    updateTab,
    openComposeTab,
    openCatalogTab,
    pushToast,
  } = useWorkbench();

  const [mode, setMode] = useState<'single' | 'bulk'>(initialMode);
  const [input, setInput] = useState(initialInput);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResolveResponse | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<SingleSubTab>('overview');
  const [hydrated, setHydrated] = useState(false);

  // Bulk state
  const [bulkText, setBulkText] = useState('');
  const [bulkOp, setBulkOp] = useState<'parse' | 'resolve'>('parse');
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkParseItems, setBulkParseItems] = useState<BatchParseItem[]>([]);
  const [bulkJob, setBulkJob] = useState<BatchResolveJobState | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const saveTimerRef = useRef<number | null>(null);

  const runSingleResolve = async (targetInput: string, forceRefresh = false) => {
    const clean = targetInput.trim();
    if (!clean) return;

    if (!forceRefresh) {
      const savedByInput = await loadPersistedResolve<Record<string, unknown>>(
        `input:${clean.toLowerCase()}`
      );
      const cached = savedByInput as Partial<PersistedResolveState> | null;
      if (cached?.result?.metadata) {
        setResult(cached.result);
        setSavedAt(typeof cached.savedAt === 'string' ? cached.savedAt : null);
        setError(null);
        updateTab(tabId, {
          title: clean.slice(0, 28),
          params: { rawInput: clean, resolveMode: 'single' },
        });
        return;
      }
    }

    setResolving(true);
    setError(null);
    updateTab(tabId, {
      title: clean.slice(0, 28),
      params: { rawInput: clean, resolveMode: 'single' },
    });
    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: clean }),
      });
      const data = (await res.json()) as ResolveResponse & { error?: string };
      if (!res.ok || !data.metadata) {
        throw new Error(data.error || `Resolve failed (HTTP ${res.status})`);
      }
      const now = new Date().toISOString();
      setResult(data);
      setSavedAt(now);
      recordLookupEntry(clean, data);
      void savePersistedResolve(`input:${clean.toLowerCase()}`, {
        mode: 'single',
        input: clean,
        subTab,
        result: data,
        bulkText: '',
        bulkOp: 'parse',
        bulkParseItems: [],
        bulkJob: null,
        savedAt: now,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resolve input.');
    } finally {
      setResolving(false);
    }
  };

  // Restore saved Resolve tab state or cached lookup on mount without triggering a live re-scrape
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const byTab = (await loadPersistedResolve<Record<string, unknown>>(
          `tab:${tabId}`
        )) as Partial<PersistedResolveState> | null;
        if (cancelled) return;

        if (byTab && typeof byTab === 'object') {
          if (byTab.mode === 'single' || byTab.mode === 'bulk') setMode(byTab.mode);
          if (typeof byTab.input === 'string' && byTab.input.trim()) setInput(byTab.input);
          if (
            byTab.subTab === 'overview' ||
            byTab.subTab === 'tokens' ||
            byTab.subTab === 'json' ||
            byTab.subTab === 'mihon' ||
            byTab.subTab === 'sources'
          ) {
            setSubTab(byTab.subTab);
          }
          if (byTab.result && byTab.result.metadata) {
            setResult(byTab.result);
            setSavedAt(typeof byTab.savedAt === 'string' ? byTab.savedAt : null);
          }
          if (typeof byTab.bulkText === 'string') setBulkText(byTab.bulkText);
          if (byTab.bulkOp === 'parse' || byTab.bulkOp === 'resolve') setBulkOp(byTab.bulkOp);
          if (Array.isArray(byTab.bulkParseItems)) setBulkParseItems(byTab.bulkParseItems);
          if (byTab.bulkJob && typeof byTab.bulkJob === 'object') setBulkJob(byTab.bulkJob);
          setHydrated(true);
          return;
        }

        const cleanInitial = initialInput.trim();
        if (cleanInitial && initialMode === 'single') {
          const byInput = (await loadPersistedResolve<Record<string, unknown>>(
            `input:${cleanInitial.toLowerCase()}`
          )) as Partial<PersistedResolveState> | null;
          if (cancelled) return;
          if (byInput?.result?.metadata) {
            setResult(byInput.result);
            setSavedAt(typeof byInput.savedAt === 'string' ? byInput.savedAt : null);
            setHydrated(true);
            return;
          }

          const historyMatch = lookupHistory.find(
            (h) => h.rawInput.trim().toLowerCase() === cleanInitial.toLowerCase()
          );
          if (historyMatch?.metadata) {
            setResult({
              metadata: historyMatch.metadata,
              durationMs: historyMatch.durationMs,
            });
            setSavedAt(historyMatch.timestamp);
            setHydrated(true);
            return;
          }

          setHydrated(true);
          void runSingleResolve(cleanInitial, true);
          return;
        }
        setHydrated(true);
      } catch {
        if (!cancelled) setHydrated(true);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced persistence of this Resolve tab's state & results
  useEffect(() => {
    if (!hydrated) return;
    if (!result && !bulkText.trim() && bulkParseItems.length === 0 && !bulkJob && !input.trim()) {
      return;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const payload: PersistedResolveState = {
        mode,
        input,
        subTab,
        result,
        bulkText,
        bulkOp,
        bulkParseItems,
        bulkJob: bulkJob && bulkJob.status !== 'running' ? bulkJob : null,
        savedAt: savedAt ?? new Date().toISOString(),
      };
      void savePersistedResolve(
        `tab:${tabId}`,
        payload as unknown as Record<string, unknown>
      );
    }, 500);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    bulkJob,
    bulkOp,
    bulkParseItems,
    bulkText,
    hydrated,
    input,
    mode,
    result,
    savedAt,
    subTab,
    tabId,
  ]);

  // Poll bulk resolve job
  useEffect(() => {
    if (!bulkJob || bulkJob.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/batch/jobs/${encodeURIComponent(bulkJob.jobId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; job?: BatchResolveJobState };
        if (data.ok && data.job) setBulkJob(data.job);
      } catch {
        // transient
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [bulkJob]);

  const runBulk = async () => {
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    setBulkRunning(true);
    setBulkError(null);
    try {
      if (bulkOp === 'parse') {
        const res = await fetch('/api/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'parse', inputs: lines.slice(0, 25) }),
        });
        const data = (await res.json()) as {
          items?: BatchParseItem[];
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'Batch parse failed.');
        setBulkParseItems(data.items ?? []);
        setBulkJob(null);
      } else {
        const res = await fetch('/api/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'resolve', inputs: lines.slice(0, 10) }),
        });
        const data = (await res.json()) as {
          job?: BatchResolveJobState;
          error?: string;
        };
        if (!res.ok || !data.job) throw new Error(data.error || 'Batch resolve failed.');
        setBulkJob(data.job);
        setBulkParseItems([]);
      }
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Bulk operation failed.');
    } finally {
      setBulkRunning(false);
    }
  };

  const cancelBulkJob = async () => {
    if (!bulkJob) return;
    try {
      const res = await fetch(`/api/batch/jobs/${encodeURIComponent(bulkJob.jobId)}/cancel`, {
        method: 'POST',
      });
      const data = (await res.json()) as { ok?: boolean; job?: BatchResolveJobState };
      if (res.ok && data.job) setBulkJob(data.job);
    } catch {
      // ignore
    }
  };

  const downloadExport = (format: 'json' | 'csv') => {
    const payload =
      bulkJob?.items ??
      bulkParseItems.map((item, idx) => ({
        index: idx,
        input: item.input,
        cleanTitle: item.parsed.cleanTitle,
        workCode: item.parsed.workCode ?? '',
        artist: item.parsed.artist ?? '',
        circle: item.parsed.circle ?? '',
      }));
    if (payload.length === 0) return;

    let content = '';
    let mime = 'application/json';
    if (format === 'json') {
      content = JSON.stringify(payload, null, 2);
    } else {
      mime = 'text/csv';
      const rows = bulkJob
        ? [
            ['Index', 'Input', 'Status', 'Display Title', 'Duration (ms)'],
            ...bulkJob.items.map((it) => [
              String(it.index + 1),
              it.input,
              it.status,
              it.metadata?.title.display ?? '',
              String(it.durationMs ?? ''),
            ]),
          ]
        : [
            ['Input', 'Clean Title', 'Work Code', 'Artist', 'Circle'],
            ...bulkParseItems.map((it) => [
              it.input,
              it.parsed.cleanTitle,
              it.parsed.workCode ?? '',
              it.parsed.artist ?? '',
              it.parsed.circle ?? '',
            ]),
          ];
      content = rows
        .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
        .join('\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `resolve-export.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`Exported ${format.toUpperCase()}`, { tone: 'ok' });
  };

  const meta: CanonicalMetadata | null = result?.metadata ?? null;
  const primaryArtist = meta?.creators.artists[0] || meta?.creators.circle || '';

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-app">
      <Toolbar className="justify-between bg-panel">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <SegmentedControl<'single' | 'bulk'>
            ariaLabel="Resolve mode"
            value={mode}
            onChange={(m) => {
              setMode(m);
              updateTab(tabId, {
                title: m === 'bulk' ? 'Bulk Resolve' : input.trim().slice(0, 28) || 'Resolve',
                params: { resolveMode: m },
              });
            }}
            options={[
              { value: 'single', label: 'Single' },
              { value: 'bulk', label: 'Bulk' },
            ]}
          />

          {mode === 'single' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runSingleResolve(input);
              }}
              className="flex items-center gap-1.5 flex-1 min-w-[240px]"
            >
              <div className="relative flex-1 max-w-2xl">
                <Search className="w-3.5 h-3.5 text-fg-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Paste title, filename, DLsite RJ code, E-Hentai, nhentai, MangaUpdates, or MangaDex URL…"
                  aria-label="Metadata resolve input"
                  className="pl-8 font-mono text-[12px]"
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={resolving}
                disabled={!input.trim()}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resolve</span>
              </Button>
              {meta && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={resolving || !input.trim()}
                  onClick={() => void runSingleResolve(input, true)}
                  title="Re-fetch fresh metadata from live sourcers"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${resolving ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </Button>
              )}
              {meta && savedAt && (
                <span className="text-[11px] text-fg-faint font-mono tabular-nums whitespace-nowrap hidden xl:inline">
                  Saved {formatResolveSavedAge(savedAt)}
                </span>
              )}
            </form>
          )}
        </div>

        {mode === 'single' && meta && (
          <div className="flex items-center gap-1.5 shrink-0">
            {primaryArtist && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openCatalogTab(primaryArtist, 'artist')}
              >
                <UserSearch className="w-3.5 h-3.5" />
                <span>Open Artist in Catalog</span>
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              onClick={() =>
                openComposeTab({
                  title: meta.title.display,
                  initialMetadata: meta,
                })
              }
            >
              <Send className="w-3.5 h-3.5" />
              <span>Send to Compose</span>
            </Button>
          </div>
        )}
      </Toolbar>

      {/* SINGLE RESOLVE MODE */}
      {mode === 'single' && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {error && (
            <div className="px-4 pt-3">
              <ErrorBanner message={error} onDismiss={() => setError(null)} />
            </div>
          )}

          {!meta && !resolving && (
            <EmptyState
              icon={<Search className="w-8 h-8" />}
              title="Resolve metadata across 5 sourcers"
              description="Enter a doujinshi filename, DLsite RJ code, or gallery URL to parse tokens, merge canonical metadata, and translate Japanese synopses locally."
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {SAMPLE_INPUTS.map((sample) => (
                    <Button
                      key={sample}
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setInput(sample);
                        void runSingleResolve(sample);
                      }}
                    >
                      Try “{sample.length > 34 ? `${sample.slice(0, 34)}…` : sample}”
                    </Button>
                  ))}
                </div>
              }
            />
          )}

          {resolving && (
            <div className="flex-1 flex items-center justify-center gap-2.5 text-[13px] text-fg-muted">
              <Loader2 className="w-4 h-4 animate-spin text-accent" />
              <span>Resolving across DLsite, E-Hentai, MangaUpdates, nhentai, and MangaDex…</span>
            </div>
          )}

          {meta && !resolving && (
            <>
              {/* Per-sourcer status chips + Result tabs */}
              <div className="px-4 py-2 border-b border-line bg-raised flex flex-wrap items-center justify-between gap-2 shrink-0">
                <Tabs<SingleSubTab>
                  ariaLabel="Resolution result views"
                  activeId={subTab}
                  onChange={setSubTab}
                  items={[
                    { id: 'overview', label: 'Overview', icon: <FileText className="w-3.5 h-3.5" /> },
                    { id: 'tokens', label: 'Parse tokens', icon: <Layers className="w-3.5 h-3.5" /> },
                    { id: 'mihon', label: 'Mihon preview', icon: <FileText className="w-3.5 h-3.5" /> },
                    { id: 'json', label: 'Canonical JSON', icon: <Code2 className="w-3.5 h-3.5" /> },
                    {
                      id: 'sources',
                      label: 'Sources',
                      count: meta.sourcerResponses.length,
                      icon: <Database className="w-3.5 h-3.5" />,
                    },
                  ]}
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  {meta.sourcerResponses.map((sr) => (
                    <Badge
                      key={sr.sourceName}
                      tone={
                        sr.status === 'matched'
                          ? 'ok'
                          : sr.status === 'error'
                            ? 'danger'
                            : 'neutral'
                      }
                    >
                      {sr.sourceName} · {sr.durationMs}ms
                    </Badge>
                  ))}
                  {result && (
                    <span className="text-[11px] font-mono text-fg-faint tabular-nums">
                      Total {result.durationMs}ms
                    </span>
                  )}
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-4">
                <div className="max-w-5xl mx-auto">
                  {subTab === 'overview' && (
                    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-4">
                      <div className="rounded-md border border-line bg-panel overflow-hidden aspect-[3/4] flex items-center justify-center">
                        {meta.coverUrl && isSafeHttpUrl(meta.coverUrl) ? (
                          <img
                            src={meta.coverUrl}
                            alt={meta.title.display}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <ImageOff className="w-8 h-8 text-fg-faint" />
                        )}
                      </div>

                      <div className="space-y-3 min-w-0">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-[16px] font-semibold text-fg">
                              {meta.title.display}
                            </h1>
                            <Badge tone={meta.status === 'matched' ? 'ok' : 'warn'}>
                              {meta.status}
                            </Badge>
                          </div>
                          {meta.title.native && meta.title.native !== meta.title.display && (
                            <p className="text-[12px] text-fg-muted mt-0.5">{meta.title.native}</p>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[12px]">
                          <div className="p-2 rounded border border-line bg-panel">
                            <p className="text-[11px] text-fg-faint">Artist(s)</p>
                            <p className="font-medium text-fg truncate">
                              {meta.creators.artists.join(', ') || '—'}
                            </p>
                          </div>
                          <div className="p-2 rounded border border-line bg-panel">
                            <p className="text-[11px] text-fg-faint">Circle</p>
                            <p className="font-medium text-fg truncate">
                              {meta.creators.circle || '—'}
                            </p>
                          </div>
                          <div className="p-2 rounded border border-line bg-panel">
                            <p className="text-[11px] text-fg-faint">Identifiers</p>
                            <p className="font-mono text-[11px] text-fg truncate">
                              {Object.entries(meta.identifiers)
                                .filter(([, v]) => Boolean(v))
                                .map(([k, v]) => `${k}:${v}`)
                                .join(', ') || '—'}
                            </p>
                          </div>
                        </div>

                        <div className="p-3 rounded border border-line bg-panel space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[12px] font-medium text-fg">
                              English Synopsis
                            </span>
                            {meta.description.english && (
                              <CopyButton text={meta.description.english} label="Copy" />
                            )}
                          </div>
                          <p className="text-[13px] text-fg-muted whitespace-pre-wrap leading-relaxed">
                            {meta.description.english ||
                              'No non-MangaDex description available.'}
                          </p>
                        </div>

                        {meta.taxonomies.tags.length > 0 && (
                          <div className="p-3 rounded border border-line bg-panel space-y-2">
                            <p className="text-[12px] font-medium text-fg">
                              Normalized Tags ({meta.taxonomies.tags.length})
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {meta.taxonomies.tags.map((tag) => (
                                <Badge key={tag} tone="neutral">
                                  {tag}
                                </Badge>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {subTab === 'tokens' && (
                    <div className="rounded-md border border-line bg-panel p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-semibold text-fg">
                          Parsed Input Tokens
                        </span>
                        <CopyButton
                          text={JSON.stringify(meta.parseContext, null, 2)}
                          label="Copy JSON"
                        />
                      </div>
                      <pre className="p-3 rounded bg-inset border border-line font-mono text-[12px] text-fg overflow-x-auto">
                        {JSON.stringify(meta.parseContext, null, 2)}
                      </pre>
                    </div>
                  )}

                  {subTab === 'mihon' && (
                    <div className="rounded-md border border-line bg-panel p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-semibold text-fg">
                          Formatted Mihon / MangaDot Description
                        </span>
                        <CopyButton text={meta.description.formatted || ''} label="Copy" />
                      </div>
                      <pre className="p-3 rounded bg-inset border border-line font-mono text-[12px] text-fg whitespace-pre-wrap">
                        {meta.description.formatted || '(empty)'}
                      </pre>
                    </div>
                  )}

                  {subTab === 'json' && (
                    <div className="rounded-md border border-line bg-panel p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-semibold text-fg">
                          CanonicalMetadata JSON
                        </span>
                        <CopyButton text={JSON.stringify(meta, null, 2)} label="Copy JSON" />
                      </div>
                      <pre className="p-3 rounded bg-inset border border-line font-mono text-[12px] text-fg overflow-x-auto max-h-[65vh]">
                        {JSON.stringify(meta, null, 2)}
                      </pre>
                    </div>
                  )}

                  {subTab === 'sources' && (
                    <MetadataSourcesPanel
                      metadata={meta}
                      series={null}
                      primaryEntry={null}
                      chapters={[]}
                      isHydrating={false}
                    />
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* BULK MODE */}
      {mode === 'bulk' && (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          <div className="w-full lg:w-[380px] shrink-0 border-b lg:border-b-0 lg:border-r border-line bg-panel p-3 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-fg">Bulk Inputs</span>
              <SegmentedControl<'parse' | 'resolve'>
                ariaLabel="Bulk operation"
                value={bulkOp}
                onChange={setBulkOp}
                options={[
                  { value: 'parse', label: 'Parse (25)' },
                  { value: 'resolve', label: 'Resolve (10)' },
                ]}
              />
            </div>

            <Textarea
              rows={12}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder="Paste one filename, RJ code, or gallery URL per line…"
              className="flex-1 font-mono text-[12px]"
            />

            {bulkError && <ErrorBanner message={bulkError} onDismiss={() => setBulkError(null)} />}

            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                loading={bulkRunning}
                disabled={!bulkText.trim()}
                onClick={() => void runBulk()}
                className="flex-1"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{bulkOp === 'parse' ? 'Run Bulk Parse' : 'Run Bulk Resolve'}</span>
              </Button>
              {bulkJob?.status === 'running' && (
                <Button variant="danger" size="sm" onClick={() => void cancelBulkJob()}>
                  <Square className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </Button>
              )}
            </div>
          </div>

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <div className="px-3 py-2 border-b border-line bg-raised flex items-center justify-between gap-2 shrink-0">
              <span className="text-[12px] font-medium text-fg-muted">
                {bulkJob
                  ? `Resolve job: ${bulkJob.completedItems}/${bulkJob.totalItems} done (${bulkJob.status})`
                  : bulkParseItems.length > 0
                    ? `Parsed ${bulkParseItems.length} inputs`
                    : 'Bulk results'}
              </span>
              {(bulkParseItems.length > 0 || (bulkJob && bulkJob.items.length > 0)) && (
                <div className="flex items-center gap-1.5">
                  <Button variant="secondary" size="xs" onClick={() => downloadExport('json')}>
                    <Download className="w-3 h-3" />
                    <span>JSON</span>
                  </Button>
                  <Button variant="secondary" size="xs" onClick={() => downloadExport('csv')}>
                    <Download className="w-3 h-3" />
                    <span>CSV</span>
                  </Button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-auto p-3">
              {bulkParseItems.length === 0 && !bulkJob && (
                <EmptyState
                  title="No bulk results yet"
                  description="Paste up to 25 lines for instant local title parsing, or up to 10 lines for full multi-sourcer resolution."
                />
              )}

              {bulkParseItems.length > 0 && (
                <div className="rounded border border-line overflow-hidden">
                  <table className="w-full text-left text-[12px]">
                    <thead className="bg-raised border-b border-line text-[11px] text-fg-muted">
                      <tr>
                        <th className="px-3 py-2">Clean Title</th>
                        <th className="px-3 py-2">Code</th>
                        <th className="px-3 py-2">Artist / Circle</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-panel">
                      {bulkParseItems.map((item, idx) => (
                        <tr key={idx} className="hover:bg-hover">
                          <td className="px-3 py-2 font-medium text-fg">
                            {item.parsed.cleanTitle}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-fg-muted">
                            {item.parsed.workCode || '—'}
                          </td>
                          <td className="px-3 py-2 text-fg-muted">
                            {[item.parsed.circle, item.parsed.artist].filter(Boolean).join(' · ') ||
                              '—'}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                setMode('single');
                                setInput(item.input);
                                void runSingleResolve(item.input);
                              }}
                            >
                              Resolve
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {bulkJob && (
                <div className="rounded border border-line overflow-hidden">
                  <table className="w-full text-left text-[12px]">
                    <thead className="bg-raised border-b border-line text-[11px] text-fg-muted">
                      <tr>
                        <th className="px-3 py-2 w-10">#</th>
                        <th className="px-3 py-2">Input / Resolved Title</th>
                        <th className="px-3 py-2 w-28">Status</th>
                        <th className="px-3 py-2 w-36 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-panel">
                      {bulkJob.items.map((item) => (
                        <tr key={item.index} className="hover:bg-hover">
                          <td className="px-3 py-2 font-mono text-fg-faint">{item.index + 1}</td>
                          <td className="px-3 py-2">
                            <p className="font-medium text-fg">
                              {item.metadata?.title.display || item.input}
                            </p>
                            {item.error && (
                              <p className="text-[11px] text-danger">{item.error}</p>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <Badge
                              tone={
                                item.status === 'completed'
                                  ? 'ok'
                                  : item.status === 'failed'
                                    ? 'danger'
                                    : item.status === 'resolving'
                                      ? 'run'
                                      : 'neutral'
                              }
                            >
                              {item.status}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {item.metadata && (
                              <Button
                                variant="secondary"
                                size="xs"
                                onClick={() =>
                                  openComposeTab({
                                    title: item.metadata!.title.display,
                                    initialMetadata: item.metadata!,
                                  })
                                }
                              >
                                Send to Compose
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
