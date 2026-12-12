import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ArtistSearchScope, CanonicalMetadata } from '../core/types';
import type {
  ArtistHistoryEntry,
  CatalogUploadRecord,
  InfoResponse,
  LookupHistoryEntry,
  ResolveResponse,
} from '../types/api';
import type { SemanticTone, ToastItem } from '../ui';
import type { ActivityLogEntry, ProblemItem, WorkbenchJob } from './jobsTypes';
import { isJobActive } from './jobsTypes';
import {
  fetchServerWorkbenchState,
  pushServerWorkbenchPatch,
} from './persistenceClient';
import {
  DEFAULT_LAYOUT,
  loadArtistHistory,
  loadComposeDraftsIndex,
  loadLookupHistory,
  loadPersistedTabs,
  loadWorkbenchLayout,
  loadWorkbenchSettings,
  normalizeWorkbenchSettings,
  safeGetStorage,
  safeSetStorage,
  saveArtistHistory,
  saveComposeDraftsIndex,
  saveLookupHistory,
  savePersistedTabs,
  saveWorkbenchLayout,
  saveWorkbenchSettings,
  type DensityMode,
  type DockTab,
  type PersistedDraftDescriptor,
  type RailSection,
  type SystemPageKind,
  type ThemeMode,
  type WorkbenchLayoutState,
  type WorkbenchSettings,
  type WorkspaceTab,
  type WorkspaceTabParams,
} from './settings';

const CATALOG_UPLOADS_STORAGE_KEY = 'manga-metadata-hub:catalog-uploads:v1';
const CATALOG_EXCLUDED_STORAGE_KEY = 'manga-metadata-hub:catalog-excluded:v1';

function loadLocalUploadRecords(): Record<string, CatalogUploadRecord> {
  const raw = safeGetStorage(CATALOG_UPLOADS_STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, CatalogUploadRecord>)
      : {};
  } catch {
    return {};
  }
}

function saveLocalUploadRecords(records: Record<string, CatalogUploadRecord>): void {
  safeSetStorage(CATALOG_UPLOADS_STORAGE_KEY, JSON.stringify(records));
}

