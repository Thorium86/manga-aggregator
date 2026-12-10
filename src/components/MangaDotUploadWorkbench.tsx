import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  GitMerge,
  ImageOff,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Split,
  Square,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { CanonicalMetadata } from '../core/types';
import { formatScanlatorSourceLabel } from '../modules/parsers/ScanlatorInferrer';
import {
  auditChapterMissingFields,
  auditWorkbenchMissingInfo,
  extractDescriptionSummary,
} from '../modules/pipeline/MissingInfoAuditor';
import {
  buildMangaDotDraftFromMetadata,
  createBlankMangaDotDraft,
  MANGADOT_ALLOWED_TAGS,
  MANGADOT_BASE_GENRES,
  MANGADOT_COUNTRY_OPTIONS,
  MANGADOT_STATUS_OPTIONS,
  type MangaDotCountryOption,
  type MangaDotCreateDraft,
  type MangaDotStatusOption,
} from '../modules/publishers/MangaDotTagMapper';
import {
  isSafeHttpUrl,
  type AcquisitionProbeResult,
  type AcquisitionSegmentDraft,
  type AcquisitionSourceType,
  type ChapterSplitBackup,
  type MangaDotSearchMatch,
  type MangaDotStatusResponse,
  type PipelineChapterDraft,
  type PipelineJobState,
  type PipelineTargetMode,
  type ResolveResponse,
  type ScanlatorCandidate,
  type SplitProposalItem,
  type StageCbzResponse,
} from '../types/api';

import { mergeDraftWithRegenerated } from '../modules/pipeline/SelectiveRegenerator';
import {
  applyUniversalChapterSplit,
  revertUniversalChapterSplit,
} from '../modules/pipeline/ChapterSplitManager';
import {
  CompilationSplitModal,
  type CompilationSplitTarget,
} from './CompilationSplitModal';

export interface LocalCoverState {
  filename: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
  sizeBytes: number;
}

export interface WorkbenchEditSnapshot {
  draft: MangaDotCreateDraft;
  targetMode: PipelineTargetMode;
  existingMangaId: string;
  chapters: PipelineChapterDraft[];
  splitBackups?: ChapterSplitBackup[];
  localCover: LocalCoverState | null;
  isDirty: boolean;
}

export interface MangaDotUploadWorkbenchProps {
  /** 'drawer' renders a compact single-column flow tailored for Artist Catalog's slide-over drawer; 'page' renders a 2-column studio layout. */
  variant?: 'page' | 'drawer';
  /** Unique key that resets/hydrates the workbench when switching selected catalog works. */
  contextKey: string;
  initialMetadata?: CanonicalMetadata | null;
  initialDraft?: MangaDotCreateDraft | null;
  initialChapters?: PipelineChapterDraft[];
  initialExistingMatch?: { id: string | number; title: string; url: string } | null;
  /** Optional saved in-memory snapshot for this contextKey (restores user edits when switching back). */
  initialSnapshot?: WorkbenchEditSnapshot | null;
  /** Incrementing token bumped when external regeneration or reset replaces the snapshot for the active contextKey. */
  snapshotRevision?: number;
  /** Called whenever the user edits metadata, chapters, scanlators, cover, or target settings. */
  onSnapshotChange?: (contextKey: string, snapshot: WorkbenchEditSnapshot) => void;
  /** Optional localStorage key for persisting ad-hoc pipeline queues across reloads. */
  storageKey?: string;
  /** Optional session-only MangaDot upload token (kept in memory only, never persisted). */
  uploadToken?: string;
  /** Callback when the user updates the session-only MangaDot upload token. */
  onUploadTokenChange?: (token: string) => void;
  /** Called whenever a pipeline job updates (so Artist Catalog cards reflect Uploaded #ID live). */
  onJobUpdate?: (job: PipelineJobState) => void;
  /** Called if user resolves metadata inline inside Direct Pipeline. */
  onMetadataResolved?: (rawInput: string, payload: ResolveResponse) => void;
}

const SOURCE_DISPLAY_LABELS: Record<AcquisitionSourceType, string> = {
  nhentai: 'nhentai',
  'e-hentai': 'E-Hentai',
  asmhentai: 'ASMHentai',
  hitomi: 'Hitomi',
  'local-cbz': 'Local CBZ',
};

const LANGUAGE_OPTIONS = [
  { code: 'en', label: 'EN', fullName: 'English' },
  { code: 'ja', label: 'JA', fullName: 'Japanese' },
  { code: 'zh', label: 'ZH', fullName: 'Chinese' },
  { code: 'ko', label: 'KO', fullName: 'Korean' },
  { code: 'es', label: 'ES', fullName: 'Spanish' },
  { code: 'ru', label: 'RU', fullName: 'Russian' },
] as const;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeLangCode(raw?: string): string {
  if (!raw) return 'en';
  const lower = raw.toLowerCase();
  if (lower.startsWith('jp') || lower.startsWith('ja') || lower.includes('japan')) return 'ja';
  if (lower.startsWith('zh') || lower.includes('chin')) return 'zh';
  if (lower.startsWith('ko') || lower.includes('kor')) return 'ko';
  if (lower.startsWith('es') || lower.includes('span')) return 'es';
  if (lower.startsWith('ru') || lower.includes('russ')) return 'ru';
  return 'en';
}

