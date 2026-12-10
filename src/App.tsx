import { useEffect, useState } from 'react';
import {
  Menu,
  X,
  Search,
  Sun,
  Moon,
  FolderArchive,
  CheckSquare,
  GitBranch,
  Layers,
  Upload,
} from 'lucide-react';
import { InspectorView } from './components/InspectorView';
import { ArtistCatalogView, type ArtistSearchRequest } from './components/ArtistCatalogView';
import { PipelineView } from './components/PipelineView';
import { CreateEntryView } from './components/CreateEntryView';
import { ArchiveAndTagsView } from './components/ArchiveAndTagsView';
import { BatchView } from './components/BatchView';
import { TestRunnerView } from './components/TestRunnerView';
import { ArchitectureView } from './components/ArchitectureView';
import type { ArtistSearchScope, CanonicalMetadata } from './core/types';
import type { InfoResponse, LookupHistoryEntry, ResolveResponse } from './types/api';

type NavTab = 'artist' | 'pipeline' | 'inspector' | 'create' | 'tools';
type ToolSubTab = 'batch' | 'archive' | 'tests' | 'architecture';
type ThemeMode = 'dark' | 'light';

const HISTORY_STORAGE_KEY = 'manga-metadata-hub:history:v1';
const THEME_STORAGE_KEY = 'manga-metadata-hub:theme:v1';
const DEFAULT_INPUT = '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]';

const CORE_TABS: Array<{ id: NavTab; label: string }> = [
  { id: 'artist', label: 'Artist Catalog' },
  { id: 'pipeline', label: 'Pipeline' },
  { id: 'inspector', label: 'Inspector' },
  { id: 'create', label: 'Create Entry' },
  { id: 'tools', label: 'Tools' },
];

const TOOL_TABS: Array<{ id: ToolSubTab; label: string; icon: typeof FolderArchive }> = [
  { id: 'batch', label: 'Batch', icon: Layers },
  { id: 'archive', label: 'Archive & Tags', icon: FolderArchive },
  { id: 'tests', label: 'Unit Tests', icon: CheckSquare },
  { id: 'architecture', label: 'Architecture', icon: GitBranch },
];

function loadInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function loadHistory(): LookupHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is LookupHistoryEntry =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof entry.rawInput === 'string' &&
          Boolean(entry.metadata?.title?.display) &&
          Array.isArray(entry.metadata?.taxonomies?.tags) &&
          Array.isArray(entry.metadata?.series?.chapters)
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const [activeTab, setActiveTab] = useState<NavTab>('pipeline');
  const [activeTool, setActiveTool] = useState<ToolSubTab>('batch');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [info, setInfo] = useState<InfoResponse | null>(null);

  const [rawInput, setRawInput] = useState(DEFAULT_INPUT);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [activeResult, setActiveResult] = useState<{
    metadata: CanonicalMetadata;
    durationMs: number;
  } | null>(null);
  const [history, setHistory] = useState<LookupHistoryEntry[]>(loadHistory);
  const [artistRequest, setArtistRequest] = useState<ArtistSearchRequest | null>(null);
  // Session-only MangaDot upload token (held strictly in memory, never saved to storage)
  const [mangaDotUploadToken, setMangaDotUploadToken] = useState('');

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const handleNavigateToArtist = (artistName: string, artistScope: ArtistSearchScope) => {
    setArtistRequest({
      query: artistName,
      scope: artistScope,
      nonce: Date.now(),
    });
    setActiveTab('artist');
  };

  useEffect(() => {
    fetch('/api/info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setInfo(data as InfoResponse);
      })
      .catch(() => {
        // Fallback info handled gracefully in child views
      });
  }, []);

  const persistHistory = (next: LookupHistoryEntry[]) => {
    setHistory(next);
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const recordResolvedEntry = (targetInput: string, payload: ResolveResponse) => {
    setActiveResult(payload);

    const entry: LookupHistoryEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      rawInput: targetInput,
      status: payload.metadata.status,
      displayTitle: payload.metadata.title.display,
      workCode:
        typeof payload.metadata.identifiers.dlsiteId === 'string'
          ? payload.metadata.identifiers.dlsiteId
          : typeof payload.metadata.identifiers.ehGalleryId === 'string'
            ? `EH#${payload.metadata.identifiers.ehGalleryId}`
            : typeof payload.metadata.identifiers.mangaUpdatesId === 'string'
              ? `MU#${payload.metadata.identifiers.mangaUpdatesId}`
              : typeof payload.metadata.identifiers.nhentaiId === 'string'
                ? `NH#${payload.metadata.identifiers.nhentaiId}`
                : typeof payload.metadata.identifiers.mangaDexId === 'string'
                  ? `MD:${payload.metadata.identifiers.mangaDexId.slice(0, 8)}`
                  : payload.metadata.parseContext.workCode,
      timestamp: new Date().toISOString(),
      durationMs: payload.durationMs,
      metadata: payload.metadata,
    };

    const deduped = [entry, ...history.filter((h) => h.rawInput !== targetInput)].slice(0, 12);
    persistHistory(deduped);
  };

  const handleResolve = async (overrideInput?: string) => {
    const targetInput = (overrideInput ?? rawInput).trim();
    if (!targetInput) return;

    setResolving(true);
    setResolveError(null);

    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: targetInput }),
      });
      const text = await res.text();
      let data: { error?: string } & Partial<ResolveResponse> = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`Lookup failed with status ${res.status}`);
      }
      if (!res.ok) {
        throw new Error(data.error || `Lookup failed with status ${res.status}`);
      }

      const payload = data as ResolveResponse;
      recordResolvedEntry(targetInput, payload);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Unable to resolve metadata.');
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-[#0F172A] dark:bg-[#0B0D12] dark:text-[#F1F5F9]">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 dark:bg-[#10131B]/95 backdrop-blur-sm border-b border-slate-200 dark:border-[#222736] shrink-0">
        <div className="h-full max-w-[1400px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-1.5 -ml-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-md cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pipeline')}
              className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Manga Metadata Hub
            </button>
          </div>

          {/* Zone 2: 5 Focused Single-Line Core Tabs */}
          <nav
            aria-label="Primary workspace navigation"
            className="hidden md:flex items-center gap-6 h-full"
          >
            {CORE_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative h-full inline-flex items-center text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-slate-950 dark:text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <span>{tab.label}</span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[#2563EB] dark:bg-[#3B82F6]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Theme Toggle + Single Primary Action */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === 'dark' ? 'Switch to Light Studio theme' : 'Switch to Dark Archivist theme'
              }
              title={theme === 'dark' ? 'Switch to Light Studio' : 'Switch to Dark Archivist'}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-[#262C3D] text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#191E2B] transition-colors shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {activeTab === 'inspector' ? (
              <button
                type="button"
                onClick={() => handleResolve()}
                disabled={resolving || !rawInput.trim()}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-300 dark:disabled:bg-[#252A38] disabled:text-slate-500 dark:disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{resolving ? 'Resolving...' : 'Run Lookup'}</span>
              </button>
            ) : activeTab === 'pipeline' ? (
              <button
                type="button"
                onClick={() => setActiveTab('artist')}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Artist Catalog</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('pipeline')}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Open Pipeline</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/60 animate-backdrop-in"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#12151E] border-r border-slate-200 dark:border-[#242938] flex flex-col z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-[#242938]">
              <span className="font-display text-sm font-bold text-slate-900 dark:text-white whitespace-nowrap">
                Manga Metadata Hub
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {CORE_TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#2563EB] dark:bg-[#3B82F6] text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1A1E2A]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Full-Width Compact Desktop Canvas */}
      <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 py-5">
        <div className={activeTab === 'artist' ? '' : 'hidden'}>
          <ArtistCatalogView
            externalRequest={artistRequest}
            uploadToken={mangaDotUploadToken}
            onUploadTokenChange={setMangaDotUploadToken}
          />
        </div>

        <div className={activeTab === 'pipeline' ? '' : 'hidden'}>
          <PipelineView
            activeMetadata={activeResult?.metadata ?? null}
            uploadToken={mangaDotUploadToken}
            onUploadTokenChange={setMangaDotUploadToken}
            onMetadataResolved={(input, payload) => {
              setRawInput(input);
              recordResolvedEntry(input, payload);
            }}
          />
        </div>

        {activeTab === 'inspector' && (
          <InspectorView
            rawInput={rawInput}
            onRawInputChange={setRawInput}
            resolving={resolving}
            resolveError={resolveError}
            activeResult={activeResult}
            onResolve={handleResolve}
            history={history}
            onSelectHistory={(entry) => {
              setRawInput(entry.rawInput);
              setResolveError(null);
              setActiveResult({
                metadata: entry.metadata,
                durationMs: entry.durationMs,
              });
            }}
            onClearHistory={() => persistHistory([])}
            onSendToCreateEntry={() => setActiveTab('create')}
            onInspectArtist={handleNavigateToArtist}
          />
        )}

        {activeTab === 'create' && (
          <CreateEntryView
            activeMetadata={activeResult?.metadata ?? null}
            history={history}
            onMetadataResolved={(input, payload) => {
              setRawInput(input);
              recordResolvedEntry(input, payload);
            }}
          />
        )}

        {activeTab === 'tools' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#222736]">
              <div>
                <h1 className="text-base font-semibold text-slate-900 dark:text-[#F1F5F9]">
                  Archivist Utilities &amp; Diagnostics
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Batch metadata resolution, archive segmentation, tag normalization, unit tests, and architecture registry.
                </p>
              </div>
              <div
                role="tablist"
                aria-label="Utility sub-views"
                className="inline-flex flex-wrap items-center p-1 bg-slate-200/70 dark:bg-[#141822] border border-slate-200 dark:border-[#242938] rounded-md self-start sm:self-auto"
              >
                {TOOL_TABS.map((sub) => {
                  const Icon = sub.icon;
                  const active = activeTool === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTool(sub.id)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{sub.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {activeTool === 'batch' && <BatchView />}
            {activeTool === 'archive' && (
              <ArchiveAndTagsView
                onOpenMetadataInInspector={(filename, metadata, durationMs) => {
                  setRawInput(filename);
                  setResolveError(null);
                  setActiveResult({ metadata, durationMs });
                  setActiveTab('inspector');
                }}
              />
            )}
            {activeTool === 'tests' && <TestRunnerView />}
            {activeTool === 'architecture' && <ArchitectureView info={info} />}
          </div>
        )}
      </main>
    </div>
  );
}
