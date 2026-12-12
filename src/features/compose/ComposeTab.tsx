import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileArchive,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CanonicalMetadata } from '../../core/types';
import { LANGUAGE_OPTIONS } from '../../modules/normalizers/LanguageCatalog';
import { applyUniversalChapterSplit } from '../../modules/pipeline/ChapterSplitManager';
import {
  auditWorkbenchMissingInfo,
  type MissingInfoKind,
} from '../../modules/pipeline/MissingInfoAuditor';
import {
  buildMangaDotDraftFromMetadata,
  createBlankMangaDotDraft,
  MANGADOT_COUNTRY_OPTIONS,
  MANGADOT_STATUS_OPTIONS,
  type MangaDotCountryOption,
  type MangaDotCreateDraft,
  type MangaDotStatusOption,
} from '../../modules/publishers/MangaDotTagMapper';
import type {
  AcquisitionProbeResult,
  InspectSplitResponse,
  MangaDotCreateResponse,
  MangaDotSearchMatch,
  PipelineChapterDraft,
  PipelineJobState,
  PipelineTargetMode,
  ResolveResponse,
  SplitProposalItem,
  StageCbzResponse,
} from '../../types/api';
import {
  CompilationSplitModal,
  type CompilationSplitTarget,
} from '../../components/CompilationSplitModal';
import type { LocalCoverState } from '../../components/MangaDotUploadWorkbench';
import { useWorkbench } from '../../state/WorkbenchContext';
import {
  deletePersistedDraft,
  loadPersistedDraft,
  savePersistedDraft,
} from '../../state/persistenceClient';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Input,
  Section,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
} from '../../ui';
import { PublishSummaryRail } from './PublishSummaryRail';
import { TagAllowlistPicker } from './TagAllowlistPicker';

export interface ComposeTabProps {
  tabId: string;
  draftKey: string;
  initialMetadata?: CanonicalMetadata | null;
  initialMetadataOnly?: boolean;
}

interface PersistedComposeState {
  draft: MangaDotCreateDraft;
  targetMode: PipelineTargetMode;
  existingMangaId: string;
  metadataOnly: boolean;
  chapters: PipelineChapterDraft[];
  resolveInput: string;
  updatedAt?: string;
}

