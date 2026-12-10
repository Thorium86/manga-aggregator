import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Link2,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { CanonicalMetadata, CatalogSourceName } from '../core/types';
import {
  ALL_METADATA_SOURCES,
  type ExplicitSourceMap,
  type SelectiveRegenerateMergeMode,
  type SelectiveSourceConfig,
} from '../modules/pipeline/SelectiveRegenerator';
import type { PipelineChapterDraft, SelectiveResolveResponse } from '../types/api';

interface ProviderMeta {
  id: CatalogSourceName;
  label: string;
  placeholder: string;
  note?: string;
}

const PROVIDERS: ProviderMeta[] = [
  {
    id: 'dlsite',
    label: 'DLsite',
    placeholder: 'RJ01234567 or DLsite URL',
    note: 'Priority 1 · Synopsis',
  },
  {
    id: 'e-hentai',
    label: 'E-Hentai',
    placeholder: 'e-hentai.org/g/id/token/ or id/token',
    note: 'Tags + Chapters',
  },
  {
    id: 'mangaupdates',
    label: 'MangaUpdates',
    placeholder: 'mangaupdates.com/series/... or ID',
    note: 'Fallback Synopsis',
  },
  {
    id: 'nhentai',
    label: 'nhentai',
    placeholder: 'nhentai.net/g/123456/ or 123456',
    note: 'Tags + Chapters',
  },
  {
    id: 'mangadex',
    label: 'MangaDex',
    placeholder: 'mangadex.org/title/<uuid> or UUID',
    note: 'No description',
  },
];

function inferDefaultExplicitSources(metadata: CanonicalMetadata): ExplicitSourceMap {
  const map: ExplicitSourceMap = {};
  const findUrl = (src: CatalogSourceName) =>
    metadata.sourceUrls.find((s) => s.source === src)?.url?.trim() || '';

  const dl =
    findUrl('dlsite') ||
    (metadata.identifiers.dlsiteId ? String(metadata.identifiers.dlsiteId) : '');
  if (dl) map.dlsite = dl;

  const eh =
    findUrl('e-hentai') ||
    (metadata.identifiers.ehGalleryId && metadata.identifiers.ehGalleryToken
      ? `${metadata.identifiers.ehGalleryId}/${metadata.identifiers.ehGalleryToken}`
      : '');
  if (eh) map['e-hentai'] = eh;

  const mu =
    findUrl('mangaupdates') ||
    (metadata.identifiers.mangaUpdatesId ? String(metadata.identifiers.mangaUpdatesId) : '');
  if (mu) map.mangaupdates = mu;

  const nh =
    findUrl('nhentai') ||
    (metadata.identifiers.nhentaiId ? String(metadata.identifiers.nhentaiId) : '');
  if (nh) map.nhentai = nh;

  const md =
    findUrl('mangadex') ||
    (metadata.identifiers.mangaDexId ? String(metadata.identifiers.mangaDexId) : '');
  if (md) map.mangadex = md;

  return map;
}

export interface SelectiveRegenResultPayload {
  metadata: CanonicalMetadata;
  discoveredChapters: PipelineChapterDraft[];
  mergeMode: SelectiveRegenerateMergeMode;
  autoFindChapters: boolean;
  enabledSources: CatalogSourceName[];
  notices: string[];
  errors: Array<{ source: string; message: string }>;
  durationMs: number;
}

interface SelectiveSourceRegenPanelProps {
  entryTitle: string;
  artistHint?: string;
  circleHint?: string;
  metadata: CanonicalMetadata;
  isDirty: boolean;
  config: SelectiveSourceConfig;
  onConfigChange: (next: SelectiveSourceConfig) => void;
  onApplyRegenerated: (result: SelectiveRegenResultPayload) => void;
  onClose: () => void;
}

