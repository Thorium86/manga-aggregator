import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ArtistSearchScope, CanonicalMetadata } from '../core/types';
import type {
  ArtistHistoryEntry,
  InfoResponse,
  LookupHistoryEntry,
  ResolveResponse,
} from '../types/api';
import type { SemanticTone, ToastItem } from '../ui';
import type { ActivityLogEntry, ProblemItem, WorkbenchJob } from './jobsTypes';
import { isJobActive } from './jobsTypes';
import {
  loadArtistHistory,
  loadComposeDraftsIndex,
  loadLookupHistory,
  loadPersistedTabs,
  loadWorkbenchLayout,
  loadWorkbenchSettings,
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

export interface DetailsPanelSlot {
  ownerTabId: string;
  title: string;
  subtitle?: string;
  headerBadges?: React.ReactNode;
  headerActions?: React.ReactNode;
  content: React.ReactNode;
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

  // Right-hand contextual DetailsPanel slot
  detailsSlot: DetailsPanelSlot | null;
  setDetailsSlot: (slot: DetailsPanelSlot | null) => void;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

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

  const [jobsMap, setJobsMap] = useState<Record<string, WorkbenchJob>>({});
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>([]);
  const [problemsBySource, setProblemsBySource] = useState<Record<string, ProblemItem[]>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [detailsSlot, setDetailsSlot] = useState<DetailsPanelSlot | null>(null);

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
      let targetId = '';
      setTabs((prev) => {
        const existing = matchFn ? prev.find(matchFn) : undefined;
        if (existing) {
          targetId = existing.id;
          return prev.map((t) =>
            t.id === existing.id
              ? { ...t, title: title || t.title, params: params ? { ...t.params, ...params } : t.params }
              : t
          );
        }
        const id = `tab-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        targetId = id;
        return [...prev, { id, kind, title, params }];
      });
      setActiveSectionState(kind);
      setTimeout(() => {
        if (targetId) setActiveTabId(targetId);
      }, 0);
      return targetId;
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
      setLayout((prev) => ({ ...prev, sidePanelOpen: true }));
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
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx < 0) return prev;
        const next = prev.filter((t) => t.id !== tabId);
        if (next.length === 0) {
          const fallback: WorkspaceTab = {
            id: `tab-catalog-${Date.now()}`,
            kind: 'catalog',
            title: 'Catalog Search',
            params: { artistQuery: '', artistScope: 'artist' },
          };
          setActiveTabId(fallback.id);
          setActiveSectionState('catalog');
          return [fallback];
        }
        if (activeTabId === tabId) {
          const neighbor = next[Math.min(idx, next.length - 1)];
          setActiveTabId(neighbor.id);
          setActiveSectionState(neighbor.kind);
        }
        return next;
      });
      setDetailsSlot((prev) => (prev?.ownerTabId === tabId ? null : prev));
    },
    [activeTabId]
  );

  const updateTab = useCallback(
    (tabId: string, patch: Partial<Pick<WorkspaceTab, 'title' | 'dirty' | 'params'>>) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                ...patch,
                params: patch.params ? { ...t.params, ...patch.params } : t.params,
              }
            : t
        )
      );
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
    setLayout((prev) => ({ ...prev, ...patch }));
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
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const setTheme = useCallback((theme: ThemeMode) => {
    setSettings((prev) => ({ ...prev, theme }));
  }, []);

  const setDensity = useCallback((density: DensityMode) => {
    setSettings((prev) => ({ ...prev, density }));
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

  const upsertJob = useCallback((job: WorkbenchJob) => {
    setJobsMap((prev) => ({ ...prev, [job.id]: job }));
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
      detailsSlot,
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
      detailsSlot,
    ]
  );

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
};

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error('useWorkbench must be used inside WorkbenchProvider');
  return ctx;
}
