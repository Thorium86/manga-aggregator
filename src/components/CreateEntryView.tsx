import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  ImageOff,
  Loader2,
  RotateCcw,
  Search,
  Send,
  Upload,
  X,
} from 'lucide-react';
import type { CanonicalMetadata } from '../core/types';
import {
  buildMangaDotDraftFromMetadata,
  buildMangaDotFormFields,
  createBlankMangaDotDraft,
  MANGADOT_ALLOWED_TAGS,
  MANGADOT_BASE_GENRES,
  MANGADOT_COUNTRY_OPTIONS,
  MANGADOT_STATUS_OPTIONS,
  type MangaDotCountryOption,
  type MangaDotCreateDraft,
  type MangaDotStatusOption,
  type MangaDotTagFilterResult,
} from '../modules/publishers/MangaDotTagMapper';
import {
  isSafeHttpUrl,
  type LookupHistoryEntry,
  type MangaDotCreateResponse,
  type MangaDotSearchMatch,
  type MangaDotStatusResponse,
  type ResolveResponse,
} from '../types/api';

interface LocalCoverState {
  filename: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
  sizeBytes: number;
}

interface CreateEntryViewProps {
  activeMetadata: CanonicalMetadata | null;
  history: LookupHistoryEntry[];
  onMetadataResolved?: (rawInput: string, payload: ResolveResponse) => void;
}

const DEFAULT_RESOLVE_INPUT =
  '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]';

