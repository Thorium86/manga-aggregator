import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DownloadCloud,
  GitMerge,
  Loader2,
  Search,
  Upload,
} from 'lucide-react';
import type {
  ArtistCatalogEntry,
  ArtistCatalogListing,
  ArtistCatalogResponse,
  ArtistCatalogStreamEvent,
  ArtistSearchScope,
  ArtistSeriesGroup,
  BorderlineLinkCandidate,
  CanonicalMetadata,
  CatalogSourceName,
  CatalogTranslationPatch,
  ChapterGroupingOverrides,
  SeriesBundleItem,
} from '../../core/types';
import {
  buildSeriesCanonicalMetadata,
  groupEntriesIntoSeries,
} from '../../modules/aggregators/ChapterResolver';
import { adaptCompiledCatalog } from '../../modules/compiler/adapter';
import { compileCatalog } from '../../modules/compiler/compileCatalog';
import {
  computeSeriesVerificationFingerprint,
  detectProbableCompleteEditions,
  evaluateSeriesPreflight,
  findSeriesWithSameBaseTitle,
  resolveSeriesStatusRecord,
} from '../../modules/pipeline/CurationWorkflowEngine';
import {
  auditCatalogEntryMissingInfo,
  auditSeriesMissingInfo,
  auditWorkbenchMissingInfo,
  type MissingInfoKind,
} from '../../modules/pipeline/MissingInfoAuditor';
import {
  buildLoadAllTargetsForCatalog,
  createInitialLoadAllState,
  DEFAULT_LOAD_ALL_CONCURRENCY,
  mergeHydratedChaptersIntoBase,
  runCatalogLoadAllQueue,
  type CatalogLoadAllState,
} from '../../modules/pipeline/CatalogLoadAll';
import {
  applyUniversalChapterSplit,
} from '../../modules/pipeline/ChapterSplitManager';
import {
  mergeDiscoveredChapters,
  mergeDraftWithRegenerated,
} from '../../modules/pipeline/SelectiveRegenerator';
import {
  buildInitialMergeLanes,
  buildMemberSetKey,
  moveChapterBetweenLanes,
} from '../../modules/pipeline/SeriesMergePlanner';
import { buildMangaDotDraftFromMetadata } from '../../modules/publishers/MangaDotTagMapper';
import type {
  CatalogUploadRecord,
  InspectSplitResponse,
  LocalDownloadWorkInput,
  PipelineChapterDraft,
  PipelineJobState,
  ResolveResponse,
  SplitProposalItem,
} from '../../types/api';
import { BorderlineLinksReviewPanel } from '../../components/BorderlineLinksReviewPanel';
import { CatalogBatchUploadPanel } from '../../components/CatalogBatchUploadPanel';
import { CatalogLoadAllBar } from '../../components/CatalogLoadAllBar';
import { CatalogLocalDownloadBar } from '../../components/CatalogLocalDownloadBar';
import { CatalogSeriesCard } from '../../components/CatalogSeriesCard';
import { CatalogVirtualizedGrid } from '../../components/CatalogVirtualizedGrid';
import {
  CompilationSplitModal,
  type CompilationSplitTarget,
  type SplitDedupChoiceMap,
} from '../../components/CompilationSplitModal';
import { CurationHistoryPanel } from '../../components/CurationHistoryPanel';
import type { WorkbenchEditSnapshot } from '../../components/MangaDotUploadWorkbench';
import {
  PublishGateConfirmModal,
  type PublishGateUnverifiedItem,
} from '../../components/PublishGateConfirmModal';
import type { SelectiveRegenResultPayload } from '../../components/SelectiveSourceRegenPanel';
import { SeriesMergeWindowModal } from '../../components/SeriesMergeWindowModal';
import { SeriesUnmergeDialog } from '../../components/SeriesUnmergeDialog';
import { useDetailsPortal, useWorkbench } from '../../state/WorkbenchContext';
import {
  loadSavedArtistWorkspace,
  saveArtistWorkspace,
} from '../../state/persistenceClient';
import { Button, EmptyState, ErrorBanner, SelectionBar } from '../../ui';
import { CatalogDetailsContent, type DetailsTabId } from './CatalogDetailsContent';
import { CatalogFilterBar } from './CatalogFilterBar';
import { CatalogTable, formatRowSubtitle, type CatalogTableRow } from './CatalogTable';
import { CatalogToolbar } from './CatalogToolbar';
import {
  ARTIST_PRESETS,
  buildInitialChaptersForEntry,
  buildInitialChaptersForSeries,
  EMPTY_OVERRIDES,
  getCoverageFromChapters,
  getEntryEditKey,
  getEntryExcludeKey,
  getSeriesEditKey,
  normalizeArtistCurationKey,
  normalizeTitleRecordKey,
  resolveUploadBadge,
  type CurationFilterMode,
  type UploadStatusFilter,
} from './catalogUtils';
import { useCatalogCuration } from './useCatalogCuration';
import { useCatalogJobs } from './useCatalogJobs';

export interface CatalogTabProps {
  tabId: string;
  initialQuery?: string;
  initialScope?: ArtistSearchScope;
  isActiveTab: boolean;
}

function getPrimarySeriesEntry(series?: ArtistSeriesGroup | null): ArtistCatalogEntry | null {
  if (!series) return null;
  return (
    (series.chapters.find((c) => c.entryId === series.primaryChapterId) ?? series.chapters[0])
      ?.entry ?? null
  );
}

function buildFallbackMetadataForEntry(entry: ArtistCatalogEntry): CanonicalMetadata {
  const identifiers: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(entry.identifiers)) {
    if (v !== undefined && v !== null && String(v).trim()) {
      identifiers[k] = v;
    }
  }
  return {
    status: 'partial',
    identifiers,
    title: {
      display: entry.displayTitle,
      english: entry.englishTitle,
      native: entry.nativeTitle || entry.displayTitle,
      altTitles: [entry.nativeTitle, entry.englishTitle].filter(
        (t): t is string => Boolean(t && t !== entry.displayTitle)
      ),
    },
    creators: {
      artists: entry.creators.artists,
      circle: entry.creators.circle,
    },
    description: {
      english: undefined,
      native: '',
      formatted: '',
    },
    releaseDate: entry.releaseDate ?? null,
    ageRating: null,
    coverUrl: entry.coverUrl,
    taxonomies: {
      parodies: [],
      tags: entry.previewTags,
      namespacedTags: {
        male: [],
        female: [],
        mixed: [],
        other: [],
      },
      nativeTags: [],
    },
    series: {
      chapters: [],
      relatedWorks: [],
    },
    sourceUrls: entry.editions
      .filter((ed) => Boolean(ed.url))
      .map((ed) => ({ source: ed.source, url: ed.url })),
    sourcerResponses: [],
    parseContext: {
      rawInput: entry.resolveInput || entry.displayTitle,
      cleanTitle: entry.displayTitle,
      flags: [],
      language: entry.languages[0],
    },
    errors: [],
  };
}