export function SelectiveSourceRegenPanel({
  entryTitle,
  artistHint,
  circleHint,
  metadata,
  isDirty,
  config,
  onConfigChange,
  onApplyRegenerated,
  onClose,
}: SelectiveSourceRegenPanelProps) {
  const [queryOverride, setQueryOverride] = useState(entryTitle);
  const [extraUrlsText, setExtraUrlsText] = useState(config.extraChapterUrls.join('\n'));
  const [showExtraUrls, setShowExtraUrls] = useState(config.extraChapterUrls.length > 0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQueryOverride(entryTitle);
  }, [entryTitle]);

  useEffect(() => {
    setExtraUrlsText(config.extraChapterUrls.join('\n'));
    if (config.extraChapterUrls.length > 0) {
      setShowExtraUrls(true);
    }
  }, [config.extraChapterUrls]);

  const toggleSource = (sourceId: CatalogSourceName) => {
    const active = config.enabledSources.includes(sourceId);
    const nextEnabled = active
      ? config.enabledSources.filter((s) => s !== sourceId)
      : ALL_METADATA_SOURCES.filter(
          (s) => s === sourceId || config.enabledSources.includes(s)
        );
    onConfigChange({
      ...config,
      enabledSources: nextEnabled,
    });
  };

  const applyPreset = (sources: CatalogSourceName[]) => {
    onConfigChange({
      ...config,
      enabledSources: sources,
    });
  };

  const updateExplicitSource = (sourceId: CatalogSourceName, value: string) => {
    const nextExplicit: ExplicitSourceMap = { ...config.explicitSources };
    if (value.trim()) {
      nextExplicit[sourceId] = value;
    } else {
      delete nextExplicit[sourceId];
    }
    // Auto-enable provider if user types an explicit URL/ID for it
    const nextEnabled =
      value.trim() && !config.enabledSources.includes(sourceId)
        ? ALL_METADATA_SOURCES.filter(
            (s) => s === sourceId || config.enabledSources.includes(s)
          )
        : config.enabledSources;

    onConfigChange({
      ...config,
      enabledSources: nextEnabled,
      explicitSources: nextExplicit,
    });
  };

  const handlePrefillKnownIds = () => {
    const inferred = inferDefaultExplicitSources(metadata);
    onConfigChange({
      ...config,
      explicitSources: {
        ...inferred,
        ...config.explicitSources,
      },
    });
  };

  const handleClearExplicitIds = () => {
    onConfigChange({
      ...config,
      explicitSources: {},
    });
  };

  const handleRun = async () => {
    if (running) return;
    if (config.enabledSources.length === 0) {
      setError('Select at least one metadata source to query.');
      return;
    }

    const parsedExtraUrls = extraUrlsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    // Sync extra URLs back to config so they persist in memory for this entry
    const explicitTrimmed: ExplicitSourceMap = {};
    for (const src of config.enabledSources) {
      const val = config.explicitSources[src]?.trim();
      if (val) explicitTrimmed[src] = val;
    }

    onConfigChange({
      ...config,
      extraChapterUrls: parsedExtraUrls,
    });

    setRunning(true);
    setError(null);

    try {
      const res = await fetch('/api/resolve/selective', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: queryOverride.trim() || entryTitle,
          artist: artistHint,
          circle: circleHint,
          enabledSources: config.enabledSources,
          explicitSources: explicitTrimmed,
          autoFindChapters: config.autoFindChapters,
          extraChapterUrls: parsedExtraUrls,
        }),
      });

      const data = (await res.json()) as SelectiveResolveResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Selective regeneration failed (HTTP ${res.status}).`);
      }

      onApplyRegenerated({
        metadata: data.metadata,
        discoveredChapters: data.discoveredChapters ?? [],
        mergeMode: config.mergeMode,
        autoFindChapters: config.autoFindChapters,
        enabledSources: config.enabledSources,
        notices: data.notices ?? [],
        errors: data.errors ?? [],
        durationMs: data.durationMs ?? 0,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to regenerate metadata from selected sources.'
      );
    } finally {
      setRunning(false);
    }
  };

  const knownHintCount = Object.keys(inferDefaultExplicitSources(metadata)).length;
  const activeExplicitCount = Object.values(config.explicitSources).filter((v) =>
    Boolean(v?.trim())
  ).length;

  return (
    <div className="mt-2 pt-3 border-t border-slate-200 dark:border-[#242938] space-y-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <h3 className="text-xs font-semibold text-slate-900 dark:text-[#F1F5F9]">
            Selective Source Regeneration &amp; Chapter Discovery
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close selective regeneration panel"
          className="h-6 w-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Provider Selection Row */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-medium text-slate-600 dark:text-slate-300">
            1. Choose metadata sources to query
          </span>
          <div className="flex items-center gap-2.5 text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => applyPreset([...ALL_METADATA_SOURCES])}
              className="hover:text-[#2563EB] dark:hover:text-[#60A5FA] hover:underline cursor-pointer"
            >
              All 5
            </button>
            <button
              type="button"
              onClick={() => applyPreset(['dlsite', 'e-hentai'])}
              className="hover:text-[#2563EB] dark:hover:text-[#60A5FA] hover:underline cursor-pointer"
            >
              DLsite + EH
            </button>
            <button
              type="button"
              onClick={() => applyPreset(['nhentai', 'e-hentai'])}
              className="hover:text-[#2563EB] dark:hover:text-[#60A5FA] hover:underline cursor-pointer"
            >
              nhentai + EH
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {PROVIDERS.map((provider) => {
            const active = config.enabledSources.includes(provider.id);
            return (
              <button
                key={provider.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleSource(provider.id)}
                className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#2563EB] dark:bg-[#3B82F6] border-[#2563EB] dark:border-[#3B82F6] text-white'
                    : 'bg-slate-50 dark:bg-[#0D1017] border-slate-200 dark:border-[#242938] text-slate-600 dark:text-slate-400 hover:border-slate-300 dark:hover:border-[#343C52]'
                }`}
              >
                <span
                  className={`w-3.5 h-3.5 rounded-sm inline-flex items-center justify-center border ${
                    active
                      ? 'bg-white/20 border-white/40 text-white'
                      : 'border-slate-300 dark:border-slate-600 text-transparent'
                  }`}
                >
                  <Check className="w-2.5 h-2.5" />
                </span>
                <span>{provider.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search Title & Optional Direct Source URLs/IDs */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-medium text-slate-600 dark:text-slate-300">
            2. Search title &amp; optional direct source URLs or IDs
          </span>
          <div className="flex items-center gap-2.5 text-slate-500 dark:text-slate-400">
            {knownHintCount > 0 && (
              <button
                type="button"
                onClick={handlePrefillKnownIds}
                className="hover:text-[#2563EB] dark:hover:text-[#60A5FA] hover:underline cursor-pointer"
              >
                Fill known IDs ({knownHintCount})
              </button>
            )}
            {activeExplicitCount > 0 && (
              <button
                type="button"
                onClick={handleClearExplicitIds}
                className="hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline cursor-pointer"
              >
                Clear IDs
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="sm:col-span-2 block">
            <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              Search Query (used for enabled sources without a direct URL/ID)
            </span>
            <input
              type="text"
              value={queryOverride}
              onChange={(e) => setQueryOverride(e.target.value)}
              placeholder="Title or work code to resolve..."
              className="w-full h-8 px-2.5 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
            />
          </label>

          {PROVIDERS.filter((p) => config.enabledSources.includes(p.id)).map((provider) => (
            <label key={provider.id} className="block">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[10px] font-medium text-slate-600 dark:text-slate-300">
                  {provider.label} URL / ID
                </span>
                {provider.note && (
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">
                    {provider.note}
                  </span>
                )}
              </div>
              <input
                type="text"
                value={config.explicitSources[provider.id] ?? ''}
                onChange={(e) => updateExplicitSource(provider.id, e.target.value)}
                placeholder={provider.placeholder}
                className="w-full h-7.5 px-2.5 text-xs bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </label>
          ))}
        </div>

        {/* Optional Extra Acquirable Chapter URLs (ASMHentai / Hitomi.la / additional galleries) */}
        <div>
          <button
            type="button"
            onClick={() => setShowExtraUrls((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-[#2563EB] dark:hover:text-[#60A5FA] cursor-pointer"
          >
            <Link2 className="w-3 h-3" />
            <span>
              {showExtraUrls
                ? 'Hide extra chapter URLs (ASMHentai / Hitomi.la / extra galleries)'
                : 'Add extra chapter gallery URLs (ASMHentai, Hitomi.la, multi-part galleries)'}
            </span>
          </button>

          {showExtraUrls && (
            <div className="mt-1.5">
              <textarea
                rows={2}
                value={extraUrlsText}
                onChange={(e) => setExtraUrlsText(e.target.value)}
                placeholder="Paste one gallery URL per line (nhentai, E-Hentai, ASMHentai, Hitomi.la)..."
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          )}
        </div>
      </div>

      {/* Merge Mode, Auto-Find Chapters & Action Row */}
      <div className="pt-2 border-t border-slate-100 dark:border-[#1E2330] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="How to apply regenerated metadata"
            className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md"
          >
            <button
              type="button"
              onClick={() => onConfigChange({ ...config, mergeMode: 'fill-missing' })}
              className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                config.mergeMode === 'fill-missing'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Fill Missing Only
            </button>
            <button
              type="button"
              onClick={() => onConfigChange({ ...config, mergeMode: 'overwrite' })}
              className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                config.mergeMode === 'overwrite'
                  ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Overwrite Metadata
            </button>
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.autoFindChapters}
              onChange={(e) =>
                onConfigChange({ ...config, autoFindChapters: e.target.checked })
              }
              className="rounded border-slate-300 dark:border-slate-600 accent-[#2563EB]"
            />
            <span>Auto-find &amp; merge chapters</span>
          </label>
        </div>

        <button
          type="button"
          onClick={handleRun}
          disabled={running || config.enabledSources.length === 0}
          className="h-8 px-3.5 inline-flex items-center justify-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-300 dark:disabled:bg-[#222736] disabled:text-slate-500 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed tabular-nums"
        >
          {running ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Resolving {config.enabledSources.length} Source{config.enabledSources.length === 1 ? '' : 's'}...</span>
            </>
          ) : (
            <>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>
                Regenerate ({config.enabledSources.length})
                {config.autoFindChapters ? ' & Find Chapters' : ''}
              </span>
            </>
          )}
        </button>
      </div>

      {isDirty && config.mergeMode === 'overwrite' && (
        <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24]">
          Note: Overwrite mode replaces edited metadata fields. Existing chapters and scanlators are still preserved and merged.
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#FCA5A5] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