export function CreateEntryView({
  activeMetadata,
  history,
  onMetadataResolved,
}: CreateEntryViewProps) {
  const [statusInfo, setStatusInfo] = useState<MangaDotStatusResponse | null>(null);
  const [draft, setDraft] = useState<MangaDotCreateDraft>(() =>
    activeMetadata ? buildMangaDotDraftFromMetadata(activeMetadata).draft : createBlankMangaDotDraft()
  );
  const [tagReport, setTagReport] = useState<MangaDotTagFilterResult | null>(() =>
    activeMetadata ? buildMangaDotDraftFromMetadata(activeMetadata).tagReport : null
  );
  const [sourceLabel, setSourceLabel] = useState<string>(() =>
    activeMetadata ? formatSourceOrigin(activeMetadata) : 'Manual blank draft'
  );
  const [lastSyncedMetadata, setLastSyncedMetadata] = useState<CanonicalMetadata | null>(
    activeMetadata
  );

  const [altTitlesText, setAltTitlesText] = useState<string>(() =>
    activeMetadata ? buildMangaDotDraftFromMetadata(activeMetadata).draft.alt_titles.join('\n') : ''
  );
  const [tagSearch, setTagSearch] = useState('');
  const [coverFailed, setCoverFailed] = useState(false);
  const [localCover, setLocalCover] = useState<LocalCoverState | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [isDraggingCover, setIsDraggingCover] = useState(false);
  const [showExternalIds, setShowExternalIds] = useState<boolean>(() => {
    if (!activeMetadata) return false;
    const d = buildMangaDotDraftFromMetadata(activeMetadata).draft;
    return Boolean(d.anilist_id || d.mangaupdates_id || d.mangabaka_id);
  });
  const [showPayloadPreview, setShowPayloadPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline lookup controls
  const [lookupInput, setLookupInput] = useState(DEFAULT_RESOLVE_INPUT);
  const [resolving, setResolving] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Duplicate check controls
  const [searchingDupes, setSearchingDupes] = useState(false);
  const [dupeMatches, setDupeMatches] = useState<MangaDotSearchMatch[] | null>(null);
  const [dupeError, setDupeError] = useState<string | null>(null);

  // Submission & copy controls
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<MangaDotCreateResponse | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [copiedDesc, setCopiedDesc] = useState(false);

  useEffect(() => {
    fetch('/api/mangadot/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setStatusInfo(data as MangaDotStatusResponse);
      })
      .catch(() => {
        // Fallback status handled cleanly below
      });
  }, []);

  // Automatically sync when the user sends a new resolved metadata entry from Live Inspector / Artist Catalog
  useEffect(() => {
    if (activeMetadata && activeMetadata !== lastSyncedMetadata) {
      applyMetadataToDraft(activeMetadata);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMetadata]);

  const applyMetadataToDraft = (meta: CanonicalMetadata) => {
    const built = buildMangaDotDraftFromMetadata(meta);
    setDraft(built.draft);
    setAltTitlesText(built.draft.alt_titles.join('\n'));
    setTagReport(built.tagReport);
    setSourceLabel(formatSourceOrigin(meta));
    setLastSyncedMetadata(meta);
    if (built.draft.anilist_id || built.draft.mangaupdates_id || built.draft.mangabaka_id) {
      setShowExternalIds(true);
    }
    setCoverFailed(false);
    setLocalCover(null);
    setCoverError(null);
    setDupeMatches(null);
    setDupeError(null);
    setSubmitResult(null);
  };

  const handleResetBlank = () => {
    const blank = createBlankMangaDotDraft();
    setDraft(blank);
    setAltTitlesText('');
    setTagReport(null);
    setSourceLabel('Manual blank draft');
    setCoverFailed(false);
    setLocalCover(null);
    setCoverError(null);
    setDupeMatches(null);
    setDupeError(null);
    setSubmitResult(null);
  };

  const handleInlineResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = lookupInput.trim();
    if (!target) return;

    setResolving(true);
    setLookupError(null);
    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: target }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Lookup failed with status ${res.status}`);
      }
      const payload = data as ResolveResponse;
      applyMetadataToDraft(payload.metadata);
      onMetadataResolved?.(target, payload);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Unable to resolve metadata.');
    } finally {
      setResolving(false);
    }
  };

  const handleCoverFileSelect = (file: File | null) => {
    if (!file) return;
    setCoverError(null);

    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
    const mime = file.type.toLowerCase() || 'image/jpeg';
    if (!allowed.includes(mime)) {
      setCoverError('Cover image must be JPEG, PNG, WebP, GIF, or AVIF.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setCoverError('Cover image exceeds the 10 MB size limit.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        setCoverError('Failed to read selected cover image.');
        return;
      }
      setLocalCover({
        filename: file.name,
        mimeType: mime,
        dataBase64: dataUrl.slice(commaIdx + 1),
        previewUrl: dataUrl,
        sizeBytes: file.size,
      });
      setCoverFailed(false);
    };
    reader.onerror = () => {
      setCoverError('Unable to read cover file.');
    };
    reader.readAsDataURL(file);
  };

  const toggleGenre = (tag: string) => {
    setDraft((prev) => {
      const exists = prev.genres.includes(tag);
      const nextGenres = exists ? prev.genres.filter((g) => g !== tag) : [...prev.genres, tag];
      return { ...prev, genres: nextGenres };
    });
  };

  const ensureHentaiDefaultsFirst = () => {
    setDraft((prev) => {
      const rest = prev.genres.filter(
        (g) => !MANGADOT_BASE_GENRES.includes(g as (typeof MANGADOT_BASE_GENRES)[number])
      );
      return {
        ...prev,
        genres: [...MANGADOT_BASE_GENRES, ...rest],
      };
    });
  };

  const handleCheckDuplicates = async () => {
    const q = draft.title.trim();
    if (q.length < 2) return;
    setSearchingDupes(true);
    setDupeError(null);
    try {
      const res = await fetch(`/api/mangadot/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Search returned HTTP ${res.status}`);
      }
      setDupeMatches(Array.isArray(data.results) ? data.results : []);
    } catch (err) {
      setDupeError(err instanceof Error ? err.message : 'Unable to query MangaDot search.');
      setDupeMatches(null);
    } finally {
      setSearchingDupes(false);
    }
  };

  const handleCreateEntry = async () => {
    setSubmitting(true);
    setSubmitResult(null);
    try {
      const res = await fetch('/api/mangadot/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draft,
          coverUpload: localCover
            ? {
                filename: localCover.filename,
                mimeType: localCover.mimeType,
                dataBase64: localCover.dataBase64,
              }
            : undefined,
        }),
      });
      const data = (await res.json()) as MangaDotCreateResponse;
      setSubmitResult(data);
    } catch (err) {
      setSubmitResult({
        ok: false,
        statusCode: 0,
        durationMs: 0,
        endpointUrl:
          statusInfo?.endpointUrl || 'https://mangadot.net/api/manga/create-from-mangabaka',
        error: err instanceof Error ? err.message : 'Request failed before reaching the server.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const filteredAllowlist = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return MANGADOT_ALLOWED_TAGS;
    return MANGADOT_ALLOWED_TAGS.filter((t) => t.toLowerCase().includes(q));
  }, [tagSearch]);

  const multipartPreview = useMemo(() => {
    const fields = buildMangaDotFormFields(draft);
    const coverSummary = localCover
      ? `[File Upload] ${localCover.filename} (${localCover.mimeType}, ${Math.round(localCover.sizeBytes / 1024)} KB)`
      : draft.coverUrl.trim()
        ? `[Server Fetch] ${draft.coverUrl.trim()}`
        : '[MISSING — cover_file required]';
    return {
      ...fields,
      cover_file: coverSummary,
    };
  }, [draft, localCover]);

  const safePreviewCoverUrl = localCover
    ? localCover.previewUrl
    : isSafeHttpUrl(draft.coverUrl)
      ? draft.coverUrl
      : null;

  const readiness = useMemo(() => {
    const titleOk = draft.title.trim().length > 0;
    const coverOk = Boolean(localCover || (draft.coverUrl.trim() && isSafeHttpUrl(draft.coverUrl)));
    const genresOk = draft.genres.length > 0;
    const hasBaseGenres = MANGADOT_BASE_GENRES.every((g) => draft.genres.includes(g));

    const trimmedDesc = draft.description.trim();
    const hasDesc = trimmedDesc.length > 0;
    const hasSourcesLine = /^Sources:/im.test(trimmedDesc);
    const hasMihonTable = /\|\s*category\s*\|\s*genre\s*\|/i.test(trimmedDesc);
    const descFormatted = hasDesc && (hasSourcesLine || hasMihonTable);

    const authReady = Boolean(statusInfo?.configured);
    const requiredPassed = [titleOk, coverOk, genresOk].filter(Boolean).length;
    const requiredTotal = 3;
    const canSubmit = titleOk && coverOk && genresOk;

    return {
      titleOk,
      coverOk,
      genresOk,
      hasBaseGenres,
      hasDesc,
      hasSourcesLine,
      hasMihonTable,
      descFormatted,
      authReady,
      requiredPassed,
      requiredTotal,
      canSubmit,
    };
  }, [draft.title, draft.coverUrl, draft.genres, draft.description, localCover, statusInfo]);

  const descLineCount = useMemo(
    () => (draft.description ? draft.description.split('\n').length : 0),
    [draft.description]
  );

  const copyPreviewJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(multipartPreview, null, 2));
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const copyDescription = async () => {
    if (!draft.description) return;
    try {
      await navigator.clipboard.writeText(draft.description);
      setCopiedDesc(true);
      setTimeout(() => setCopiedDesc(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const authSummary = !statusInfo
    ? 'Checking server auth...'
    : statusInfo.authMode === 'upload-token'
      ? 'Upload token ready'
      : statusInfo.authMode === 'session-cookie'
        ? 'Session cookie ready'
        : 'Server credentials not set';

  const inputClass =
    'w-full h-9 px-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6] transition-colors';

  return (
    <div className="space-y-4">
      {/* Compact Top Quick-Fill Strip */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-3.5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h1 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
                Create MangaDot Entry
              </h1>
              <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {sourceLabel}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activeMetadata && (
              <button
                type="button"
                onClick={() => applyMetadataToDraft(activeMetadata)}
                className="h-8 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Load Active Lookup
              </button>
            )}

            {history.length > 0 && (
              <select
                aria-label="Load from recent lookup history"
                defaultValue=""
                onChange={(e) => {
                  const found = history.find((h) => h.id === e.target.value);
                  if (found) applyMetadataToDraft(found.metadata);
                  e.target.value = '';
                }}
                className="h-8 px-2 text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6] max-w-[210px]"
              >
                <option value="" disabled>
                  History ({history.length})...
                </option>
                {history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.workCode ? `${h.workCode} — ` : ''}
                    {h.displayTitle.slice(0, 48)}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={handleResetBlank}
              className="h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Blank Draft</span>
            </button>
          </div>
        </div>

        {/* Inline Resolver Bar */}
        <form
          onSubmit={handleInlineResolve}
          className="flex flex-col sm:flex-row gap-2 pt-2.5 border-t border-slate-100 dark:border-[#1D2230]"
        >
          <input
            type="text"
            value={lookupInput}
            onChange={(e) => setLookupInput(e.target.value)}
            placeholder="Resolve filename, DLsite code, or E-Hentai / MangaUpdates / nhentai / MangaDex URL..."
            aria-label="Resolve filename or URL into MangaDot create form"
            className="flex-1 h-9 px-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
          />
          <button
            type="submit"
            disabled={resolving || !lookupInput.trim()}
            className="h-9 px-3.5 inline-flex items-center justify-center gap-1.5 bg-slate-900 dark:bg-[#222736] hover:bg-slate-800 dark:hover:bg-[#2B3245] disabled:opacity-50 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            {resolving ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Resolving</span>
              </>
            ) : (
              <>
                <Search className="w-3.5 h-3.5" />
                <span>Resolve &amp; Pre-fill</span>
              </>
            )}
          </button>
        </form>

        {lookupError && (
          <div
            role="alert"
            className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{lookupError}</span>
          </div>
        )}
      </section>

      {/* Main Two-Column Composer: Form (8 cols) + Sticky Cover & Live Readiness Rail (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column */}
        <div className="lg:col-span-8 space-y-4">
          {/* Core Identity & Credits */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3.5">
            <div className="flex items-baseline justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#242938]">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Core Identity &amp; Credits
              </h2>
              <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                multipart/form-data
              </span>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="md-title"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Title <span className="text-[#DC2626] dark:text-[#EF4444]">*</span>
                </label>
                <input
                  id="md-title"
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Primary display title for the new MangaDot entry"
                  className={`${inputClass} text-sm font-medium`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="md-status"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Status
                  </label>
                  <select
                    id="md-status"
                    value={draft.status}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        status: e.target.value as MangaDotStatusOption,
                      }))
                    }
                    className={inputClass}
                  >
                    {MANGADOT_STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="md-country"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Country of Origin
                  </label>
                  <select
                    id="md-country"
                    value={draft.country_of_origin}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        country_of_origin: e.target.value as MangaDotCountryOption,
                      }))
                    }
                    className={inputClass}
                  >
                    {MANGADOT_COUNTRY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="md-authors"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Authors{' '}
                    <span className="text-slate-400 dark:text-slate-500 font-normal">
                      (comma-separated)
                    </span>
                  </label>
                  <input
                    id="md-authors"
                    type="text"
                    value={draft.authors}
                    onChange={(e) => setDraft((p) => ({ ...p, authors: e.target.value }))}
                    placeholder="Minamoto"
                    className={inputClass}
                  />
                </div>

                <div>
                  <label
                    htmlFor="md-artists"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Artists{' '}
                    <span className="text-slate-400 dark:text-slate-500 font-normal">
                      (comma-separated)
                    </span>
                  </label>
                  <input
                    id="md-artists"
                    type="text"
                    value={draft.artists}
                    onChange={(e) => setDraft((p) => ({ ...p, artists: e.target.value }))}
                    placeholder="Minamoto"
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="md-alt-titles"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Alternative Titles{' '}
                  <span className="text-slate-400 dark:text-slate-500 font-normal">
                    (one per line → alt_titles)
                  </span>
                </label>
                <textarea
                  id="md-alt-titles"
                  rows={2}
                  value={altTitlesText}
                  onChange={(e) => {
                    const text = e.target.value;
                    setAltTitlesText(text);
                    setDraft((p) => ({
                      ...p,
                      alt_titles: text
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean),
                    }));
                  }}
                  placeholder="Native Japanese title, Romaji title, or alternate English title..."
                  className="w-full p-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="md-source-url"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Source URL
                  </label>
                  <input
                    id="md-source-url"
                    type="url"
                    value={draft.source_url}
                    onChange={(e) => setDraft((p) => ({ ...p, source_url: e.target.value }))}
                    placeholder="https://www.dlsite.com/..."
                    className={`${inputClass} font-mono`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="md-scanlator"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Scanlator{' '}
                    <span className="text-slate-400 dark:text-slate-500 font-normal">(optional)</span>
                  </label>
                  <input
                    id="md-scanlator"
                    type="text"
                    value={draft.scanlator}
                    onChange={(e) => setDraft((p) => ({ ...p, scanlator: e.target.value }))}
                    placeholder="Leave blank if none"
                    className={inputClass}
                  />
                </div>
              </div>

              {/* Collapsible External IDs */}
              <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230]">
                <button
                  type="button"
                  onClick={() => setShowExternalIds((v) => !v)}
                  aria-expanded={showExternalIds}
                  className="inline-flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer select-none"
                >
                  {showExternalIds ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <span>External IDs (AniList · MangaUpdates · MangaBaka)</span>
                  {(draft.mangaupdates_id || draft.anilist_id || draft.mangabaka_id) && (
                    <span className="font-mono text-[11px] text-[#2563EB] dark:text-[#60A5FA]">
                      {[
                        draft.mangaupdates_id ? `MU#${draft.mangaupdates_id}` : null,
                        draft.anilist_id ? `AL#${draft.anilist_id}` : null,
                        draft.mangabaka_id ? `MB#${draft.mangabaka_id}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </button>
                {showExternalIds && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-2.5">
                    <div>
                      <label
                        htmlFor="md-anilist"
                        className="block font-mono text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                      >
                        anilist_id
                      </label>
                      <input
                        id="md-anilist"
                        type="text"
                        value={draft.anilist_id}
                        onChange={(e) => setDraft((p) => ({ ...p, anilist_id: e.target.value }))}
                        placeholder="Optional"
                        className={`${inputClass} h-8 font-mono`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="md-mu"
                        className="block font-mono text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                      >
                        mangaupdates_id
                      </label>
                      <input
                        id="md-mu"
                        type="text"
                        value={draft.mangaupdates_id}
                        onChange={(e) =>
                          setDraft((p) => ({ ...p, mangaupdates_id: e.target.value }))
                        }
                        placeholder="Optional"
                        className={`${inputClass} h-8 font-mono`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="md-mb"
                        className="block font-mono text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                      >
                        mangabaka_id
                      </label>
                      <input
                        id="md-mb"
                        type="text"
                        value={draft.mangabaka_id}
                        onChange={(e) => setDraft((p) => ({ ...p, mangabaka_id: e.target.value }))}
                        placeholder="Optional"
                        className={`${inputClass} h-8 font-mono`}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Mihon-Formatted Description */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#242938]">
              <div className="min-w-0">
                <label
                  htmlFor="md-description"
                  className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300"
                >
                  Description
                </label>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  DLsite summary · DLsite / E-Hentai sources · Mihon table (JSON <code className="font-mono">\n</code>)
                  {' · '}
                  {descLineCount} lines · {draft.description.length} chars
                </div>
              </div>
              <button
                type="button"
                onClick={copyDescription}
                disabled={!draft.description}
                className="h-7 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] disabled:opacity-40 border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                {copiedDesc ? (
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
            </div>

            <textarea
              id="md-description"
              rows={9}
              value={draft.description}
              onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
              placeholder="Product summary, DLsite / E-Hentai sources, and Mihon namespaced tags table..."
              className="w-full p-3 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-slate-100 leading-relaxed placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
            />
          </section>

          {/* 99-Tag Allowlist Picker */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#242938]">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 tabular-nums">
                  Allowlisted Genres ({draft.genres.length} / {MANGADOT_ALLOWED_TAGS.length})
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Strict MangaDot 99-tag allowlist pre-filled from Merged Flat Tags.
                </p>
              </div>
              <button
                type="button"
                onClick={ensureHentaiDefaultsFirst}
                className="h-7 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
              >
                Ensure Adult · Hentai · Doujinshi First
              </button>
            </div>

            {/* Selected Order Summary (Unboxed Text) */}
            <div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Selected order (<code className="font-mono">genres</code>)
              </div>
              {draft.genres.length > 0 ? (
                <p className="text-xs text-slate-900 dark:text-slate-100 leading-relaxed">
                  {draft.genres.join('  ·  ')}
                </p>
              ) : (
                <p className="text-xs text-[#DC2626] dark:text-[#F87171]">
                  No genres selected — choose at least one tag below.
                </p>
              )}
            </div>

            {/* Alias & Exclusion Transparency Report */}
            {tagReport && (tagReport.aliasHits.length > 0 || tagReport.unmatched.length > 0) && (
              <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230] space-y-1.5 text-[11px]">
                {tagReport.aliasHits.length > 0 && (
                  <div>
                    <span className="font-medium text-slate-500 dark:text-slate-400">
                      Normalized aliases:{' '}
                    </span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {tagReport.aliasHits.map((a) => `${a.from} → ${a.to}`).join('  ·  ')}
                    </span>
                  </div>
                )}
                {tagReport.unmatched.length > 0 && (
                  <div>
                    <span className="font-medium text-[#D97706] dark:text-[#F59E0B] tabular-nums">
                      Excluded ({tagReport.unmatched.length} not on MangaDot):{' '}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {tagReport.unmatched.join('  ·  ')}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Searchable Tag Selector */}
            <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230] space-y-2.5">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={tagSearch}
                  onChange={(e) => setTagSearch(e.target.value)}
                  placeholder="Filter 99 official MangaDot tags..."
                  aria-label="Filter official MangaDot tags"
                  className="flex-1 h-8 px-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
                {tagSearch && (
                  <button
                    type="button"
                    onClick={() => setTagSearch('')}
                    className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto pr-1">
                {filteredAllowlist.map((tag) => {
                  const selected = draft.genres.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleGenre(tag)}
                      aria-pressed={selected}
                      className={`px-2 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        selected
                          ? 'bg-[#2563EB] dark:bg-[#3B82F6] text-white border-[#2563EB] dark:border-[#3B82F6] hover:bg-[#1D4ED8] dark:hover:bg-[#2563EB]'
                          : 'bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2A3042] hover:bg-slate-100 dark:hover:bg-[#222736] hover:border-slate-300 dark:hover:border-slate-500'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
                {filteredAllowlist.length === 0 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                    No official MangaDot tags match &ldquo;{tagSearch}&rdquo;.
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Right Sticky Rail: Cover Upload, Live Readiness Checklist, Publish CTA & Collapsible Payload */}
        <div className="lg:col-span-4 space-y-4 lg:sticky lg:top-18">
          {/* Cover File Panel */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#242938]">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Cover Image
              </h2>
              <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                cover_file
              </span>
            </div>

            <div className="flex items-start gap-3">
              {/* Drag & Drop 3:4 Cover Frame */}
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingCover(true);
                }}
                onDragLeave={() => setIsDraggingCover(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingCover(false);
                  const dropped = e.dataTransfer.files?.[0] ?? null;
                  if (dropped) handleCoverFileSelect(dropped);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                aria-label="Upload or drop cover image file"
                className={`w-24 aspect-[3/4] shrink-0 rounded-md overflow-hidden border flex items-center justify-center cursor-pointer transition-colors relative group ${
                  isDraggingCover
                    ? 'border-[#2563EB] dark:border-[#3B82F6] bg-blue-50 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-[#242938] bg-slate-100 dark:bg-[#0B0D12]'
                }`}
              >
                {safePreviewCoverUrl && !coverFailed ? (
                  <>
                    <img
                      src={safePreviewCoverUrl}
                      alt={`Cover preview for ${draft.title || 'entry'}`}
                      referrerPolicy="no-referrer"
                      onError={() => setCoverFailed(true)}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white text-[10px] font-medium gap-1">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Replace</span>
                    </div>
                  </>
                ) : (
                  <div className="p-2 text-center flex flex-col items-center justify-center gap-1 text-slate-400 dark:text-slate-500">
                    <ImageOff className="w-4 h-4" />
                    <span className="text-[10px] leading-tight">Drop or click</span>
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                <div>
                  <label
                    htmlFor="md-cover-url"
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    HTTPS Cover URL
                  </label>
                  <input
                    id="md-cover-url"
                    type="url"
                    value={draft.coverUrl}
                    onChange={(e) => {
                      setCoverFailed(false);
                      setDraft((p) => ({ ...p, coverUrl: e.target.value }));
                    }}
                    placeholder="https://img.dlsite.jp/..."
                    className={`${inputClass} h-8 font-mono`}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                    onChange={(e) => {
                      handleCoverFileSelect(e.target.files?.[0] ?? null);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-7 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>{localCover ? 'Replace File' : 'Upload File'}</span>
                  </button>

                  {localCover && (
                    <button
                      type="button"
                      onClick={() => setLocalCover(null)}
                      title="Remove local file override"
                      className="h-7 inline-flex items-center gap-1 px-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span className="truncate max-w-[110px] font-mono text-[11px]">
                        {localCover.filename}
                      </span>
                    </button>
                  )}
                </div>

                {coverError && (
                  <p className="text-[11px] text-[#DC2626] dark:text-[#F87171]">{coverError}</p>
                )}
              </div>
            </div>
          </section>

          {/* Live Readiness Checklist & Publish Panel */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#242938]">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Publish Readiness
              </h2>
              <span
                className={`text-xs font-medium tabular-nums ${
                  readiness.canSubmit
                    ? 'text-[#16A34A] dark:text-[#22C55E]'
                    : 'text-[#D97706] dark:text-[#F59E0B]'
                }`}
              >
                {readiness.requiredPassed}/{readiness.requiredTotal} required
              </span>
            </div>

            <ul className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
              {/* 1. Title */}
              <ReadinessRow
                status={readiness.titleOk ? 'pass' : 'fail'}
                label="Title"
                detail={readiness.titleOk ? 'Set' : 'Required'}
              />

              {/* 2. Cover */}
              <ReadinessRow
                status={readiness.coverOk ? 'pass' : 'fail'}
                label="Cover image"
                detail={
                  localCover
                    ? `Local file (${Math.round(localCover.sizeBytes / 1024)} KB)`
                    : readiness.coverOk
                      ? 'HTTPS URL ready'
                      : 'Required'
                }
              />

              {/* 3. Mihon Description */}
              <ReadinessRow
                status={readiness.descFormatted ? 'pass' : readiness.hasDesc ? 'warn' : 'idle'}
                label="Description"
                detail={
                  readiness.descFormatted
                    ? 'Mihon formatted'
                    : readiness.hasDesc
                      ? 'Plain text (no table)'
                      : 'Blank (optional)'
                }
              />

              {/* 4. Allowlisted Genres */}
              <ReadinessRow
                status={readiness.genresOk ? 'pass' : 'fail'}
                label="Genres"
                detail={
                  readiness.genresOk
                    ? `${draft.genres.length} selected${readiness.hasBaseGenres ? ' · base ok' : ''}`
                    : 'Required (≥ 1)'
                }
              />

              {/* 5. Duplicate Check with 1-Click Inline Trigger */}
              <li className="py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {dupeMatches === null ? (
                    <Circle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                  ) : dupeMatches.length === 0 ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] dark:text-[#F59E0B] shrink-0" />
                  )}
                  <span className="text-slate-700 dark:text-slate-300 font-medium">Duplicates</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`tabular-nums ${
                      dupeMatches === null
                        ? 'text-slate-500 dark:text-slate-400'
                        : dupeMatches.length === 0
                          ? 'text-[#16A34A] dark:text-[#22C55E] font-medium'
                          : 'text-[#D97706] dark:text-[#F59E0B] font-medium'
                    }`}
                  >
                    {dupeMatches === null
                      ? 'Not checked'
                      : dupeMatches.length === 0
                        ? 'Clear (0)'
                        : `${dupeMatches.length} found`}
                  </span>
                  <button
                    type="button"
                    onClick={handleCheckDuplicates}
                    disabled={searchingDupes || draft.title.trim().length < 2}
                    className="h-6 px-2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] disabled:opacity-40 border border-slate-200 dark:border-[#242938] rounded transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                  >
                    {searchingDupes ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Search className="w-3 h-3" />
                    )}
                    <span>{searchingDupes ? 'Checking' : 'Check'}</span>
                  </button>
                </div>
              </li>

              {/* 6. Publisher Auth */}
              <ReadinessRow
                status={!statusInfo ? 'idle' : readiness.authReady ? 'pass' : 'warn'}
                label="Server auth"
                detail={authSummary}
              />
            </ul>

            {/* Duplicate Check Output */}
            {dupeError && (
              <div className="text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-2.5 py-2">
                {dupeError}
              </div>
            )}

            {dupeMatches && dupeMatches.length > 0 && (
              <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230] space-y-1.5">
                <div className="text-[11px] font-medium text-[#D97706] dark:text-[#F59E0B] tabular-nums">
                  Existing MangaDot Matches ({dupeMatches.length})
                </div>
                <ul className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
                  {dupeMatches.slice(0, 6).map((m) => (
                    <li
                      key={String(m.id)}
                      className="py-1.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-slate-800 dark:text-slate-200 truncate">
                        <span className="font-mono text-slate-400 dark:text-slate-500 mr-1.5">
                          #{m.id}
                        </span>
                        {m.title}
                      </span>
                      {isSafeHttpUrl(m.url) && (
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline shrink-0"
                        >
                          <span>Open</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Primary Submit CTA */}
            <button
              type="button"
              onClick={handleCreateEntry}
              disabled={submitting || !readiness.canSubmit}
              className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-200 dark:disabled:bg-[#1D2230] disabled:text-slate-400 dark:disabled:text-slate-500 text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Creating Entry...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>Create Title on MangaDot</span>
                </>
              )}
            </button>

            {statusInfo && !statusInfo.configured && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Add{' '}
                <code className="font-mono text-slate-700 dark:text-slate-200">
                  MANGADOT_UPLOAD_TOKEN
                </code>{' '}
                from{' '}
                <a
                  href="https://mangadot.net/settings/upload-tokens"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  mangadot.net/settings/upload-tokens
                </a>{' '}
                to enable live creation.
              </p>
            )}

            {/* Submission Result */}
            {submitResult && (
              <div className="pt-3 border-t border-slate-200 dark:border-[#242938] space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                  <span
                    className={`font-semibold ${
                      submitResult.ok
                        ? 'text-[#16A34A] dark:text-[#22C55E]'
                        : 'text-[#DC2626] dark:text-[#F87171]'
                    }`}
                  >
                    {submitResult.ok
                      ? `Created Entry${submitResult.mangaId ? ` #${submitResult.mangaId}` : ''}`
                      : `Submission Failed (HTTP ${submitResult.statusCode || 'Network'})`}
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {submitResult.durationMs} ms
                  </span>
                </div>

                {submitResult.error && (
                  <p className="text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded px-2.5 py-2">
                    {submitResult.error}
                  </p>
                )}

                {submitResult.mangaUrl && isSafeHttpUrl(submitResult.mangaUrl) && (
                  <a
                    href={submitResult.mangaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                  >
                    <span>Open Created Entry on MangaDot</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {submitResult.responseBody !== undefined && (
                  <details>
                    <summary className="cursor-pointer text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white select-none">
                      View Raw MangaDot Response
                    </summary>
                    <pre className="mt-2 p-2.5 bg-slate-950 text-slate-100 rounded-md text-[11px] overflow-x-auto max-h-48 tabular-nums">
                      {typeof submitResult.responseBody === 'string'
                        ? submitResult.responseBody
                        : JSON.stringify(submitResult.responseBody, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </section>

          {/* Collapsible Multipart POST Payload Preview */}
          <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-4 py-2.5">
              <button
                type="button"
                onClick={() => setShowPayloadPreview((v) => !v)}
                aria-expanded={showPayloadPreview}
                className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
              >
                {showPayloadPreview ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                )}
                <span>POST Payload Preview</span>
              </button>

              <button
                type="button"
                onClick={copyPreviewJson}
                className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedPayload ? (
                  <>
                    <Check className="w-3 h-3 text-[#16A34A] dark:text-[#22C55E]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy JSON</span>
                  </>
                )}
              </button>
            </div>

            {showPayloadPreview && (
              <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-[#1D2230] space-y-2">
                <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  POST{' '}
                  {statusInfo?.endpointUrl ||
                    'https://mangadot.net/api/manga/create-from-mangabaka'}
                </div>
                <pre className="p-3 bg-slate-950 text-slate-100 rounded-md text-[11px] leading-relaxed overflow-x-auto max-h-72 tabular-nums border border-slate-800">
                  {JSON.stringify(multipartPreview, null, 2)}
                </pre>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function ReadinessRow({
  status,
  label,
  detail,
}: {
  status: 'pass' | 'warn' | 'fail' | 'idle';
  label: string;
  detail: string;
}) {
  return (
    <li className="py-2 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        {status === 'pass' ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E] shrink-0" />
        ) : status === 'fail' ? (
          <AlertCircle className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171] shrink-0" />
        ) : status === 'warn' ? (
          <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] dark:text-[#F59E0B] shrink-0" />
        ) : (
          <Circle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
        )}
        <span className="text-slate-700 dark:text-slate-300 font-medium">{label}</span>
      </div>
      <span
        className={`text-right truncate tabular-nums ${
          status === 'pass'
            ? 'text-[#16A34A] dark:text-[#22C55E] font-medium'
            : status === 'fail'
              ? 'text-[#DC2626] dark:text-[#F87171] font-medium'
              : status === 'warn'
                ? 'text-[#D97706] dark:text-[#F59E0B] font-medium'
                : 'text-slate-500 dark:text-slate-400'
        }`}
      >
        {detail}
      </span>
    </li>
  );
}

function formatSourceOrigin(metadata: CanonicalMetadata): string {
  const parts: string[] = [];
  if (metadata.identifiers.dlsiteId) parts.push(String(metadata.identifiers.dlsiteId));
  if (metadata.identifiers.ehGalleryId) parts.push(`EH#${metadata.identifiers.ehGalleryId}`);
  if (metadata.identifiers.mangaUpdatesId) parts.push(`MU#${metadata.identifiers.mangaUpdatesId}`);
  if (metadata.identifiers.nhentaiId) parts.push(`NH#${metadata.identifiers.nhentaiId}`);
  if (metadata.identifiers.mangaDexId) {
    parts.push(`MD:${String(metadata.identifiers.mangaDexId).slice(0, 8)}`);
  }
  const sources = metadata.sourceUrls.map((s) => s.source).join(' + ');
  if (parts.length > 0 && sources) return `Pre-filled from ${parts.join(' · ')} (${sources})`;
  if (sources) return `Pre-filled from ${sources}`;
  return `Pre-filled from "${metadata.title.display}"`;
}
