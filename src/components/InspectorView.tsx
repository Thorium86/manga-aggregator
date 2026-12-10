import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  ImageOff,
  Loader2,
  Search,
  AlertCircle,
  Clock,
  Trash2,
  ArrowUpRight,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import { TitleParser } from '../modules/parsers/TitleParser';
import { buildFormattedDescription } from '../modules/publishers/MangaDotTagMapper';
import type { ArtistSearchScope, CanonicalMetadata, SourcerExecutionRecord } from '../core/types';
import { isSafeHttpUrl, type LookupHistoryEntry } from '../types/api';

const PRESET_INPUTS = [
  {
    label: 'Minamoto',
    value: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
  },
  {
    label: 'E-Hentai URL',
    value: 'https://e-hentai.org/g/4117167/74486f0b1e/',
  },
  {
    label: 'MangaDex URL',
    value: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92',
  },
  {
    label: 'Comiket + RJ',
    value: '(C98) [Alice no Takarabako (Alice)] Fubinna Elf [English] [RJ298412].cbz',
  },
  {
    label: 'Full-Width JP',
    value: '（C102）【サークル名（作家名）】テストタイトル (オリジナル) 【DL版】.zip',
  },
];

interface InspectorViewProps {
  rawInput: string;
  onRawInputChange: (val: string) => void;
  resolving: boolean;
  resolveError: string | null;
  activeResult: { metadata: CanonicalMetadata; durationMs: number } | null;
  onResolve: (input?: string) => void;
  history: LookupHistoryEntry[];
  onSelectHistory: (entry: LookupHistoryEntry) => void;
  onClearHistory: () => void;
  onSendToCreateEntry?: () => void;
  onInspectArtist?: (name: string, scope: ArtistSearchScope) => void;
}

const clientParser = new TitleParser();