export const CatalogTab: React.FC<CatalogTabProps> = ({
  tabId,
  initialQuery = '',
  initialScope = 'artist',
  isActiveTab,
}) => {
  const {
    uploadToken,
    settings,
    updateSettings,
    updateTab,
    recordArtistHistory,
    uploadRecords,
    updateUploadRecords,
    excludedKeys: excludedKeysList,
    updateExcludedKeys,
    setDetailsSlot,
    layout,
    updateLayout,
    openComposeTab,
    upsertJob,
    pushToast,
  } = useWorkbench();
  const detailsPortal = useDetailsPortal();

  // Search & catalog state
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<ArtistSearchScope>(initialScope);
  const [catalog, setCatalog] = useState<ArtistCatalogResponse | null>(null);
  const [catalogSavedAt, setCatalogSavedAt] = useState<string | null>(null);
  const catalogSavedAtRef = useRef<string | null>(null);
  catalogSavedAtRef.current = catalogSavedAt;
  const loadAllStartedAtRef = useRef<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const loadAllAbortRef = useRef<AbortController | null>(null);
  const initialSearchTriggeredRef = useRef(false);
  const activeArtistKeyRef = useRef<string>('');
  const workspacePersistTimerRef = useRef<number | null>(null);
  const isHydratingWorkspaceRef = useRef(false);

  // Persisted view & preferences (synced to WorkbenchSettings -> localStorage + server store)
  const viewMode = settings.defaultCatalogMode;
  const displayLayout = settings.defaultCatalogView;
  const sortMode = settings.defaultCatalogSort;
  const autoLoadOnSearch = settings.autoLoadOnSearch;
  const storeLocallyForUpload = settings.storeLocallyForUpload;

  // Transient filters
  const [uploadFilter, setUploadFilter] = useState<UploadStatusFilter>('all');
  const [missingFilter, setMissingFilter] = useState<
    'all' | 'any-missing' | 'complete' | MissingInfoKind
  >('all');
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [curationFilter, setCurationFilter] = useState<CurationFilterMode>('all');

  // Records & persisted artist edits / hydrated metadata
  const excludedKeys = useMemo(() => new Set(excludedKeysList), [excludedKeysList]);
  const [resolvedCache, setResolvedCache] = useState<Record<string, CanonicalMetadata>>({});
  const [resolvingIds, setResolvingIds] = useState<Set<string>>(new Set());
  const [resolveErrors, setResolveErrors] = useState<Record<string, string>>({});
  const [sessionEdits, setSessionEdits] = useState<Record<string, WorkbenchEditSnapshot>>({});
  const [snapshotRevision, setSnapshotRevision] = useState(0);

  // Selection & details state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeWorkId, setActiveWorkId] = useState<string | null>(null);
  const [detailsTab, setDetailsTab] = useState<DetailsTabId>('upload');

  // Overlays & secondary panels
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [showBorderlineReview, setShowBorderlineReview] = useState(false);
  const [mergeWindowSeries, setMergeWindowSeries] = useState<ArtistSeriesGroup[]>([]);
  const [unmergeTargetSeries, setUnmergeTargetSeries] = useState<ArtistSeriesGroup | null>(null);
  const [bundleSplitContext, setBundleSplitContext] = useState<{
    seriesId: string;
    bundle: SeriesBundleItem;
    target: CompilationSplitTarget;
  } | null>(null);
  const [publishGateState, setPublishGateState] = useState<{
    allTargetIds: string[];
    doneVerifiedIds: string[];
    unverifiedItems: PublishGateUnverifiedItem[];
  } | null>(null);

  // Auto-load-all state
  const [loadAllState, setLoadAllState] = useState<CatalogLoadAllState>(() =>
    createInitialLoadAllState()
  );

  const jobs = useCatalogJobs({
    uploadToken,
    onUpdateUploadRecords: updateUploadRecords,
  });

  const artistKey = useMemo(
    () => normalizeArtistCurationKey(catalog?.query || query, catalog?.scope || scope),
    [catalog?.query, catalog?.scope, query, scope]
  );

  const entriesById = useMemo(() => {
    const map = new Map<string, ArtistCatalogEntry>();
    for (const e of catalog?.entries ?? []) map.set(e.id, e);
    return map;
  }, [catalog?.entries]);

  const allEntryIds = useMemo(
    () => (catalog?.entries ?? []).map((e) => e.id),
    [catalog?.entries]
  );

  // Initial chapters builder cache
  const getSeriesChapters = useCallback(
    (series: ArtistSeriesGroup): PipelineChapterDraft[] => {
      const snap = sessionEdits[getSeriesEditKey(series.id)];
      if (snap?.isDirty && snap.chapters) return snap.chapters;
      return buildInitialChaptersForSeries(series);
    },
    [sessionEdits]
  );

  const getEntryChapters = useCallback(
    (entry: ArtistCatalogEntry): PipelineChapterDraft[] => {
      const snap = sessionEdits[getEntryEditKey(entry.id)];
      if (snap?.isDirty && snap.chapters) return snap.chapters;
      return buildInitialChaptersForEntry(entry);
    },
    [sessionEdits]
  );

  // We need seriesGroups derived from catalog + overrides; declare curation hook with ref to seriesGroups
  const seriesGroupsRef = useRef<ArtistSeriesGroup[]>([]);

  const curation = useCatalogCuration({
    artistKey,
    artistQuery: catalog?.query || query,
    scope: catalog?.scope || scope,
    allEntryIds,
    seriesGroups: seriesGroupsRef.current,
    sessionEdits,
    setSessionEdits,
    getSeriesChapters,
    selectedSeriesId: viewMode === 'grouped' ? activeWorkId : null,
    setSelectedSeriesId: setActiveWorkId,
  });

  const seriesGroups = useMemo<ArtistSeriesGroup[]>(() => {
    if (!catalog) return [];
    if (!curation.overridesEditedLocally && catalog.seriesGroups && catalog.seriesGroups.length > 0) {
      return catalog.seriesGroups;
    }
    return groupEntriesIntoSeries(catalog.entries, curation.overrides);
  }, [catalog, curation.overrides, curation.overridesEditedLocally]);

  seriesGroupsRef.current = seriesGroups;

  const borderlineLinks = useMemo<BorderlineLinkCandidate[]>(() => {
    const raw = catalog?.borderlineLinks ?? [];
    const decisions = curation.overrides.borderlineDecisions ?? {};
    return raw.map((cand) => {
      const dec = decisions[cand.id];
      if (!dec) return cand;
      return {
        ...cand,
        status: dec,
        actionTaken: dec === 'confirmed' ? 'auto-merged' : 'kept-separate',
      };
    });
  }, [catalog?.borderlineLinks, curation.overrides.borderlineDecisions]);

  const pendingBorderlineCount = useMemo(
    () => borderlineLinks.filter((c) => c.status === 'pending').length,
    [borderlineLinks]
  );

  const isEntryExcluded = useCallback(
    (entry: ArtistCatalogEntry) => excludedKeys.has(getEntryExcludeKey(entry)),
    [excludedKeys]
  );

  const isSeriesExcluded = useCallback(
    (series: ArtistSeriesGroup) => series.chapters.every((c) => isEntryExcluded(c.entry)),
    [isEntryExcluded]
  );

  const getSeriesMetadata = useCallback(
    (series: ArtistSeriesGroup): CanonicalMetadata => {
      const wrapped: Record<string, { metadata: CanonicalMetadata; durationMs: number }> = {};
      for (const ch of series.chapters) {
        const cached = resolvedCache[ch.entryId];
        if (cached) {
          wrapped[ch.entryId] = { metadata: cached, durationMs: 0 };
        }
      }
      return buildSeriesCanonicalMetadata(series, wrapped);
    },
    [resolvedCache]
  );

  const getEntryMetadata = useCallback(
    (entry: ArtistCatalogEntry): CanonicalMetadata =>
      resolvedCache[entry.id] ?? buildFallbackMetadataForEntry(entry),
    [resolvedCache]
  );

  const resolveEntryDeep = useCallback(
    async (entry: ArtistCatalogEntry) => {
      if (!entry.resolveInput && !entry.displayTitle) return;
      setResolvingIds((prev) => new Set(prev).add(entry.id));
      setResolveErrors((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
      try {
        const res = await fetch('/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: entry.resolveInput || entry.displayTitle }),
        });
        const data = (await res.json()) as ResolveResponse & { error?: string };
        if (!res.ok || !data.metadata) {
          throw new Error(data.error || `Resolve failed (${res.status})`);
        }
        setResolvedCache((prev) => ({ ...prev, [entry.id]: data.metadata }));
      } catch (err) {
        setResolveErrors((prev) => ({
          ...prev,
          [entry.id]: err instanceof Error ? err.message : 'Unable to resolve metadata',
        }));
      } finally {
        setResolvingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      }
    },
    []
  );

  // Report Load-All progress to WorkbenchContext Jobs Dock
  useEffect(() => {
    if (loadAllState.phase === 'idle') {
      loadAllStartedAtRef.current = null;
      return;
    }
    if (!loadAllStartedAtRef.current) {
      loadAllStartedAtRef.current = new Date().toISOString();
    }
    const statusMap: Record<
      CatalogLoadAllState['phase'],
      'running' | 'completed' | 'cancelled'
    > = {
      idle: 'completed',
      paging: 'running',
      hydrating: 'running',
      completed: 'completed',
      cancelled: 'cancelled',
    };
    upsertJob({
      id: `load-all:${tabId}`,
      kind: 'load-all',
      title: `Hydrating ${catalog?.query || 'catalog'} metadata`,
      ownerTabId: tabId,
      status: statusMap[loadAllState.phase],
      completedUnits: loadAllState.completedTargets + loadAllState.failedTargets,
      totalUnits: Math.max(1, loadAllState.totalTargets),
      currentStep:
        loadAllState.activeTitles[0] ||
        `${loadAllState.completedTargets}/${loadAllState.totalTargets} resolved`,
      startedAt: loadAllStartedAtRef.current,
      onCancel:
        loadAllState.phase === 'paging' || loadAllState.phase === 'hydrating'
          ? () => loadAllAbortRef.current?.abort()
          : undefined,
    });
  }, [catalog?.query, loadAllState, tabId, upsertJob]);

  const runLoadAll = useCallback(
    async (overrideCatalog?: ArtistCatalogResponse, overrideSeries?: ArtistSeriesGroup[]) => {
      const activeCat = overrideCatalog ?? catalog;
      if (!activeCat) return;
      const groups = overrideSeries ?? groupEntriesIntoSeries(activeCat.entries, curation.overrides);
      const alreadyLoadedIds = new Set<string>(Object.keys(resolvedCache));
      const targets = buildLoadAllTargetsForCatalog({
        viewMode,
        seriesGroups: groups,
        entries: activeCat.entries,
        alreadyLoadedIds,
      });
      if (targets.length === 0) return;

      loadAllAbortRef.current?.abort();
      const ctrl = new AbortController();
      loadAllAbortRef.current = ctrl;

      setLoadAllState({
        ...createInitialLoadAllState(),
        phase: 'hydrating',
        totalTargets: targets.length,
      });

      const res = await runCatalogLoadAllQueue({
        targets,
        concurrency: DEFAULT_LOAD_ALL_CONCURRENCY,
        signal: ctrl.signal,
        onItemStart: (target) => {
          setLoadAllState((prev) => ({
            ...prev,
            activeTitles: [...prev.activeTitles.filter((t) => t !== target.title), target.title],
            itemStatusById: { ...prev.itemStatusById, [target.targetId]: 'loading' },
          }));
        },
        onItemDone: (target) => {
          setLoadAllState((prev) => ({
            ...prev,
            completedTargets: prev.completedTargets + 1,
            activeTitles: prev.activeTitles.filter((t) => t !== target.title),
            itemStatusById: { ...prev.itemStatusById, [target.targetId]: 'loaded' },
          }));
        },
        onItemError: (target, message) => {
          setLoadAllState((prev) => ({
            ...prev,
            failedTargets: prev.failedTargets + 1,
            activeTitles: prev.activeTitles.filter((t) => t !== target.title),
            itemStatusById: { ...prev.itemStatusById, [target.targetId]: 'error' },
            itemErrorById: { ...prev.itemErrorById, [target.targetId]: message },
          }));
        },
        executeTarget: async (target, signal) => {
          const response = await fetch('/api/resolve/selective', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              query: target.query,
              artist: target.artist,
              circle: target.circle,
              enabledSources: target.enabledSources,
              explicitSources: target.explicitSources,
              extraChapterUrls: target.extraChapterUrls,
              autoFindChapters: true,
            }),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = (await response.json()) as {
            metadata: CanonicalMetadata;
            discoveredChapters?: PipelineChapterDraft[];
          };
          setResolvedCache((prev) => ({ ...prev, [target.primaryEntryId]: data.metadata }));
          if (data.discoveredChapters && data.discoveredChapters.length > 0) {
            const matchedSeries = groups.find((g) => g.id === target.targetId);
            const matchedEntry = activeCat.entries.find((e) => e.id === target.primaryEntryId);
            const baseChapters = matchedSeries
              ? getSeriesChapters(matchedSeries)
              : matchedEntry
                ? getEntryChapters(matchedEntry)
                : [];
            setSessionEdits((prev) => {
              const existing = prev[target.editKey];
              if (existing?.isDirty) return prev;
              const merged = mergeHydratedChaptersIntoBase(baseChapters, data.discoveredChapters!);
              return {
                ...prev,
                [target.editKey]: {
                  draft: buildMangaDotDraftFromMetadata(data.metadata).draft,
                  targetMode: existing?.targetMode ?? 'create-new',
                  existingMangaId: existing?.existingMangaId ?? '',
                  chapters: merged.chapters,
                  splitBackups: existing?.splitBackups ?? [],
                  localCover: existing?.localCover ?? null,
                  isDirty: false,
                },
              };
            });
          }
          return data;
        },
      });

      setLoadAllState((prev) => ({
        ...prev,
        phase: res.cancelled ? 'cancelled' : 'completed',
        activeTitles: [],
      }));
    },
    [catalog, curation.overrides, getEntryChapters, getSeriesChapters, resolvedCache, viewMode]
  );

  // Debounced persistence of the active artist catalog, hydrated metadata, and chapter edits
  // to both browser IndexedDB and the durable server store (data/workspace/catalogs/).
  useEffect(() => {
    if (!catalog || !catalog.query?.trim() || searching || isHydratingWorkspaceRef.current) return;
    if (workspacePersistTimerRef.current !== null) {
      window.clearTimeout(workspacePersistTimerRef.current);
    }
    workspacePersistTimerRef.current = window.setTimeout(() => {
      workspacePersistTimerRef.current = null;
      void saveArtistWorkspace({
        query: catalog.query,
        scope: catalog.scope,
        catalog,
        resolvedCache,
        sessionEdits,
        savedAt: catalogSavedAtRef.current ?? undefined,
      }).then((res) => {
        setCatalogSavedAt((prev) => prev ?? res.savedAt);
      });
    }, 450);

    return () => {
      if (workspacePersistTimerRef.current !== null) {
        window.clearTimeout(workspacePersistTimerRef.current);
      }
    };
  }, [catalog, resolvedCache, sessionEdits, searching]);

  // Main search with instant saved-workspace restore (no auto re-scrape unless forceRefresh = true)
  const runArtistSearch = useCallback(
    async (
      targetQuery: string,
      targetScope: ArtistSearchScope,
      forceRefresh = false
    ) => {
      const clean = targetQuery.trim();
      if (!clean) return;

      searchAbortRef.current?.abort();
      loadAllAbortRef.current?.abort();
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;

      const targetKey = normalizeArtistCurationKey(clean, targetScope);
      const isSameArtist = activeArtistKeyRef.current === targetKey;
      activeArtistKeyRef.current = targetKey;

      setSearchError(null);
      setSelectedIds(new Set());
      if (!isSameArtist) {
        setActiveWorkId(null);
        setSessionEdits({});
        setResolvedCache({});
        setCatalogSavedAt(null);
      }
      curation.setOverridesEditedLocally(false);
      updateTab(tabId, { title: clean, params: { artistQuery: clean, artistScope: targetScope } });

      let loadedDiskOverrides: ChapterGroupingOverrides = EMPTY_OVERRIDES;
      const overridesPromise = fetch(
        `/api/curation/state?artist=${encodeURIComponent(clean)}&scope=${encodeURIComponent(targetScope)}`
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const parsedOverrides =
            (data?.overrides as ChapterGroupingOverrides | undefined) ??
            (data?.registry as ChapterGroupingOverrides | undefined);
          if (parsedOverrides) {
            loadedDiskOverrides = parsedOverrides;
            curation.setOverrides(loadedDiskOverrides);
          }
        })
        .catch(() => {
          // non-fatal
        });

      // Step 1: Unless user explicitly clicked Refresh, check saved workspace (IndexedDB + Server store)
      // and restore immediately without querying any live metadata sourcer.
      if (!forceRefresh) {
        setSearching(true);
        try {
          const [savedWorkspace] = await Promise.all([
            loadSavedArtistWorkspace(clean, targetScope),
            overridesPromise,
          ]);
          if (ctrl.signal.aborted) return;

          if (savedWorkspace?.catalog) {
            isHydratingWorkspaceRef.current = true;
            const restoredEntries = Array.isArray(savedWorkspace.catalog.entries)
              ? savedWorkspace.catalog.entries
              : [];
            const restoredGroups = groupEntriesIntoSeries(restoredEntries, loadedDiskOverrides);
            const restoredCatalog: ArtistCatalogResponse = {
              ...savedWorkspace.catalog,
              entries: restoredEntries,
              totalEntries: restoredEntries.length,
              seriesGroups: restoredGroups,
              totalSeriesGroups: restoredGroups.length,
            };
            setCatalog(restoredCatalog);
            setResolvedCache(savedWorkspace.resolvedCache ?? {});
            setSessionEdits(savedWorkspace.sessionEdits ?? {});
            setCatalogSavedAt(savedWorkspace.savedAt || savedWorkspace.updatedAt || null);
            setSnapshotRevision((r) => r + 1);
            setSearching(false);
            recordArtistHistory({
              query: clean,
              scope: targetScope,
              totalEntries: restoredCatalog.totalEntries,
              detectedAliases: restoredCatalog.detectedAliases,
              timestamp: savedWorkspace.savedAt || new Date().toISOString(),
            });
            window.setTimeout(() => {
              isHydratingWorkspaceRef.current = false;
            }, 0);
            return;
          }
        } catch {
          // Fall through to live search if saved workspace read fails
        }
      }

      setSearching(true);

      const applyTranslationPatches = (patches: CatalogTranslationPatch[]) => {
        if (patches.length === 0) return;
        const patchMap = new Map(patches.map((p) => [p.entryId, p]));
        setCatalog((prev) => {
          if (!prev) return prev;
          const nextEntries = prev.entries.map((e) => {
            const p = patchMap.get(e.id);
            if (!p) return e;
            return {
              ...e,
              displayTitle: p.displayTitle ?? e.displayTitle,
              nativeTitle: p.nativeTitle ?? e.nativeTitle,
            };
          });
          return {
            ...prev,
            entries: nextEntries,
            seriesGroups: groupEntriesIntoSeries(nextEntries, loadedDiskOverrides),
          };
        });
      };

      const finalizeCatalog = (payload: ArtistCatalogResponse, isFinal: boolean) => {
        const syncedCatalog: ArtistCatalogResponse = {
          ...payload,
          seriesGroups: groupEntriesIntoSeries(payload.entries, loadedDiskOverrides),
        };
        syncedCatalog.totalSeriesGroups = syncedCatalog.seriesGroups?.length ?? 0;
        setCatalog(syncedCatalog);
        if (isFinal) {
          const scrapedAt = new Date().toISOString();
          setCatalogSavedAt(scrapedAt);
          recordArtistHistory({
            query: clean,
            scope: targetScope,
            totalEntries: syncedCatalog.totalEntries,
            detectedAliases: syncedCatalog.detectedAliases,
            timestamp: scrapedAt,
          });
          void saveArtistWorkspace({
            query: clean,
            scope: targetScope,
            catalog: syncedCatalog,
            resolvedCache: isSameArtist ? resolvedCache : {},
            sessionEdits: isSameArtist ? sessionEdits : {},
            replaceCatalog: true,
            savedAt: scrapedAt,
          });
          if (autoLoadOnSearch) {
            const groups =
              syncedCatalog.seriesGroups && syncedCatalog.seriesGroups.length > 0
                ? syncedCatalog.seriesGroups
                : groupEntriesIntoSeries(syncedCatalog.entries, loadedDiskOverrides);
            void runLoadAll(syncedCatalog, groups);
          }
        }
      };

      try {
        const res = await fetch('/api/artist/works/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ query: clean, scope: targetScope, forceRefresh }),
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `Artist search failed (HTTP ${res.status})`);
        }

        if (!res.body) {
          const fallbackRes = await fetch('/api/artist/works', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({ query: clean, scope: targetScope, forceRefresh }),
          });
          const data = await fallbackRes.json();
          if (!fallbackRes.ok) throw new Error(data.error || 'Artist search failed');
          await overridesPromise;
          finalizeCatalog(data as ArtistCatalogResponse, true);
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let receivedAuthoritative = false;
        const streamedListings: ArtistCatalogListing[] = [];
        const streamedSourcers = new Map<CatalogSourceName, ArtistCatalogResponse['sourcers'][number]>();

        const handleEvent = (event: ArtistCatalogStreamEvent) => {
          if (ctrl.signal.aborted) return;
          if (event.type === 'snapshot') {
            setSearching(false);
            finalizeCatalog(event.catalog, !event.stale);
            if (!event.stale) receivedAuthoritative = true;
            return;
          }
          if (event.type === 'listings') {
            streamedSourcers.set(event.source, event.sourcerSummary);
            if (event.items.length > 0) streamedListings.push(...event.items);
            if (!receivedAuthoritative && streamedListings.length > 0) {
              const compiled = compileCatalog(streamedListings, {
                queryCreator: clean,
                overrides: loadedDiskOverrides,
              });
              const { entries, seriesGroups: previewSeries, borderlineLinks: links } =
                adaptCompiledCatalog(compiled, clean);
              setSearching(false);
              startTransition(() => {
                setCatalog({
                  query: clean,
                  scope: targetScope,
                  detectedAliases: [],
                  entries,
                  totalEntries: entries.length,
                  seriesGroups: previewSeries,
                  borderlineLinks: links,
                  totalSeriesGroups: previewSeries.length,
                  sourcers: Array.from(streamedSourcers.values()),
                  hasMore: Array.from(streamedSourcers.values()).some((s) => s.hasMore),
                  nextCursors: {},
                  durationMs: event.elapsedMs,
                });
              });
            }
            return;
          }
          if (event.type === 'compiled') {
            receivedAuthoritative = true;
            setSearching(false);
            finalizeCatalog(event.catalog, true);
            return;
          }
          if (event.type === 'translations') {
            applyTranslationPatches(event.patches);
            return;
          }
          if (event.type === 'done') {
            setCatalog((prev) =>
              prev ? { ...prev, durationMs: event.durationMs, timings: event.timings } : prev
            );
            return;
          }
          if (event.type === 'error') {
            setSearchError(event.message);
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf('\n');
          while (idx >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) {
              try {
                handleEvent(JSON.parse(line) as ArtistCatalogStreamEvent);
              } catch {
                // ignore malformed chunk
              }
            }
            idx = buffer.indexOf('\n');
          }
        }
        if (buffer.trim()) {
          try {
            handleEvent(JSON.parse(buffer.trim()) as ArtistCatalogStreamEvent);
          } catch {
            // ignore
          }
        }
        await overridesPromise;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setSearchError(err instanceof Error ? err.message : 'Unable to search artist catalog.');
      } finally {
        if (searchAbortRef.current === ctrl) setSearching(false);
      }
    },
    [
      autoLoadOnSearch,
      curation,
      recordArtistHistory,
      resolvedCache,
      runLoadAll,
      sessionEdits,
      tabId,
      updateTab,
    ]
  );

  // Restore saved workspace (or run initial search if uncached) when tab opens with an artistQuery
  useEffect(() => {
    if (!initialSearchTriggeredRef.current && initialQuery.trim()) {
      initialSearchTriggeredRef.current = true;
      void runArtistSearch(initialQuery, initialScope, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadMore = async () => {
    if (!catalog || !catalog.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const dlsiteSummary = catalog.sourcers.find((s) => s.sourceName === 'dlsite');
      const muSummary = catalog.sourcers.find((s) => s.sourceName === 'mangaupdates');
      const mdSummary = catalog.sourcers.find((s) => s.sourceName === 'mangadex');
      const res = await fetch('/api/artist/works', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: catalog.query,
          scope: catalog.scope,
          isLoadMore: true,
          dlsitePage: catalog.nextCursors.dlsitePage,
          ehNext: catalog.nextCursors.ehNext,
          nhPage: catalog.nextCursors.nhPage,
          mdOffset: catalog.nextCursors.mdOffset,
          dlsiteCreatorId: dlsiteSummary?.detectedCreatorId,
          muAuthorId: muSummary?.detectedCreatorId,
          mdAuthorId: mdSummary?.detectedCreatorId,
          aliases: catalog.detectedAliases,
        }),
      });
      const nextPage = (await res.json()) as ArtistCatalogResponse & { error?: string };
      if (!res.ok) throw new Error(nextPage.error || 'Failed to load more results');
      const seen = new Set(catalog.entries.map((e) => e.id));
      const mergedEntries = [
        ...catalog.entries,
        ...nextPage.entries.filter((e) => !seen.has(e.id)),
      ];
      const nextSeries = groupEntriesIntoSeries(mergedEntries, curation.overrides);
      setCatalog({
        ...catalog,
        entries: mergedEntries,
        totalEntries: mergedEntries.length,
        seriesGroups: nextSeries,
        totalSeriesGroups: nextSeries.length,
        hasMore: nextPage.hasMore,
        nextCursors: nextPage.nextCursors,
      });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to load additional pages.');
    } finally {
      setLoadingMore(false);
    }
  };

  // Compute normalized table rows for both grouped and flat modes
  const allRows = useMemo<CatalogTableRow[]>(() => {
    if (!catalog) return [];
    const storedKeySet = new Set(
      (jobs.localStorageStatus?.records ?? []).map((r) => r.storageKey)
    );

    if (viewMode === 'grouped') {
      return seriesGroups.map((series) => {
        const editKey = getSeriesEditKey(series.id);
        const snap = sessionEdits[editKey];
        const chapters = getSeriesChapters(series);
        const coverage = getCoverageFromChapters(chapters);
        const title = snap?.draft.title.trim() || series.baseTitle;
        const record = uploadRecords[normalizeTitleRecordKey(title)];
        const uploadBadge = resolveUploadBadge(record);
        const missingReport = snap
          ? auditWorkbenchMissingInfo({
              draft: snap.draft,
              chapters: snap.chapters,
              hasLocalCover: Boolean(snap.localCover),
              coverFailed: false,
              targetMode: snap.targetMode,
              existingMangaId: snap.existingMangaId,
            })
          : auditSeriesMissingInfo(series, chapters, resolvedCache);
        const fp = computeSeriesVerificationFingerprint(series, chapters, snap?.splitBackups ?? []);
        const excluded = isSeriesExcluded(series);
        const curationStatus = resolveSeriesStatusRecord(
          series,
          curation.seriesStatuses,
          fp,
          excluded
        );
        const hasLocalCache =
          storedKeySet.size > 0 &&
          chapters.some((ch) =>
            ch.segments.some(
              (s) => s.sourceId && Array.from(storedKeySet).some((k) => k.includes(s.sourceId))
            )
          );
        return {
          id: series.id,
          kind: 'series',
          title,
          subtitle: formatRowSubtitle(undefined, series),
          coverUrl: snap?.localCover?.previewUrl || snap?.draft.coverUrl || series.coverUrl,
          chapterCount: coverage.total,
          sourcedCount: coverage.sourced,
          sources: series.sources,
          languages: series.languages,
          uploadBadge,
          missingReport,
          curationStatus,
          isExcluded: excluded,
          isManualMerge: Boolean(series.isManualGroup),
          isEdited: Boolean(snap?.isDirty),
          hasLocalCache,
          series,
          coverage,
        };
      });
    }

    return catalog.entries.map((entry) => {
      const editKey = getEntryEditKey(entry.id);
      const snap = sessionEdits[editKey];
      const chapters = getEntryChapters(entry);
      const coverage = getCoverageFromChapters(chapters);
      const title = snap?.draft.title.trim() || entry.displayTitle;
      const record = uploadRecords[normalizeTitleRecordKey(title)];
      const uploadBadge = resolveUploadBadge(record);
      const missingReport = snap
        ? auditWorkbenchMissingInfo({
            draft: snap.draft,
            chapters: snap.chapters,
            hasLocalCover: Boolean(snap.localCover),
            coverFailed: false,
            targetMode: snap.targetMode,
            existingMangaId: snap.existingMangaId,
          })
        : auditCatalogEntryMissingInfo(entry, chapters, resolvedCache[entry.id]);
      return {
        id: entry.id,
        kind: 'entry',
        title,
        subtitle: formatRowSubtitle(entry),
        coverUrl: snap?.localCover?.previewUrl || snap?.draft.coverUrl || entry.coverUrl,
        chapterCount: coverage.total,
        sourcedCount: coverage.sourced,
        sources: entry.sources,
        languages: entry.languages,
        uploadBadge,
        missingReport,
        isExcluded: isEntryExcluded(entry),
        isManualMerge: false,
        isEdited: Boolean(snap?.isDirty),
        hasLocalCache: false,
        entry,
        coverage,
      };
    });
  }, [
    catalog,
    curation.seriesStatuses,
    getEntryChapters,
    getEntryMetadata,
    getSeriesChapters,
    getSeriesMetadata,
    isEntryExcluded,
    isSeriesExcluded,
    jobs.localStorageStatus?.records,
    seriesGroups,
    sessionEdits,
    uploadRecords,
    viewMode,
  ]);

  const availableLanguages = useMemo(() => {
    const set = new Set<string>();
    for (const r of allRows) {
      for (const l of r.languages) set.add(l.toLowerCase());
    }
    return Array.from(set).sort();
  }, [allRows]);

  const doneStats = useMemo(() => {
    let done = 0;
    let flagged = 0;
    let stale = 0;
    let total = 0;
    for (const r of allRows) {
      if (r.isExcluded) continue;
      total += 1;
      if (r.curationStatus?.isStale) stale += 1;
      else if (r.curationStatus?.state === 'done') done += 1;
      else if (r.curationStatus?.state === 'needs_attention') flagged += 1;
    }
    return { total, done, flagged, stale };
  }, [allRows]);

  const missingCount = useMemo(
    () => allRows.filter((r) => r.missingReport.items.length > 0).length,
    [allRows]
  );

  const filteredRows = useMemo(() => {
    const list = allRows.filter((r) => {
      if (uploadFilter === 'excluded') return r.isExcluded;
      if (r.isExcluded) return false;
      if (uploadFilter === 'ready' && !r.coverage.ready) return false;
      if (uploadFilter === 'needs-source' && r.coverage.ready) return false;
      if (uploadFilter === 'on-mangadot' && r.uploadBadge.state !== 'existing') return false;
      if (uploadFilter === 'uploaded' && r.uploadBadge.state !== 'uploaded') return false;

      if (missingFilter === 'any-missing' && r.missingReport.items.length === 0) return false;
      if (missingFilter === 'complete' && r.missingReport.items.length > 0) return false;
      if (
        missingFilter !== 'all' &&
        missingFilter !== 'any-missing' &&
        missingFilter !== 'complete' &&
        !r.missingReport.items.some((i) => i.kind === missingFilter)
      ) {
        return false;
      }

      if (
        languageFilter !== 'all' &&
        !r.languages.some((l) => l.toLowerCase() === languageFilter.toLowerCase())
      ) {
        return false;
      }

      if (viewMode === 'grouped' && curationFilter !== 'all') {
        if (curationFilter === 'stale') return Boolean(r.curationStatus?.isStale);
        if (r.curationStatus?.isStale) return false;
        if ((r.curationStatus?.state ?? 'todo') !== curationFilter) return false;
      }

      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortMode) {
        case 'ready':
          return Number(b.coverage.ready) - Number(a.coverage.ready) || b.chapterCount - a.chapterCount;
        case 'missing':
          return b.missingReport.items.length - a.missingReport.items.length;
        case 'chapters':
          return b.chapterCount - a.chapterCount;
        case 'title':
          return a.title.localeCompare(b.title);
        case 'newest':
        case 'oldest': {
          const da = a.series?.latestReleaseDate || a.entry?.releaseDate || '';
          const db = b.series?.latestReleaseDate || b.entry?.releaseDate || '';
          return sortMode === 'newest' ? db.localeCompare(da) : da.localeCompare(db);
        }
      }
    });
  }, [allRows, curationFilter, languageFilter, missingFilter, sortMode, uploadFilter, viewMode]);

  const toggleExcludeRow = useCallback(
    (row: CatalogTableRow) => {
      const keysToToggle = row.series
        ? row.series.chapters.map((c) => getEntryExcludeKey(c.entry))
        : row.entry
          ? [getEntryExcludeKey(row.entry)]
          : [];
      if (keysToToggle.length === 0) return;
      updateExcludedKeys((prev) => {
        const next = new Set(prev);
        const willExclude = !row.isExcluded;
        for (const k of keysToToggle) {
          if (willExclude) next.add(k);
          else next.delete(k);
        }
        return Array.from(next);
      });
    },
    [updateExcludedKeys]
  );

  const openWorkDetails = useCallback(
    (row: CatalogTableRow, tab: DetailsTabId = 'upload') => {
      setActiveWorkId(row.id);
      setDetailsTab(tab);
      updateLayout({ detailsPanelOpen: true });
      const targetEntry = getPrimarySeriesEntry(row.series) ?? row.entry;
      if (targetEntry && !resolvedCache[targetEntry.id] && !resolvingIds.has(targetEntry.id)) {
        void resolveEntryDeep(targetEntry);
      }
    },
    [resolveEntryDeep, resolvedCache, resolvingIds, updateLayout]
  );

  // Batch upload execution (with Publish Gate check)
  const executeBatchUpload = useCallback(
    async (targetIds: string[]) => {
      const payloadItems: unknown[] = [];
      for (const id of targetIds) {
        const row = allRows.find((r) => r.id === id);
        if (!row || row.isExcluded) continue;
        const editKey = row.series ? getSeriesEditKey(row.series.id) : getEntryEditKey(row.id);
        const snap = sessionEdits[editKey];
        const chapters = snap?.isDirty
          ? snap.chapters
          : row.series
            ? getSeriesChapters(row.series)
            : row.entry
              ? getEntryChapters(row.entry)
              : [];
        const sourced = chapters.filter((ch) =>
          ch.segments.some((s) => Boolean(s.sourceUrl?.trim() || s.cbzToken?.trim()))
        );
        if (sourced.length === 0) continue;

        const meta = row.series
          ? getSeriesMetadata(row.series)
          : row.entry
            ? getEntryMetadata(row.entry)
            : null;
        const draft = snap?.draft ?? (meta ? buildMangaDotDraftFromMetadata(meta).draft : null);
        if (!draft) continue;

        const primaryEntry = getPrimarySeriesEntry(row.series);
        const recordKey = normalizeTitleRecordKey(draft.title || row.title);
        const existingId =
          snap?.targetMode === 'existing-id' && snap.existingMangaId.trim()
            ? snap.existingMangaId.trim()
            : row.uploadBadge.mangaId !== undefined
              ? String(row.uploadBadge.mangaId)
              : undefined;
        const targetMode = existingId ? 'existing-id' : 'create-new';

        payloadItems.push({
          itemId: row.id,
          recordKey,
          title: draft.title.trim() || row.title,
          coverUrl: snap?.localCover?.previewUrl || draft.coverUrl.trim() || row.coverUrl || null,
          targetMode,
          existingMangaId: targetMode === 'existing-id' ? existingId : undefined,
          resolveInputs: primaryEntry?.resolveInput
            ? [primaryEntry.resolveInput]
            : row.entry?.resolveInput
              ? [row.entry.resolveInput]
              : [],
          hydrateMetadata: !snap?.isDirty && !resolvedCache[primaryEntry?.id ?? row.id],
          draft: targetMode === 'existing-id' ? undefined : draft,
          coverUpload:
            targetMode !== 'existing-id' && snap?.localCover
              ? {
                  filename: snap.localCover.filename,
                  mimeType: snap.localCover.mimeType,
                  dataBase64: snap.localCover.dataBase64,
                }
              : undefined,
          chapters: sourced,
        });
      }

      if (payloadItems.length === 0) {
        pushToast('No selected works have acquirable chapters to upload.', { tone: 'warn' });
        return;
      }

      const ok = await jobs.startBatchUpload({
        concurrency: 8,
        chapterConcurrency: 3,
        preferLocalStorage: storeLocallyForUpload,
        items: payloadItems,
      });
      if (ok) setSelectedIds(new Set());
    },
    [
      allRows,
      getEntryChapters,
      getEntryMetadata,
      getSeriesChapters,
      getSeriesMetadata,
      jobs,
      pushToast,
      resolvedCache,
      sessionEdits,
      storeLocallyForUpload,
    ]
  );

  const requestBatchUpload = useCallback(
    (targetIds: string[]) => {
      if (viewMode === 'grouped') {
        const unverified: PublishGateUnverifiedItem[] = [];
        const doneVerifiedIds: string[] = [];
        for (const id of targetIds) {
          const row = allRows.find((r) => r.id === id);
          if (!row || row.isExcluded) continue;
          const st = row.curationStatus;
          if (st && st.state === 'done' && !st.isStale) {
            doneVerifiedIds.push(id);
          } else {
            unverified.push({
              id,
              title: row.title,
              state: st?.state ?? 'todo',
              isStale: Boolean(st?.isStale),
              reason: st?.isStale
                ? 'Series changed after being marked Done'
                : `Status is ${(st?.state ?? 'todo').replace('_', ' ')}`,
            });
          }
        }
        if (unverified.length > 0) {
          setPublishGateState({
            allTargetIds: targetIds,
            doneVerifiedIds,
            unverifiedItems: unverified,
          });
          return;
        }
      }
      void executeBatchUpload(targetIds);
    },
    [allRows, executeBatchUpload, viewMode]
  );

  const handleStartLocalDownload = useCallback(
    (ids?: string[]) => {
      const targetRows = ids
        ? allRows.filter((r) => ids.includes(r.id) && !r.isExcluded)
        : filteredRows.filter((r) => !r.isExcluded);
      const works: LocalDownloadWorkInput[] = [];
      for (const row of targetRows) {
        const chapters = (
          row.series
            ? getSeriesChapters(row.series)
            : row.entry
              ? getEntryChapters(row.entry)
              : []
        ).filter((ch) =>
          ch.segments.some((s) => Boolean(s.sourceUrl?.trim() || s.cbzToken?.trim()))
        );
        if (chapters.length > 0) {
          works.push({ itemId: row.id, workTitle: row.title, chapters });
        }
      }
      void jobs.startLocalDownload(works.slice(0, 100), 3);
    },
    [allRows, filteredRows, getEntryChapters, getSeriesChapters, jobs]
  );

  // Sync lightweight scalar header metadata to DetailsPanel (actual JSX renders via portal below)
  const activeRowIndex = useMemo(
    () => (activeWorkId ? filteredRows.findIndex((r) => r.id === activeWorkId) : -1),
    [activeWorkId, filteredRows]
  );
  const activeRow =
    activeRowIndex >= 0
      ? filteredRows[activeRowIndex]
      : activeWorkId
        ? allRows.find((r) => r.id === activeWorkId) ?? null
        : null;

  const activeDetailsVisible = isActiveTab && layout.detailsPanelOpen && Boolean(activeRow);
  const activeRowTitle = activeRow?.title ?? '';
  const activeRowSubtitle = activeRow
    ? `${activeRow.sourcedCount}/${activeRow.chapterCount} sourced chapters`
    : '';

  useEffect(() => {
    if (!isActiveTab) return;
    if (!activeDetailsVisible) {
      setDetailsSlot((prev) => (prev?.ownerTabId === tabId ? null : prev));
      return;
    }
    setDetailsSlot({
      ownerTabId: tabId,
      title: activeRowTitle,
      subtitle: activeRowSubtitle,
    });
  }, [activeDetailsVisible, activeRowSubtitle, activeRowTitle, isActiveTab, setDetailsSlot, tabId]);

  const handleStepActiveRow = useCallback(
    (delta: number) => {
      if (filteredRows.length === 0) return;
      const nextIdx =
        activeRowIndex < 0
          ? 0
          : (activeRowIndex + delta + filteredRows.length) % filteredRows.length;
      openWorkDetails(filteredRows[nextIdx], detailsTab);
    },
    [activeRowIndex, detailsTab, filteredRows, openWorkDetails]
  );

  const handleWorkbenchSnapshotChange = useCallback(
    (key: string, nextSnap: WorkbenchEditSnapshot) => {
      setSessionEdits((prev) => ({ ...prev, [key]: nextSnap }));
    },
    []
  );

  const activeDetailsData = useMemo(() => {
    if (!activeDetailsVisible || !activeRow) return null;
    const activeSeries = activeRow.series ?? null;
    const activeEntry = activeRow.entry ?? getPrimarySeriesEntry(activeSeries);
    const contextKey = activeSeries
      ? getSeriesEditKey(activeSeries.id)
      : getEntryEditKey(activeRow.id);
    const meta = activeSeries
      ? getSeriesMetadata(activeSeries)
      : activeEntry
        ? getEntryMetadata(activeEntry)
        : null;
    if (!meta) return null;

    const initialDraft = buildMangaDotDraftFromMetadata(meta).draft;
    const initialChapters = activeSeries
      ? getSeriesChapters(activeSeries)
      : activeEntry
        ? getEntryChapters(activeEntry)
        : [];
    const snap = sessionEdits[contextKey] ?? null;
    const effectiveChapters = snap?.chapters ?? initialChapters;
    const intentionalIds = activeRow.curationStatus?.record?.intentionalCompleteEditionIds ?? [];

    const completeEditions = activeSeries
      ? detectProbableCompleteEditions(
          activeSeries,
          effectiveChapters,
          snap?.splitBackups ?? [],
          intentionalIds
        )
      : [];

    const preflight = activeSeries
      ? evaluateSeriesPreflight({
          series: activeSeries,
          chapters: effectiveChapters,
          effectiveTitle: snap?.draft.title || initialDraft.title || activeSeries.baseTitle,
          effectiveCoverUrl: snap?.draft.coverUrl || initialDraft.coverUrl || activeSeries.coverUrl,
          hasLocalCover: Boolean(snap?.localCover),
          missingReport: activeRow.missingReport,
          borderlineLinks,
          splitBackups: snap?.splitBackups ?? [],
          intentionalCompleteEditionIds: intentionalIds,
        })
      : undefined;

    const nextUndoneRow = filteredRows.find(
      (r, idx) =>
        idx !== activeRowIndex &&
        !r.isExcluded &&
        !(r.curationStatus?.state === 'done' && !r.curationStatus.isStale)
    );

    return {
      activeRow,
      activeSeries,
      activeEntry,
      contextKey,
      meta,
      initialDraft,
      initialChapters,
      snap,
      effectiveChapters,
      intentionalIds,
      completeEditions,
      preflight,
      nextUndoneRow,
    };
  }, [
    activeDetailsVisible,
    activeRow,
    activeRowIndex,
    borderlineLinks,
    filteredRows,
    getEntryChapters,
    getEntryMetadata,
    getSeriesChapters,
    getSeriesMetadata,
    sessionEdits,
  ]);

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const selectedSeriesList = useMemo(
    () =>
      viewMode === 'grouped'
        ? selectedArray
            .map((id) => seriesGroups.find((g) => g.id === id))
            .filter((g): g is ArtistSeriesGroup => Boolean(g))
        : [],
    [selectedArray, seriesGroups, viewMode]
  );

  const handleSelectSimilar = (series: ArtistSeriesGroup) => {
    const similar = findSeriesWithSameBaseTitle(series, seriesGroups);
    const ids = new Set<string>([series.id, ...similar.map((s) => s.id)]);
    setSelectedIds(ids);
    pushToast(`Selected ${ids.size} similar series`, { tone: 'info' });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-app">
      <CatalogToolbar
        query={query}
        onQueryChange={setQuery}
        scope={scope}
        onScopeChange={setScope}
        searching={searching}
        onSearch={(q, sc, force) => void runArtistSearch(q ?? query, sc ?? scope, Boolean(force))}
        hasCatalog={Boolean(catalog)}
        savedAt={catalogSavedAt}
        autoLoadOnSearch={autoLoadOnSearch}
        onToggleAutoLoad={(checked) => {
          updateSettings({ autoLoadOnSearch: checked });
        }}
        storeLocallyForUpload={storeLocallyForUpload}
        onToggleStoreLocally={(checked) => {
          updateSettings({ storeLocallyForUpload: checked });
        }}
        localStorageStatus={jobs.localStorageStatus}
        onStartLocalDownload={() =>
          handleStartLocalDownload(selectedArray.length > 0 ? selectedArray : undefined)
        }
        startingLocalDownload={jobs.startingLocalDownload}
        onClearLocalStorage={() => void jobs.clearLocalStorage()}
        canUndo={curation.activeHistory.length > 0}
        canRedo={curation.activeRedo.length > 0}
        undoLabel={curation.activeHistory[curation.activeHistory.length - 1]?.label}
        redoLabel={curation.activeRedo[curation.activeRedo.length - 1]?.label}
        onUndo={curation.handleUndo}
        onRedo={curation.handleRedo}
        historyCount={curation.activeHistory.length}
        showHistory={showHistoryPanel}
        onToggleHistory={() => setShowHistoryPanel((prev) => !prev)}
        pendingBorderlineCount={pendingBorderlineCount}
        showBorderline={showBorderlineReview}
        onToggleBorderline={() => setShowBorderlineReview((prev) => !prev)}
        scanningPresence={jobs.scanningPresence}
        onScanPresence={() => void jobs.scanMangaDotPresence(allRows.map((r) => r.title))}
        doneStats={doneStats}
      />

      {catalog && (
        <CatalogFilterBar
          viewMode={viewMode}
          onViewModeChange={(m) => {
            updateSettings({ defaultCatalogMode: m });
            setSelectedIds(new Set());
          }}
          displayLayout={displayLayout}
          onDisplayLayoutChange={(layout) => updateSettings({ defaultCatalogView: layout })}
          uploadFilter={uploadFilter}
          onUploadFilterChange={setUploadFilter}
          missingFilter={missingFilter}
          onMissingFilterChange={setMissingFilter}
          languageFilter={languageFilter}
          onLanguageFilterChange={setLanguageFilter}
          curationFilter={curationFilter}
          onCurationFilterChange={setCurationFilter}
          sortMode={sortMode}
          onSortModeChange={(s) => updateSettings({ defaultCatalogSort: s })}
          availableLanguages={availableLanguages}
          shownCount={filteredRows.length}
          totalCount={allRows.length}
          missingCount={missingCount}
        />
      )}

      {/* Always-on Selection Bar when >= 1 row checked */}
      <SelectionBar count={selectedIds.size} onClear={() => setSelectedIds(new Set())}>
        {viewMode === 'grouped' && selectedSeriesList.length >= 2 && (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setMergeWindowSeries(selectedSeriesList)}
          >
            <GitMerge className="w-3.5 h-3.5" />
            <span>Merge ({selectedSeriesList.length})</span>
          </Button>
        )}
        <Button
          variant="primary"
          size="xs"
          loading={jobs.startingBatch}
          onClick={() => requestBatchUpload(selectedArray)}
        >
          <Upload className="w-3.5 h-3.5" />
          <span>Batch upload ({selectedArray.length})</span>
        </Button>
        <Button
          variant="secondary"
          size="xs"
          loading={jobs.startingLocalDownload}
          onClick={() => handleStartLocalDownload(selectedArray)}
        >
          <DownloadCloud className="w-3.5 h-3.5" />
          <span>Download locally</span>
        </Button>
        {viewMode === 'grouped' && (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              for (const s of selectedSeriesList) {
                curation.setSeriesCurationState(s, 'done');
              }
              setSelectedIds(new Set());
              pushToast(`Marked ${selectedSeriesList.length} series Done`, { tone: 'ok' });
            }}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-ok" />
            <span>Mark Done</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            for (const id of selectedArray) {
              const row = allRows.find((r) => r.id === id);
              if (row) toggleExcludeRow(row);
            }
            setSelectedIds(new Set());
          }}
        >
          <Ban className="w-3.5 h-3.5" />
          <span>Exclude</span>
        </Button>
      </SelectionBar>

      {/* Inline status bars (Load All, Local Download, Batch Upload, Errors, History, Suggestions) */}
      <div className="shrink-0 space-y-2 empty:hidden px-3 pt-2">
        {searchError && (
          <ErrorBanner message={searchError} onDismiss={() => setSearchError(null)} />
        )}
        {jobs.batchError && (
          <ErrorBanner message={jobs.batchError} onDismiss={() => jobs.setBatchError(null)} />
        )}
        {loadAllState.phase !== 'idle' && (
          <CatalogLoadAllBar
            state={loadAllState}
            hasMorePages={Boolean(catalog?.hasMore)}
            onStop={() => loadAllAbortRef.current?.abort()}
            onRetryFailed={() => void runLoadAll()}
            onReloadAll={() => void runLoadAll()}
            onDismiss={() => setLoadAllState(createInitialLoadAllState())}
          />
        )}
        {jobs.activeLocalDownload && (
          <CatalogLocalDownloadBar
            job={jobs.activeLocalDownload}
            storageStatus={jobs.localStorageStatus}
            storeLocallyForUpload={storeLocallyForUpload}
            onCancel={() => void jobs.cancelLocalDownload(jobs.activeLocalDownload!.jobId)}
            onRetryFailed={() => void jobs.retryLocalDownload(jobs.activeLocalDownload!.jobId)}
            onClearStorage={() => void jobs.clearLocalStorage()}
            onDismiss={() => jobs.setActiveLocalDownload(null)}
          />
        )}
        {jobs.activeBatch && (
          <CatalogBatchUploadPanel
            batch={jobs.activeBatch}
            onCancelAll={() => void jobs.cancelBatch(jobs.activeBatch!.batchId)}
            onCancelItem={(itemId) => void jobs.cancelBatch(jobs.activeBatch!.batchId, itemId)}
            onRetryFailed={() => void jobs.retryBatch(jobs.activeBatch!.batchId)}
            onInspectItem={(itemId) => {
              const row = allRows.find((r) => r.id === itemId);
              if (row) openWorkDetails(row, 'upload');
            }}
            onDismiss={() => jobs.setActiveBatch(null)}
          />
        )}
        {showHistoryPanel && catalog && (
          <CurationHistoryPanel
            artistLabel={catalog.query}
            history={curation.activeHistory}
            backups={curation.curationBackups}
            restoringBackup={curation.restoringBackup}
            onRestoreBefore={curation.handleRestoreHistoryBefore}
            onRestoreBackup={(fn) => void curation.handleRestoreDiskBackup(fn)}
            onClose={() => setShowHistoryPanel(false)}
          />
        )}
        {showBorderlineReview && catalog && (
          <BorderlineLinksReviewPanel
            candidates={borderlineLinks}
            seriesGroups={seriesGroups}
            entriesById={entriesById}
            onDecide={(cand, decision) =>
              curation.handleDecideBorderline(cand.id, [cand.leftEntryId, cand.rightEntryId], decision)
            }
            onBulkAcceptAbove={(threshold) => {
              let next = curation.overrides;
              const toAccept = borderlineLinks.filter(
                (c) => c.status === 'pending' && c.score * 100 >= threshold
              );
              for (const c of toAccept) {
                next = {
                  ...next,
                  borderlineDecisions: { ...(next.borderlineDecisions ?? {}), [c.id]: 'confirmed' },
                  forcedMerges: [...next.forcedMerges, [c.leftEntryId, c.rightEntryId]],
                };
              }
              if (toAccept.length > 0) {
                curation.commitCuration(`Accepted ${toAccept.length} link suggestions`, next);
              }
            }}
            onBulkReject={(candidates) => {
              const nextDecisions = { ...(curation.overrides.borderlineDecisions ?? {}) };
              for (const cand of candidates) nextDecisions[cand.id] = 'rejected';
              curation.commitCuration(`Rejected ${candidates.length} link suggestions`, {
                ...curation.overrides,
                borderlineDecisions: nextDecisions,
              });
            }}
            onMoveChapterToSeries={(entryId, fromSeriesId, toSeriesId) => {
              const fromS = seriesGroups.find((g) => g.id === fromSeriesId);
              const toS = seriesGroups.find((g) => g.id === toSeriesId);
              if (!fromS || !toS) return;
              const { lanes } = buildInitialMergeLanes([fromS, toS]);
              const moved = moveChapterBetweenLanes(lanes, entryId, fromSeriesId, toSeriesId);
              curation.handleApplyMergeWindow(moved);
            }}
            onMergeWholeSeries={(leftId, rightId) => {
              const leftS = seriesGroups.find((g) => g.id === leftId);
              const rightS = seriesGroups.find((g) => g.id === rightId);
              if (leftS && rightS) setMergeWindowSeries([leftS, rightS]);
            }}
            onOpenInMergeWindow={(cand) => {
              const leftS = seriesGroups.find((g) =>
                g.chapters.some((c) => c.entryId === cand.leftEntryId)
              );
              const rightS = seriesGroups.find((g) =>
                g.chapters.some((c) => c.entryId === cand.rightEntryId)
              );
              if (leftS && rightS && leftS.id !== rightS.id) {
                setMergeWindowSeries([leftS, rightS]);
              }
            }}
            canOpenInMergeWindow={(cand) => {
              const leftS = seriesGroups.find((g) =>
                g.chapters.some((c) => c.entryId === cand.leftEntryId)
              );
              const rightS = seriesGroups.find((g) =>
                g.chapters.some((c) => c.entryId === cand.rightEntryId)
              );
              return Boolean(leftS && rightS && leftS.id !== rightS.id);
            }}
            onClose={() => setShowBorderlineReview(false)}
          />
        )}
      </div>

      {/* Main Content Area: EmptyState | Table (default) | Grid | Compact */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!catalog && !searching && (
          <EmptyState
            icon={<Search className="w-8 h-8" />}
            title="Search an artist or circle catalog"
            description="Query DLsite, E-Hentai, MangaUpdates, nhentai, and MangaDex simultaneously to group chapters, audit missing metadata, and queue batch uploads."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {ARTIST_PRESETS.map((preset) => (
                  <Button
                    key={`${preset.scope}:${preset.query}`}
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setQuery(preset.query);
                      setScope(preset.scope);
                      void runArtistSearch(preset.query, preset.scope, false);
                    }}
                  >
                    Try “{preset.label}”
                  </Button>
                ))}
              </div>
            }
          />
        )}

        {!catalog && searching && (
          <div className="flex-1 flex items-center justify-center gap-2.5 text-[13px] text-fg-muted">
            <Loader2 className="w-4 h-4 animate-spin text-accent" />
            <span>Querying 5 metadata sourcers for “{query}”…</span>
          </div>
        )}

        {catalog && displayLayout === 'table' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <CatalogTable
              rows={filteredRows}
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
              activeRowId={activeWorkId}
              onActivateRow={(row) => openWorkDetails(row, 'upload')}
              onSelectSimilar={viewMode === 'grouped' ? handleSelectSimilar : undefined}
              onUnmergeSeries={viewMode === 'grouped' ? (s) => setUnmergeTargetSeries(s) : undefined}
              onToggleExclude={toggleExcludeRow}
            />
            {catalog.hasMore && (
              <div className="px-3 py-2 border-t border-line bg-raised flex items-center justify-center shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  Load more results from sourcers
                </Button>
              </div>
            )}
          </div>
        )}

        {catalog && displayLayout !== 'table' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            <CatalogVirtualizedGrid
              items={filteredRows}
              getKey={(r) => r.id}
              className={
                displayLayout === 'grid'
                  ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5'
                  : 'grid grid-cols-1 md:grid-cols-2 gap-2.5'
              }
              renderItem={(row) =>
                row.series ? (
                  <CatalogSeriesCard
                    series={row.series}
                    displayTitle={row.title}
                    displayCover={row.coverUrl}
                    dateLabel={row.series.latestReleaseDate}
                    coverage={row.coverage}
                    chapterCount={row.chapterCount}
                    uniqueLanguages={row.languages}
                    hasCompilation00={row.series.chapters.some(
                      (c) => c.chapterKind === 'compilation' || c.chapterNumber === 0
                    )}
                    curationState={row.curationStatus?.state}
                    isDoneStale={row.curationStatus?.isStale}
                    curationNote={row.curationStatus?.record?.note}
                    isEdited={row.isEdited}
                    loadStatus={loadAllState.itemStatusById[row.id]}
                    missingReport={row.missingReport}
                    badge={{
                      state: row.uploadBadge.state,
                      mangaId: row.uploadBadge.mangaId,
                    }}
                    isExcluded={row.isExcluded}
                    isMergeSelected={false}
                    isBatchSelected={selectedIds.has(row.id)}
                    isActive={activeWorkId === row.id}
                    mergeSelectMode={false}
                    batchSelectMode={true}
                    onSelect={() => openWorkDetails(row, 'upload')}
                    onCoverMergeClick={() =>
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(row.id)) next.delete(row.id);
                        else next.add(row.id);
                        return next;
                      })
                    }
                    onToggleExclude={() => toggleExcludeRow(row)}
                    onSelectSimilar={() => handleSelectSimilar(row.series!)}
                    onRequestUnmerge={() => setUnmergeTargetSeries(row.series!)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => openWorkDetails(row, 'upload')}
                    className={`w-full text-left p-2.5 rounded-md border transition-colors cursor-pointer ${
                      activeWorkId === row.id
                        ? 'border-accent bg-selected'
                        : 'border-line bg-panel hover:bg-hover'
                    }`}
                  >
                    <p className="text-[13px] font-medium text-fg truncate">{row.title}</p>
                    <p className="text-[11px] font-mono text-fg-muted mt-0.5">
                      {row.sourcedCount}/{row.chapterCount} ch · {row.languages.join('/')}
                    </p>
                  </button>
                )
              }
            />
          </div>
        )}
      </div>

      {/* Overlays (all using src/ui/Overlay.tsx) */}
      <SeriesMergeWindowModal
        selectedSeries={mergeWindowSeries}
        onClose={() => setMergeWindowSeries([])}
        onApply={(lanes) => {
          curation.handleApplyMergeWindow(lanes);
          setMergeWindowSeries([]);
          setSelectedIds(new Set());
        }}
      />

      <SeriesUnmergeDialog
        series={unmergeTargetSeries}
        hasMatchingSnapshot={curation.activeHistory.length > 0}
        snapshotLabel={curation.activeHistory[curation.activeHistory.length - 1]?.label}
        onUnmerge={(series, mode) => {
          curation.handleUnmergeSeries(series, mode);
          setUnmergeTargetSeries(null);
        }}
        onClose={() => setUnmergeTargetSeries(null)}
      />

      <PublishGateConfirmModal
        open={Boolean(publishGateState)}
        totalRequested={publishGateState?.allTargetIds.length ?? 0}
        doneVerifiedCount={publishGateState?.doneVerifiedIds.length ?? 0}
        unverifiedItems={publishGateState?.unverifiedItems ?? []}
        onProceedAll={() => {
          const ids = publishGateState?.allTargetIds ?? [];
          setPublishGateState(null);
          void executeBatchUpload(ids);
        }}
        onProceedOnlyDone={() => {
          const ids = publishGateState?.doneVerifiedIds ?? [];
          setPublishGateState(null);
          void executeBatchUpload(ids);
        }}
        onCancel={() => setPublishGateState(null)}
      />

      <CompilationSplitModal
        target={bundleSplitContext?.target ?? null}
        onClose={() => setBundleSplitContext(null)}
        onApproveSplit={(
          proposals: SplitProposalItem[],
          inspection: InspectSplitResponse,
          _dedupChoices?: SplitDedupChoiceMap
        ) => {
          if (!bundleSplitContext) return;
          const series = seriesGroups.find((g) => g.id === bundleSplitContext.seriesId);
          if (!series) {
            setBundleSplitContext(null);
            return;
          }
          const editKey = getSeriesEditKey(series.id);
          const existingSnap = sessionEdits[editKey];
          const baseChapters = existingSnap?.chapters ?? getSeriesChapters(series);
          const targetChapter =
            baseChapters.find((c) => c.chapterNumber === '00') ?? baseChapters[0];
          if (targetChapter) {
            const applied = applyUniversalChapterSplit({
              chapters: baseChapters,
              splitBackups: existingSnap?.splitBackups ?? [],
              sourceChapter: targetChapter,
              proposals,
              sourceLabel: inspection.sourceLabel || targetChapter.title,
            });
            setSessionEdits((prev) => ({
              ...prev,
              [editKey]: {
                draft:
                  existingSnap?.draft ??
                  buildMangaDotDraftFromMetadata(getSeriesMetadata(series)).draft,
                targetMode: existingSnap?.targetMode ?? 'create-new',
                existingMangaId: existingSnap?.existingMangaId ?? '',
                chapters: applied.chapters,
                splitBackups: applied.splitBackups,
                localCover: existingSnap?.localCover ?? null,
                isDirty: true,
              },
            }));
            setSnapshotRevision((r) => r + 1);
            pushToast(`Created ${proposals.length} split chapters`, { tone: 'ok' });
          }
          setBundleSplitContext(null);
        }}
      />

      {/* Right-hand DetailsPanel header actions & content rendered via direct React Portals (zero useEffect JSX sync) */}
      {activeDetailsData &&
        detailsPortal.headerActionsEl &&
        createPortal(
          <div className="inline-flex items-center border border-line rounded overflow-hidden">
            <button
              type="button"
              onClick={() => handleStepActiveRow(-1)}
              disabled={filteredRows.length < 2}
              aria-label="Previous work"
              title="Previous work"
              className="h-7 w-7 inline-flex items-center justify-center text-fg-muted hover:text-fg hover:bg-hover disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleStepActiveRow(1)}
              disabled={filteredRows.length < 2}
              aria-label="Next work"
              title="Next work"
              className="h-7 w-7 inline-flex items-center justify-center border-l border-line text-fg-muted hover:text-fg hover:bg-hover disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>,
          detailsPortal.headerActionsEl
        )}

      {activeDetailsData &&
        detailsPortal.bodyEl &&
        createPortal(
          <CatalogDetailsContent
            activeTab={detailsTab}
            onTabChange={setDetailsTab}
            contextKey={activeDetailsData.contextKey}
            series={activeDetailsData.activeSeries}
            entry={activeDetailsData.activeEntry}
            allSeries={seriesGroups}
            artistKey={artistKey}
            artistLabel={catalog?.query || query}
            metadata={activeDetailsData.meta}
            initialDraft={activeDetailsData.initialDraft}
            initialChapters={activeDetailsData.initialChapters}
            initialExistingMatch={
              activeDetailsData.activeRow.uploadBadge.mangaId !== undefined
                ? {
                    id: activeDetailsData.activeRow.uploadBadge.mangaId,
                    title:
                      activeDetailsData.activeRow.uploadBadge.mangaTitle ||
                      activeDetailsData.activeRow.title,
                    url: activeDetailsData.activeRow.uploadBadge.mangaUrl || '',
                  }
                : null
            }
            snapshot={activeDetailsData.snap}
            snapshotRevision={snapshotRevision}
            isHydrating={Boolean(
              activeDetailsData.activeEntry && resolvingIds.has(activeDetailsData.activeEntry.id)
            )}
            resolveError={
              activeDetailsData.activeEntry
                ? resolveErrors[activeDetailsData.activeEntry.id]
                : undefined
            }
            uploadToken={uploadToken}
            preferLocalStorage={storeLocallyForUpload}
            seriesIndex={activeRowIndex >= 0 ? activeRowIndex : 0}
            totalSeriesCount={filteredRows.length}
            statusInfo={activeDetailsData.activeRow.curationStatus}
            preflight={activeDetailsData.preflight}
            hasNextUndone={Boolean(activeDetailsData.nextUndoneRow)}
            classificationRules={curation.classificationRules}
            history={curation.activeHistory}
            backups={curation.curationBackups}
            restoringBackup={curation.restoringBackup}
            onStepPrev={() => handleStepActiveRow(-1)}
            onStepNext={() => handleStepActiveRow(1)}
            onSetState={(nextState, opts) => {
              if (activeDetailsData.activeSeries) {
                curation.setSeriesCurationState(activeDetailsData.activeSeries, nextState, opts);
              }
            }}
            onDoneAndNext={(acks) => {
              if (activeDetailsData.activeSeries) {
                curation.setSeriesCurationState(activeDetailsData.activeSeries, 'done', {
                  acknowledgedChecks: acks,
                });
              }
              if (activeDetailsData.nextUndoneRow) {
                openWorkDetails(activeDetailsData.nextUndoneRow, detailsTab);
              }
            }}
            onMarkAllCompleteEditionsIntentional={() => {
              if (!activeDetailsData.activeSeries) return;
              const ids = activeDetailsData.completeEditions
                .map((c) => c.chapterId)
                .filter((id): id is string => Boolean(id));
              const nextIntentional = Array.from(
                new Set([...activeDetailsData.intentionalIds, ...ids])
              );
              curation.setSeriesCurationState(
                activeDetailsData.activeSeries,
                activeDetailsData.activeRow.curationStatus?.state ?? 'in_progress',
                { intentionalCompleteEditionIds: nextIntentional }
              );
              pushToast(
                `Marked complete editions intentional in "${activeDetailsData.activeSeries.baseTitle}"`,
                { tone: 'info' }
              );
            }}
            onPullSeriesIntoCurrent={(candidate) => {
              if (!activeDetailsData.activeSeries) return;
              setMergeWindowSeries([activeDetailsData.activeSeries, candidate]);
            }}
            onSnapshotChange={handleWorkbenchSnapshotChange}
            onJobUpdate={(job: PipelineJobState) => {
              const doneCount = job.chapters.filter((c) => c.stage === 'uploaded').length;
              const failCount = job.chapters.filter((c) => c.stage === 'failed').length;
              if (job.mangaId !== undefined && job.mangaId !== null) {
                const key = normalizeTitleRecordKey(
                  job.entryTitle || activeDetailsData.activeRow.title
                );
                if (key) {
                  updateUploadRecords((prev) => ({
                    ...prev,
                    [key]: {
                      seriesId: prev[key]?.seriesId || activeDetailsData.activeRow.id,
                      presenceChecked: true,
                      mangaDotMatch: prev[key]?.mangaDotMatch,
                      uploadedMangaId: job.mangaId,
                      uploadedMangaUrl: job.mangaUrl,
                      uploadedChaptersCount: doneCount,
                      lastJobStatus: job.status,
                      updatedAt: new Date().toISOString(),
                    },
                  }));
                }
              }
              upsertJob({
                id: `pipeline:${job.jobId}`,
                kind: 'pipeline',
                title: job.entryTitle || activeDetailsData.activeRow.title,
                ownerTabId: tabId,
                status:
                  job.status === 'running'
                    ? 'running'
                    : job.status === 'completed'
                      ? 'completed'
                      : job.status === 'partial'
                        ? 'completed_with_errors'
                        : job.status === 'cancelled'
                          ? 'cancelled'
                          : 'failed',
                completedUnits: doneCount + failCount,
                totalUnits: Math.max(1, job.chapters.length),
                currentStep: `${doneCount}/${job.chapters.length} chapters uploaded`,
                startedAt: job.startedAt,
                finishedAt: job.finishedAt,
              });
            }}
            onChangeChapters={(nextChapters, actionLabel) => {
              const { contextKey, initialDraft } = activeDetailsData;
              setSessionEdits((prev) => {
                const existing = prev[contextKey];
                return {
                  ...prev,
                  [contextKey]: {
                    draft: existing?.draft ?? initialDraft,
                    targetMode: existing?.targetMode ?? 'create-new',
                    existingMangaId: existing?.existingMangaId ?? '',
                    chapters: nextChapters,
                    splitBackups: existing?.splitBackups ?? [],
                    localCover: existing?.localCover ?? null,
                    isDirty: true,
                  },
                };
              });
              setSnapshotRevision((r) => r + 1);
              pushToast(actionLabel, { tone: 'info' });
            }}
            onSelectTitle={(nextTitle) => {
              const { contextKey, initialDraft, initialChapters } = activeDetailsData;
              setSessionEdits((prev) => {
                const existing = prev[contextKey];
                return {
                  ...prev,
                  [contextKey]: {
                    draft: { ...(existing?.draft ?? initialDraft), title: nextTitle },
                    targetMode: existing?.targetMode ?? 'create-new',
                    existingMangaId: existing?.existingMangaId ?? '',
                    chapters: existing?.chapters ?? initialChapters,
                    splitBackups: existing?.splitBackups ?? [],
                    localCover: existing?.localCover ?? null,
                    isDirty: true,
                  },
                };
              });
              setSnapshotRevision((r) => r + 1);
            }}
            onSelectCover={(nextCoverUrl) => {
              const { contextKey, initialDraft, initialChapters } = activeDetailsData;
              setSessionEdits((prev) => {
                const existing = prev[contextKey];
                return {
                  ...prev,
                  [contextKey]: {
                    draft: { ...(existing?.draft ?? initialDraft), coverUrl: nextCoverUrl },
                    targetMode: existing?.targetMode ?? 'create-new',
                    existingMangaId: existing?.existingMangaId ?? '',
                    chapters: existing?.chapters ?? initialChapters,
                    splitBackups: existing?.splitBackups ?? [],
                    localCover: null,
                    isDirty: true,
                  },
                };
              });
              setSnapshotRevision((r) => r + 1);
            }}
            onSaveRules={curation.handleSaveRules}
            onRefreshMetadata={() => {
              if (activeDetailsData.activeEntry) {
                void resolveEntryDeep(activeDetailsData.activeEntry);
              }
            }}
            onApplySelectiveRegen={(payload: SelectiveRegenResultPayload) => {
              const { activeEntry, contextKey, initialDraft, initialChapters } = activeDetailsData;
              if (activeEntry) {
                setResolvedCache((prev) => ({ ...prev, [activeEntry.id]: payload.metadata }));
              }
              setSessionEdits((prev) => {
                const existing = prev[contextKey];
                const baseDraft = existing?.draft ?? initialDraft;
                const regenDraft = buildMangaDotDraftFromMetadata(payload.metadata).draft;
                const mergedDraft = mergeDraftWithRegenerated(
                  baseDraft,
                  regenDraft,
                  payload.mergeMode
                ).draft;
                const mergedChapters =
                  payload.discoveredChapters.length > 0
                    ? mergeDiscoveredChapters(
                        existing?.chapters ?? initialChapters,
                        payload.discoveredChapters
                      ).chapters
                    : existing?.chapters ?? initialChapters;
                return {
                  ...prev,
                  [contextKey]: {
                    draft: mergedDraft,
                    targetMode: existing?.targetMode ?? 'create-new',
                    existingMangaId: existing?.existingMangaId ?? '',
                    chapters: mergedChapters,
                    splitBackups: existing?.splitBackups ?? [],
                    localCover: existing?.localCover ?? null,
                    isDirty: true,
                  },
                };
              });
              setSnapshotRevision((r) => r + 1);
              pushToast('Applied selective metadata regeneration', { tone: 'ok' });
            }}
            onOpenBundleSplit={(bundle) => {
              if (!activeDetailsData.activeSeries) return;
              const entryMatch = entriesById.get(bundle.entryId);
              const sourceUrl = entryMatch?.editions.find(
                (ed) => (ed.source === 'nhentai' || ed.source === 'e-hentai') && ed.url
              )?.url;
              setBundleSplitContext({
                seriesId: activeDetailsData.activeSeries.id,
                bundle,
                target: {
                  label: bundle.label,
                  baseChapterNumber: '00',
                  sourceUrl,
                  totalPagesHint: bundle.entry.pageCount,
                  existingStandaloneChapters: activeDetailsData.effectiveChapters.filter(
                    (c) => c.chapterNumber !== '00'
                  ),
                },
              });
            }}
            onRestoreHistoryBefore={curation.handleRestoreHistoryBefore}
            onRestoreDiskBackup={(fn) => void curation.handleRestoreDiskBackup(fn)}
            onOpenInCompose={() =>
              openComposeTab({
                title: activeDetailsData.activeRow.title,
                initialMetadata: activeDetailsData.meta,
              })
            }
          />,
          detailsPortal.bodyEl
        )}
    </div>
  );
};