function loadLocalExcludedKeys(): string[] {
  const raw = safeGetStorage(CATALOG_EXCLUDED_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function saveLocalExcludedKeys(keys: string[]): void {
  safeSetStorage(CATALOG_EXCLUDED_STORAGE_KEY, JSON.stringify(keys));
}

export interface DetailsPanelSlot {
  ownerTabId: string;
  title: string;
  subtitle?: string;
}

export interface DetailsPortalHosts {
  bodyEl: HTMLDivElement | null;
  headerActionsEl: HTMLDivElement | null;
  setBodyEl: (el: HTMLDivElement | null) => void;
  setHeaderActionsEl: (el: HTMLDivElement | null) => void;
}

interface WorkbenchContextValue {
  activeSection: RailSection;
  setActiveSection: (section: RailSection) => void;

  tabs: WorkspaceTab[];
  activeTabId: string;
  activeTab: WorkspaceTab | undefined;
  setActiveTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  updateTab: (tabId: string, patch: Partial<Pick<WorkspaceTab, 'title' | 'dirty' | 'params'>>) => void;

  openCatalogTab: (artistQuery?: string, artistScope?: ArtistSearchScope) => string;
  openComposeTab: (opts?: {
    title?: string;
    draftKey?: string;
    initialMetadata?: CanonicalMetadata | null;
    metadataOnly?: boolean;
  }) => string;
  openResolveTab: (rawInput?: string, mode?: 'single' | 'bulk') => string;
  openArchiveTab: (subTab?: 'archive' | 'tags') => string;
  openJobsTab: () => string;
  openSystemTab: (page?: SystemPageKind) => string;

  layout: WorkbenchLayoutState;
  updateLayout: (patch: Partial<WorkbenchLayoutState>) => void;
  toggleSidePanel: () => void;
  toggleBottomDock: (tab?: DockTab) => void;

  settings: WorkbenchSettings;
  updateSettings: (patch: Partial<WorkbenchSettings>) => void;
  setTheme: (theme: ThemeMode) => void;
  setDensity: (density: DensityMode) => void;
  settingsDialogOpen: boolean;
  setSettingsDialogOpen: (open: boolean) => void;

  // Session-only memory state (uploadToken is NEVER persisted)
  uploadToken: string;
  setUploadToken: (token: string) => void;
  serverInfo: InfoResponse | null;
  mangaDotConnected: boolean | null;
  refreshServerInfo: () => Promise<void>;

  // Shared lookup & artist histories
  lookupHistory: LookupHistoryEntry[];
  recordLookupEntry: (rawInput: string, payload: ResolveResponse) => void;
  clearLookupHistory: () => void;
  artistHistory: ArtistHistoryEntry[];
  recordArtistHistory: (entry: ArtistHistoryEntry) => void;
  clearArtistHistory: () => void;

  // Compose drafts index
  draftsIndex: PersistedDraftDescriptor[];
  upsertDraftDescriptor: (desc: PersistedDraftDescriptor) => void;
  removeDraftDescriptor: (draftKey: string) => void;

  // Shared MangaDot upload records & excluded catalog keys (persisted across restarts)
  uploadRecords: Record<string, CatalogUploadRecord>;
  updateUploadRecords: (
    updater: (prev: Record<string, CatalogUploadRecord>) => Record<string, CatalogUploadRecord>
  ) => void;
  excludedKeys: string[];
  updateExcludedKeys: (updater: (prev: string[]) => string[]) => void;

  // Unified jobs, activity log, problems
  jobs: WorkbenchJob[];
  activeJobCount: number;
  failedJobCount: number;
  upsertJob: (job: WorkbenchJob) => void;
  removeJob: (id: string) => void;
  dismissFinishedJobs: () => void;

  activityLog: ActivityLogEntry[];
  logActivity: (source: string, message: string, tone?: ActivityLogEntry['tone']) => void;
  clearActivityLog: () => void;

  problems: ProblemItem[];
  setProblemsForSource: (sourceId: string, items: ProblemItem[]) => void;

  // Notifications
  toasts: ToastItem[];
  pushToast: (
    message: string,
    opts?: { tone?: SemanticTone; actionLabel?: string; onAction?: () => void; durationMs?: number }
  ) => void;
  dismissToast: (id: string) => void;

  // Right-hand contextual DetailsPanel slot setter (scalar metadata only; content renders via DetailsPortalContext)
  setDetailsSlot: (
    next: DetailsPanelSlot | null | ((prev: DetailsPanelSlot | null) => DetailsPanelSlot | null)
  ) => void;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);
const DetailsSlotContext = createContext<DetailsPanelSlot | null>(null);
const DetailsPortalContext = createContext<DetailsPortalHosts>({
  bodyEl: null,
  headerActionsEl: null,
  setBodyEl: () => {},
  setHeaderActionsEl: () => {},
});

export const WorkbenchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<WorkbenchSettings>(loadWorkbenchSettings);
  const [layout, setLayout] = useState<WorkbenchLayoutState>(loadWorkbenchLayout);
  const initialTabs = useMemo(
    () => loadPersistedTabs(settings.restoreTabsOnLaunch),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [tabs, setTabs] = useState<WorkspaceTab[]>(initialTabs.tabs);
  const [activeTabId, setActiveTabId] = useState<string>(initialTabs.activeTabId);
  const [activeSection, setActiveSectionState] = useState<RailSection>(
    () => initialTabs.tabs.find((t) => t.id === initialTabs.activeTabId)?.kind ?? 'catalog'
  );

  // Memory-only upload token
  const [uploadToken, setUploadToken] = useState('');
  const [serverInfo, setServerInfo] = useState<InfoResponse | null>(null);
  const [mangaDotConnected, setMangaDotConnected] = useState<boolean | null>(null);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);

  const [lookupHistory, setLookupHistory] = useState<LookupHistoryEntry[]>(loadLookupHistory);
  const [artistHistory, setArtistHistory] = useState<ArtistHistoryEntry[]>(loadArtistHistory);
  const [draftsIndex, setDraftsIndex] = useState<PersistedDraftDescriptor[]>(loadComposeDraftsIndex);
  const [uploadRecords, setUploadRecords] =
    useState<Record<string, CatalogUploadRecord>>(loadLocalUploadRecords);
  const [excludedKeys, setExcludedKeys] = useState<string[]>(loadLocalExcludedKeys);

  const [jobsMap, setJobsMap] = useState<Record<string, WorkbenchJob>>({});
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>([]);
  const [problemsBySource, setProblemsBySource] = useState<Record<string, ProblemItem[]>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [detailsSlot, setDetailsSlotRaw] = useState<DetailsPanelSlot | null>(null);
  const [detailsBodyEl, setDetailsBodyElRaw] = useState<HTMLDivElement | null>(null);
  const [detailsHeaderActionsEl, setDetailsHeaderActionsElRaw] = useState<HTMLDivElement | null>(
    null
  );

  const setDetailsSlot = useCallback(
    (
      nextOrUpdater:
        | DetailsPanelSlot
        | null
        | ((prev: DetailsPanelSlot | null) => DetailsPanelSlot | null)
    ) => {
      setDetailsSlotRaw((prev) => {
        const next =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        if (prev === next) return prev;
        if (
          prev &&
          next &&
          prev.ownerTabId === next.ownerTabId &&
          prev.title === next.title &&
          prev.subtitle === next.subtitle
        ) {
          return prev;
        }
        return next;
      });
    },
    []
  );

  const setDetailsBodyEl = useCallback((el: HTMLDivElement | null) => {
    setDetailsBodyElRaw((prev) => (prev === el ? prev : el));
  }, []);

  const setDetailsHeaderActionsEl = useCallback((el: HTMLDivElement | null) => {
    setDetailsHeaderActionsElRaw((prev) => (prev === el ? prev : el));
  }, []);

  const detailsPortalValue = useMemo<DetailsPortalHosts>(
    () => ({
      bodyEl: detailsBodyEl,
      headerActionsEl: detailsHeaderActionsEl,
      setBodyEl: setDetailsBodyEl,
      setHeaderActionsEl: setDetailsHeaderActionsEl,
    }),
    [detailsBodyEl, detailsHeaderActionsEl, setDetailsBodyEl, setDetailsHeaderActionsEl]
  );

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const serverHydratedRef = useRef(false);
  const serverSyncTimerRef = useRef<number | null>(null);

  // Hydrate durable workbench state from server store on boot (reconciles when browser cache
  // is empty or server has newer state, and seeds server if server store is brand-new)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const serverState = await fetchServerWorkbenchState();
      if (cancelled) return;
      if (serverState && serverState.updatedAt) {
        if (serverState.settings && typeof serverState.settings === 'object') {
          setSettings((prev) => {
            const merged = normalizeWorkbenchSettings(
              serverState.settings as Partial<WorkbenchSettings>,
              prev
            );
            saveWorkbenchSettings(merged);
            return merged;
          });
        }
        if (serverState.layout && typeof serverState.layout === 'object') {
          const parsed = serverState.layout as Partial<WorkbenchLayoutState>;
          setLayout((prev) => {
            const next: WorkbenchLayoutState = {
              sidePanelOpen:
                typeof parsed.sidePanelOpen === 'boolean'
                  ? parsed.sidePanelOpen
                  : prev.sidePanelOpen,
              sidePanelWidth:
                typeof parsed.sidePanelWidth === 'number'
                  ? Math.max(200, Math.min(400, parsed.sidePanelWidth))
                  : prev.sidePanelWidth,
              detailsPanelOpen:
                typeof parsed.detailsPanelOpen === 'boolean'
                  ? parsed.detailsPanelOpen
                  : prev.detailsPanelOpen,
              detailsPanelWidth:
                typeof parsed.detailsPanelWidth === 'number'
                  ? Math.max(320, Math.min(820, parsed.detailsPanelWidth))
                  : prev.detailsPanelWidth,
              detailsPanelExpanded:
                typeof parsed.detailsPanelExpanded === 'boolean'
                  ? parsed.detailsPanelExpanded
                  : prev.detailsPanelExpanded,
              bottomDockOpen:
                typeof parsed.bottomDockOpen === 'boolean'
                  ? parsed.bottomDockOpen
                  : prev.bottomDockOpen,
              bottomDockHeight:
                typeof parsed.bottomDockHeight === 'number'
                  ? Math.max(140, Math.min(460, parsed.bottomDockHeight))
                  : prev.bottomDockHeight,
              bottomDockTab:
                parsed.bottomDockTab === 'jobs' ||
                parsed.bottomDockTab === 'activity' ||
                parsed.bottomDockTab === 'problems'
                  ? parsed.bottomDockTab
                  : DEFAULT_LAYOUT.bottomDockTab,
            };
            saveWorkbenchLayout(next);
            return next;
          });
        }
        if (Array.isArray(serverState.tabs) && serverState.tabs.length > 0) {
          const validKinds = new Set<RailSection>([
            'catalog',
            'compose',
            'resolve',
            'archives',
            'jobs',
            'system',
          ]);
          const cleanTabs = (serverState.tabs as WorkspaceTab[]).filter(
            (t) =>
              Boolean(t) &&
              typeof t.id === 'string' &&
              validKinds.has(t.kind) &&
              typeof t.title === 'string'
          );
          if (cleanTabs.length > 0) {
            const initialIsDefaultOnly =
              initialTabs.tabs.length === 1 &&
              initialTabs.tabs[0].id === 'tab-catalog-home' &&
              !initialTabs.tabs[0].params?.artistQuery;
            if (initialIsDefaultOnly) {
              const nextActive =
                typeof serverState.activeTabId === 'string' &&
                cleanTabs.some((t) => t.id === serverState.activeTabId)
                  ? serverState.activeTabId
                  : cleanTabs[0].id;
              const found = cleanTabs.find((t) => t.id === nextActive);
              setTabs(cleanTabs);
              setActiveTabId(nextActive);
              if (found) setActiveSectionState(found.kind);
              savePersistedTabs(cleanTabs, nextActive);
            }
          }
        }
        if (Array.isArray(serverState.artistHistory) && serverState.artistHistory.length > 0) {
          setArtistHistory((prev) => {
            const byKey = new Map<string, ArtistHistoryEntry>();
            for (const entry of [...(serverState.artistHistory as ArtistHistoryEntry[]), ...prev]) {
              if (!entry || typeof entry.query !== 'string' || !entry.query.trim()) continue;
              const k = `${entry.scope}:${entry.query.trim().toLowerCase()}`;
              const existing = byKey.get(k);
              if (
                !existing ||
                (entry.timestamp || '').localeCompare(existing.timestamp || '') > 0
              ) {
                byKey.set(k, entry);
              }
            }
            const merged = Array.from(byKey.values())
              .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
              .slice(0, 30);
            saveArtistHistory(merged);
            return merged;
          });
        }
        if (Array.isArray(serverState.lookupHistory) && serverState.lookupHistory.length > 0) {
          setLookupHistory((prev) => {
            const byKey = new Map<string, LookupHistoryEntry>();
            for (const entry of [...(serverState.lookupHistory as LookupHistoryEntry[]), ...prev]) {
              if (!entry || typeof entry.rawInput !== 'string' || !entry.metadata?.title?.display) {
                continue;
              }
              const existing = byKey.get(entry.rawInput);
              if (
                !existing ||
                (entry.timestamp || '').localeCompare(existing.timestamp || '') > 0
              ) {
                byKey.set(entry.rawInput, entry);
              }
            }
            const merged = Array.from(byKey.values())
              .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
              .slice(0, 20);
            saveLookupHistory(merged);
            return merged;
          });
        }
        if (Array.isArray(serverState.draftsIndex) && serverState.draftsIndex.length > 0) {
          setDraftsIndex((prev) => {
            const byKey = new Map<string, PersistedDraftDescriptor>();
            for (const d of [...(serverState.draftsIndex as PersistedDraftDescriptor[]), ...prev]) {
              if (!d || typeof d.draftKey !== 'string') continue;
              const existing = byKey.get(d.draftKey);
              if (!existing || (d.updatedAt || '').localeCompare(existing.updatedAt || '') > 0) {
                byKey.set(d.draftKey, d);
              }
            }
            const merged = Array.from(byKey.values())
              .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
              .slice(0, 30);
            saveComposeDraftsIndex(merged);
            return merged;
          });
        }
        if (serverState.uploadRecords && typeof serverState.uploadRecords === 'object') {
          setUploadRecords((prev) => {
            const merged = {
              ...(serverState.uploadRecords as Record<string, CatalogUploadRecord>),
              ...prev,
            };
            saveLocalUploadRecords(merged);
            return merged;
          });
        }
        if (Array.isArray(serverState.excludedKeys) && serverState.excludedKeys.length > 0) {
          setExcludedKeys((prev) => {
            const merged = Array.from(
              new Set([
                ...(serverState.excludedKeys as unknown[]).filter(
                  (k): k is string => typeof k === 'string'
                ),
                ...prev,
              ])
            );
            saveLocalExcludedKeys(merged);
            return merged;
          });
        }
      }
      serverHydratedRef.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Apply theme (light / dark / auto) and density to <html>
  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      const prefersDark =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark =
        settings.theme === 'dark' || (settings.theme === 'auto' && prefersDark);
      root.classList.toggle('dark', isDark);
    };
    applyTheme();
    root.setAttribute('data-density', settings.density);
    saveWorkbenchSettings(settings);

    if (settings.theme !== 'auto' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => applyTheme();
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }, [settings]);

  useEffect(() => {
    saveWorkbenchLayout(layout);
  }, [layout]);

  useEffect(() => {
    if (settings.restoreTabsOnLaunch) {
      savePersistedTabs(tabs, activeTabId);
    }
  }, [tabs, activeTabId, settings.restoreTabsOnLaunch]);

  // Debounced sync of full workbench state to server local store (never includes uploadToken)
  useEffect(() => {
    if (!serverHydratedRef.current) return;
    if (serverSyncTimerRef.current !== null) {
      window.clearTimeout(serverSyncTimerRef.current);
    }
    serverSyncTimerRef.current = window.setTimeout(() => {
      serverSyncTimerRef.current = null;
      const compactTabs = tabs.slice(0, 20).map((t) => ({
        id: t.id,
        kind: t.kind,
        title: t.title,
        params: t.params
          ? {
              artistQuery: t.params.artistQuery,
              artistScope: t.params.artistScope,
              draftKey: t.params.draftKey,
              metadataOnly: t.params.metadataOnly,
              rawInput: t.params.rawInput,
              resolveMode: t.params.resolveMode,
              systemPage: t.params.systemPage,
              archiveSubTab: t.params.archiveSubTab,
            }
          : undefined,
      }));
      void pushServerWorkbenchPatch({
        settings,
        layout,
        tabs: settings.restoreTabsOnLaunch ? compactTabs : [],
        activeTabId,
        lookupHistory,
        artistHistory,
        draftsIndex,
        uploadRecords,
        excludedKeys,
      });
    }, 350);
    return () => {
      if (serverSyncTimerRef.current !== null) {
        window.clearTimeout(serverSyncTimerRef.current);
      }
    };
  }, [
    settings,
    layout,
    tabs,
    activeTabId,
    lookupHistory,
    artistHistory,
    draftsIndex,
    uploadRecords,
    excludedKeys,
  ]);

  const refreshServerInfo = useCallback(async () => {
    try {
      const [infoRes, statusRes] = await Promise.all([
        fetch('/api/info').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/mangadot/status').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (infoRes) setServerInfo(infoRes as InfoResponse);
      if (statusRes && typeof statusRes === 'object') {
        const s = statusRes as { configured?: boolean; hasSessionCookie?: boolean; hasUploadToken?: boolean };
        setMangaDotConnected(Boolean(s.configured || s.hasSessionCookie || s.hasUploadToken || uploadToken.trim()));
      }
    } catch {
      // Non-fatal
    }
  }, [uploadToken]);

  useEffect(() => {
    void refreshServerInfo();
  }, [refreshServerInfo]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const setActiveTab = useCallback(
    (tabId: string) => {
      setActiveTabId(tabId);
      const found = tabs.find((t) => t.id === tabId);
      if (found) {
        setActiveSectionState(found.kind);
      }
    },
    [tabs]
  );

  const openOrFocusTab = useCallback(
    (
      kind: RailSection,
      title: string,
      params?: WorkspaceTabParams,
      matchFn?: (t: WorkspaceTab) => boolean
    ): string => {
      const prev = tabsRef.current;
      const existing = matchFn ? prev.find(matchFn) : undefined;
      if (existing) {
        const targetId = existing.id;
        setTabs((current) =>
          current.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  title: title || t.title,
                  params: params ? { ...t.params, ...params } : t.params,
                }
              : t
          )
        );
        setActiveSectionState(kind);
        setActiveTabId(targetId);
        return targetId;
      }
      const id = `tab-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setTabs((current) => [...current, { id, kind, title, params }]);
      setActiveSectionState(kind);
      setActiveTabId(id);
      return id;
    },
    []
  );

  const setActiveSection = useCallback(
    (section: RailSection) => {
      if (section === activeSection && layout.sidePanelOpen) {
        // Clicking the active rail icon toggles side panel collapse (VS Code / IDE behavior)
        setLayout((prev) => ({ ...prev, sidePanelOpen: !prev.sidePanelOpen }));
        return;
      }
      setActiveSectionState(section);
      setLayout((prev) => (prev.sidePanelOpen ? prev : { ...prev, sidePanelOpen: true }));
      const matchingTab = tabs.find((t) => t.kind === section);
      if (matchingTab) {
        setActiveTabId(matchingTab.id);
      } else {
        const defaultTitle: Record<RailSection, string> = {
          catalog: 'Catalog Search',
          compose: 'New Draft',
          resolve: 'Resolve',
          archives: 'Archives & Tags',
          jobs: 'Jobs',
          system: 'System',
        };
        const defaultParams: Partial<Record<RailSection, WorkspaceTabParams>> = {
          catalog: { artistQuery: '', artistScope: 'artist' },
          compose: { draftKey: `mmh:compose:draft:${Date.now()}` },
          resolve: { rawInput: '', resolveMode: 'single' },
          archives: { archiveSubTab: 'archive' },
          system: { systemPage: 'architecture' },
        };
        const newTab: WorkspaceTab = {
          id: `tab-${section}-${Date.now()}`,
          kind: section,
          title: defaultTitle[section],
          params: defaultParams[section],
        };
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
      }
    },
    [activeSection, layout.sidePanelOpen, tabs]
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const prev = tabsRef.current;
      const idx = prev.findIndex((t) => t.id === tabId);
      if (idx < 0) return;
      const remaining = prev.filter((t) => t.id !== tabId);
      if (remaining.length === 0) {
        const fallback: WorkspaceTab = {
          id: `tab-catalog-${Date.now()}`,
          kind: 'catalog',
          title: 'Catalog Search',
          params: { artistQuery: '', artistScope: 'artist' },
        };
        setTabs([fallback]);
        setActiveTabId(fallback.id);
        setActiveSectionState('catalog');
      } else {
        setTabs(remaining);
        if (activeTabId === tabId) {
          const neighbor = remaining[Math.min(idx, remaining.length - 1)];
          setActiveTabId(neighbor.id);
          setActiveSectionState(neighbor.kind);
        }
      }
      setDetailsSlot((slot) => (slot?.ownerTabId === tabId ? null : slot));
    },
    [activeTabId, setDetailsSlot]
  );

  const updateTab = useCallback(
    (tabId: string, patch: Partial<Pick<WorkspaceTab, 'title' | 'dirty' | 'params'>>) => {
      setTabs((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (t.id !== tabId) return t;
          const nextTitle = patch.title !== undefined ? patch.title : t.title;
          const nextDirty = patch.dirty !== undefined ? patch.dirty : t.dirty;
          let paramsChanged = false;
          let nextParams = t.params;
          if (patch.params) {
            nextParams = { ...t.params, ...patch.params };
            for (const [k, v] of Object.entries(patch.params)) {
              if ((t.params as Record<string, unknown> | undefined)?.[k] !== v) {
                paramsChanged = true;
                break;
              }
            }
          }
          if (nextTitle === t.title && nextDirty === t.dirty && !paramsChanged) {
            return t;
          }
          changed = true;
          return {
            ...t,
            title: nextTitle,
            dirty: nextDirty,
            params: paramsChanged ? nextParams : t.params,
          };
        });
        return changed ? next : prev;
      });
    },
    []
  );

  const openCatalogTab = useCallback(
    (artistQuery = '', artistScope: ArtistSearchScope = 'artist') => {
      const clean = artistQuery.trim();
      const id = openOrFocusTab(
        'catalog',
        clean || 'Catalog Search',
        { artistQuery: clean, artistScope },
        clean
          ? (t) =>
              t.kind === 'catalog' &&
              (t.params?.artistQuery || '').trim().toLowerCase() === clean.toLowerCase() &&
              (t.params?.artistScope || 'artist') === artistScope
          : undefined
      );
      return id;
    },
    [openOrFocusTab]
  );

  const openComposeTab = useCallback(
    (opts?: {
      title?: string;
      draftKey?: string;
      initialMetadata?: CanonicalMetadata | null;
      metadataOnly?: boolean;
    }) => {
      const draftKey = opts?.draftKey || `mmh:compose:draft:${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const title =
        opts?.title?.trim() ||
        opts?.initialMetadata?.title?.display?.trim() ||
        (opts?.metadataOnly ? 'New Entry (Metadata)' : 'New Draft');
      return openOrFocusTab(
        'compose',
        title,
        {
          draftKey,
          initialMetadata: opts?.initialMetadata ?? null,
          metadataOnly: opts?.metadataOnly,
        },
        opts?.draftKey ? (t) => t.kind === 'compose' && t.params?.draftKey === opts.draftKey : undefined
      );
    },
    [openOrFocusTab]
  );

  const openResolveTab = useCallback(
    (rawInput = '', mode: 'single' | 'bulk' = 'single') => {
      const clean = rawInput.trim();
      return openOrFocusTab(
        'resolve',
        mode === 'bulk' ? 'Bulk Resolve' : clean ? clean.slice(0, 28) : 'Resolve',
        { rawInput: clean, resolveMode: mode },
        !clean && mode === 'single'
          ? (t) => t.kind === 'resolve' && !t.params?.rawInput && t.params?.resolveMode !== 'bulk'
          : undefined
      );
    },
    [openOrFocusTab]
  );

  const openArchiveTab = useCallback(
    (subTab: 'archive' | 'tags' = 'archive') =>
      openOrFocusTab(
        'archives',
        subTab === 'tags' ? 'Tag Normalizer' : 'Archives & Tags',
        { archiveSubTab: subTab },
        (t) => t.kind === 'archives'
      ),
    [openOrFocusTab]
  );

  const openJobsTab = useCallback(
    () => openOrFocusTab('jobs', 'Jobs', undefined, (t) => t.kind === 'jobs'),
    [openOrFocusTab]
  );

  const openSystemTab = useCallback(
    (page: SystemPageKind = 'architecture') => {
      const labelMap: Record<SystemPageKind, string> = {
        tests: 'Unit Tests',
        architecture: 'Architecture',
        quality: 'Quality & Sources',
        settings: 'Settings',
      };
      return openOrFocusTab(
        'system',
        labelMap[page],
        { systemPage: page },
        (t) => t.kind === 'system' && t.params?.systemPage === page
      );
    },
    [openOrFocusTab]
  );

  const updateLayout = useCallback((patch: Partial<WorkbenchLayoutState>) => {
    setLayout((prev) => {
      let changed = false;
      for (const [k, v] of Object.entries(patch)) {
        if (prev[k as keyof WorkbenchLayoutState] !== v) {
          changed = true;
          break;
        }
      }
      return changed ? { ...prev, ...patch } : prev;
    });
  }, []);

  const toggleSidePanel = useCallback(() => {
    setLayout((prev) => ({ ...prev, sidePanelOpen: !prev.sidePanelOpen }));
  }, []);

  const toggleBottomDock = useCallback((tab?: DockTab) => {
    setLayout((prev) => {
      if (tab && (!prev.bottomDockOpen || prev.bottomDockTab !== tab)) {
        return { ...prev, bottomDockOpen: true, bottomDockTab: tab };
      }
      return { ...prev, bottomDockOpen: !prev.bottomDockOpen };
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<WorkbenchSettings>) => {
    setSettings((prev) => {
      let changed = false;
      for (const [k, v] of Object.entries(patch)) {
        if (prev[k as keyof WorkbenchSettings] !== v) {
          changed = true;
          break;
        }
      }
      return changed ? { ...prev, ...patch } : prev;
    });
  }, []);

  const setTheme = useCallback((theme: ThemeMode) => {
    setSettings((prev) => (prev.theme === theme ? prev : { ...prev, theme }));
  }, []);

  const setDensity = useCallback((density: DensityMode) => {
    setSettings((prev) => (prev.density === density ? prev : { ...prev, density }));
  }, []);

  const logActivity = useCallback(
    (source: string, message: string, tone: ActivityLogEntry['tone'] = 'neutral') => {
      const entry: ActivityLogEntry = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        source,
        message,
        tone,
      };
      setActivityLog((prev) => [entry, ...prev].slice(0, 150));
    },
    []
  );

  const clearActivityLog = useCallback(() => setActivityLog([]), []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (
      message: string,
      opts?: {
        tone?: SemanticTone;
        actionLabel?: string;
        onAction?: () => void;
        durationMs?: number;
      }
    ) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [
        ...prev.slice(-4),
        {
          id,
          message,
          tone: opts?.tone ?? 'neutral',
          actionLabel: opts?.actionLabel,
          onAction: opts?.onAction,
        },
      ]);
      logActivity(
        'Workbench',
        message,
        opts?.tone === 'run' || opts?.tone === 'accent' ? 'info' : opts?.tone ?? 'neutral'
      );
      const ms = opts?.durationMs ?? (opts?.actionLabel ? 8500 : 4500);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ms);
    },
    [logActivity]
  );

  const recordLookupEntry = useCallback(
    (targetInput: string, payload: ResolveResponse) => {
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
      setLookupHistory((prev) => {
        const next = [entry, ...prev.filter((h) => h.rawInput !== targetInput)].slice(0, 12);
        saveLookupHistory(next);
        return next;
      });
    },
    []
  );

  const clearLookupHistory = useCallback(() => {
    setLookupHistory([]);
    saveLookupHistory([]);
  }, []);

  const recordArtistHistory = useCallback((entry: ArtistHistoryEntry) => {
    setArtistHistory((prev) => {
      const key = `${entry.scope}:${entry.query.trim().toLowerCase()}`;
      const next = [
        entry,
        ...prev.filter((h) => `${h.scope}:${h.query.trim().toLowerCase()}` !== key),
      ].slice(0, 24);
      saveArtistHistory(next);
      return next;
    });
  }, []);

  const clearArtistHistory = useCallback(() => {
    setArtistHistory([]);
    saveArtistHistory([]);
  }, []);

  const upsertDraftDescriptor = useCallback((desc: PersistedDraftDescriptor) => {
    setDraftsIndex((prev) => {
      const existing = prev.find((d) => d.draftKey === desc.draftKey);
      if (
        existing &&
        prev[0]?.draftKey === desc.draftKey &&
        existing.title === desc.title &&
        existing.chapterCount === desc.chapterCount &&
        Boolean(existing.metadataOnly) === Boolean(desc.metadataOnly)
      ) {
        return prev;
      }
      const next = [desc, ...prev.filter((d) => d.draftKey !== desc.draftKey)].slice(0, 30);
      saveComposeDraftsIndex(next);
      return next;
    });
  }, []);

  const removeDraftDescriptor = useCallback((draftKey: string) => {
    setDraftsIndex((prev) => {
      const next = prev.filter((d) => d.draftKey !== draftKey);
      saveComposeDraftsIndex(next);
      return next;
    });
  }, []);

  const updateUploadRecords = useCallback(
    (updater: (prev: Record<string, CatalogUploadRecord>) => Record<string, CatalogUploadRecord>) => {
      setUploadRecords((prev) => {
        const next = updater(prev);
        if (next !== prev) saveLocalUploadRecords(next);
        return next;
      });
    },
    []
  );

  const updateExcludedKeys = useCallback((updater: (prev: string[]) => string[]) => {
    setExcludedKeys((prev) => {
      const next = updater(prev);
      if (next !== prev) saveLocalExcludedKeys(next);
      return next;
    });
  }, []);

  const upsertJob = useCallback((job: WorkbenchJob) => {
    setJobsMap((prev) => {
      const existing = prev[job.id];
      if (
        existing &&
        existing.status === job.status &&
        existing.title === job.title &&
        existing.completedUnits === job.completedUnits &&
        existing.totalUnits === job.totalUnits &&
        existing.currentStep === job.currentStep &&
        existing.finishedAt === job.finishedAt &&
        existing.batchItems === job.batchItems &&
        existing.localDownload === job.localDownload &&
        Boolean(existing.onCancel) === Boolean(job.onCancel) &&
        Boolean(existing.onRetryFailed) === Boolean(job.onRetryFailed)
      ) {
        return prev;
      }
      return { ...prev, [job.id]: job };
    });
  }, []);

  const removeJob = useCallback((id: string) => {
    setJobsMap((prev) => {
      if (!(id in prev)) return prev;
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
  }, []);

  const dismissFinishedJobs = useCallback(() => {
    setJobsMap((prev) => {
      const next: Record<string, WorkbenchJob> = {};
      for (const [id, job] of Object.entries(prev)) {
        if (isJobActive(job.status)) next[id] = job;
      }
      return next;
    });
  }, []);

  const setProblemsForSource = useCallback((sourceId: string, items: ProblemItem[]) => {
    setProblemsBySource((prev) => {
      if (items.length === 0) {
        if (!(sourceId in prev)) return prev;
        const next = { ...prev };
        delete next[sourceId];
        return next;
      }
      return { ...prev, [sourceId]: items };
    });
  }, []);

  const jobs = useMemo(
    () =>
      Object.values(jobsMap).sort((a, b) => {
        const aActive = isJobActive(a.status) ? 0 : 1;
        const bActive = isJobActive(b.status) ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return b.startedAt.localeCompare(a.startedAt);
      }),
    [jobsMap]
  );

  const activeJobCount = useMemo(
    () => jobs.filter((j) => isJobActive(j.status)).length,
    [jobs]
  );
  const failedJobCount = useMemo(
    () =>
      jobs.filter((j) => j.status === 'failed' || j.status === 'completed_with_errors').length,
    [jobs]
  );

  const problems = useMemo(
    () => Object.values(problemsBySource).flat(),
    [problemsBySource]
  );

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      activeSection,
      setActiveSection,
      tabs,
      activeTabId,
      activeTab,
      setActiveTab,
      closeTab,
      updateTab,
      openCatalogTab,
      openComposeTab,
      openResolveTab,
      openArchiveTab,
      openJobsTab,
      openSystemTab,
      layout,
      updateLayout,
      toggleSidePanel,
      toggleBottomDock,
      settings,
      updateSettings,
      setTheme,
      setDensity,
      settingsDialogOpen,
      setSettingsDialogOpen,
      uploadToken,
      setUploadToken,
      serverInfo,
      mangaDotConnected: Boolean(mangaDotConnected || uploadToken.trim()),
      refreshServerInfo,
      lookupHistory,
      recordLookupEntry,
      clearLookupHistory,
      artistHistory,
      recordArtistHistory,
      clearArtistHistory,
      draftsIndex,
      upsertDraftDescriptor,
      removeDraftDescriptor,
      uploadRecords,
      updateUploadRecords,
      excludedKeys,
      updateExcludedKeys,
      jobs,
      activeJobCount,
      failedJobCount,
      upsertJob,
      removeJob,
      dismissFinishedJobs,
      activityLog,
      logActivity,
      clearActivityLog,
      problems,
      setProblemsForSource,
      toasts,
      pushToast,
      dismissToast,
      setDetailsSlot,
    }),
    [
      activeSection,
      setActiveSection,
      tabs,
      activeTabId,
      activeTab,
      setActiveTab,
      closeTab,
      updateTab,
      openCatalogTab,
      openComposeTab,
      openResolveTab,
      openArchiveTab,
      openJobsTab,
      openSystemTab,
      layout,
      updateLayout,
      toggleSidePanel,
      toggleBottomDock,
      settings,
      updateSettings,
      setTheme,
      setDensity,
      settingsDialogOpen,
      uploadToken,
      serverInfo,
      mangaDotConnected,
      refreshServerInfo,
      lookupHistory,
      recordLookupEntry,
      clearLookupHistory,
      artistHistory,
      recordArtistHistory,
      clearArtistHistory,
      draftsIndex,
      upsertDraftDescriptor,
      removeDraftDescriptor,
      uploadRecords,
      updateUploadRecords,
      excludedKeys,
      updateExcludedKeys,
      jobs,
      activeJobCount,
      failedJobCount,
      upsertJob,
      removeJob,
      dismissFinishedJobs,
      activityLog,
      logActivity,
      clearActivityLog,
      problems,
      setProblemsForSource,
      toasts,
      pushToast,
      dismissToast,
      setDetailsSlot,
    ]
  );

  return (
    <WorkbenchContext.Provider value={value}>
      <DetailsSlotContext.Provider value={detailsSlot}>
        <DetailsPortalContext.Provider value={detailsPortalValue}>
          {children}
        </DetailsPortalContext.Provider>
      </DetailsSlotContext.Provider>
    </WorkbenchContext.Provider>
  );
};

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error('useWorkbench must be used inside WorkbenchProvider');
  return ctx;
}

export function useDetailsSlot(): DetailsPanelSlot | null {
  return useContext(DetailsSlotContext);
}

export function useDetailsPortal(): DetailsPortalHosts {
  return useContext(DetailsPortalContext);
}