function loadDraftFromStorage(draftKey: string): PersistedComposeState | null {
  try {
    const raw = localStorage.getItem(draftKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedComposeState>;
    if (!parsed || typeof parsed !== 'object' || !parsed.draft) return null;
    return {
      draft: parsed.draft,
      targetMode: parsed.targetMode === 'existing-id' ? 'existing-id' : 'create-new',
      existingMangaId: parsed.existingMangaId ?? '',
      metadataOnly: Boolean(parsed.metadataOnly),
      chapters: Array.isArray(parsed.chapters) ? parsed.chapters : [],
      resolveInput: parsed.resolveInput ?? '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    };
  } catch {
    return null;
  }
}

export const ComposeTab: React.FC<ComposeTabProps> = ({
  tabId,
  draftKey,
  initialMetadata,
  initialMetadataOnly = false,
}) => {
  const {
    uploadToken,
    mangaDotConnected,
    updateTab,
    upsertDraftDescriptor,
    removeDraftDescriptor,
    upsertJob,
    recordLookupEntry,
    setSettingsDialogOpen,
    pushToast,
  } = useWorkbench();

  const saved = useMemo(() => loadDraftFromStorage(draftKey), [draftKey]);

  const [resolveInput, setResolveInput] = useState(saved?.resolveInput ?? '');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [targetMode, setTargetMode] = useState<PipelineTargetMode>(
    saved?.targetMode ?? 'create-new'
  );
  const [existingMangaId, setExistingMangaId] = useState(saved?.existingMangaId ?? '');
  const [metadataOnly, setMetadataOnly] = useState(
    saved ? saved.metadataOnly : initialMetadataOnly
  );
  const [draft, setDraft] = useState<MangaDotCreateDraft>(() => {
    if (saved?.draft) return saved.draft;
    if (initialMetadata) return buildMangaDotDraftFromMetadata(initialMetadata).draft;
    return createBlankMangaDotDraft();
  });
  const [localCover, setLocalCover] = useState<LocalCoverState | null>(null);
  const [chapters, setChapters] = useState<PipelineChapterDraft[]>(saved?.chapters ?? []);

  // Duplicate search on MangaDot
  const [dupQuery, setDupQuery] = useState('');
  const [searchingDup, setSearchingDup] = useState(false);
  const [dupResults, setDupResults] = useState<MangaDotSearchMatch[]>([]);
  const [dupError, setDupError] = useState<string | null>(null);

  // Chapter probe & CBZ staging
  const [probeUrl, setProbeUrl] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [stagingCbz, setStagingCbz] = useState(false);

  // Publish state
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [createdReceipt, setCreatedReceipt] = useState<MangaDotCreateResponse | null>(null);
  const [activeJob, setActiveJob] = useState<PipelineJobState | null>(null);

  // Overlays & step refs
  const [splitTarget, setSplitTarget] = useState<{
    chapterId: string;
    target: CompilationSplitTarget;
  } | null>(null);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

  const step1Ref = useRef<HTMLDivElement | null>(null);
  const step2Ref = useRef<HTMLDivElement | null>(null);
  const step3Ref = useRef<HTMLDivElement | null>(null);
  const step4Ref = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const descInputRef = useRef<HTMLTextAreaElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const [remoteHydrated, setRemoteHydrated] = useState(Boolean(saved) || Boolean(initialMetadata));
  const remoteSaveTimerRef = useRef<number | null>(null);

  // Hydrate draft from IndexedDB / server workspace store on mount if missing locally or newer on server
  useEffect(() => {
    let cancelled = false;
    void loadPersistedDraft<Record<string, unknown>>(draftKey)
      .then((remoteRaw) => {
        if (cancelled) return;
        const remote = remoteRaw as Partial<PersistedComposeState> | null;
        if (remote && typeof remote === 'object' && remote.draft) {
          const localTs = saved?.updatedAt ? Date.parse(saved.updatedAt) || 0 : 0;
          const remoteTs = typeof remote.updatedAt === 'string' ? Date.parse(remote.updatedAt) || 0 : 0;
          if (!saved || (!initialMetadata && remoteTs > localTs)) {
            setDraft(remote.draft);
            setTargetMode(remote.targetMode === 'existing-id' ? 'existing-id' : 'create-new');
            setExistingMangaId(typeof remote.existingMangaId === 'string' ? remote.existingMangaId : '');
            setMetadataOnly(Boolean(remote.metadataOnly));
            setChapters(Array.isArray(remote.chapters) ? remote.chapters : []);
            setResolveInput(typeof remote.resolveInput === 'string' ? remote.resolveInput : '');
          }
        }
      })
      .finally(() => {
        if (!cancelled) setRemoteHydrated(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // Persist draft per-key (localStorage + IndexedDB + server store) & keep SidePanel Drafts index updated
  useEffect(() => {
    if (!remoteHydrated) return;
    const now = new Date().toISOString();
    const payload: PersistedComposeState = {
      draft,
      targetMode,
      existingMangaId,
      metadataOnly,
      chapters,
      resolveInput,
      updatedAt: now,
    };
    try {
      localStorage.setItem(draftKey, JSON.stringify(payload));
    } catch {
      // ignore quota
    }
    const label = draft.title.trim() || (metadataOnly ? 'New Entry (Metadata)' : 'New Draft');
    updateTab(tabId, { title: label });
    upsertDraftDescriptor({
      draftKey,
      title: label,
      chapterCount: chapters.length,
      metadataOnly,
      updatedAt: now,
    });

    if (remoteSaveTimerRef.current !== null) {
      window.clearTimeout(remoteSaveTimerRef.current);
    }
    remoteSaveTimerRef.current = window.setTimeout(() => {
      remoteSaveTimerRef.current = null;
      void savePersistedDraft(draftKey, payload as unknown as Record<string, unknown>);
    }, 450);

    return () => {
      if (remoteSaveTimerRef.current !== null) {
        window.clearTimeout(remoteSaveTimerRef.current);
        remoteSaveTimerRef.current = null;
      }
    };
  }, [
    chapters,
    draft,
    draftKey,
    existingMangaId,
    metadataOnly,
    remoteHydrated,
    resolveInput,
    tabId,
    targetMode,
    updateTab,
    upsertDraftDescriptor,
  ]);

  // Poll active pipeline job & sync with unified Jobs Dock
  useEffect(() => {
    if (!activeJob) return;
    const done = activeJob.chapters.filter((c) => c.stage === 'uploaded').length;
    const failed = activeJob.chapters.filter((c) => c.stage === 'failed').length;
    upsertJob({
      id: `pipeline:${activeJob.jobId}`,
      kind: 'pipeline',
      title: activeJob.entryTitle || draft.title || 'MangaDot Upload',
      ownerTabId: tabId,
      status:
        activeJob.status === 'running'
          ? 'running'
          : activeJob.status === 'completed'
            ? 'completed'
            : activeJob.status === 'partial'
              ? 'completed_with_errors'
              : activeJob.status === 'cancelled'
                ? 'cancelled'
                : 'failed',
      completedUnits: done + failed,
      totalUnits: Math.max(1, activeJob.chapters.length),
      currentStep: `${done}/${activeJob.chapters.length} chapters uploaded`,
      startedAt: activeJob.startedAt,
      finishedAt: activeJob.finishedAt,
      onCancel: activeJob.status === 'running' ? () => void handleCancelJob(activeJob.jobId) : undefined,
      onRetryFailed:
        activeJob.status !== 'running' && failed > 0
          ? () => void handleRetryJob(activeJob.jobId)
          : undefined,
    });
  }, [activeJob, draft.title, tabId, upsertJob]);

  useEffect(() => {
    if (!activeJob || activeJob.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/pipeline/jobs/${encodeURIComponent(activeJob.jobId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState };
        if (data.ok && data.job) setActiveJob(data.job);
      } catch {
        // transient
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeJob]);

  const handleResolveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveInput.trim()) return;
    setResolving(true);
    setResolveError(null);
    try {
      const res = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: resolveInput.trim() }),
      });
      const data = (await res.json()) as ResolveResponse & { error?: string };
      if (!res.ok || !data.metadata) {
        throw new Error(data.error || `Resolve failed (HTTP ${res.status})`);
      }
      setDraft(buildMangaDotDraftFromMetadata(data.metadata).draft);
      setDupQuery(data.metadata.title.display);
      recordLookupEntry(resolveInput.trim(), data);
      pushToast(`Resolved metadata for "${data.metadata.title.display}"`, { tone: 'ok' });
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Unable to resolve metadata.');
    } finally {
      setResolving(false);
    }
  };

  const handleSearchDuplicates = async () => {
    const q = (dupQuery || draft.title).trim();
    if (!q) return;
    setSearchingDup(true);
    setDupError(null);
    try {
      const res = await fetch(`/api/mangadot/search?q=${encodeURIComponent(q)}`);
      const data = (await res.json()) as {
        ok?: boolean;
        results?: MangaDotSearchMatch[];
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || 'MangaDot search failed.');
      setDupResults(data.results ?? []);
    } catch (err) {
      setDupError(err instanceof Error ? err.message : 'Unable to search MangaDot.');
    } finally {
      setSearchingDup(false);
    }
  };

  const handleProbeChapterUrl = async () => {
    const url = probeUrl.trim();
    if (!url) return;
    setProbing(true);
    setProbeError(null);
    try {
      const res = await fetch('/api/pipeline/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = (await res.json()) as AcquisitionProbeResult;
      if (!res.ok || !data.ok) throw new Error(data.error || 'Probe failed.');
      const nextNum = String(chapters.length + 1);
      const newChapter: PipelineChapterDraft = {
        id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        chapterNumber: nextNum,
        volume: '',
        title: data.title || `Chapter ${nextNum}`,
        language: data.language || 'en',
        scanlationGroup: data.inferredScanlator || '',
        scanlatorSource: data.inferredScanlator ? data.scanlatorSource : undefined,
        scanlatorCandidates: data.scanlatorCandidates ?? [],
        segments: [
          {
            id: `seg-${Date.now()}`,
            sourceType: data.sourceType ?? 'nhentai',
            sourceId: data.sourceId ?? url,
            sourceUrl: data.sourceUrl ?? url,
            title: data.title || '',
            rawTitle: data.rawTitle,
            coverUrl: data.coverUrl ?? undefined,
            pageCount: data.pageCount,
            language: data.language,
            inferredScanlator: data.inferredScanlator,
            scanlatorSource: data.scanlatorSource,
            scanlatorCandidates: data.scanlatorCandidates,
            probeStatus: 'ready',
          },
        ],
      };
      setChapters((prev) => [...prev, newChapter]);
      setProbeUrl('');
      pushToast(`Added chapter from ${data.sourceType ?? 'gallery'}`, { tone: 'ok' });
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Unable to probe gallery URL.');
    } finally {
      setProbing(false);
    }
  };

  const handleStageCbzFile = async (file: File) => {
    setStagingCbz(true);
    setProbeError(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/pipeline/stage-cbz', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        body: buf,
      });
      const data = (await res.json()) as StageCbzResponse;
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to stage local CBZ.');
      const additions: PipelineChapterDraft[] = data.chapters.map((c, idx) => ({
        id: `ch-cbz-${Date.now()}-${idx}`,
        chapterNumber: c.chapterNumber || String(chapters.length + idx + 1),
        volume: '',
        title: c.title || file.name.replace(/\.(cbz|zip)$/i, ''),
        language: 'en',
        scanlationGroup: c.inferredScanlator || '',
        scanlatorSource: c.inferredScanlator ? c.scanlatorSource : undefined,
        scanlatorCandidates: c.scanlatorCandidates ?? [],
        segments: [
          {
            id: `seg-cbz-${Date.now()}-${idx}`,
            sourceType: 'local-cbz',
            sourceId: `${c.cbzToken}:${c.cbzChapterIndex}`,
            cbzToken: c.cbzToken,
            cbzChapterIndex: c.cbzChapterIndex,
            title: c.title,
            pageCount: c.pageCount,
            probeStatus: 'ready',
          },
        ],
      }));
      setChapters((prev) => [...prev, ...additions]);
      pushToast(`Staged ${additions.length} chapter(s) from ${file.name}`, { tone: 'ok' });
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Unable to stage CBZ.');
    } finally {
      setStagingCbz(false);
    }
  };

  const handleCoverFileSelect = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setLocalCover({
        filename: file.name,
        mimeType: file.type || 'image/jpeg',
        dataBase64: base64,
        previewUrl: dataUrl,
        sizeBytes: file.size,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/pipeline/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
      });
      const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState };
      if (res.ok && data.job) setActiveJob(data.job);
    } catch {
      // ignore
    }
  };

  const handleRetryJob = async (jobId: string) => {
    try {
      const headers: Record<string, string> = {};
      if (uploadToken.trim()) headers['X-MangaDot-Upload-Token'] = uploadToken.trim();
      const res = await fetch(`/api/pipeline/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        headers,
      });
      const data = (await res.json()) as { ok?: boolean; job?: PipelineJobState };
      if (res.ok && data.job) setActiveJob(data.job);
    } catch {
      // ignore
    }
  };

  const sourcedChapters = useMemo(
    () =>
      chapters.filter((ch) =>
        ch.segments.some((s) => Boolean(s.sourceUrl?.trim() || s.cbzToken?.trim()))
      ),
    [chapters]
  );

  const estimatedPages = useMemo(
    () =>
      chapters.reduce(
        (sum, ch) => sum + ch.segments.reduce((s2, seg) => s2 + (seg.pageCount ?? 0), 0),
        0
      ),
    [chapters]
  );

  const missingReport = useMemo(
    () =>
      auditWorkbenchMissingInfo({
        draft,
        chapters: metadataOnly ? [] : chapters,
        hasLocalCover: Boolean(localCover),
        coverFailed: false,
        targetMode,
        existingMangaId,
      }),
    [chapters, draft, existingMangaId, localCover, metadataOnly, targetMode]
  );

  const blockReason = useMemo(() => {
    if (!mangaDotConnected) {
      return 'Connect MangaDot in Settings → Connections before publishing.';
    }
    if (targetMode === 'create-new' && !draft.title.trim()) {
      return 'Enter a title before creating an entry.';
    }
    if (targetMode === 'existing-id' && !existingMangaId.trim()) {
      return 'Enter an existing MangaDot ID to attach chapters.';
    }
    if (!metadataOnly && sourcedChapters.length === 0) {
      return 'Add at least one chapter with a gallery URL or local CBZ, or enable Metadata-only mode.';
    }
    return null;
  }, [draft.title, existingMangaId, mangaDotConnected, metadataOnly, sourcedChapters.length, targetMode]);

  const handlePublish = async () => {
    if (blockReason) return;
    setPublishing(true);
    setPublishError(null);
    setCreatedReceipt(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (uploadToken.trim()) headers['X-MangaDot-Upload-Token'] = uploadToken.trim();

      if (metadataOnly) {
        const res = await fetch('/api/mangadot/create', {
          method: 'POST',
          headers,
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
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `Create entry failed (HTTP ${res.status})`);
        }
        setCreatedReceipt(data);
        pushToast(`Created MangaDot entry #${data.mangaId}`, { tone: 'ok' });
        step4Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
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
          chapters: sourcedChapters,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        job?: PipelineJobState;
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || `Upload job failed to start (HTTP ${res.status})`);
      }
      setActiveJob(data.job);
      pushToast(`Started upload job for "${data.job.entryTitle}"`, { tone: 'run' });
      step4Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Publish failed.';
      setPublishError(msg);
      pushToast(msg, { tone: 'danger' });
    } finally {
      setPublishing(false);
    }
  };

  const handleJumpToIssue = useCallback((kind: MissingInfoKind) => {
    if (kind === 'title') {
      step2Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      titleInputRef.current?.focus();
    } else if (kind === 'description') {
      step2Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      descInputRef.current?.focus();
    } else if (kind === 'cover') {
      step2Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      coverInputRef.current?.focus();
    } else if (kind === 'source' || kind === 'scanlator') {
      step3Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      step2Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleConfirmDiscard = () => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
    void deletePersistedDraft(draftKey);
    removeDraftDescriptor(draftKey);
    setDraft(createBlankMangaDotDraft());
    setChapters([]);
    setLocalCover(null);
    setExistingMangaId('');
    setResolveInput('');
    setActiveJob(null);
    setCreatedReceipt(null);
    setDiscardConfirmOpen(false);
    pushToast('Draft reset', { tone: 'info' });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-app">
      {/* Top 4-Step Clickable Stepper */}
      <div className="px-4 py-2 border-b border-line bg-panel flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          {[
            { label: '1. Source & Target', ref: step1Ref },
            { label: '2. Metadata Draft', ref: step2Ref },
            { label: `3. Chapters (${chapters.length})`, ref: step3Ref },
            { label: '4. Review & Publish', ref: step4Ref },
          ].map((step, i) => (
            <React.Fragment key={step.label}>
              {i > 0 && <span className="text-fg-faint">→</span>}
              <button
                type="button"
                onClick={() => step.ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="px-2 py-1 rounded text-fg-muted hover:text-fg hover:bg-hover font-medium cursor-pointer"
              >
                {step.label}
              </button>
            </React.Fragment>
          ))}
        </div>

        <Switch
          checked={metadataOnly}
          onChange={setMetadataOnly}
          label="Metadata-only entry (skip chapters)"
        />
      </div>

      {/* Two-Column Compose Editor + Sticky Right Publish Rail */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="max-w-[1440px] mx-auto flex flex-col lg:flex-row items-start gap-4">
          <div className="flex-1 min-w-0 w-full space-y-3">
            {publishError && (
              <ErrorBanner message={publishError} onDismiss={() => setPublishError(null)} />
            )}

            {/* Section 1: Source & Target */}
            <div ref={step1Ref}>
              <Section
                title="1. Source & Target"
                summary={
                  targetMode === 'existing-id'
                    ? `Existing #${existingMangaId || 'unset'}`
                    : 'Create new entry'
                }
                defaultOpen
              >
                <form onSubmit={handleResolveMetadata} className="flex flex-wrap items-center gap-2">
                  <div className="flex-1 min-w-[220px]">
                    <Input
                      value={resolveInput}
                      onChange={(e) => setResolveInput(e.target.value)}
                      placeholder="Paste DLsite RJ code, E-Hentai/nhentai URL, or title to auto-fill metadata…"
                      aria-label="Resolve metadata input"
                    />
                  </div>
                  <Button type="submit" variant="secondary" size="sm" loading={resolving}>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Resolve Metadata</span>
                  </Button>
                </form>
                {resolveError && <p className="text-[12px] text-danger">{resolveError}</p>}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-line">
                  <Field label="Target Mode">
                    <SegmentedControl<PipelineTargetMode>
                      ariaLabel="Target mode"
                      value={targetMode}
                      onChange={(v) => {
                        setTargetMode(v);
                        if (v === 'existing-id') setMetadataOnly(false);
                      }}
                      options={[
                        { value: 'create-new', label: 'Create new entry' },
                        { value: 'existing-id', label: 'Existing MangaDot ID' },
                      ]}
                    />
                  </Field>

                  {targetMode === 'existing-id' && (
                    <Field label="Existing MangaDot ID" required>
                      <Input
                        value={existingMangaId}
                        onChange={(e) => setExistingMangaId(e.target.value)}
                        placeholder="e.g. 12345"
                        className="font-mono"
                      />
                    </Field>
                  )}
                </div>

                {/* Inline MangaDot Duplicate Search */}
                <div className="pt-2 border-t border-line space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[200px]">
                      <Input
                        value={dupQuery}
                        onChange={(e) => setDupQuery(e.target.value)}
                        placeholder="Check MangaDot for existing duplicates by title…"
                        aria-label="Search MangaDot duplicates"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={searchingDup}
                      onClick={() => void handleSearchDuplicates()}
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Search MangaDot</span>
                    </Button>
                  </div>
                  {dupError && <p className="text-[12px] text-danger">{dupError}</p>}
                  {dupResults.length > 0 && (
                    <div className="rounded border border-line bg-inset divide-y divide-line max-h-40 overflow-y-auto">
                      {dupResults.map((match) => (
                        <div
                          key={String(match.id)}
                          className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-fg truncate">{match.title}</p>
                            <p className="text-[11px] font-mono text-fg-muted">
                              #{match.id} {match.year ? `· ${match.year}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => {
                                setTargetMode('existing-id');
                                setExistingMangaId(String(match.id));
                                setMetadataOnly(false);
                              }}
                            >
                              Use #{match.id}
                            </Button>
                            {match.url && (
                              <a
                                href={match.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1 text-fg-muted hover:text-accent"
                                title="Open on MangaDot"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Section>
            </div>

            {/* Section 2: Metadata Draft */}
            <div ref={step2Ref}>
              <Section
                title="2. Metadata Draft"
                summary={`${draft.genres.length} tags`}
                defaultOpen={targetMode === 'create-new'}
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label="Display Title" required>
                    <Input
                      ref={titleInputRef}
                      value={draft.title}
                      onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                      placeholder="Primary English or Romanized title"
                    />
                  </Field>
                  <Field label="Alternative / Native Titles" hint="Comma-separated">
                    <Input
                      value={draft.alt_titles.join(', ')}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          alt_titles: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }))
                      }
                      placeholder="Japanese title, aliases…"
                    />
                  </Field>

                  <Field label="Author(s)">
                    <Input
                      value={draft.authors}
                      onChange={(e) => setDraft((d) => ({ ...d, authors: e.target.value }))}
                      placeholder="Author name"
                    />
                  </Field>
                  <Field label="Artist(s)">
                    <Input
                      value={draft.artists}
                      onChange={(e) => setDraft((d) => ({ ...d, artists: e.target.value }))}
                      placeholder="Artist name"
                    />
                  </Field>

                  <Field label="Status">
                    <Select
                      value={draft.status}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, status: e.target.value as MangaDotStatusOption }))
                      }
                    >
                      {MANGADOT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Country">
                      <Select
                        value={draft.country_of_origin}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            country_of_origin: e.target.value as MangaDotCountryOption,
                          }))
                        }
                      >
                        {MANGADOT_COUNTRY_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Source URL">
                      <Input
                        value={draft.source_url}
                        onChange={(e) => setDraft((d) => ({ ...d, source_url: e.target.value }))}
                        placeholder="https://..."
                        className="font-mono"
                      />
                    </Field>
                  </div>
                </div>

                <Field label="Description & Mihon Metadata Block">
                  <Textarea
                    ref={descInputRef}
                    rows={6}
                    value={draft.description}
                    onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                    placeholder="English synopsis (DLsite prioritized; MangaDex excluded) + Sources & Mihon tag table"
                  />
                </Field>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label="Cover Image URL">
                    <Input
                      ref={coverInputRef}
                      type="url"
                      value={draft.coverUrl}
                      onChange={(e) => setDraft((d) => ({ ...d, coverUrl: e.target.value }))}
                      placeholder="https://..."
                    />
                  </Field>
                  <Field label="Or Upload Local Cover File">
                    <div className="flex items-center gap-2">
                      <label className="h-[var(--control-h)] px-3 inline-flex items-center gap-1.5 rounded border border-line bg-raised text-[12px] text-fg hover:bg-hover cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{localCover ? localCover.filename : 'Choose image…'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleCoverFileSelect(file);
                          }}
                        />
                      </label>
                      {localCover && (
                        <Button variant="ghost" size="xs" onClick={() => setLocalCover(null)}>
                          Clear
                        </Button>
                      )}
                    </div>
                  </Field>
                </div>

                <TagAllowlistPicker
                  selectedTags={draft.genres}
                  onChange={(genres) => setDraft((d) => ({ ...d, genres }))}
                />
              </Section>
            </div>

            {/* Section 3: Chapters */}
            {!metadataOnly && (
              <div ref={step3Ref}>
                <Section
                  title="3. Chapters"
                  summary={`${sourcedChapters.length}/${chapters.length} sourced`}
                  defaultOpen
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[220px]">
                      <Input
                        value={probeUrl}
                        onChange={(e) => setProbeUrl(e.target.value)}
                        placeholder="Paste nhentai, E-Hentai, Hitomi, or ASMHentai gallery URL…"
                        aria-label="Gallery URL to probe"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={probing}
                      disabled={!probeUrl.trim()}
                      onClick={() => void handleProbeChapterUrl()}
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Probe &amp; Add</span>
                    </Button>
                    <label className="h-[var(--control-h)] px-3 inline-flex items-center gap-1.5 rounded border border-line bg-raised text-[12px] font-medium text-fg hover:bg-hover cursor-pointer">
                      {stagingCbz ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileArchive className="w-3.5 h-3.5" />
                      )}
                      <span>Stage .cbz</span>
                      <input
                        type="file"
                        accept=".cbz,.zip"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleStageCbzFile(file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setChapters((prev) => [
                          ...prev,
                          {
                            id: `ch-${Date.now()}`,
                            chapterNumber: String(prev.length + 1),
                            volume: '',
                            title: `Chapter ${prev.length + 1}`,
                            language: 'en',
                            scanlationGroup: '',
                            segments: [],
                          },
                        ])
                      }
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Blank row</span>
                    </Button>
                  </div>

                  {probeError && <p className="text-[12px] text-danger">{probeError}</p>}

                  {chapters.length === 0 ? (
                    <p className="text-[12px] text-fg-faint py-4 text-center">
                      No chapters queued yet. Probe a gallery URL or stage a local .cbz archive above.
                    </p>
                  ) : (
                    <div className="rounded border border-line overflow-x-auto">
                      <table className="w-full text-left text-[12px]">
                        <thead className="bg-raised border-b border-line text-[11px] text-fg-muted">
                          <tr>
                            <th className="px-2 py-1.5 w-16">Ch. #</th>
                            <th className="px-2 py-1.5">Title</th>
                            <th className="px-2 py-1.5 w-28">Language</th>
                            <th className="px-2 py-1.5 w-40">Scanlator</th>
                            <th className="px-2 py-1.5 w-28">Source</th>
                            <th className="px-2 py-1.5 w-20 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line bg-panel">
                          {chapters.map((ch) => {
                            const seg = ch.segments[0];
                            return (
                              <tr key={ch.id} className="hover:bg-hover">
                                <td className="px-2 py-1.5">
                                  <Input
                                    value={ch.chapterNumber}
                                    onChange={(e) =>
                                      setChapters((prev) =>
                                        prev.map((row) =>
                                          row.id === ch.id
                                            ? { ...row, chapterNumber: e.target.value }
                                            : row
                                        )
                                      )
                                    }
                                    className="font-mono text-center px-1"
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <Input
                                    value={ch.title}
                                    onChange={(e) =>
                                      setChapters((prev) =>
                                        prev.map((row) =>
                                          row.id === ch.id ? { ...row, title: e.target.value } : row
                                        )
                                      )
                                    }
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <Select
                                    value={ch.language}
                                    onChange={(e) =>
                                      setChapters((prev) =>
                                        prev.map((row) =>
                                          row.id === ch.id
                                            ? { ...row, language: e.target.value }
                                            : row
                                        )
                                      )
                                    }
                                  >
                                    {LANGUAGE_OPTIONS.map((opt) => (
                                      <option key={opt.code} value={opt.code}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </Select>
                                </td>
                                <td className="px-2 py-1.5">
                                  <Input
                                    value={ch.scanlationGroup}
                                    placeholder={ch.language === 'ja' ? 'Raw (optional)' : 'Group…'}
                                    onChange={(e) =>
                                      setChapters((prev) =>
                                        prev.map((row) =>
                                          row.id === ch.id
                                            ? { ...row, scanlationGroup: e.target.value }
                                            : row
                                        )
                                      )
                                    }
                                  />
                                </td>
                                <td className="px-2 py-1.5 font-mono text-[11px] text-fg-muted">
                                  {seg ? (
                                    <span>
                                      {seg.sourceType}
                                      {seg.pageCount ? ` · ${seg.pageCount}p` : ''}
                                    </span>
                                  ) : (
                                    <span className="text-warn">No source</span>
                                  )}
                                </td>
                                <td className="px-2 py-1.5 text-right whitespace-nowrap">
                                  {seg && (
                                    <button
                                      type="button"
                                      title="Split chapter by page range"
                                      onClick={() =>
                                        setSplitTarget({
                                          chapterId: ch.id,
                                          target: {
                                            label: ch.title || `Ch. ${ch.chapterNumber}`,
                                            baseChapterNumber: ch.chapterNumber,
                                            cbzToken: seg.cbzToken,
                                            sourceUrl: seg.sourceUrl,
                                            totalPagesHint: seg.pageCount,
                                            sourceTypeHint: seg.sourceType,
                                          },
                                        })
                                      }
                                      className="p-1 rounded text-fg-faint hover:text-accent hover:bg-hover cursor-pointer"
                                    >
                                      <Scissors className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    title="Remove chapter"
                                    onClick={() =>
                                      setChapters((prev) => prev.filter((r) => r.id !== ch.id))
                                    }
                                    className="p-1 rounded text-fg-faint hover:text-danger hover:bg-danger-bg cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Section>
              </div>
            )}

            {/* Section 4: Review & Publish Output */}
            <div ref={step4Ref}>
              <Section title="4. Publish Output" defaultOpen={Boolean(activeJob || createdReceipt)}>
                {!activeJob && !createdReceipt && (
                  <p className="text-[12px] text-fg-muted">
                    Review your readiness checklist in the right rail and click{' '}
                    <strong className="text-fg">
                      {metadataOnly ? 'Create MangaDot Entry' : 'Create & Upload to MangaDot'}
                    </strong>{' '}
                    when ready.
                  </p>
                )}

                {createdReceipt && (
                  <div className="rounded border border-ok/40 bg-ok-bg p-3 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <div className="flex items-center gap-2 text-ok font-medium">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        Created MangaDot entry #{createdReceipt.mangaId} in{' '}
                        {createdReceipt.durationMs}ms
                      </span>
                    </div>
                    {createdReceipt.mangaUrl && (
                      <a
                        href={createdReceipt.mangaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                      >
                        <span>Open on MangaDot</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                {activeJob && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge
                          tone={
                            activeJob.status === 'running'
                              ? 'run'
                              : activeJob.status === 'completed'
                                ? 'ok'
                                : activeJob.status === 'failed'
                                  ? 'danger'
                                  : 'warn'
                          }
                        >
                          {activeJob.status}
                        </Badge>
                        <span className="text-[12px] font-medium text-fg">
                          {activeJob.entryTitle}
                        </span>
                        {activeJob.mangaUrl && (
                          <a
                            href={activeJob.mangaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                          >
                            <span>#{activeJob.mangaId}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {activeJob.status === 'running' && (
                          <Button
                            variant="danger"
                            size="xs"
                            onClick={() => void handleCancelJob(activeJob.jobId)}
                          >
                            <Square className="w-3 h-3" />
                            <span>Cancel</span>
                          </Button>
                        )}
                        {activeJob.status !== 'running' &&
                          activeJob.chapters.some((c) => c.stage === 'failed') && (
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => void handleRetryJob(activeJob.jobId)}
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Retry failed</span>
                            </Button>
                          )}
                      </div>
                    </div>

                    <div className="rounded border border-line divide-y divide-line bg-inset">
                      {activeJob.chapters.map((ch) => (
                        <div
                          key={ch.chapterId}
                          className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <span className="font-mono text-fg truncate">
                            Ch. {ch.chapterNumber} · {ch.title}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            {ch.error && (
                              <span className="text-[11px] text-danger truncate max-w-[240px]">
                                {ch.error}
                              </span>
                            )}
                            <Badge
                              tone={
                                ch.stage === 'uploaded'
                                  ? 'ok'
                                  : ch.stage === 'failed'
                                    ? 'danger'
                                    : ch.stage === 'queued'
                                      ? 'neutral'
                                      : 'run'
                              }
                            >
                              {ch.stage}
                            </Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Section>
            </div>
          </div>

          <PublishSummaryRail
            title={draft.title}
            coverUrl={localCover?.previewUrl || draft.coverUrl}
            targetMode={targetMode}
            existingMangaId={existingMangaId}
            metadataOnly={metadataOnly}
            chapterCount={chapters.length}
            sourcedChapterCount={sourcedChapters.length}
            estimatedPages={estimatedPages}
            missingReport={missingReport}
            mangaDotConnected={Boolean(mangaDotConnected)}
            hasSessionToken={Boolean(uploadToken.trim())}
            publishing={publishing}
            blockReason={blockReason}
            onPublish={() => void handlePublish()}
            onJumpToIssue={handleJumpToIssue}
            onOpenSettings={() => setSettingsDialogOpen(true)}
            onDiscardDraft={() => setDiscardConfirmOpen(true)}
          />
        </div>
      </div>

      <CompilationSplitModal
        target={splitTarget?.target ?? null}
        onClose={() => setSplitTarget(null)}
        onApproveSplit={(proposals: SplitProposalItem[], inspection: InspectSplitResponse) => {
          if (!splitTarget) return;
          const sourceChapter = chapters.find((c) => c.id === splitTarget.chapterId);
          if (!sourceChapter) return;
          const applied = applyUniversalChapterSplit({
            chapters,
            splitBackups: [],
            sourceChapter,
            proposals,
            sourceLabel: inspection.sourceLabel || sourceChapter.title,
          });
          setChapters(applied.chapters);
          setSplitTarget(null);
          pushToast(`Split into ${proposals.length} chapters`, { tone: 'ok' });
        }}
      />

      <ConfirmDialog
        open={discardConfirmOpen}
        onClose={() => setDiscardConfirmOpen(false)}
        onConfirm={handleConfirmDiscard}
        title="Discard compose draft?"
        description="This clears the metadata fields, local cover, and queued chapters for this draft tab."
        confirmLabel="Discard draft"
        danger
      />
    </div>
  );
};