function getLanguageBadgeMeta(rawCode?: string): {
  code: string;
  short: string;
  fullName: string;
  badgeClass: string;
} {
  const code = normalizeLangCode(rawCode);
  switch (code) {
    case 'en':
      return {
        code: 'en',
        short: 'EN',
        fullName: 'English',
        badgeClass:
          'bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-[#93C5FD] border-blue-200 dark:border-blue-800/70',
      };
    case 'ja':
      return {
        code: 'ja',
        short: 'JA',
        fullName: 'Japanese',
        badgeClass:
          'bg-amber-50 dark:bg-amber-950/45 text-[#B45309] dark:text-[#FCD34D] border-amber-200 dark:border-amber-800/70',
      };
    case 'zh':
      return {
        code: 'zh',
        short: 'ZH',
        fullName: 'Chinese',
        badgeClass:
          'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
      };
    case 'ko':
      return {
        code: 'ko',
        short: 'KO',
        fullName: 'Korean',
        badgeClass:
          'bg-purple-50 dark:bg-purple-950/45 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/70',
      };
    case 'es':
      return {
        code: 'es',
        short: 'ES',
        fullName: 'Spanish',
        badgeClass:
          'bg-teal-50 dark:bg-teal-950/45 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/70',
      };
    case 'ru':
      return {
        code: 'ru',
        short: 'RU',
        fullName: 'Russian',
        badgeClass:
          'bg-indigo-50 dark:bg-indigo-950/45 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70',
      };
    default:
      return {
        code,
        short: code.toUpperCase(),
        fullName: code.toUpperCase(),
        badgeClass:
          'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
      };
  }
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;

function mergeScanlatorCandidates(
  ...lists: Array<ScanlatorCandidate[] | undefined>
): ScanlatorCandidate[] {
  const seen = new Set<string>();
  const out: ScanlatorCandidate[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      const key = item.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function splitDescriptionSummaryAndFooter(fullText: string): {
  summary: string;
  footer: string;
} {
  const normalized = fullText.replace(/\r\n?/g, '\n');
  const markers = ['\n\nSources:\n', '\n\n| Category | Genre |'];
  let cutIndex = -1;
  for (const marker of markers) {
    const idx = normalized.indexOf(marker);
    if (idx !== -1 && (cutIndex === -1 || idx < cutIndex)) {
      cutIndex = idx;
    }
  }
  if (cutIndex === -1) {
    if (normalized.startsWith('Sources:\n') || normalized.startsWith('| Category | Genre |')) {
      return { summary: '', footer: normalized };
    }
    return { summary: normalized.trim(), footer: '' };
  }
  return {
    summary: normalized.slice(0, cutIndex).trim(),
    footer: normalized.slice(cutIndex + 2),
  };
}

export function MangaDotUploadWorkbench({
  variant = 'page',
  contextKey,
  initialMetadata = null,
  initialDraft = null,
  initialChapters = [],
  initialExistingMatch = null,
  initialSnapshot = null,
  snapshotRevision = 0,
  onSnapshotChange,
  storageKey,
  uploadToken,
  onUploadTokenChange,
  onJobUpdate,
  onMetadataResolved,
}: MangaDotUploadWorkbenchProps) {
  const [statusInfo, setStatusInfo] = useState<MangaDotStatusResponse | null>(null);
  const [internalUploadToken, setInternalUploadToken] = useState('');
  const [showUploadToken, setShowUploadToken] = useState(false);
  const effectiveUploadToken = uploadToken ?? internalUploadToken;
  const trimmedUploadToken = effectiveUploadToken.trim();
  const handleUploadTokenChange = (next: string) => {
    if (onUploadTokenChange) {
      onUploadTokenChange(next);
    } else {
      setInternalUploadToken(next);
    }
  };
  const [targetMode, setTargetMode] = useState<PipelineTargetMode>(() =>
    initialSnapshot
      ? initialSnapshot.targetMode
      : initialExistingMatch
        ? 'existing-id'
        : 'create-new'
  );
  const [existingMangaId, setExistingMangaId] = useState<string>(() =>
    initialSnapshot
      ? initialSnapshot.existingMangaId
      : initialExistingMatch
        ? String(initialExistingMatch.id)
        : ''
  );

  const [draft, setDraft] = useState<MangaDotCreateDraft>(() => {
    if (initialSnapshot) return { ...initialSnapshot.draft };
    if (initialDraft) return { ...initialDraft };
    if (initialMetadata) return buildMangaDotDraftFromMetadata(initialMetadata).draft;
    return createBlankMangaDotDraft();
  });
  const [altTitlesText, setAltTitlesText] = useState<string>(() => {
    const base = initialSnapshot
      ? initialSnapshot.draft
      : initialDraft
        ? initialDraft
        : initialMetadata
          ? buildMangaDotDraftFromMetadata(initialMetadata).draft
          : createBlankMangaDotDraft();
    return base.alt_titles.join('\n');
  });

  const [chapters, setChapters] = useState<PipelineChapterDraft[]>(() =>
    initialSnapshot ? initialSnapshot.chapters.map((c) => ({ ...c })) : initialChapters
  );
  const [splitBackups, setSplitBackups] = useState<ChapterSplitBackup[]>(() =>
    initialSnapshot?.splitBackups ? [...initialSnapshot.splitBackups] : []
  );
  const [selectedChapterIds, setSelectedChapterIds] = useState<string[]>([]);

  // Cover & entry form UI state
  const [localCover, setLocalCover] = useState<LocalCoverState | null>(
    () => initialSnapshot?.localCover ?? null
  );
  const [coverFailed, setCoverFailed] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [tagSearch, setTagSearch] = useState('');
  const [entryEditorOpen, setEntryEditorOpen] = useState<boolean>(variant === 'page');
  const [copiedDesc, setCopiedDesc] = useState(false);
  const [translatingDesc, setTranslatingDesc] = useState(false);
  const [translateDescError, setTranslateDescError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const cbzInputRef = useRef<HTMLInputElement | null>(null);
  const rowCbzInputRef = useRef<HTMLInputElement | null>(null);
  const [rowCbzTargetChapterId, setRowCbzTargetChapterId] = useState<string | null>(null);

  // Acquisition intake state
  const [intakeUrlsText, setIntakeUrlsText] = useState('');
  const [probingUrls, setProbingUrls] = useState(false);
  const [stagingCbz, setStagingCbz] = useState(false);
  const [splitCbzChapters, setSplitCbzChapters] = useState(true);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [resolvingMeta, setResolvingMeta] = useState(false);
  const [chapterConcurrency, setChapterConcurrency] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('mmh_chapter_concurrency'));
      if (Number.isFinite(saved) && saved >= 1 && saved <= 20) return Math.floor(saved);
    } catch {
      // ignore storage errors
    }
    return 10;
  });

  const handleChapterConcurrencyChange = (nextVal: number) => {
    const clamped = Math.max(1, Math.min(20, Math.floor(nextVal) || 10));
    setChapterConcurrency(clamped);
    try {
      localStorage.setItem('mmh_chapter_concurrency', String(clamped));
    } catch {
      // ignore
    }
  };

  // Per-row inline source attachment, missing-chapter filter & language filter
  const [attachingChapterId, setAttachingChapterId] = useState<string | null>(null);
  const [attachUrlInput, setAttachUrlInput] = useState('');
  const [attachingBusy, setAttachingBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [showMissingChaptersOnly, setShowMissingChaptersOnly] = useState(false);
  const [chapterLanguageFilter, setChapterLanguageFilter] = useState<string>('all');
  const [splitModalState, setSplitModalState] = useState<{
    chapterId?: string;
    backupId?: string;
  } | null>(null);

  // Duplicate search on MangaDot
  const [searchingDupes, setSearchingDupes] = useState(false);
  const [dupeMatches, setDupeMatches] = useState<MangaDotSearchMatch[] | null>(null);
  const [dupeError, setDupeError] = useState<string | null>(null);

  // Active execution job
  const [activeJob, setActiveJob] = useState<PipelineJobState | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  // Fetch MangaDot server status once
  useEffect(() => {
    fetch('/api/mangadot/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setStatusInfo(data as MangaDotStatusResponse);
      })
      .catch(() => {});
  }, []);

  // Track hydration epochs so programmatic re-hydration never fires false dirty edits
  const hydrationEpochRef = useRef<number>(1);
  const syncedEpochRef = useRef<number>(0);
  const dirtyRef = useRef<boolean>(Boolean(initialSnapshot?.isDirty));
  const activeContextRef = useRef<string>(contextKey);
  const onSnapshotChangeRef = useRef(onSnapshotChange);
  onSnapshotChangeRef.current = onSnapshotChange;

  // Re-hydrate whenever contextKey or snapshotRevision changes (switching entries, regeneration, or reset)
  const prevContextRef = useRef<string>(contextKey);
  const prevRevisionRef = useRef<number>(snapshotRevision);
  useEffect(() => {
    const contextChanged = prevContextRef.current !== contextKey;
    const revisionChanged = prevRevisionRef.current !== snapshotRevision;
    if (!contextChanged && !revisionChanged) return;

    prevContextRef.current = contextKey;
    prevRevisionRef.current = snapshotRevision;
    activeContextRef.current = contextKey;
    hydrationEpochRef.current += 1;

    if (contextChanged) {
      setShowMissingChaptersOnly(false);
      setChapterLanguageFilter('all');
      setSelectedChapterIds([]);
      setCoverFailed(false);
      setCoverError(null);
      setDupeMatches(null);
      setDupeError(null);
      setActiveJob(null);
      setLaunchError(null);
      setIntakeError(null);
      setAttachingChapterId(null);
    }

    if (initialSnapshot) {
      const clonedDraft: MangaDotCreateDraft = {
        ...initialSnapshot.draft,
        alt_titles: [...initialSnapshot.draft.alt_titles],
        genres: [...initialSnapshot.draft.genres],
      };
      dirtyRef.current = initialSnapshot.isDirty;
      setDraft(clonedDraft);
      setAltTitlesText(clonedDraft.alt_titles.join('\n'));
      setChapters(initialSnapshot.chapters.map((ch) => ({ ...ch, segments: ch.segments.map((s) => ({ ...s })) })));
      setSplitBackups(initialSnapshot.splitBackups ? [...initialSnapshot.splitBackups] : []);
      setTargetMode(initialSnapshot.targetMode);
      setExistingMangaId(initialSnapshot.existingMangaId);
      setLocalCover(initialSnapshot.localCover ? { ...initialSnapshot.localCover } : null);
      if (initialMetadata) {
        const descText =
          initialMetadata.description?.english || initialMetadata.description?.native || '';
        lastHydratedKeyRef.current = `${contextKey}:${initialMetadata.title.display}:${initialMetadata.title.english || ''}:${initialMetadata.title.translatedFromNative ? '1' : '0'}:${descText.slice(0, 40)}:${initialMetadata.taxonomies.tags.length}`;
      }
      return;
    }

    dirtyRef.current = false;
    const nextDraft = initialDraft
      ? { ...initialDraft, alt_titles: [...initialDraft.alt_titles], genres: [...initialDraft.genres] }
      : initialMetadata
        ? buildMangaDotDraftFromMetadata(initialMetadata).draft
        : createBlankMangaDotDraft();
    setDraft(nextDraft);
    setAltTitlesText(nextDraft.alt_titles.join('\n'));
    setChapters(initialChapters.map((ch) => ({ ...ch, segments: ch.segments.map((s) => ({ ...s })) })));
    setSplitBackups([]);
    setTargetMode(initialExistingMatch ? 'existing-id' : 'create-new');
    setExistingMangaId(initialExistingMatch ? String(initialExistingMatch.id) : '');
    setLocalCover(null);
  }, [
    contextKey,
    snapshotRevision,
    initialSnapshot,
    initialDraft,
    initialMetadata,
    initialChapters,
    initialExistingMatch,
  ]);

  // Sync hydrated DLsite-prioritized metadata asynchronously if drawer finishes deep-hydrating.
  // When the user has already edited this entry (dirtyRef.current === true), only fill blank fields
  // without clobbering their manual edits.
  const lastHydratedKeyRef = useRef<string>('');
  useEffect(() => {
    if (!initialMetadata) return;
    const descText =
      initialMetadata.description?.english || initialMetadata.description?.native || '';
    const sig = `${contextKey}:${initialMetadata.title.display}:${initialMetadata.title.english || ''}:${initialMetadata.title.translatedFromNative ? '1' : '0'}:${descText.slice(0, 40)}:${initialMetadata.taxonomies.tags.length}`;
    if (sig === lastHydratedKeyRef.current) return;
    lastHydratedKeyRef.current = sig;

    const built = buildMangaDotDraftFromMetadata(initialMetadata).draft;
    hydrationEpochRef.current += 1;
    if (dirtyRef.current) {
      setDraft((prev) => {
        const merged = mergeDraftWithRegenerated(prev, built, 'fill-missing').draft;
        setAltTitlesText(merged.alt_titles.join('\n'));
        return merged;
      });
    } else {
      setDraft((prev) => ({
        ...built,
        // Preserve manual cover URL if built didn't provide one
        coverUrl: built.coverUrl || prev.coverUrl,
      }));
      setAltTitlesText(built.alt_titles.join('\n'));
    }
  }, [contextKey, initialMetadata]);

  // Emit live session edit snapshots to parent (e.g. ArtistCatalogView in-memory store)
  useEffect(() => {
    if (syncedEpochRef.current !== hydrationEpochRef.current) {
      syncedEpochRef.current = hydrationEpochRef.current;
      return;
    }
    dirtyRef.current = true;
    onSnapshotChangeRef.current?.(activeContextRef.current, {
      draft,
      targetMode,
      existingMangaId,
      chapters,
      splitBackups,
      localCover,
      isDirty: true,
    });
  }, [draft, targetMode, existingMangaId, chapters, splitBackups, localCover]);

  // Persist ad-hoc page queue to localStorage when storageKey is set
  useEffect(() => {
    if (!storageKey) return;
    try {
      const savedRaw = localStorage.getItem(storageKey);
      if (!savedRaw) return;
      const parsed = JSON.parse(savedRaw) as {
        draft?: MangaDotCreateDraft;
        targetMode?: PipelineTargetMode;
        existingMangaId?: string;
        chapters?: PipelineChapterDraft[];
      };
      if (parsed.draft && !initialMetadata && !initialDraft) {
        setDraft(parsed.draft);
        setAltTitlesText((parsed.draft.alt_titles || []).join('\n'));
      }
      if (parsed.targetMode) setTargetMode(parsed.targetMode);
      if (typeof parsed.existingMangaId === 'string') setExistingMangaId(parsed.existingMangaId);
      if (Array.isArray(parsed.chapters) && initialChapters.length === 0) {
        // Strip local-cbz segments whose in-memory server tokens wouldn't survive restart
        const cleanChapters = parsed.chapters.filter((ch) =>
          ch.segments.some((s) => s.sourceType !== 'local-cbz')
        );
        if (cleanChapters.length > 0) setChapters(cleanChapters);
      }
    } catch {
      // Ignore malformed localStorage
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      const persistableChapters = chapters
        .map((ch) => ({
          ...ch,
          segments: ch.segments.filter((s) => s.sourceType !== 'local-cbz'),
        }))
        .filter((ch) => ch.segments.length > 0);
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          draft,
          targetMode,
          existingMangaId,
          chapters: persistableChapters,
        })
      );
    } catch {
      // Ignore quota errors
    }
  }, [storageKey, draft, targetMode, existingMangaId, chapters]);

  // Poll active server job while running
  useEffect(() => {
    if (!activeJob || activeJob.status !== 'running') return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/pipeline/jobs/${encodeURIComponent(activeJob.jobId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState };
        if (!cancelled && data.ok && data.job) {
          setActiveJob(data.job);
          onJobUpdate?.(data.job);
        }
      } catch {
        // Retry next tick
      }
    }, 900);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeJob, onJobUpdate]);

  const handleCoverFileSelect = (file: File | null) => {
    if (!file) return;
    setCoverError(null);
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
    const mime = file.type.toLowerCase() || 'image/jpeg';
    if (!allowed.includes(mime)) {
      setCoverError('Cover must be JPEG, PNG, WebP, GIF, or AVIF.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setCoverError('Cover image exceeds 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) return;
      setLocalCover({
        filename: file.name,
        mimeType: mime,
        dataBase64: dataUrl.slice(commaIdx + 1),
        previewUrl: dataUrl,
        sizeBytes: file.size,
      });
      setCoverFailed(false);
    };
    reader.readAsDataURL(file);
  };

  const handleProbeIntakeUrls = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const urls = intakeUrlsText
      .split(/[\r\n]+/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (urls.length === 0) return;

    setProbingUrls(true);
    setIntakeError(null);

    try {
      const res = await fetch('/api/pipeline/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        results?: AcquisitionProbeResult[];
        error?: string;
      };
      if (!res.ok || !data.ok || !Array.isArray(data.results)) {
        throw new Error(data.error || `Probe failed with HTTP ${res.status}`);
      }

      const failedErrors: string[] = [];
      const newChapters: PipelineChapterDraft[] = [];
      let nextNum = chapters.length + 1;

      for (const r of data.results) {
        if (!r.ok || !r.sourceType || !r.sourceId) {
          failedErrors.push(`${r.input}: ${r.error || 'Unsupported source'}`);
          continue;
        }

        const seg: AcquisitionSegmentDraft = {
          id: makeId('seg'),
          sourceType: r.sourceType,
          sourceId: r.sourceId,
          sourceUrl: r.sourceUrl,
          title: r.title || `${SOURCE_DISPLAY_LABELS[r.sourceType]} #${r.sourceId}`,
          rawTitle: r.rawTitle,
          uploader: r.uploader,
          coverUrl: r.coverUrl ?? null,
          pageCount: r.pageCount,
          language: r.language,
          inferredScanlator: r.inferredScanlator,
          scanlatorSource: r.scanlatorSource,
          scanlatorCandidates: r.scanlatorCandidates,
          probeStatus: 'ready',
        };

        newChapters.push({
          id: makeId('ch'),
          chapterNumber: String(nextNum++),
          volume: '',
          title: r.title || `Chapter ${nextNum - 1}`,
          language: normalizeLangCode(r.language),
          scanlationGroup: r.inferredScanlator || '',
          scanlatorSource: r.inferredScanlator ? r.scanlatorSource : undefined,
          scanlatorCandidates: r.scanlatorCandidates,
          segments: [seg],
        });
      }

      if (newChapters.length > 0) {
        setChapters((prev) => [...prev, ...newChapters]);
        setIntakeUrlsText('');

        // Auto-populate blank draft fields from first probed gallery
        const firstOk = data.results.find((r) => r.ok);
        const firstInferredScanlator = newChapters.find((c) => c.scanlationGroup.trim())?.scanlationGroup;
        if (firstOk) {
          setDraft((prev) => ({
            ...prev,
            title: prev.title.trim() ? prev.title : firstOk.title || prev.title,
            coverUrl: prev.coverUrl || firstOk.coverUrl || '',
            authors: prev.authors || (firstOk.authors?.join(', ') ?? ''),
            artists: prev.artists || (firstOk.authors?.join(', ') ?? ''),
            source_url: prev.source_url || firstOk.sourceUrl || '',
            scanlator: prev.scanlator || firstInferredScanlator || '',
          }));
        }
      }

      if (failedErrors.length > 0) {
        setIntakeError(failedErrors.join(' · '));
      }
    } catch (err) {
      setIntakeError(err instanceof Error ? err.message : 'Unable to probe gallery URLs.');
    } finally {
      setProbingUrls(false);
    }
  };

  const handleStageCbzFile = async (file: File | null, targetChapterId?: string | null) => {
    if (!file) return;
    if (!/\.(cbz|zip)$/i.test(file.name)) {
      setIntakeError('Select a .cbz or .zip archive.');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setIntakeError('CBZ archive exceeds the 25 MB limit.');
      return;
    }

    setStagingCbz(true);
    setIntakeError(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/pipeline/stage-cbz', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-archive-filename': encodeURIComponent(file.name),
        },
        body: buf,
      });
      const data = (await res.json()) as StageCbzResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Archive staging failed (${res.status})`);
      }

      if (targetChapterId) {
        // Attach all detected segments from this CBZ directly onto the target chapter
        const segments: AcquisitionSegmentDraft[] = data.chapters.map((ch) => ({
          id: makeId('seg'),
          sourceType: 'local-cbz',
          sourceId: `${file.name}#${ch.cbzChapterIndex}`,
          cbzToken: ch.cbzToken,
          cbzChapterIndex: ch.cbzChapterIndex,
          title: ch.title,
          pageCount: ch.pageCount,
          inferredScanlator: ch.inferredScanlator,
          scanlatorSource: ch.scanlatorSource,
          scanlatorCandidates: ch.scanlatorCandidates,
          probeStatus: 'ready',
        }));
        const firstCbzScanlator = data.chapters.find((c) => c.inferredScanlator);
        const allCbzCandidates = mergeScanlatorCandidates(
          ...data.chapters.map((c) => c.scanlatorCandidates)
        );
        setChapters((prev) =>
          prev.map((ch) =>
            ch.id === targetChapterId
              ? {
                  ...ch,
                  scanlationGroup:
                    ch.scanlationGroup || firstCbzScanlator?.inferredScanlator || '',
                  scanlatorSource: ch.scanlationGroup
                    ? ch.scanlatorSource
                    : firstCbzScanlator?.scanlatorSource,
                  scanlatorCandidates: mergeScanlatorCandidates(
                    ch.scanlatorCandidates,
                    allCbzCandidates
                  ),
                  segments: [...ch.segments, ...segments],
                }
              : ch
          )
        );
      } else if (splitCbzChapters && data.chapters.length > 1) {
        let nextNum = chapters.length + 1;
        const added: PipelineChapterDraft[] = data.chapters.map((ch) => ({
          id: makeId('ch'),
          chapterNumber: ch.chapterNumber || String(nextNum++),
          volume: '',
          title: ch.title,
          language: 'en',
          scanlationGroup: ch.inferredScanlator || '',
          scanlatorSource: ch.inferredScanlator ? ch.scanlatorSource : undefined,
          scanlatorCandidates: ch.scanlatorCandidates,
          segments: [
            {
              id: makeId('seg'),
              sourceType: 'local-cbz',
              sourceId: `${file.name}#${ch.cbzChapterIndex}`,
              cbzToken: ch.cbzToken,
              cbzChapterIndex: ch.cbzChapterIndex,
              title: ch.title,
              pageCount: ch.pageCount,
              inferredScanlator: ch.inferredScanlator,
              scanlatorSource: ch.scanlatorSource,
              scanlatorCandidates: ch.scanlatorCandidates,
              probeStatus: 'ready',
            },
          ],
        }));
        setChapters((prev) => [...prev, ...added]);
      } else {
        // Add as a single stitched chapter combining all internal CBZ chapters
        const segments: AcquisitionSegmentDraft[] = data.chapters.map((ch) => ({
          id: makeId('seg'),
          sourceType: 'local-cbz',
          sourceId: `${file.name}#${ch.cbzChapterIndex}`,
          cbzToken: ch.cbzToken,
          cbzChapterIndex: ch.cbzChapterIndex,
          title: ch.title,
          pageCount: ch.pageCount,
          inferredScanlator: ch.inferredScanlator,
          scanlatorSource: ch.scanlatorSource,
          scanlatorCandidates: ch.scanlatorCandidates,
          probeStatus: 'ready',
        }));
        const firstCbzScanlator = data.chapters.find((c) => c.inferredScanlator);
        const allCbzCandidates = mergeScanlatorCandidates(
          ...data.chapters.map((c) => c.scanlatorCandidates)
        );
        setChapters((prev) => [
          ...prev,
          {
            id: makeId('ch'),
            chapterNumber: String(prev.length + 1),
            volume: '',
            title: file.name.replace(/\.(cbz|zip)$/i, ''),
            language: 'en',
            scanlationGroup: firstCbzScanlator?.inferredScanlator || '',
            scanlatorSource: firstCbzScanlator?.inferredScanlator
              ? firstCbzScanlator.scanlatorSource
              : undefined,
            scanlatorCandidates: allCbzCandidates,
            segments,
          },
        ]);
      }

      if (!draft.title.trim()) {
        const firstScan = data.chapters.find((c) => c.inferredScanlator)?.inferredScanlator || '';
        setDraft((prev) => ({
          ...prev,
          title: file.name.replace(/\.(cbz|zip)$/i, ''),
          scanlator: prev.scanlator || firstScan,
        }));
      }
    } catch (err) {
      setIntakeError(err instanceof Error ? err.message : 'Unable to stage CBZ archive.');
    } finally {
      setStagingCbz(false);
      setRowCbzTargetChapterId(null);
    }
  };

  const handleAttachUrlToChapter = async (chapterId: string) => {
    const url = attachUrlInput.trim();
    if (!url) return;
    setAttachingBusy(true);
    setAttachError(null);
    try {
      const res = await fetch('/api/pipeline/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: [url] }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        results?: AcquisitionProbeResult[];
        error?: string;
      };
      const first = data.results?.[0];
      if (!res.ok || !data.ok || !first?.ok || !first.sourceType || !first.sourceId) {
        throw new Error(first?.error || data.error || 'Unsupported gallery URL.');
      }

      const newSeg: AcquisitionSegmentDraft = {
        id: makeId('seg'),
        sourceType: first.sourceType,
        sourceId: first.sourceId,
        sourceUrl: first.sourceUrl,
        title: first.title || `${SOURCE_DISPLAY_LABELS[first.sourceType]} #${first.sourceId}`,
        rawTitle: first.rawTitle,
        uploader: first.uploader,
        coverUrl: first.coverUrl ?? null,
        pageCount: first.pageCount,
        language: first.language,
        inferredScanlator: first.inferredScanlator,
        scanlatorSource: first.scanlatorSource,
        scanlatorCandidates: first.scanlatorCandidates,
        probeStatus: 'ready',
      };

      setChapters((prev) =>
        prev.map((ch) =>
          ch.id === chapterId
            ? {
                ...ch,
                language: ch.language || normalizeLangCode(first.language),
                scanlationGroup: ch.scanlationGroup || first.inferredScanlator || '',
                scanlatorSource: ch.scanlationGroup
                  ? ch.scanlatorSource
                  : first.inferredScanlator
                    ? first.scanlatorSource
                    : undefined,
                scanlatorCandidates: mergeScanlatorCandidates(
                  ch.scanlatorCandidates,
                  first.scanlatorCandidates
                ),
                segments: [...ch.segments, newSeg],
              }
            : ch
        )
      );
      setAttachUrlInput('');
      setAttachingChapterId(null);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Unable to probe attached URL.');
    } finally {
      setAttachingBusy(false);
    }
  };

  const handleAutoResolveMetadata = async () => {
    const firstSource =
      chapters.flatMap((c) => c.segments).find((s) => s.sourceUrl)?.sourceUrl ||
      draft.source_url.trim() ||
      draft.title.trim();
    if (!firstSource) return;

    setResolvingMeta(true);
    setIntakeError(null);
    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: firstSource }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Resolve failed (${res.status})`);
      const payload = data as ResolveResponse;
      const built = buildMangaDotDraftFromMetadata(payload.metadata).draft;
      setDraft(built);
      setAltTitlesText(built.alt_titles.join('\n'));
      setCoverFailed(false);
      onMetadataResolved?.(firstSource, payload);
    } catch (err) {
      setIntakeError(err instanceof Error ? err.message : 'Unable to resolve canonical metadata.');
    } finally {
      setResolvingMeta(false);
    }
  };

  // Queue Manipulation Handlers
  const moveChapter = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= chapters.length) return;
    setChapters((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const updateChapterField = (
    chapterId: string,
    field: keyof Pick<
      PipelineChapterDraft,
      'chapterNumber' | 'volume' | 'title' | 'language' | 'scanlationGroup'
    >,
    value: string
  ) => {
    setChapters((prev) =>
      prev.map((ch) => {
        if (ch.id !== chapterId) return ch;
        if (field === 'scanlationGroup') {
          return {
            ...ch,
            scanlationGroup: value,
            scanlatorSource: value.trim() ? 'manual' : undefined,
          };
        }
        return { ...ch, [field]: value };
      })
    );
  };

  const pickScanlatorCandidate = (chapterId: string, candidate: ScanlatorCandidate) => {
    setChapters((prev) =>
      prev.map((ch) =>
        ch.id === chapterId
          ? {
              ...ch,
              scanlationGroup: candidate.name,
              scanlatorSource: candidate.source,
            }
          : ch
      )
    );
  };

  const applyScanlatorToAll = (scanlatorName: string) => {
    const clean = scanlatorName.trim();
    if (!clean) return;
    setChapters((prev) =>
      prev.map((ch) => ({
        ...ch,
        scanlationGroup: clean,
        scanlatorSource: 'manual',
      }))
    );
    setDraft((prev) => ({
      ...prev,
      scanlator: prev.scanlator.trim() ? prev.scanlator : clean,
    }));
  };

  const handleTranslateDescription = async () => {
    const current = draft.description.trim();
    if (!current || translatingDesc) return;

    const { summary, footer } = splitDescriptionSummaryAndFooter(current);
    const textToTranslate = summary || current;
    if (!textToTranslate) return;

    setTranslatingDesc(true);
    setTranslateDescError(null);
    try {
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: textToTranslate }),
      });
      const data = (await res.json()) as { ok?: boolean; translated?: string; error?: string };
      if (!res.ok || !data.ok || !data.translated) {
        throw new Error(data.error || `Translation failed (HTTP ${res.status})`);
      }
      const nextDesc = footer ? `${data.translated.trim()}\n\n${footer}` : data.translated.trim();
      setDraft((prev) => ({ ...prev, description: nextDesc }));
    } catch (err) {
      setTranslateDescError(
        err instanceof Error ? err.message : 'Unable to translate description.'
      );
    } finally {
      setTranslatingDesc(false);
    }
  };

  const removeChapter = (chapterId: string) => {
    setChapters((prev) => prev.filter((ch) => ch.id !== chapterId));
    setSelectedChapterIds((prev) => prev.filter((id) => id !== chapterId));
  };

  const removeSegment = (chapterId: string, segmentId: string) => {
    setChapters((prev) =>
      prev.map((ch) =>
        ch.id === chapterId
          ? { ...ch, segments: ch.segments.filter((s) => s.id !== segmentId) }
          : ch
      )
    );
  };

  const toggleChapterSelect = (chapterId: string) => {
    setSelectedChapterIds((prev) =>
      prev.includes(chapterId) ? prev.filter((id) => id !== chapterId) : [...prev, chapterId]
    );
  };

  const handleMergeSelectedChapters = () => {
    if (selectedChapterIds.length < 2) return;
    const selectedSet = new Set(selectedChapterIds);
    const orderedSelected = chapters.filter((ch) => selectedSet.has(ch.id));
    if (orderedSelected.length < 2) return;

    const first = orderedSelected[0];
    const mergedSegments = orderedSelected.flatMap((ch) => ch.segments);
    const scanlatorOwner = orderedSelected.find((ch) => ch.scanlationGroup.trim());
    const mergedChapter: PipelineChapterDraft = {
      ...first,
      id: makeId('ch-merged'),
      scanlationGroup: scanlatorOwner?.scanlationGroup || '',
      scanlatorSource: scanlatorOwner?.scanlatorSource,
      scanlatorCandidates: mergeScanlatorCandidates(
        ...orderedSelected.map((ch) => ch.scanlatorCandidates)
      ),
      segments: mergedSegments,
    };

    const firstIdx = chapters.findIndex((ch) => ch.id === first.id);
    const remaining = chapters.filter((ch) => !selectedSet.has(ch.id));
    remaining.splice(firstIdx, 0, mergedChapter);

    setChapters(remaining);
    setSelectedChapterIds([]);
  };

  const handleUnmergeChapter = (chapterId: string) => {
    const idx = chapters.findIndex((ch) => ch.id === chapterId);
    if (idx === -1) return;
    const target = chapters[idx];
    if (target.segments.length < 2) return;

    const baseNum = parseFloat(target.chapterNumber) || idx + 1;
    const expanded: PipelineChapterDraft[] = target.segments.map((seg, sIdx) => ({
      id: makeId('ch'),
      chapterNumber: sIdx === 0 ? target.chapterNumber : String(baseNum + sIdx * 0.1),
      volume: target.volume,
      title: seg.title || `${target.title} Part ${sIdx + 1}`,
      language: target.language,
      scanlationGroup: seg.inferredScanlator || target.scanlationGroup,
      scanlatorSource: seg.inferredScanlator ? seg.scanlatorSource : target.scanlatorSource,
      scanlatorCandidates: seg.scanlatorCandidates ?? target.scanlatorCandidates,
      segments: [seg],
    }));

    const copy = [...chapters];
    copy.splice(idx, 1, ...expanded);
    setChapters(copy);
  };

  const handleAutoNumber = () => {
    setChapters((prev) => {
      // Preserve 00 for COMPLETE EDITION compilations and keep multi-language sibling rows under the same chapter number
      let nextSeq = 0;
      const assignedByOriginalKey = new Map<string, string>();
      const usedLangInSlot = new Map<string, Set<string>>();

      return prev.map((ch) => {
        const isComp =
          ch.chapterNumber.trim() === '00' ||
          ch.title.trim().toUpperCase() === 'COMPLETE EDITION';
        if (isComp) {
          return {
            ...ch,
            chapterNumber: '00',
            title: 'COMPLETE EDITION',
          };
        }
        const origNum = ch.chapterNumber.trim();
        const lang = normalizeLangCode(ch.language);
        const existingAssigned = origNum ? assignedByOriginalKey.get(origNum) : undefined;
        const slotLangs = existingAssigned ? usedLangInSlot.get(existingAssigned) : undefined;

        if (existingAssigned && slotLangs && !slotLangs.has(lang)) {
          slotLangs.add(lang);
          return { ...ch, chapterNumber: existingAssigned };
        }

        nextSeq += 1;
        const assigned = String(nextSeq);
        if (origNum) {
          assignedByOriginalKey.set(origNum, assigned);
        }
        usedLangInSlot.set(assigned, new Set([lang]));
        return {
          ...ch,
          chapterNumber: assigned,
        };
      });
    });
  };

  const handleKeepOnlyLanguage = (langCode: string) => {
    const targetLang = normalizeLangCode(langCode);
    setChapters((prev) => prev.filter((ch) => normalizeLangCode(ch.language) === targetLang));
    setSelectedChapterIds([]);
    setChapterLanguageFilter('all');
  };

  const handleAddBlankChapter = () => {
    setChapters((prev) => [
      ...prev,
      {
        id: makeId('ch'),
        chapterNumber: String(prev.length + 1),
        volume: '',
        title: `Chapter ${prev.length + 1}`,
        language: 'en',
        scanlationGroup: '',
        segments: [],
      },
    ]);
  };

  // Duplicate Check / Existing Manga Search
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
      setDupeError(err instanceof Error ? err.message : 'Unable to query MangaDot.');
      setDupeMatches(null);
    } finally {
      setSearchingDupes(false);
    }
  };

  // Start / Cancel / Retry Pipeline
  const handleStartPipeline = async () => {
    setLaunching(true);
    setLaunchError(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (trimmedUploadToken) {
        headers['X-MangaDot-Upload-Token'] = trimmedUploadToken;
      }
      const res = await fetch('/api/pipeline/start', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          targetMode,
          existingMangaId: targetMode === 'existing-id' ? existingMangaId.trim() : undefined,
          draft: targetMode === 'create-new' ? draft : undefined,
          coverUpload:
            targetMode === 'create-new' && localCover
              ? {
                  filename: localCover.filename,
                  mimeType: localCover.mimeType,
                  dataBase64: localCover.dataBase64,
                }
              : undefined,
          chapters,
          chapterConcurrency,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState; error?: string };
      if (!res.ok || !data.ok || !data.job) {
        throw new Error(data.error || `Pipeline failed to start (HTTP ${res.status})`);
      }
      setActiveJob(data.job);
      onJobUpdate?.(data.job);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : 'Unable to start pipeline job.');
    } finally {
      setLaunching(false);
    }
  };

  const handleCancelJob = async () => {
    if (!activeJob) return;
    try {
      const res = await fetch(
        `/api/pipeline/jobs/${encodeURIComponent(activeJob.jobId)}/cancel`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState };
      if (data.ok && data.job) {
        setActiveJob(data.job);
        onJobUpdate?.(data.job);
      }
    } catch {
      // Ignore cancel error
    }
  };

  const handleRetryFailed = async () => {
    if (!activeJob) return;
    try {
      const headers: Record<string, string> = {};
      if (trimmedUploadToken) {
        headers['X-MangaDot-Upload-Token'] = trimmedUploadToken;
      }
      const res = await fetch(
        `/api/pipeline/jobs/${encodeURIComponent(activeJob.jobId)}/retry`,
        { method: 'POST', headers }
      );
      const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState; error?: string };
      if (!res.ok || !data.ok || !data.job) {
        throw new Error(data.error || 'Unable to retry failed chapters.');
      }
      setActiveJob(data.job);
      onJobUpdate?.(data.job);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : 'Retry failed.');
    }
  };

  // Derived readiness state
  const readiness = useMemo(() => {
    const sourcedChapters = chapters.filter((ch) => ch.segments.length > 0).length;
    const allChaptersSourced = chapters.length > 0 && sourcedChapters === chapters.length;
    const totalEstimatedPages = chapters.reduce(
      (sum, ch) => sum + ch.segments.reduce((sAcc, seg) => sAcc + (seg.pageCount || 0), 0),
      0
    );

    const needsScanlatorCount = chapters.filter(
      (ch) => !ch.scanlationGroup.trim() && ch.language !== 'ja'
    ).length;

    const targetOk =
      targetMode === 'existing-id'
        ? /^[a-zA-Z0-9_-]{1,64}$/.test(existingMangaId.trim())
        : draft.title.trim().length > 0;
    const coverOk =
      targetMode === 'existing-id' ||
      Boolean(localCover || (draft.coverUrl.trim() && isSafeHttpUrl(draft.coverUrl)));
    const genresOk = targetMode === 'existing-id' || draft.genres.length > 0;
    const authReady = Boolean(trimmedUploadToken || statusInfo?.configured);

    const canLaunch = targetOk && coverOk && genresOk && allChaptersSourced;

    return {
      sourcedChapters,
      totalChapters: chapters.length,
      allChaptersSourced,
      totalEstimatedPages,
      needsScanlatorCount,
      targetOk,
      coverOk,
      genresOk,
      authReady,
      canLaunch,
    };
  }, [chapters, targetMode, existingMangaId, draft.title, draft.coverUrl, draft.genres.length, localCover, statusInfo, trimmedUploadToken]);

  const workbenchMissingReport = useMemo(
    () =>
      auditWorkbenchMissingInfo({
        targetMode,
        existingMangaId,
        draft,
        chapters,
        hasLocalCover: Boolean(localCover),
        coverFailed,
      }),
    [targetMode, existingMangaId, draft, chapters, localCover, coverFailed]
  );

  const chapterMissingById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof auditChapterMissingFields>>();
    for (const ch of chapters) {
      map.set(ch.id, auditChapterMissingFields(ch));
    }
    return map;
  }, [chapters]);

  const missingChaptersCount = useMemo(
    () => chapters.filter((ch) => (chapterMissingById.get(ch.id)?.length ?? 0) > 0).length,
    [chapters, chapterMissingById]
  );

  const chapterLanguageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of chapters) {
      const code = normalizeLangCode(ch.language);
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return LANGUAGE_OPTIONS.filter((opt) => (counts.get(opt.code) ?? 0) > 0).map((opt) => ({
      ...opt,
      count: counts.get(opt.code) ?? 0,
      meta: getLanguageBadgeMeta(opt.code),
    }));
  }, [chapters]);

  const siblingLanguagesByChapterNumber = useMemo(() => {
    const byNum = new Map<string, string[]>();
    for (const ch of chapters) {
      const numKey = ch.chapterNumber.trim() || '?';
      const lang = normalizeLangCode(ch.language);
      const list = byNum.get(numKey) ?? [];
      if (!list.includes(lang)) {
        list.push(lang);
      }
      byNum.set(numKey, list);
    }
    return byNum;
  }, [chapters]);

  useEffect(() => {
    if (
      chapterLanguageFilter !== 'all' &&
      !chapterLanguageCounts.some((c) => c.code === chapterLanguageFilter)
    ) {
      setChapterLanguageFilter('all');
    }
  }, [chapterLanguageFilter, chapterLanguageCounts]);

  const displayedChapters = useMemo(
    () =>
      chapters.filter((ch) => {
        if (
          showMissingChaptersOnly &&
          (chapterMissingById.get(ch.id)?.length ?? 0) === 0
        ) {
          return false;
        }
        if (
          chapterLanguageFilter !== 'all' &&
          normalizeLangCode(ch.language) !== chapterLanguageFilter
        ) {
          return false;
        }
        return true;
      }),
    [chapters, showMissingChaptersOnly, chapterMissingById, chapterLanguageFilter]
  );

  const descriptionSummaryText = useMemo(
    () => extractDescriptionSummary(draft.description),
    [draft.description]
  );
  const descriptionHasCjk = useMemo(
    () => Boolean(descriptionSummaryText && CJK_REGEX.test(descriptionSummaryText)),
    [descriptionSummaryText]
  );
  const creatorsMissing = !draft.authors.trim() && !draft.artists.trim();

  const filteredAllowlist = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return MANGADOT_ALLOWED_TAGS;
    return MANGADOT_ALLOWED_TAGS.filter((t) => t.toLowerCase().includes(q));
  }, [tagSearch]);

  const safePreviewCoverUrl = localCover
    ? localCover.previewUrl
    : isSafeHttpUrl(draft.coverUrl)
      ? draft.coverUrl
      : null;

  const isRunning = activeJob?.status === 'running';
  const hasRetryableChapters =
    activeJob &&
    activeJob.status !== 'running' &&
    (activeJob.entryStage === 'failed' ||
      activeJob.chapters.some((c) => c.stage === 'failed' || c.stage === 'cancelled'));

  const inputClass =
    'w-full h-8 px-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6] transition-colors';

  // ---- Reusable Sub-Blocks ----

  const targetAndEntrySection = (
    <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#242938]">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            1. MangaDot Target &amp; Entry
          </h3>
        </div>

        <div
          role="tablist"
          aria-label="MangaDot target mode"
          className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md"
        >
          <button
            type="button"
            role="tab"
            aria-selected={targetMode === 'create-new'}
            disabled={isRunning}
            onClick={() => setTargetMode('create-new')}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
              targetMode === 'create-new'
                ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Create New Entry
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={targetMode === 'existing-id'}
            disabled={isRunning}
            onClick={() => setTargetMode('existing-id')}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
              targetMode === 'existing-id'
                ? 'bg-white dark:bg-[#222736] text-slate-950 dark:text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Existing Manga ID
          </button>
        </div>
      </div>

      {workbenchMissingReport.hasMissing && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 text-xs text-[#92400E] dark:text-[#FCD34D]"
        >
          <div className="flex items-start gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#D97706] dark:text-[#FBBF24]" />
            <div className="min-w-0">
              <span className="font-semibold">Missing info: </span>
              <span>
                {workbenchMissingReport.items
                  .map((item) => item.detail)
                  .join(' · ')}
              </span>
            </div>
          </div>
          {targetMode === 'create-new' &&
            !entryEditorOpen &&
            (workbenchMissingReport.byKind.description ||
              workbenchMissingReport.byKind.creators ||
              workbenchMissingReport.byKind.cover ||
              workbenchMissingReport.byKind.tags) && (
              <button
                type="button"
                onClick={() => setEntryEditorOpen(true)}
                className="text-[11px] font-medium text-[#B45309] dark:text-[#FBBF24] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Review Missing Fields
              </button>
            )}
        </div>
      )}

      {targetMode === 'existing-id' ? (
        <div className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="flex-1">
              <label
                htmlFor="pipe-existing-id"
                className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
              >
                Existing MangaDot Manga ID (subsequent chapters will upload directly to this title)
              </label>
              <input
                id="pipe-existing-id"
                type="text"
                value={existingMangaId}
                disabled={isRunning}
                onChange={(e) => setExistingMangaId(e.target.value)}
                placeholder="e.g. 48219"
                className={`${inputClass} font-mono`}
              />
            </div>
            <div className="flex items-end gap-2">
              <button
                type="button"
                onClick={handleCheckDuplicates}
                disabled={searchingDupes || draft.title.trim().length < 2}
                className="h-8 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] disabled:opacity-40 border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                {searchingDupes ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                <span>Find ID on MangaDot</span>
              </button>
              {existingMangaId.trim() && (
                <a
                  href={`https://mangadot.net/manga/${encodeURIComponent(existingMangaId.trim())}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-2.5 inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline whitespace-nowrap"
                >
                  <span>Open</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {initialExistingMatch && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Matched existing entry:{' '}
              <span className="font-mono text-slate-800 dark:text-slate-200">
                #{initialExistingMatch.id}
              </span>{' '}
              — {initialExistingMatch.title}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Compact Summary + Expandable Entry Details */}
          <div className="flex items-start gap-3">
            <div
              onClick={() => !isRunning && coverInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isRunning) {
                  e.preventDefault();
                  coverInputRef.current?.click();
                }
              }}
              aria-label="Upload cover image override"
              className="w-16 aspect-[3/4] shrink-0 rounded border border-slate-200 dark:border-[#242938] bg-slate-100 dark:bg-[#0B0D12] overflow-hidden flex items-center justify-center cursor-pointer relative group"
            >
              {safePreviewCoverUrl && !coverFailed ? (
                <>
                  <img
                    src={safePreviewCoverUrl}
                    alt={`Cover for ${draft.title || 'MangaDot entry'}`}
                    referrerPolicy="no-referrer"
                    onError={() => setCoverFailed(true)}
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                    <Upload className="w-3.5 h-3.5" />
                  </div>
                </>
              ) : (
                <div className="text-slate-400 dark:text-slate-500 flex flex-col items-center gap-0.5">
                  <ImageOff className="w-3.5 h-3.5" />
                  <span className="text-[9px]">Cover</span>
                </div>
              )}
              <input
                ref={coverInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                onChange={(e) => {
                  handleCoverFileSelect(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            <div className="flex-1 min-w-0 space-y-2">
              <div>
                <label
                  htmlFor="pipe-title"
                  className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                >
                  Title <span className="text-[#DC2626] dark:text-[#EF4444]">*</span>
                </label>
                <input
                  id="pipe-title"
                  type="text"
                  disabled={isRunning}
                  value={draft.title}
                  onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Entry display title"
                  className={`${inputClass} font-medium`}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setEntryEditorOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer"
                >
                  {entryEditorOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {entryEditorOpen
                      ? 'Hide Entry Metadata & Tags'
                      : `Edit Entry Metadata · Mihon Description · Genres (${draft.genres.length})`}
                  </span>
                </button>

                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  ·
                </span>

                <button
                  type="button"
                  onClick={handleAutoResolveMetadata}
                  disabled={resolvingMeta || isRunning}
                  className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer disabled:opacity-40"
                >
                  {resolvingMeta ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Search className="w-3 h-3" />
                  )}
                  <span>Auto-Resolve Metadata</span>
                </button>

                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  ·
                </span>

                <button
                  type="button"
                  onClick={handleCheckDuplicates}
                  disabled={searchingDupes || draft.title.trim().length < 2}
                  className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer disabled:opacity-40"
                >
                  {searchingDupes ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Search className="w-3 h-3" />
                  )}
                  <span>Check Duplicates</span>
                </button>
              </div>
              {coverError && (
                <p className="text-[11px] text-[#DC2626] dark:text-[#F87171]">{coverError}</p>
              )}
            </div>
          </div>

          {/* Expandable Full MangaDot Metadata Form */}
          {entryEditorOpen && (
            <div className="pt-3 border-t border-slate-100 dark:border-[#1D2230] space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Status
                  </label>
                  <select
                    disabled={isRunning}
                    value={draft.status}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, status: e.target.value as MangaDotStatusOption }))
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
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Country of Origin
                  </label>
                  <select
                    disabled={isRunning}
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    <span>Authors</span>
                    {creatorsMissing && (
                      <span className="inline-flex items-center gap-0.5 text-[#D97706] dark:text-[#F59E0B]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Missing</span>
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={isRunning}
                    value={draft.authors}
                    onChange={(e) => setDraft((p) => ({ ...p, authors: e.target.value }))}
                    className={`${inputClass} ${
                      creatorsMissing ? 'border-amber-300 dark:border-amber-700/70' : ''
                    }`}
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    <span>Artists</span>
                    {creatorsMissing && (
                      <span className="inline-flex items-center gap-0.5 text-[#D97706] dark:text-[#F59E0B]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Missing</span>
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={isRunning}
                    value={draft.artists}
                    onChange={(e) => setDraft((p) => ({ ...p, artists: e.target.value }))}
                    className={`${inputClass} ${
                      creatorsMissing ? 'border-amber-300 dark:border-amber-700/70' : ''
                    }`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    <span>Cover HTTPS URL</span>
                    {!readiness.coverOk && (
                      <span className="inline-flex items-center gap-0.5 text-[#DC2626] dark:text-[#F87171]">
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        <span>Missing cover</span>
                      </span>
                    )}
                  </label>
                  <input
                    type="url"
                    disabled={isRunning}
                    value={draft.coverUrl}
                    onChange={(e) => {
                      setCoverFailed(false);
                      setDraft((p) => ({ ...p, coverUrl: e.target.value }));
                    }}
                    placeholder="https://img.dlsite.jp/..."
                    className={`${inputClass} font-mono ${
                      !readiness.coverOk ? 'border-red-300 dark:border-red-800/70' : ''
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Source URL
                  </label>
                  <input
                    type="url"
                    disabled={isRunning}
                    value={draft.source_url}
                    onChange={(e) => setDraft((p) => ({ ...p, source_url: e.target.value }))}
                    placeholder="https://www.dlsite.com/..."
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Alternative Titles (one per line)
                </label>
                <textarea
                  rows={2}
                  disabled={isRunning}
                  value={altTitlesText}
                  onChange={(e) => {
                    const t = e.target.value;
                    setAltTitlesText(t);
                    setDraft((p) => ({
                      ...p,
                      alt_titles: t
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean),
                    }));
                  }}
                  className="w-full p-2 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Description (non-MangaDex summary · DLsite/E-Hentai sources · Mihon table)
                    </label>
                    {!descriptionSummaryText ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] dark:text-[#F59E0B]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Missing description</span>
                      </span>
                    ) : descriptionHasCjk ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] dark:text-[#F59E0B]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Japanese text</span>
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2.5">
                    {draft.description.trim() && (
                      <button
                        type="button"
                        disabled={translatingDesc || isRunning}
                        onClick={() => void handleTranslateDescription()}
                        className={`inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                          CJK_REGEX.test(splitDescriptionSummaryAndFooter(draft.description).summary)
                            ? 'text-[#D97706] dark:text-[#F59E0B] hover:underline'
                            : 'text-[#2563EB] dark:text-[#60A5FA] hover:underline'
                        }`}
                      >
                        {translatingDesc ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Languages className="w-3 h-3" />
                        )}
                        <span>{translatingDesc ? 'Translating...' : 'Translate to English'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        if (!draft.description) return;
                        try {
                          await navigator.clipboard.writeText(draft.description);
                          setCopiedDesc(true);
                          setTimeout(() => setCopiedDesc(false), 1600);
                        } catch {}
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      {copiedDesc ? (
                        <>
                          <Check className="w-3 h-3 text-[#16A34A] dark:text-[#22C55E]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <textarea
                  rows={6}
                  disabled={isRunning}
                  value={draft.description}
                  onChange={(e) => {
                    setTranslateDescError(null);
                    setDraft((p) => ({ ...p, description: e.target.value }));
                  }}
                  className={`w-full p-2.5 bg-slate-50 dark:bg-[#0B0D12] border rounded-md font-mono text-[11px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6] ${
                    !descriptionSummaryText || descriptionHasCjk
                      ? 'border-amber-300 dark:border-amber-700/70'
                      : 'border-slate-300 dark:border-[#2A3042]'
                  }`}
                />
                {translateDescError && (
                  <p className="mt-1 text-[11px] text-[#DC2626] dark:text-[#F87171]">
                    {translateDescError}
                  </p>
                )}
              </div>

              {/* Compact 99-Tag Allowlist Picker */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    Allowlisted Genres ({draft.genres.length} / {MANGADOT_ALLOWED_TAGS.length})
                  </span>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() =>
                      setDraft((prev) => {
                        const rest = prev.genres.filter(
                          (g) =>
                            !MANGADOT_BASE_GENRES.includes(
                              g as (typeof MANGADOT_BASE_GENRES)[number]
                            )
                        );
                        return { ...prev, genres: [...MANGADOT_BASE_GENRES, ...rest] };
                      })
                    }
                    className="text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer"
                  >
                    Ensure Adult · Hentai · Doujinshi First
                  </button>
                </div>

                {draft.genres.length > 0 && (
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                    {draft.genres.join(' · ')}
                  </p>
                )}

                <input
                  type="text"
                  value={tagSearch}
                  onChange={(e) => setTagSearch(e.target.value)}
                  placeholder="Filter 99 official MangaDot genres..."
                  className={inputClass}
                />

                <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto pr-1">
                  {filteredAllowlist.map((tag) => {
                    const selected = draft.genres.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            genres: prev.genres.includes(tag)
                              ? prev.genres.filter((g) => g !== tag)
                              : [...prev.genres, tag],
                          }))
                        }
                        aria-pressed={selected}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                          selected
                            ? 'bg-[#2563EB] dark:bg-[#3B82F6] text-white border-[#2563EB] dark:border-[#3B82F6]'
                            : 'bg-slate-50 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2A3042] hover:bg-slate-100 dark:hover:bg-[#222736]'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MangaDot Duplicate Search Results (clickable to bind Existing ID) */}
      {dupeError && (
        <div className="text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded px-2.5 py-1.5">
          {dupeError}
        </div>
      )}
      {dupeMatches !== null && (
        <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230] space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            <span>MangaDot Search Matches ({dupeMatches.length})</span>
            <button
              type="button"
              onClick={() => setDupeMatches(null)}
              className="hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          {dupeMatches.length === 0 ? (
            <p className="text-xs text-[#16A34A] dark:text-[#22C55E]">
              No existing title matched — safe to create a new entry.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
              {dupeMatches.slice(0, 5).map((m) => (
                <li key={String(m.id)} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="text-slate-800 dark:text-slate-200 truncate">
                    <span className="font-mono text-slate-400 mr-1.5">#{m.id}</span>
                    {m.title}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setTargetMode('existing-id');
                        setExistingMangaId(String(m.id));
                        setDupeMatches(null);
                      }}
                      className="px-2 py-0.5 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] bg-blue-50 dark:bg-[#192338] hover:bg-blue-100 dark:hover:bg-[#1F2C47] rounded cursor-pointer whitespace-nowrap"
                    >
                      Use #{m.id}
                    </button>
                    {isSafeHttpUrl(m.url) && (
                      <a
                        href={m.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );

  const chapterQueueSection = (
    <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-[#242938]">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 tabular-nums">
            2. Chapter Acquisition &amp; Stitching Queue ({chapters.length})
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Sources: nhentai · E-Hentai · ASMHentai · Hitomi.la · Local CBZ — reorder, edit, or merge
            multiple galleries into 1 chapter.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(missingChaptersCount > 0 || showMissingChaptersOnly) && (
            <button
              type="button"
              aria-pressed={showMissingChaptersOnly}
              onClick={() => setShowMissingChaptersOnly((prev) => !prev)}
              className={`h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium rounded border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                showMissingChaptersOnly
                  ? 'bg-[#D97706] border-[#D97706] text-white'
                  : 'bg-amber-50 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800/70 text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/55'
              }`}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>Missing Info ({missingChaptersCount})</span>
            </button>
          )}

          {selectedChapterIds.length >= 2 && (
            <button
              type="button"
              disabled={isRunning}
              onClick={handleMergeSelectedChapters}
              className="h-7 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] rounded transition-colors whitespace-nowrap cursor-pointer"
            >
              <GitMerge className="w-3.5 h-3.5" />
              <span>Merge {selectedChapterIds.length} into 1 Chapter</span>
            </button>
          )}

          {chapters.length > 1 && (
            <button
              type="button"
              disabled={isRunning}
              onClick={handleAutoNumber}
              className="h-7 px-2 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded transition-colors whitespace-nowrap cursor-pointer"
            >
              Auto-Number 1..N
            </button>
          )}

          <button
            type="button"
            disabled={isRunning}
            onClick={handleAddBlankChapter}
            className="h-7 inline-flex items-center gap-1 px-2 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Add Chapter</span>
          </button>
        </div>
      </div>

      {/* Acquisition Intake Bar (URLs + CBZ Drop) */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
        <form onSubmit={handleProbeIntakeUrls} className="md:col-span-8 flex flex-col gap-1.5">
          <div className="flex gap-2">
            <textarea
              rows={2}
              disabled={isRunning}
              value={intakeUrlsText}
              onChange={(e) => setIntakeUrlsText(e.target.value)}
              placeholder="Paste nhentai, E-Hentai, ASMHentai, or Hitomi.la URLs (one per line)..."
              aria-label="Paste gallery URLs to acquire"
              className="flex-1 p-2 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded-md font-mono text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0E1118] focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
            />
            <button
              type="submit"
              disabled={probingUrls || !intakeUrlsText.trim() || isRunning}
              className="px-3 inline-flex flex-col items-center justify-center gap-1 bg-slate-900 dark:bg-[#222736] hover:bg-slate-800 dark:hover:bg-[#2B3245] disabled:opacity-40 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              {probingUrls ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Link2 className="w-3.5 h-3.5" />
              )}
              <span>{probingUrls ? 'Probing' : 'Probe & Add'}</span>
            </button>
          </div>
        </form>

        {/* Local CBZ Drop Box */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (isRunning) return;
            const file = e.dataTransfer.files?.[0] ?? null;
            if (file) void handleStageCbzFile(file);
          }}
          className="md:col-span-4 border border-dashed border-slate-300 dark:border-[#2A3042] rounded-md bg-slate-50 dark:bg-[#0B0D12] p-2.5 flex flex-col justify-between gap-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={stagingCbz || isRunning}
              onClick={() => cbzInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-[#2563EB] dark:hover:text-[#60A5FA] cursor-pointer disabled:opacity-40"
            >
              {stagingCbz ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileArchive className="w-3.5 h-3.5" />
              )}
              <span>{stagingCbz ? 'Staging CBZ...' : 'Drop or Upload .cbz / .zip'}</span>
            </button>
            <input
              ref={cbzInputRef}
              type="file"
              accept=".cbz,.zip,application/zip"
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                if (picked) void handleStageCbzFile(picked);
                e.target.value = '';
              }}
              className="hidden"
            />
          </div>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={splitCbzChapters}
              onChange={(e) => setSplitCbzChapters(e.target.checked)}
              className="rounded border-slate-300 dark:border-[#2A3042] text-[#2563EB]"
            />
            <span>Auto-split multi-chapter CBZ</span>
          </label>
        </div>
      </div>

      {/* Hidden per-row CBZ file input */}
      <input
        ref={rowCbzInputRef}
        type="file"
        accept=".cbz,.zip,application/zip"
        onChange={(e) => {
          const picked = e.target.files?.[0] ?? null;
          if (picked && rowCbzTargetChapterId) {
            void handleStageCbzFile(picked, rowCbzTargetChapterId);
          }
          e.target.value = '';
        }}
        className="hidden"
      />

      {intakeError && (
        <div
          role="alert"
          className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-2.5 py-2"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{intakeError}</span>
        </div>
      )}

      {/* Language Filter Toggles & Multi-Language Summary Bar */}
      {chapters.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-slate-50/90 dark:bg-[#0E1118] border border-slate-200/80 dark:border-[#222736] rounded-md text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-0.5">
              <Languages className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>Language Filter:</span>
            </span>

            <button
              type="button"
              aria-pressed={chapterLanguageFilter === 'all'}
              onClick={() => setChapterLanguageFilter('all')}
              className={`h-6 px-2 inline-flex items-center gap-1 text-[11px] font-medium rounded border transition-colors cursor-pointer tabular-nums ${
                chapterLanguageFilter === 'all'
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                  : 'bg-white dark:bg-[#151924] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] hover:bg-slate-100 dark:hover:bg-[#1C2130]'
              }`}
            >
              <span>All Languages</span>
              <span className="opacity-75">({chapters.length})</span>
            </button>

            {chapterLanguageCounts.map((langItem) => {
              const active = chapterLanguageFilter === langItem.code;
              return (
                <button
                  key={langItem.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setChapterLanguageFilter((prev) =>
                      prev === langItem.code ? 'all' : langItem.code
                    )
                  }
                  className={`h-6 px-2 inline-flex items-center gap-1 text-[11px] font-semibold rounded border transition-colors cursor-pointer tabular-nums ${
                    active
                      ? 'bg-[#2563EB] dark:bg-[#3B82F6] text-white border-[#2563EB] dark:border-[#3B82F6]'
                      : `${langItem.meta.badgeClass} hover:opacity-90`
                  }`}
                >
                  <span>
                    {langItem.label} · {langItem.fullName}
                  </span>
                  <span className="opacity-80">({langItem.count})</span>
                </button>
              );
            })}
          </div>

          {chapterLanguageCounts.length > 1 &&
            chapterLanguageFilter !== 'all' &&
            !isRunning && (
              <button
                type="button"
                onClick={() => handleKeepOnlyLanguage(chapterLanguageFilter)}
                className="h-6 px-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] dark:text-[#93C5FD] bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 border border-blue-200 dark:border-blue-800/70 rounded transition-colors cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3 h-3" />
                <span>
                  Keep Only {chapterLanguageFilter.toUpperCase()} Chapters
                </span>
              </button>
            )}
        </div>
      )}

      {/* Editable Chapter Queue Table */}
      {chapters.length === 0 ? (
        <div className="py-6 text-center border border-dashed border-slate-200 dark:border-[#242938] rounded-md">
          <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
            No chapters queued yet
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            Paste nhentai, E-Hentai, ASMHentai, or Hitomi.la URLs above, or drop a local .cbz archive.
          </p>
        </div>
      ) : displayedChapters.length === 0 ? (
        <div className="py-6 text-center border border-dashed border-slate-200 dark:border-[#242938] rounded-md space-y-1.5">
          <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
            No chapters match the active filter
          </p>
          <button
            type="button"
            onClick={() => {
              setShowMissingChaptersOnly(false);
              setChapterLanguageFilter('all');
            }}
            className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer"
          >
            Show all {chapters.length} chapters
          </button>
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-[#1D2230] border border-slate-200 dark:border-[#242938] rounded-md overflow-hidden">
          {displayedChapters.map((ch) => {
            const realIdx = chapters.findIndex((c) => c.id === ch.id);
            const isSelected = selectedChapterIds.includes(ch.id);
            const totalPages = ch.segments.reduce((acc, s) => acc + (s.pageCount || 0), 0);
            const hasSources = ch.segments.length > 0;
            const isAttaching = attachingChapterId === ch.id;
            const langMeta = getLanguageBadgeMeta(ch.language);
            const isCompilation00 =
              ch.chapterNumber.trim() === '00' ||
              ch.title.trim().toUpperCase() === 'COMPLETE EDITION';
            const siblingLangs =
              siblingLanguagesByChapterNumber.get(ch.chapterNumber.trim() || '?') ?? [];

            return (
              <div
                key={ch.id}
                className={`p-2.5 space-y-2 transition-colors ${
                  isSelected
                    ? 'bg-blue-50/50 dark:bg-[#172236]'
                    : 'bg-white dark:bg-[#12151E] hover:bg-slate-50/70 dark:hover:bg-[#161A24]'
                }`}
              >
                {/* Row 1: Selection, Reorder, Inline Ch/Vol/Title/Lang Badge & Selector, Delete */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="checkbox"
                    aria-label={`Select chapter ${ch.chapterNumber} (${langMeta.short}) for merging`}
                    checked={isSelected}
                    disabled={isRunning}
                    onChange={() => toggleChapterSelect(ch.id)}
                    className="rounded border-slate-300 dark:border-[#2A3042] text-[#2563EB] cursor-pointer"
                  />

                  <div className="inline-flex items-center">
                    <button
                      type="button"
                      disabled={realIdx <= 0 || isRunning}
                      onClick={() => moveChapter(realIdx, -1)}
                      aria-label="Move chapter up"
                      className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={realIdx === chapters.length - 1 || isRunning}
                      onClick={() => moveChapter(realIdx, 1)}
                      aria-label="Move chapter down"
                      className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <input
                    type="text"
                    disabled={isRunning}
                    value={ch.chapterNumber}
                    onChange={(e) => updateChapterField(ch.id, 'chapterNumber', e.target.value)}
                    aria-label="Chapter number"
                    title="Chapter number (00 for COMPLETE EDITION compilations)"
                    placeholder="Ch."
                    className={`w-14 h-7 px-1.5 bg-slate-50 dark:bg-[#0B0D12] border rounded font-mono text-xs text-center text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#2563EB] ${
                      !ch.chapterNumber.trim()
                        ? 'border-red-300 dark:border-red-800/70'
                        : isCompilation00
                          ? 'border-purple-400 dark:border-purple-700 font-semibold'
                          : 'border-slate-300 dark:border-[#2A3042]'
                    }`}
                  />

                  {/* Prominent Language Indicator Badge next to Chapter Number */}
                  <span
                    title={`Chapter ${ch.chapterNumber || '?'} language: ${langMeta.fullName} (${langMeta.short})`}
                    className={`h-7 px-2 inline-flex items-center gap-1 text-[11px] font-semibold rounded border shrink-0 tabular-nums ${langMeta.badgeClass}`}
                  >
                    <Languages className="w-3 h-3 shrink-0" />
                    <span>
                      {langMeta.short} · {langMeta.fullName}
                    </span>
                  </span>

                  {isCompilation00 && (
                    <span
                      title="Compilation / Omnibus release numbered 00 — COMPLETE EDITION"
                      className="h-7 px-2 inline-flex items-center text-[10px] font-semibold uppercase tracking-wide rounded border bg-purple-50 dark:bg-purple-950/45 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/70 shrink-0"
                    >
                      00 · Complete Edition
                    </span>
                  )}

                  {siblingLangs.length > 1 && (
                    <span
                      title={`Chapter ${ch.chapterNumber} has ${siblingLangs.length} language versions (${siblingLangs.map((l) => l.toUpperCase()).join(', ')})`}
                      className="h-7 px-1.5 inline-flex items-center text-[10px] font-medium rounded border bg-slate-100 dark:bg-[#181C27] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#262C3D] shrink-0 tabular-nums"
                    >
                      {siblingLangs.map((l) => l.toUpperCase()).join('/')}
                    </span>
                  )}

                  <input
                    type="text"
                    disabled={isRunning}
                    value={ch.volume}
                    onChange={(e) => updateChapterField(ch.id, 'volume', e.target.value)}
                    aria-label="Volume number"
                    title="Volume (optional)"
                    placeholder="Vol."
                    className="w-12 h-7 px-1.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded font-mono text-xs text-center text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-[#2563EB]"
                  />

                  <input
                    type="text"
                    disabled={isRunning}
                    value={ch.title}
                    onChange={(e) => updateChapterField(ch.id, 'title', e.target.value)}
                    aria-label="Chapter title"
                    placeholder="Chapter title"
                    className="flex-1 min-w-[140px] h-7 px-2 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
                  />

                  <select
                    disabled={isRunning}
                    value={ch.language}
                    onChange={(e) => updateChapterField(ch.id, 'language', e.target.value)}
                    aria-label="Chapter language"
                    className="h-7 px-1.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded font-mono text-[11px] text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB]"
                  >
                    {LANGUAGE_OPTIONS.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label} ({l.fullName})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => removeChapter(ch.id)}
                    aria-label={`Remove chapter ${ch.chapterNumber}`}
                    className="p-1 text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171] disabled:opacity-30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Row 2: Chapter Source (directly beneath chapter information) */}
                <div className="pl-6 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-medium shrink-0">
                      <Link2 className="w-3 h-3 text-slate-400 shrink-0" />
                      <span>Source</span>
                    </span>
                    {!hasSources ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[#D97706] dark:text-[#F59E0B]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>No acquirable source attached — attach gallery URL or CBZ</span>
                      </span>
                    ) : (
                      <>
                        {ch.segments.length > 1 && (
                          <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA] tabular-nums">
                            Stitched ({ch.segments.length} sources · {totalPages > 0 ? `${totalPages}p` : 'auto'})
                          </span>
                        )}
                        {ch.segments.map((seg, sIdx) => (
                          <span
                            key={seg.id}
                            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 font-mono"
                          >
                            {sIdx > 0 && <span className="text-slate-400">+</span>}
                            {seg.sourceUrl && isSafeHttpUrl(seg.sourceUrl) ? (
                              <a
                                href={seg.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={seg.sourceUrl}
                                className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                              >
                                <span className="font-sans font-medium">
                                  {SOURCE_DISPLAY_LABELS[seg.sourceType]}
                                </span>
                                <span className="truncate max-w-[150px]">{seg.sourceId}</span>
                                <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                              </a>
                            ) : (
                              <>
                                <span className="font-sans font-medium text-slate-800 dark:text-slate-200">
                                  {SOURCE_DISPLAY_LABELS[seg.sourceType]}
                                </span>
                                <span className="text-slate-500 dark:text-slate-400 truncate max-w-[150px]">
                                  {seg.sourceId}
                                </span>
                              </>
                            )}
                            {seg.pageRange ? (
                              <span className="px-1 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-[10px] font-mono tabular-nums">
                                p.{seg.pageRange.startPage}–{seg.pageRange.endPage}
                              </span>
                            ) : null}
                            {seg.pageCount ? (
                              <span className="text-slate-400 tabular-nums">({seg.pageCount}p)</span>
                            ) : null}
                            {!isRunning && (
                              <button
                                type="button"
                                onClick={() => removeSegment(ch.id, seg.id)}
                                title="Remove source segment"
                                className="text-slate-400 hover:text-[#DC2626] dark:hover:text-[#F87171] cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </span>
                        ))}
                      </>
                    )}
                  </div>

                  {!isRunning && (
                    <div className="flex items-center gap-2 shrink-0">
                      {ch.segments.length >= 1 &&
                        (ch.segments[0].sourceUrl ||
                          ch.segments[0].cbzToken ||
                          (ch.segments[0].pageCount ?? 0) > 0) && (
                          <button
                            type="button"
                            onClick={() => setSplitModalState({ chapterId: ch.id })}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer whitespace-nowrap"
                            title="Split this chapter by manual Start → End page ranges and assign new chapter numbers (original is kept as backup)"
                          >
                            <Scissors className="w-3 h-3" />
                            <span>Split Chapter</span>
                          </button>
                        )}
                      {ch.segments.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleUnmergeChapter(ch.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                        >
                          <Split className="w-3 h-3" />
                          <span>Unmerge</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAttachingChapterId(isAttaching ? null : ch.id);
                          setAttachUrlInput('');
                          setAttachError(null);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        <Link2 className="w-3 h-3" />
                        <span>{hasSources ? '+ Stitch URL' : 'Attach URL'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRowCbzTargetChapterId(ch.id);
                          rowCbzInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        <FileArchive className="w-3 h-3" />
                        <span>+ CBZ</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Inline URL Attach Mini-Bar (directly beneath Chapter Source) */}
                {isAttaching && !isRunning && (
                  <div className="pl-6 pt-0.5 space-y-1">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={attachUrlInput}
                        onChange={(e) => setAttachUrlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleAttachUrlToChapter(ch.id);
                          }
                        }}
                        placeholder="Paste nhentai, E-Hentai, ASMHentai, or Hitomi.la URL..."
                        className="flex-1 h-7 px-2 bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded font-mono text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
                      />
                      <button
                        type="button"
                        disabled={attachingBusy || !attachUrlInput.trim()}
                        onClick={() => void handleAttachUrlToChapter(ch.id)}
                        className="h-7 px-2.5 text-[11px] font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 rounded cursor-pointer whitespace-nowrap"
                      >
                        {attachingBusy ? 'Probing...' : 'Attach'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAttachingChapterId(null)}
                        className="h-7 px-2 text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    {attachError && (
                      <p className="text-[11px] text-[#DC2626] dark:text-[#F87171]">{attachError}</p>
                    )}
                  </div>
                )}

                {/* Row 3: Per-Chapter Scanlator Credit & Inference Provenance */}
                {(() => {
                  const hasScanlator = Boolean(ch.scanlationGroup.trim());
                  const isRawJp = ch.language === 'ja';
                  const provenanceLabel = hasScanlator
                    ? formatScanlatorSourceLabel(ch.scanlatorSource)
                    : '';
                  const altCandidates = (ch.scanlatorCandidates ?? [])
                    .filter(
                      (cand) =>
                        cand.name.trim().toLowerCase() !==
                        ch.scanlationGroup.trim().toLowerCase()
                    )
                    .slice(0, 3);

                  return (
                    <div className="pl-6 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px]">
                      <div className="inline-flex items-center gap-1.5">
                        <Users className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="text-slate-500 dark:text-slate-400 font-medium">
                          Scanlator
                        </span>
                        <input
                          type="text"
                          disabled={isRunning}
                          value={ch.scanlationGroup}
                          onChange={(e) =>
                            updateChapterField(ch.id, 'scanlationGroup', e.target.value)
                          }
                          aria-label={`Scanlator for chapter ${ch.chapterNumber}`}
                          placeholder={isRawJp ? 'Raw / Original' : 'Unknown scanlator...'}
                          className={`w-44 sm:w-52 h-6 px-2 bg-slate-50 dark:bg-[#0B0D12] border rounded text-[11px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB] ${
                            !hasScanlator && !isRawJp
                              ? 'border-amber-300 dark:border-amber-700/70'
                              : 'border-slate-300 dark:border-[#2A3042]'
                          }`}
                        />
                      </div>

                      {hasScanlator ? (
                        <div className="inline-flex items-center gap-2">
                          {provenanceLabel && (
                            <span className="text-slate-500 dark:text-slate-400">
                              {provenanceLabel}
                            </span>
                          )}
                          {chapters.length > 1 && !isRunning && (
                            <button
                              type="button"
                              onClick={() => applyScanlatorToAll(ch.scanlationGroup)}
                              className="text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline cursor-pointer whitespace-nowrap"
                            >
                              Apply to all
                            </button>
                          )}
                        </div>
                      ) : isRawJp ? (
                        <span className="text-slate-400 dark:text-slate-500">
                          Raw / Original
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[#D97706] dark:text-[#F59E0B]">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>Needs scanlator</span>
                        </span>
                      )}

                      {altCandidates.length > 0 && !isRunning && (
                        <div className="inline-flex flex-wrap items-center gap-1.5">
                          <span className="text-slate-400 dark:text-slate-500">Suggestions:</span>
                          {altCandidates.map((cand) => (
                            <button
                              key={`${cand.name}:${cand.source}`}
                              type="button"
                              onClick={() => pickScanlatorCandidate(ch.id, cand)}
                              title={`Use ${cand.name} (${formatScanlatorSourceLabel(cand.source)})`}
                              className="px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-blue-50 dark:hover:bg-[#192338] hover:text-[#2563EB] dark:hover:text-[#60A5FA] border border-slate-200 dark:border-[#262C3D] rounded transition-colors cursor-pointer"
                            >
                              {cand.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {/* Dedicated Separate Section: Chapter Splits & Original Backups (with Revert) */}
      {splitBackups.length > 0 && (
        <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-[#242938] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Archive className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
              <h4 className="text-xs font-semibold text-slate-800 dark:text-[#F1F5F9]">
                Chapter Splits &amp; Backups
              </h4>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                · {splitBackups.length} original{splitBackups.length === 1 ? '' : 's'} preserved
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Original chapters are excluded from upload until reverted
            </span>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-[#242938] rounded-md border border-slate-200 dark:border-[#242938] bg-slate-50/70 dark:bg-[#0E1119] overflow-hidden">
            {splitBackups.map((backup) => {
              const orig = backup.originalChapter;
              const origPages = orig.segments.reduce((sum, s) => sum + (s.pageCount || 0), 0);
              const activeChildren = chapters.filter((c) => backup.splitChapterIds.includes(c.id));

              return (
                <div
                  key={backup.id}
                  className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-semibold text-slate-900 dark:text-[#F1F5F9] tabular-nums">
                        Backup Ch. {orig.chapterNumber || '?'}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">
                        ·
                      </span>
                      <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                        {orig.title || backup.sourceLabel}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">
                        ·
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {orig.language.toUpperCase()}
                        {origPages > 0 ? ` · ${origPages}p` : ''}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Split into{' '}
                      {activeChildren.length > 0
                        ? activeChildren
                            .map((c) => {
                              const pr = c.segments[0]?.pageRange;
                              return `Ch. ${c.chapterNumber}${pr ? ` (p.${pr.startPage}-${pr.endPage})` : ''}`;
                            })
                            .join(', ')
                        : `${backup.proposals.length} range(s) (children modified/removed)`}
                    </p>
                  </div>

                  {!isRunning && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSplitModalState({ backupId: backup.id })}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-[#262C3D] bg-white dark:bg-[#171B26] text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Scissors className="w-3 h-3" />
                        <span>Edit Split</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRevertChapterSplit(backup.id)}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-[11px] font-medium text-[#B45309] dark:text-[#FBBF24] hover:bg-amber-100 dark:hover:bg-amber-950/55 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Revert to Original</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );

  const executionRail = (
    <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4 space-y-3.5">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#242938]">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
          3. Publish to MangaDot
        </h3>
        <span
          className={`text-xs font-medium tabular-nums ${
            readiness.canLaunch
              ? 'text-[#16A34A] dark:text-[#22C55E]'
              : 'text-[#D97706] dark:text-[#F59E0B]'
          }`}
        >
          {readiness.sourcedChapters}/{readiness.totalChapters} ch ready
        </span>
      </div>

      {/* Live Readiness Checklist */}
      <ul className="divide-y divide-slate-100 dark:divide-[#1D2230] text-xs">
        <ReadinessItem
          status={readiness.targetOk ? 'pass' : 'fail'}
          label={targetMode === 'existing-id' ? 'Target Manga ID' : 'Entry Title'}
          detail={
            targetMode === 'existing-id'
              ? readiness.targetOk
                ? `#${existingMangaId.trim()}`
                : 'Enter Manga ID'
              : readiness.targetOk
                ? 'Ready'
                : 'Required'
          }
        />

        {targetMode === 'create-new' && (
          <>
            <ReadinessItem
              status={readiness.coverOk ? 'pass' : 'fail'}
              label="Cover Image"
              detail={localCover ? 'Local upload' : readiness.coverOk ? 'HTTPS URL' : 'Required'}
            />
            <ReadinessItem
              status={
                !descriptionSummaryText
                  ? 'warn'
                  : descriptionHasCjk
                    ? 'warn'
                    : 'pass'
              }
              label="Description"
              detail={
                !descriptionSummaryText
                  ? 'Missing'
                  : descriptionHasCjk
                    ? 'Japanese text'
                    : 'English ready'
              }
            />
            <ReadinessItem
              status={creatorsMissing ? 'warn' : 'pass'}
              label="Authors / Artists"
              detail={creatorsMissing ? 'Missing' : 'Assigned'}
            />
            <ReadinessItem
              status={readiness.genresOk ? 'pass' : 'fail'}
              label="Allowlisted Genres"
              detail={readiness.genresOk ? `${draft.genres.length} selected` : 'Required'}
            />
          </>
        )}

        <ReadinessItem
          status={
            readiness.totalChapters === 0
              ? 'fail'
              : readiness.allChaptersSourced
                ? 'pass'
                : 'warn'
          }
          label="Chapter Sources"
          detail={
            readiness.totalChapters === 0
              ? 'Queue ≥ 1 chapter'
              : `${readiness.sourcedChapters}/${readiness.totalChapters} sourced${
                  readiness.totalEstimatedPages > 0 ? ` · ~${readiness.totalEstimatedPages}p` : ''
                }`
          }
        />

        <ReadinessItem
          status={
            readiness.totalChapters === 0
              ? 'idle'
              : readiness.needsScanlatorCount === 0
                ? 'pass'
                : 'warn'
          }
          label="Chapter Scanlators"
          detail={
            readiness.totalChapters === 0
              ? '—'
              : readiness.needsScanlatorCount === 0
                ? 'All assigned'
                : `${readiness.needsScanlatorCount} need review`
          }
        />

        <ReadinessItem
          status={
            trimmedUploadToken
              ? 'pass'
              : !statusInfo
                ? 'idle'
                : readiness.authReady
                  ? 'pass'
                  : 'warn'
          }
          label="MangaDot Auth"
          detail={
            trimmedUploadToken
              ? 'Session upload token'
              : !statusInfo
                ? 'Checking...'
                : statusInfo.authMode === 'upload-token'
                  ? 'Upload token'
                  : statusInfo.authMode === 'session-cookie'
                    ? 'Session cookie'
                    : 'Set MANGADOT_UPLOAD_TOKEN'
          }
        />
      </ul>

      {/* Optional Session MangaDot Upload Token */}
      <div className="pt-2.5 border-t border-slate-100 dark:border-[#1D2230] space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`mangadot-upload-token-${variant}`}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300"
          >
            <KeyRound className="w-3 h-3 text-slate-400 dark:text-slate-500" />
            <span>MangaDot Upload Token</span>
          </label>
          <a
            href="https://mangadot.net/settings/upload-tokens"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[10px] text-[#2563EB] dark:text-[#60A5FA] hover:underline"
          >
            <span>Get token</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
        </div>

        <div className="relative flex items-center">
          <input
            id={`mangadot-upload-token-${variant}`}
            type={showUploadToken ? 'text' : 'password'}
            value={effectiveUploadToken}
            onChange={(e) => handleUploadTokenChange(e.target.value)}
            disabled={isRunning}
            autoComplete="off"
            spellCheck={false}
            placeholder={
              statusInfo?.configured
                ? 'Using server token (optional override)'
                : 'Paste MangaDot upload token...'
            }
            className={`${inputClass} font-mono text-[11px] ${trimmedUploadToken ? 'pr-14' : 'pr-8'}`}
          />
          <div className="absolute right-1.5 flex items-center gap-0.5">
            {trimmedUploadToken && !isRunning && (
              <button
                type="button"
                onClick={() => handleUploadTokenChange('')}
                aria-label="Clear upload token"
                title="Clear upload token"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowUploadToken((prev) => !prev)}
              aria-label={showUploadToken ? 'Hide upload token' : 'Show upload token'}
              title={showUploadToken ? 'Hide upload token' : 'Show upload token'}
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
            >
              {showUploadToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <p className="text-[10px] leading-snug text-slate-500 dark:text-slate-400">
          Optional session override (held in memory only, never saved to browser storage). Leave blank to use server{' '}
          <span className="font-mono">MANGADOT_UPLOAD_TOKEN</span>.
        </p>
      </div>

      {statusInfo && (
        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 space-y-0.5 pt-1 border-t border-slate-100 dark:border-[#1D2230]">
          <div className="truncate">Entry: POST {statusInfo.createPath}</div>
          <div className="truncate">
            Batch: POST {statusInfo.batchInitPath || '/api/uploads/batch/init'}
          </div>
          <div className="truncate">
            Chapters: TUS 1.0.0 {statusInfo.chapterUploadPath || '/api/tus/'} (
            {statusInfo.chapterFileField || 'cbz-tus'})
          </div>
        </div>
      )}

      {launchError && (
        <div
          role="alert"
          className="flex items-start gap-2 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-2.5 py-2"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{launchError}</span>
        </div>
      )}

      {/* Concurrent Chapter Download Budget Dropdown */}
      <div className="pt-2 border-t border-slate-100 dark:border-[#1D2230] flex items-center justify-between gap-2">
        <label
          htmlFor={`chapter-concurrency-${variant}`}
          className="text-[11px] font-medium text-slate-700 dark:text-slate-300"
        >
          Chapter download concurrency
        </label>
        <select
          id={`chapter-concurrency-${variant}`}
          disabled={isRunning}
          value={chapterConcurrency}
          onChange={(e) => handleChapterConcurrencyChange(Number(e.target.value))}
          className="h-7 px-2 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#0B0D12] border border-slate-300 dark:border-[#2A3042] rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#2563EB] disabled:opacity-50"
        >
          {[1, 2, 4, 6, 8, 10, 15, 20].map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? 'chapter' : 'chapters'} at once{n === 10 ? ' (default)' : ''}
            </option>
          ))}
        </select>
      </div>

      {/* Primary Launch / Cancel / Retry Buttons */}
      <div className="flex flex-wrap gap-2">
        {!isRunning ? (
          <button
            type="button"
            disabled={launching || !readiness.canLaunch}
            onClick={handleStartPipeline}
            className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:bg-slate-200 dark:disabled:bg-[#1D2230] disabled:text-slate-400 dark:disabled:text-slate-500 text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            {launching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Starting Pipeline...</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>
                  {targetMode === 'existing-id'
                    ? `Upload ${chapters.length} ${chapters.length === 1 ? 'Chapter' : 'Chapters'} to #${existingMangaId.trim() || '?'}`
                    : `Create Entry & Upload ${chapters.length} ${chapters.length === 1 ? 'Chapter' : 'Chapters'}`}
                </span>
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleCancelJob}
            className="flex-1 h-10 px-4 inline-flex items-center justify-center gap-2 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Cancel Pipeline Run</span>
          </button>
        )}

        {hasRetryableChapters && (
          <button
            type="button"
            onClick={handleRetryFailed}
            className="h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181C27] hover:bg-slate-200 dark:hover:bg-[#222736] border border-slate-200 dark:border-[#242938] rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Retry Failed</span>
          </button>
        )}
      </div>

      {/* Live Execution Telemetry */}
      {activeJob && (
        <div className="pt-3 border-t border-slate-200 dark:border-[#242938] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Run Status:{' '}
              <span
                className={
                  activeJob.status === 'completed'
                    ? 'text-[#16A34A] dark:text-[#22C55E]'
                    : activeJob.status === 'running'
                      ? 'text-[#2563EB] dark:text-[#60A5FA]'
                      : activeJob.status === 'partial'
                        ? 'text-[#D97706] dark:text-[#F59E0B]'
                        : 'text-[#DC2626] dark:text-[#F87171]'
                }
              >
                {activeJob.status}
              </span>
            </span>

            {activeJob.mangaId && activeJob.mangaUrl && (
              <a
                href={activeJob.mangaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
              >
                <span>Manga #{activeJob.mangaId}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          {/* Entry Step Status */}
          <div className="flex items-center justify-between gap-2 text-xs py-1.5 px-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded">
            <span className="text-slate-700 dark:text-slate-300 font-medium">
              Entry: {activeJob.entryTitle}
            </span>
            <span
              className={`font-medium whitespace-nowrap ${
                activeJob.entryStage === 'created' || activeJob.entryStage === 'existing'
                  ? 'text-[#16A34A] dark:text-[#22C55E]'
                  : activeJob.entryStage === 'creating'
                    ? 'text-[#2563EB] dark:text-[#60A5FA]'
                    : activeJob.entryStage === 'failed'
                      ? 'text-[#DC2626] dark:text-[#F87171]'
                      : 'text-slate-500'
              }`}
            >
              {activeJob.entryStage === 'created'
                ? `Created #${activeJob.mangaId}`
                : activeJob.entryStage === 'existing'
                  ? `Existing #${activeJob.mangaId}`
                  : activeJob.entryStage}
            </span>
          </div>

          {activeJob.entryError && (
            <p className="text-[11px] text-[#DC2626] dark:text-[#F87171]">{activeJob.entryError}</p>
          )}

          {/* Per-Chapter Live Progress */}
          <div className="divide-y divide-slate-100 dark:divide-[#1D2230] border border-slate-200 dark:border-[#242938] rounded overflow-hidden">
            {activeJob.chapters.map((ch) => {
              const pct =
                ch.stage === 'uploaded'
                  ? 100
                  : ch.totalPages > 0
                    ? Math.min(99, Math.round((ch.pagesAcquired / ch.totalPages) * 100))
                    : ch.stage === 'stitching' || ch.stage === 'uploading'
                      ? 95
                      : 0;

              return (
                <div key={ch.chapterId} className="p-2 bg-white dark:bg-[#12151E] space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      <span className="font-mono text-slate-400 mr-1.5 tabular-nums">
                        Ch.{ch.chapterNumber}
                      </span>
                      {ch.title}
                    </span>

                    <div className="flex items-center gap-2 shrink-0 tabular-nums text-[11px]">
                      {ch.stage === 'acquiring' && (
                        <span className="text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>
                            Acquiring {ch.pagesAcquired}/{ch.totalPages || '?'}
                          </span>
                        </span>
                      )}
                      {ch.stage === 'stitching' && (
                        <span className="text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Stitching</span>
                        </span>
                      )}
                      {ch.stage === 'uploading' && (
                        <span className="text-[#2563EB] dark:text-[#60A5FA] inline-flex items-center gap-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Uploading {formatBytes(ch.bytesUploaded)}</span>
                        </span>
                      )}
                      {ch.stage === 'uploaded' && (
                        <span className="text-[#16A34A] dark:text-[#22C55E] font-medium inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>
                            Uploaded ({ch.totalPages}p · {formatBytes(ch.bytesUploaded)})
                          </span>
                          {ch.uploadedChapterUrl && isSafeHttpUrl(ch.uploadedChapterUrl) && (
                            <a
                              href={ch.uploadedChapterUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#2563EB] dark:text-[#60A5FA] hover:underline ml-1"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </span>
                      )}
                      {ch.stage === 'failed' && (
                        <span className="text-[#DC2626] dark:text-[#F87171] font-medium">
                          Failed
                        </span>
                      )}
                      {ch.stage === 'queued' && (
                        <span className="text-slate-400">Queued</span>
                      )}
                      {ch.stage === 'cancelled' && (
                        <span className="text-slate-400">Cancelled</span>
                      )}
                    </div>
                  </div>

                  {(ch.stage === 'acquiring' ||
                    ch.stage === 'stitching' ||
                    ch.stage === 'uploading') && (
                    <div className="w-full h-1 bg-slate-100 dark:bg-[#1D2230] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-200"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}

                  {ch.error && (
                    <p className="text-[11px] text-[#DC2626] dark:text-[#F87171] leading-snug">
                      {ch.error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );

  const splitModalTarget: CompilationSplitTarget | null = useMemo(() => {
    if (!splitModalState) return null;

    const editingBackup = splitModalState.backupId
      ? splitBackups.find((b) => b.id === splitModalState.backupId)
      : undefined;
    const ch = editingBackup
      ? editingBackup.originalChapter
      : splitModalState.chapterId
        ? chapters.find((c) => c.id === splitModalState.chapterId)
        : undefined;
    const seg = ch?.segments[0];
    if (!ch || !seg) return null;

    const siblingPageCounts = chapters
      .filter(
        (other) =>
          other.id !== ch.id &&
          !(editingBackup && editingBackup.splitChapterIds.includes(other.id)) &&
          !/^(?:0|00)$/.test(other.chapterNumber.trim()) &&
          other.segments.reduce((s, x) => s + (x.pageCount || 0), 0) > 0
      )
      .map((other) => ({
        chapterNumber: other.chapterNumber,
        title: other.title,
        pageCount: other.segments.reduce((s, x) => s + (x.pageCount || 0), 0),
      }));

    return {
      label: ch.title || seg.title || `Ch. ${ch.chapterNumber}`,
      baseChapterNumber: ch.chapterNumber,
      cbzToken: seg.cbzToken,
      sourceUrl: seg.sourceUrl,
      totalPagesHint: seg.pageCount,
      sourceTypeHint: seg.sourceType,
      seriesChapterPageCounts: siblingPageCounts.length >= 2 ? siblingPageCounts : undefined,
      initialProposals: editingBackup?.proposals,
      isEditingExistingSplit: Boolean(editingBackup),
    };
  }, [splitModalState, chapters, splitBackups]);

  const handleApproveChapterSplit = (proposals: SplitProposalItem[]) => {
    if (!splitModalState) return;
    const editingBackup = splitModalState.backupId
      ? splitBackups.find((b) => b.id === splitModalState.backupId)
      : undefined;
    const sourceChapter = editingBackup
      ? editingBackup.originalChapter
      : splitModalState.chapterId
        ? chapters.find((c) => c.id === splitModalState.chapterId)
        : undefined;

    if (!sourceChapter) {
      setSplitModalState(null);
      return;
    }

    const applied = applyUniversalChapterSplit({
      chapters,
      splitBackups,
      sourceChapter,
      proposals,
      existingBackupId: editingBackup?.id,
    });
    setChapters(applied.chapters);
    setSplitBackups(applied.splitBackups);
    setSplitModalState(null);
  };

  const handleRevertChapterSplit = (backupId: string) => {
    const reverted = revertUniversalChapterSplit({
      chapters,
      splitBackups,
      backupId,
    });
    setChapters(reverted.chapters);
    setSplitBackups(reverted.splitBackups);
  };

  const splitModalElement = (
    <CompilationSplitModal
      target={splitModalTarget}
      onClose={() => setSplitModalState(null)}
      onApproveSplit={(proposals) => handleApproveChapterSplit(proposals)}
    />
  );

  if (variant === 'drawer') {
    return (
      <div className="space-y-4">
        {targetAndEntrySection}
        {chapterQueueSection}
        {executionRail}
        {splitModalElement}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-8 space-y-4">
        {targetAndEntrySection}
        {chapterQueueSection}
      </div>
      <div className="lg:col-span-4 lg:sticky lg:top-18">{executionRail}</div>
      {splitModalElement}
    </div>
  );
}

function ReadinessItem({
  status,
  label,
  detail,
}: {
  status: 'pass' | 'warn' | 'fail' | 'idle';
  label: string;
  detail: string;
}) {
  return (
    <li className="py-1.5 flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 min-w-0">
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