export function InspectorView({
  rawInput,
  onRawInputChange,
  resolving,
  resolveError,
  activeResult,
  onResolve,
  history,
  onSelectHistory,
  onClearHistory,
  onSendToCreateEntry,
  onInspectArtist,
}: InspectorViewProps) {
  const [outputTab, setOutputTab] = useState<'structured' | 'json' | 'sources'>('structured');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [showAllAltTitles, setShowAllAltTitles] = useState(false);
  const [showAllChapters, setShowAllChapters] = useState(false);

  const liveParsed = useMemo(() => {
    const trimmed = rawInput.trim();
    if (!trimmed) return null;
    return clientParser.parse(trimmed);
  }, [rawInput]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const metadata = activeResult?.metadata ?? null;
  const safeCoverUrl = metadata && isSafeHttpUrl(metadata.coverUrl) ? metadata.coverUrl : null;
  const formattedDescription = useMemo(
    () => (metadata ? (metadata.description.formatted ?? buildFormattedDescription(metadata)) : ''),
    [metadata]
  );

  const statusTone = (status: CanonicalMetadata['status']) => {
    if (status === 'matched') return 'text-[#16A34A] dark:text-[#22C55E]';
    if (status === 'partial') return 'text-[#D97706] dark:text-[#F59E0B]';
    return 'text-[#DC2626] dark:text-[#EF4444]';
  };

  const statusLabel = (status: CanonicalMetadata['status']) => {
    if (status === 'matched') return 'Matched';
    if (status === 'partial') return 'Partial';
    return 'Unmatched';
  };

  const renderStatusIcon = (status: CanonicalMetadata['status']) => {
    if (status === 'matched') return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />;
    if (status === 'partial') return <AlertTriangle className="w-3.5 h-3.5 shrink-0" />;
    return <XCircle className="w-3.5 h-3.5 shrink-0" />;
  };

  const identifierEntries = metadata
    ? Object.entries(metadata.identifiers).filter(([, v]) => v !== undefined && v !== '')
    : [];

  const liveSourceId = liveParsed
    ? [
        liveParsed.workCode,
        liveParsed.ehGalleryId ? `EH#${liveParsed.ehGalleryId}` : null,
        liveParsed.mangaUpdatesId ? `MU#${liveParsed.mangaUpdatesId}` : null,
        liveParsed.nhentaiId ? `NH#${liveParsed.nhentaiId}` : null,
        liveParsed.mangaDexId ? `MD:${liveParsed.mangaDexId.slice(0, 8)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="space-y-4">
      {/* Compact Unified Lookup Strip */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9] whitespace-nowrap">
              Metadata Inspector
            </h1>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden sm:inline">
              ·
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:block">
              Filename, DLsite code, or E-Hentai / MangaUpdates / nhentai / MangaDex URL
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {PRESET_INPUTS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setCoverFailed(false);
                  setShowAllAltTitles(false);
                  setShowAllChapters(false);
                  onRawInputChange(preset.value);
                }}
                className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200/80 dark:border-[#262C3D] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setCoverFailed(false);
            setShowAllAltTitles(false);
            setShowAllChapters(false);
            onResolve();
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={rawInput}
            onChange={(e) => onRawInputChange(e.target.value)}
            aria-label="Doujinshi filename, work code, or source URL"
            placeholder="Paste filename, RJ/BJ code, or source URL..."
            className="flex-1 h-9 px-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-[#F1F5F9] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6] transition-colors"
          />
          <button
            type="submit"
            disabled={resolving || !rawInput.trim()}
            className="h-9 px-4 inline-flex items-center justify-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-300 dark:disabled:bg-[#222736] disabled:text-slate-500 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            {resolving ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Resolving</span>
              </>
            ) : (
              <>
                <Search className="w-3.5 h-3.5" />
                <span>Resolve 5 Sources</span>
              </>
            )}
          </button>
        </form>

        {/* Live Client-Side Parsed Token Strip */}
        {liveParsed && (
          <div className="pt-2.5 border-t border-slate-100 dark:border-[#1E2330] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-2 text-xs">
            <TokenCell label="Clean Title" value={liveParsed.cleanTitle} spanClass="col-span-2" />
            <TokenCell
              label="Creator"
              value={[liveParsed.circle, liveParsed.artist].filter(Boolean).join(' · ')}
            />
            <TokenCell label="ID / Code" value={liveSourceId} mono />
            <TokenCell
              label="Event / Parody"
              value={[liveParsed.event, liveParsed.parodyHint].filter(Boolean).join(' · ')}
            />
            <TokenCell
              label="Flags"
              value={liveParsed.flags.length > 0 ? liveParsed.flags.join(' · ') : ''}
            />
          </div>
        )}

        {resolveError && (
          <div
            role="alert"
            className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#FCA5A5] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{resolveError}</span>
          </div>
        )}
      </section>

      {/* Main 2-Column Dossier Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Sticky Rail: Cover, Quick Actions, IDs, Sources, History */}
        <aside className="lg:col-span-3 space-y-4 lg:sticky lg:top-18">
          {/* Cover + Actions Card */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-4 space-y-3.5">
            {resolving && !metadata ? (
              <div className="space-y-3 animate-pulse">
                <div className="w-full aspect-[3/4] rounded-md bg-slate-200 dark:bg-[#1A1F2D]" />
                <div className="h-8 bg-slate-200 dark:bg-[#1A1F2D] rounded-md" />
                <div className="h-7 bg-slate-100 dark:bg-[#181C27] rounded-md" />
              </div>
            ) : metadata ? (
              <>
                <div className="w-full aspect-[3/4] bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden flex items-center justify-center relative">
                  {safeCoverUrl && !coverFailed ? (
                    <img
                      src={safeCoverUrl}
                      alt={`Cover for ${metadata.title.display}`}
                      referrerPolicy="no-referrer"
                      onError={() => setCoverFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="p-4 text-center flex flex-col items-center gap-1.5 text-slate-400 dark:text-slate-500">
                      <ImageOff className="w-6 h-6" />
                      <span className="text-xs">No Cover Available</span>
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pt-6 pb-2.5 flex items-center justify-between gap-2 text-[11px] text-white/90 tabular-nums">
                    <span className="font-mono truncate">
                      {metadata.identifiers.dlsiteId ||
                        (metadata.identifiers.ehGalleryId ? `EH#${metadata.identifiers.ehGalleryId}` : null) ||
                        (metadata.identifiers.mangaUpdatesId ? `MU#${metadata.identifiers.mangaUpdatesId}` : null) ||
                        'Resolved'}
                    </span>
                    <span className="font-medium shrink-0">
                      {metadata.sourceUrls.length} {metadata.sourceUrls.length === 1 ? 'src' : 'srcs'}
                    </span>
                  </div>
                </div>

                {/* Primary & Quick Actions */}
                <div className="space-y-1.5">
                  {onSendToCreateEntry && (
                    <button
                      type="button"
                      onClick={onSendToCreateEntry}
                      className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <span>Send to Create Entry</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!formattedDescription}
                      onClick={() => handleCopy(formattedDescription, 'rail-desc')}
                      className="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#262C3D] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'rail-desc' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Desc</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy(JSON.stringify(metadata, null, 2), 'rail-json')}
                      className="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#262C3D] rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'rail-json' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy JSON</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Identifiers Ledger */}
                {identifierEntries.length > 0 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-[#242938] space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Identifiers
                    </div>
                    <dl className="space-y-1 text-xs font-mono tabular-nums">
                      {identifierEntries.map(([k, val]) => (
                        <div key={k} className="flex items-baseline justify-between gap-2">
                          <dt className="text-slate-500 dark:text-slate-400 truncate">{k}</dt>
                          <dd className="text-slate-900 dark:text-[#F1F5F9] truncate max-w-[140px]" title={String(val)}>
                            {String(val)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}

                {/* Direct Source Links */}
                <div className="pt-3 border-t border-slate-200 dark:border-[#242938] space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Matched Sources ({metadata.sourceUrls.length})
                  </div>
                  {metadata.sourceUrls.length > 0 ? (
                    <div className="flex flex-col gap-1">
                      {metadata.sourceUrls.map((src) =>
                        isSafeHttpUrl(src.url) ? (
                          <a
                            key={`${src.source}-${src.url}`}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-2 py-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                          >
                            <span className="truncate">{src.source}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span key={src.source} className="text-xs text-slate-600 dark:text-slate-400">
                            {src.source}
                          </span>
                        )
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400 dark:text-slate-500">None matched</p>
                  )}
                </div>
              </>
            ) : (
              <div className="aspect-[3/4] rounded-md border border-dashed border-slate-200 dark:border-[#242938] bg-slate-50 dark:bg-[#0D1017] flex flex-col items-center justify-center p-5 text-center gap-2">
                <Search className="w-5 h-5 text-slate-400 dark:text-slate-500" />
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Ready to Resolve
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Run a lookup above to fetch covers, DLsite descriptions, and 5-source metadata.
                </p>
              </div>
            )}
          </section>

          {/* Compact Recent History Rail */}
          {history.length > 0 && (
            <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#242938]">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-[#F1F5F9] tabular-nums">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  <span>Recent ({history.length})</span>
                </div>
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-[#DC2626] dark:hover:text-[#EF4444] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#1D2230] max-h-64 overflow-y-auto">
                {history.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => {
                      setCoverFailed(false);
                      setShowAllAltTitles(false);
                      setShowAllChapters(false);
                      onSelectHistory(entry);
                    }}
                    className="w-full py-2 text-left hover:bg-slate-50 dark:hover:bg-[#181C27] px-1.5 -mx-1.5 rounded transition-colors cursor-pointer"
                  >
                    <div className="text-xs font-medium text-slate-900 dark:text-[#F1F5F9] truncate">
                      {entry.displayTitle}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                      <span className="text-slate-500 dark:text-slate-400 truncate">
                        {entry.workCode || '—'}
                      </span>
                      <span className={`font-sans font-medium ${statusTone(entry.status)}`}>
                        {statusLabel(entry.status)} · {entry.durationMs}ms
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </aside>

        {/* Right Dense Canonical Dossier Sheet */}
        <section className="lg:col-span-9 bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-lg p-5 min-w-0">
          {resolving && !metadata ? (
            <div className="space-y-4 animate-pulse py-2">
              <div className="h-5 w-2/3 bg-slate-200 dark:bg-[#1A1F2D] rounded" />
              <div className="h-3.5 w-1/3 bg-slate-100 dark:bg-[#181C27] rounded" />
              <div className="pt-4 border-t border-slate-200 dark:border-[#242938] grid grid-cols-4 gap-4">
                <div className="h-10 bg-slate-100 dark:bg-[#181C27] rounded" />
                <div className="h-10 bg-slate-100 dark:bg-[#181C27] rounded" />
                <div className="h-10 bg-slate-100 dark:bg-[#181C27] rounded" />
                <div className="h-10 bg-slate-100 dark:bg-[#181C27] rounded" />
              </div>
              <div className="h-44 bg-slate-100 dark:bg-[#181C27] rounded" />
            </div>
          ) : !metadata ? (
            <div className="py-16 text-center space-y-3">
              <div className="text-sm font-semibold text-slate-900 dark:text-[#F1F5F9]">
                No Canonical Dossier Loaded
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                Click <span className="font-medium text-slate-700 dark:text-slate-200">Resolve 5 Sources</span> to
                query DLsite, E-Hentai, MangaUpdates, nhentai, and MangaDex in strict priority order.
              </p>
              <button
                type="button"
                onClick={() => onResolve()}
                disabled={!rawInput.trim()}
                className="h-8 px-4 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded-md transition-colors cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Run Sample Lookup</span>
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Dossier Header & Mode Switcher */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-[#242938]">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${statusTone(metadata.status)}`}
                    >
                      {renderStatusIcon(metadata.status)}
                      <span>{statusLabel(metadata.status)}</span>
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-500 dark:text-slate-400">
                      {activeResult?.durationMs ?? 0} ms
                    </span>
                    {metadata.ageRating && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                          ·
                        </span>
                        <span className="text-slate-600 dark:text-slate-300">{metadata.ageRating}</span>
                      </>
                    )}
                    {metadata.publicationStatus && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                          ·
                        </span>
                        <span className="text-slate-600 dark:text-slate-300">
                          {metadata.publicationStatus}
                        </span>
                      </>
                    )}
                    {metadata.releaseDate && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                          ·
                        </span>
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          {metadata.releaseDate}
                        </span>
                      </>
                    )}
                  </div>

                  <h2 className="text-lg font-bold text-slate-950 dark:text-[#F1F5F9] leading-snug">
                    {metadata.title.english || metadata.title.display}
                  </h2>
                  {((metadata.title.native &&
                    metadata.title.native !== (metadata.title.english || metadata.title.display)) ||
                    metadata.title.translatedFromNative) && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {metadata.title.native &&
                      metadata.title.native !== (metadata.title.english || metadata.title.display)
                        ? metadata.title.native
                        : ''}
                      {metadata.title.translatedFromNative && (
                        <span className="ml-2 font-mono text-[11px] text-[#2563EB] dark:text-[#60A5FA]">
                          Translated JP → EN
                        </span>
                      )}
                    </p>
                  )}
                </div>

                <div
                  role="tablist"
                  aria-label="Output inspection mode"
                  className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0D1017] border border-slate-200 dark:border-[#242938] rounded-md self-start shrink-0"
                >
                  {(
                    [
                      { id: 'structured', label: 'Structured' },
                      { id: 'json', label: 'Raw JSON' },
                      {
                        id: 'sources',
                        label: `Modules (${metadata.sourcerResponses?.length ?? 0})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={outputTab === tab.id}
                      onClick={() => setOutputTab(tab.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        outputTab === tab.id
                          ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {outputTab === 'json' ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      CanonicalMetadata JSON Payload
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(JSON.stringify(metadata, null, 2), 'tab-json')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] rounded transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {copiedKey === 'tab-json' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy JSON</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-4 bg-slate-950 dark:bg-[#080A0F] border border-slate-800 dark:border-[#222736] text-slate-100 rounded-md text-xs leading-relaxed overflow-x-auto max-h-[640px] tabular-nums">
                    {JSON.stringify(metadata, null, 2)}
                  </pre>
                </div>
              ) : outputTab === 'sources' ? (
                <SourceModulesPanel
                  responses={metadata.sourcerResponses ?? []}
                  copiedKey={copiedKey}
                  onCopy={handleCopy}
                />
              ) : (
                <div className="space-y-5">
                  {metadata.conflicts && metadata.conflicts.length > 0 && (
                    <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 rounded-md px-3.5 py-2.5 space-y-1.5 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-[#B45309] dark:text-[#FBBF24]">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Needs Review — Source Conflicts ({metadata.conflicts.length})</span>
                      </div>
                      <div className="space-y-1">
                        {metadata.conflicts.map((conflict, idx) => (
                          <div
                            key={`${conflict.field}-${idx}`}
                            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-amber-900 dark:text-amber-200"
                          >
                            <span className="font-mono font-semibold uppercase text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40">
                              {conflict.field}
                            </span>
                            <span>{conflict.reason}:</span>
                            <span className="font-mono text-amber-800 dark:text-amber-300">
                              {conflict.values.map((v) => `${v.source}=${v.value}`).join(' vs ')}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Compact Key-Value Attribution Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Artists
                      </div>
                      {metadata.creators.artists.length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-x-1.5 gap-y-0.5 text-xs">
                          {metadata.creators.artists.map((artist, idx) => (
                            <span key={artist} className="inline-flex items-center">
                              {idx > 0 && (
                                <span aria-hidden="true" className="mr-1.5 text-slate-400">
                                  ·
                                </span>
                              )}
                              {onInspectArtist ? (
                                <button
                                  type="button"
                                  onClick={() => onInspectArtist(artist, 'artist')}
                                  className="text-[#2563EB] dark:text-[#60A5FA] hover:underline font-medium cursor-pointer text-left"
                                >
                                  {artist}
                                </button>
                              ) : (
                                <span className="text-slate-800 dark:text-slate-200">{artist}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="mt-1 text-xs text-slate-400 dark:text-slate-500">—</div>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Circle
                      </div>
                      {metadata.creators.circle ? (
                        onInspectArtist ? (
                          <button
                            type="button"
                            onClick={() => onInspectArtist(metadata.creators.circle!, 'circle')}
                            className="mt-1 text-xs text-[#2563EB] dark:text-[#60A5FA] hover:underline font-medium cursor-pointer text-left break-words"
                          >
                            {metadata.creators.circle}
                          </button>
                        ) : (
                          <div className="mt-1 text-xs text-slate-800 dark:text-slate-200">
                            {metadata.creators.circle}
                          </div>
                        )
                      ) : (
                        <div className="mt-1 text-xs text-slate-400 dark:text-slate-500">—</div>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Parodies
                      </div>
                      <div className="mt-1 text-xs text-slate-800 dark:text-slate-200 break-words">
                        {metadata.taxonomies.parodies.length > 0
                          ? metadata.taxonomies.parodies.join(' · ')
                          : 'Original'}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Language / Format
                      </div>
                      <div className="mt-1 text-xs font-mono text-slate-800 dark:text-slate-200 uppercase">
                        {metadata.originalLanguage || 'JA'}
                        {metadata.parseContext.flags.length > 0
                          ? ` · ${metadata.parseContext.flags.slice(0, 2).join(' · ')}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  {/* Formatted Mihon Description */}
                  <div className="pt-4 border-t border-slate-200 dark:border-[#242938] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {metadata.description.english ? 'Description (English)' : 'Description'}
                        <span className="ml-2 font-normal text-[11px] text-slate-500 dark:text-slate-400">
                          DLsite priority · DLsite/E-Hentai sources · Mihon table
                        </span>
                      </div>
                      {formattedDescription && (
                        <button
                          type="button"
                          onClick={() => handleCopy(formattedDescription, 'description')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#262C3D] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {copiedKey === 'description' ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E]" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy Description</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    {formattedDescription ? (
                      <div className="space-y-2">
                        <pre className="text-xs font-mono text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap break-words bg-slate-50 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md p-3.5 overflow-x-auto max-h-80">
                          {formattedDescription}
                        </pre>
                        {metadata.description.native &&
                          metadata.description.native !== metadata.description.english && (
                            <details className="text-xs text-slate-500 dark:text-slate-400">
                              <summary className="cursor-pointer hover:text-slate-900 dark:hover:text-slate-200 transition-colors select-none">
                                Show original Japanese description
                              </summary>
                              <p className="mt-1.5 leading-relaxed whitespace-pre-line">
                                {metadata.description.native}
                              </p>
                            </details>
                          )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400 dark:text-slate-500">
                        No description returned by registered sourcers.
                      </p>
                    )}
                  </div>

                  {/* Alternate & Scanlation Titles */}
                  {metadata.title.altTitles && metadata.title.altTitles.length > 0 && (
                    <div className="pt-4 border-t border-slate-200 dark:border-[#242938] space-y-1.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                          Alternate &amp; Scanlation Titles ({metadata.title.altTitles.length})
                        </div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Auto-populated into MangaDot alt titles
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {(showAllAltTitles
                          ? metadata.title.altTitles
                          : metadata.title.altTitles.slice(0, 8)
                        ).join('  ·  ')}
                      </p>
                      {metadata.title.altTitles.length > 8 && (
                        <button
                          type="button"
                          onClick={() => setShowAllAltTitles((prev) => !prev)}
                          className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer"
                        >
                          {showAllAltTitles
                            ? 'Show fewer'
                            : `Show all ${metadata.title.altTitles.length} titles`}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Namespaced Tags */}
                  <NamespacedTagsSection
                    namespacedTags={
                      metadata.taxonomies.namespacedTags ?? {
                        male: [],
                        female: [],
                        mixed: [],
                        other: [],
                      }
                    }
                  />

                  {/* Merged Flat Tags & Native Tags */}
                  <div className="pt-4 border-t border-slate-200 dark:border-[#242938] grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-1 tabular-nums">
                        Merged Flat Tags ({metadata.taxonomies.tags.length})
                      </div>
                      {metadata.taxonomies.tags.length > 0 ? (
                        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                          {metadata.taxonomies.tags.join('  ·  ')}
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400 dark:text-slate-500">None recorded.</p>
                      )}
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-1 tabular-nums">
                        Native Japanese Tags ({metadata.taxonomies.nativeTags?.length ?? 0})
                      </div>
                      {metadata.taxonomies.nativeTags && metadata.taxonomies.nativeTags.length > 0 ? (
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {metadata.taxonomies.nativeTags.join('  ·  ')}
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400 dark:text-slate-500">None recorded.</p>
                      )}
                    </div>
                  </div>

                  {/* Series Continuum, Indexed Chapters & Internal Archive Chapters */}
                  {metadata.series &&
                    (metadata.series.seriesName ||
                      metadata.series.chapters.length > 0 ||
                      (metadata.series.externalChapters?.length ?? 0) > 0 ||
                      metadata.series.relatedWorks.length > 0) && (
                      <div className="pt-4 border-t border-slate-200 dark:border-[#242938] space-y-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                            Series &amp; Chapters
                          </div>
                          {metadata.series.seriesName && (
                            <div className="text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {metadata.series.seriesName}
                              </span>
                              {metadata.series.currentOrder !== undefined && (
                                <>
                                  <span aria-hidden="true" className="mx-1.5 text-slate-400">
                                    ·
                                  </span>
                                  <span>
                                    Entry {metadata.series.currentOrder}
                                    {metadata.series.totalInSeries
                                      ? ` of ${metadata.series.totalInSeries}`
                                      : ''}
                                  </span>
                                </>
                              )}
                              {metadata.series.seriesId && (
                                <>
                                  <span aria-hidden="true" className="mx-1.5 text-slate-400">
                                    ·
                                  </span>
                                  <span className="font-mono text-slate-500 dark:text-slate-400">
                                    ID {metadata.series.seriesId}
                                  </span>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        {metadata.series.externalChapters &&
                          metadata.series.externalChapters.length > 0 && (
                            <div className="space-y-2">
                              <div className="flex items-baseline justify-between gap-2">
                                <div className="text-xs font-medium text-slate-600 dark:text-slate-400 tabular-nums">
                                  Indexed Chapters — MangaDex ({metadata.series.externalChapters.length})
                                </div>
                                <span className="text-[11px] text-slate-500 dark:text-slate-500">
                                  Deduplicated · English preferred
                                </span>
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse text-xs">
                                  <thead>
                                    <tr className="border-b border-slate-200 dark:border-[#242938] text-slate-500 dark:text-slate-400">
                                      <th className="py-1.5 pr-3 font-medium">Vol</th>
                                      <th className="py-1.5 pr-3 font-medium">Ch.</th>
                                      <th className="py-1.5 pr-3 font-medium">Chapter Title</th>
                                      <th className="py-1.5 pr-3 font-medium">Lang</th>
                                      <th className="py-1.5 pr-3 font-medium text-right">Pages</th>
                                      <th className="py-1.5 text-right font-medium">Link</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230]">
                                    {(showAllChapters
                                      ? metadata.series.externalChapters
                                      : metadata.series.externalChapters.slice(0, 12)
                                    ).map((ch) => (
                                      <tr
                                        key={ch.id}
                                        className="hover:bg-slate-50 dark:hover:bg-[#181C27]"
                                      >
                                        <td className="py-1.5 pr-3 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                                          {ch.volume ? `Vol. ${ch.volume}` : '—'}
                                        </td>
                                        <td className="py-1.5 pr-3 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                                          {ch.chapterNumber ? `Ch. ${ch.chapterNumber}` : 'Oneshot'}
                                        </td>
                                        <td className="py-1.5 pr-3 text-slate-800 dark:text-slate-200 max-w-xs truncate">
                                          {ch.title || '—'}
                                        </td>
                                        <td className="py-1.5 pr-3 font-mono uppercase text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                          {ch.language || '—'}
                                        </td>
                                        <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-slate-300 text-right whitespace-nowrap tabular-nums">
                                          {ch.pageCount && ch.pageCount > 0 ? ch.pageCount : '—'}
                                        </td>
                                        <td className="py-1.5 text-right whitespace-nowrap">
                                          {isSafeHttpUrl(ch.sourceUrl) ? (
                                            <a
                                              href={ch.sourceUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                                            >
                                              <span>Read</span>
                                              <ExternalLink className="w-3 h-3" />
                                            </a>
                                          ) : (
                                            <span className="text-slate-400">—</span>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              {metadata.series.externalChapters.length > 12 && (
                                <button
                                  type="button"
                                  onClick={() => setShowAllChapters((prev) => !prev)}
                                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer"
                                >
                                  {showAllChapters
                                    ? 'Show first 12 chapters'
                                    : `Show all ${metadata.series.externalChapters.length} indexed chapters`}
                                </button>
                              )}
                            </div>
                          )}

                        {metadata.series.chapters.length > 0 && (
                          <div className="overflow-x-auto">
                            <div className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                              Internal Archive Chapters ({metadata.series.chapters.length})
                            </div>
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 dark:border-[#242938] text-slate-500 dark:text-slate-400">
                                  <th className="py-1.5 pr-3 text-right w-10">#</th>
                                  <th className="py-1.5 pr-3">Chapter</th>
                                  <th className="py-1.5 pr-3 text-right">Offset</th>
                                  <th className="py-1.5 text-right">Pages</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230]">
                                {metadata.series.chapters.map((ch) => (
                                  <tr key={ch.chapterIndex}>
                                    <td className="py-1.5 pr-3 text-right font-mono text-slate-400 tabular-nums">
                                      {ch.chapterIndex}
                                    </td>
                                    <td className="py-1.5 pr-3 font-medium text-slate-900 dark:text-white">
                                      {ch.name}
                                    </td>
                                    <td className="py-1.5 pr-3 text-right font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                                      {ch.startPage}–{ch.endPage}
                                    </td>
                                    <td className="py-1.5 text-right font-mono text-slate-900 dark:text-white tabular-nums">
                                      {ch.pageCount}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {metadata.series.relatedWorks.length > 0 && (
                          <div className="overflow-x-auto">
                            <div className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                              Related Series Works ({metadata.series.relatedWorks.length})
                            </div>
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 dark:border-[#242938] text-slate-500 dark:text-slate-400">
                                  <th className="py-1.5 pr-3 text-right w-12">Order</th>
                                  <th className="py-1.5 pr-3">Relation</th>
                                  <th className="py-1.5 pr-3">Code</th>
                                  <th className="py-1.5">Title</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230]">
                                {metadata.series.relatedWorks.map((rw, idx) => (
                                  <tr key={`${rw.workCode ?? rw.title}-${idx}`}>
                                    <td className="py-1.5 pr-3 text-right font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                      {rw.order ?? '—'}
                                    </td>
                                    <td className="py-1.5 pr-3 font-medium text-slate-700 dark:text-slate-300 capitalize">
                                      {rw.relationship.replace('_', ' ')}
                                    </td>
                                    <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                                      {rw.workCode || '—'}
                                    </td>
                                    <td className="py-1.5 text-slate-900 dark:text-white">
                                      {isSafeHttpUrl(rw.sourceUrl) ? (
                                        <a
                                          href={rw.sourceUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                                        >
                                          <span>{rw.title}</span>
                                          <ExternalLink className="w-3 h-3 shrink-0" />
                                        </a>
                                      ) : (
                                        rw.title
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                  {/* Sourcer Diagnostics */}
                  {metadata.errors.length > 0 && (
                    <div className="pt-4 border-t border-slate-200 dark:border-[#242938]">
                      <div className="text-xs font-semibold text-[#DC2626] dark:text-[#EF4444] mb-2">
                        Sourcer Diagnostics ({metadata.errors.length})
                      </div>
                      <div className="space-y-1.5">
                        {metadata.errors.map((err, idx) => (
                          <div
                            key={`${err.source}-${idx}`}
                            className="text-xs font-mono text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded px-3 py-1.5"
                          >
                            <span className="font-semibold">{err.source}:</span> {err.message}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function TokenCell({
  label,
  value,
  mono,
  spanClass,
}: {
  label: string;
  value?: string;
  mono?: boolean;
  spanClass?: string;
}) {
  return (
    <div className={`min-w-0 ${spanClass ?? ''}`}>
      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div
        className={`mt-0.5 truncate ${
          value
            ? mono
              ? 'font-mono text-slate-900 dark:text-[#F1F5F9] tabular-nums'
              : 'text-slate-800 dark:text-slate-200'
            : 'text-slate-400 dark:text-slate-600'
        }`}
        title={value || undefined}
      >
        {value || '—'}
      </div>
    </div>
  );
}

function NamespacedTagsSection({
  namespacedTags,
}: {
  namespacedTags: CanonicalMetadata['taxonomies']['namespacedTags'];
}) {
  const rows: Array<{ key: keyof typeof namespacedTags; label: string; tags: string[] }> = [
    { key: 'female', label: 'Female', tags: namespacedTags.female },
    { key: 'male', label: 'Male', tags: namespacedTags.male },
    { key: 'mixed', label: 'Mixed', tags: namespacedTags.mixed },
    { key: 'other', label: 'Other', tags: namespacedTags.other },
  ];

  const totalCount = rows.reduce((sum, row) => sum + row.tags.length, 0);

  return (
    <div className="pt-4 border-t border-slate-200 dark:border-[#242938]">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
          Namespaced Tags ({totalCount})
        </div>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          female · male · mixed · other
        </span>
      </div>

      {totalCount === 0 ? (
        <p className="text-xs text-slate-400 dark:text-slate-500">No namespaced tags returned.</p>
      ) : (
        <dl className="divide-y divide-slate-100 dark:divide-[#1D2230] border-t border-b border-slate-100 dark:border-[#1D2230]">
          {rows.map((row) => (
            <div
              key={row.key}
              className="py-1.5 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-3 items-baseline"
            >
              <dt className="sm:col-span-2 text-xs font-mono font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                {row.label}{' '}
                <span className="text-slate-400 dark:text-slate-500">({row.tags.length})</span>
              </dt>
              <dd className="sm:col-span-10 text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                {row.tags.length > 0 ? (
                  row.tags.join('  ·  ')
                ) : (
                  <span className="text-slate-400 dark:text-slate-600">—</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function SourceModulesPanel({
  responses,
  copiedKey,
  onCopy,
}: {
  responses: SourcerExecutionRecord[];
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
}) {
  if (responses.length === 0) {
    return (
      <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
        No per-sourcer response traces recorded. Re-run lookup to inspect individual source module
        outputs.
      </div>
    );
  }

  const recordTone = (status: SourcerExecutionRecord['status']) => {
    if (status === 'matched') return 'text-[#16A34A] dark:text-[#22C55E]';
    if (status === 'rejected') return 'text-[#D97706] dark:text-[#F59E0B]';
    if (status === 'error') return 'text-[#DC2626] dark:text-[#EF4444]';
    if (status === 'unmatched') return 'text-[#D97706] dark:text-[#F59E0B]';
    return 'text-slate-500 dark:text-slate-400';
  };

  const recordLabel = (status: SourcerExecutionRecord['status']) => {
    if (status === 'matched') return 'Matched';
    if (status === 'rejected') return 'Rejected';
    if (status === 'error') return 'Error';
    if (status === 'unmatched') return 'No Match';
    return 'Skipped';
  };

  return (
    <div className="divide-y divide-slate-200 dark:divide-[#242938]">
      {responses.map((rec) => {
        const res = rec.result;
        const copyId = `source-${rec.sourceName}`;
        return (
          <div key={`${rec.sourceName}-${rec.priority}`} className="py-4 first:pt-0 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {rec.sourceName}
                </span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span className="text-slate-500 dark:text-slate-400">p{rec.priority}</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span className={`font-semibold ${recordTone(rec.status)}`}>
                  {recordLabel(rec.status)}
                </span>
                {rec.recoveredInPass2 && (
                  <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-blue-50 dark:bg-blue-950/50 text-[#2563EB] dark:text-[#60A5FA] border border-blue-200/80 dark:border-blue-800/60">
                    Recovered Pass 2
                  </span>
                )}
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  ·
                </span>
                <span className="font-mono text-slate-500 dark:text-slate-400">
                  {rec.durationMs} ms
                </span>
                {res && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      {Math.round(res.confidence * 100)}% conf
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2.5">
                {res && isSafeHttpUrl(res.sourceUrl) && (
                  <a
                    href={res.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline whitespace-nowrap"
                  >
                    <span>Source Page</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {res && (
                  <button
                    type="button"
                    onClick={() => onCopy(JSON.stringify(res, null, 2), copyId)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedKey === copyId ? (
                      <>
                        <Check className="w-3 h-3 text-[#16A34A] dark:text-[#22C55E]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>JSON</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {rec.status === 'skipped' && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Skipped — input did not satisfy this module&apos;s lookup criteria.
              </p>
            )}

            {rec.status === 'unmatched' && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Queried cleanly, no matching work found.
              </p>
            )}

            {rec.status === 'rejected' && (
              <div className="text-xs text-[#B45309] dark:text-[#FBBF24] bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded px-3 py-1.5">
                Excluded from canonical synthesis:{' '}
                {rec.rejectionReason || 'Failed cross-source work-match validation'}
              </div>
            )}

            {rec.status === 'error' && (
              <div className="text-xs font-mono text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded px-3 py-1.5">
                {rec.error || 'Unknown sourcer error'}
              </div>
            )}

            {res && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2.5">
                  <FieldRow label="Native Title" value={res.titleNative} emphasize />
                  <FieldRow label="English Title" value={res.titleEnglish} />
                  <FieldRow label="Circle" value={res.circle} />
                  <FieldRow
                    label="Artists"
                    value={res.artists.length > 0 ? res.artists.join(', ') : undefined}
                  />
                  <FieldRow label="Release Date" value={res.releaseDate} mono />
                  <FieldRow label="Age Rating" value={res.ageRating} />
                  <FieldRow
                    label="Identifiers"
                    value={
                      Object.entries(res.identifiers)
                        .filter(([, v]) => v !== undefined)
                        .map(([k, v]) => `${k}: ${String(v)}`)
                        .join(' · ') || undefined
                    }
                    mono
                  />
                  <FieldRow
                    label="Tags / Chapters"
                    value={
                      [
                        res.tags.length > 0 ? `${res.tags.length} tags` : null,
                        res.series?.externalChapters?.length
                          ? `${res.series.externalChapters.length} ch`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                    }
                    mono
                  />
                </div>

                {res.description && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed whitespace-pre-line line-clamp-3">
                    {res.description}
                  </p>
                )}

                <details>
                  <summary className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer select-none">
                    View Raw Module Payload ({rec.sourceName})
                  </summary>
                  <pre className="mt-2 p-3 bg-slate-950 dark:bg-[#080A0F] border border-slate-800 dark:border-[#222736] text-slate-100 rounded-md text-[11px] leading-relaxed overflow-x-auto max-h-64 tabular-nums">
                    {JSON.stringify(res, null, 2)}
                  </pre>
                </details>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function FieldRow({
  label,
  value,
  mono,
  emphasize,
}: {
  label: string;
  value?: string;
  mono?: boolean;
  emphasize?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div
        className={`mt-0.5 text-xs break-words ${
          value
            ? emphasize
              ? 'font-semibold text-slate-900 dark:text-white'
              : mono
                ? 'font-mono text-slate-900 dark:text-slate-200 tabular-nums'
                : 'text-slate-800 dark:text-slate-200'
            : 'text-slate-400 dark:text-slate-600'
        }`}
      >
        {value || '—'}
      </div>
    </div>
  );
}
