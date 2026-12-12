import type { ArtistSearchScope, CanonicalMetadata } from '../core/types';
import type { ArtistHistoryEntry, LookupHistoryEntry } from '../types/api';

export type ThemeMode = 'dark' | 'light' | 'auto';
export type DensityMode = 'compact' | 'default' | 'comfortable';
export type RailSection = 'catalog' | 'compose' | 'resolve' | 'archives' | 'jobs' | 'system';
export type DockTab = 'jobs' | 'activity' | 'problems';
export type SystemPageKind = 'tests' | 'architecture' | 'quality' | 'settings';

export interface WorkspaceTabParams {
  artistQuery?: string;
  artistScope?: ArtistSearchScope;
  draftKey?: string;
  initialMetadata?: CanonicalMetadata | null;
  metadataOnly?: boolean;
  rawInput?: string;
  resolveMode?: 'single' | 'bulk';
  systemPage?: SystemPageKind;
  archiveSubTab?: 'archive' | 'tags';
}

export interface WorkspaceTab {
  id: string;
  kind: RailSection;
  title: string;
  dirty?: boolean;
  params?: WorkspaceTabParams;
}

export interface WorkbenchLayoutState {
  sidePanelOpen: boolean;
  sidePanelWidth: number;
  detailsPanelOpen: boolean;
  detailsPanelWidth: number;
  detailsPanelExpanded: boolean;
  bottomDockOpen: boolean;
  bottomDockHeight: number;
  bottomDockTab: DockTab;
}

export type CatalogDisplayLayoutPref = 'table' | 'grid' | 'compact';
export type CatalogViewModePref = 'grouped' | 'flat';
export type CatalogSortModePref = 'ready' | 'missing' | 'chapters' | 'newest' | 'oldest' | 'title';

export interface WorkbenchSettings {
  theme: ThemeMode;
  density: DensityMode;
  restoreTabsOnLaunch: boolean;
  defaultCatalogView: CatalogDisplayLayoutPref;
  defaultCatalogMode: CatalogViewModePref;
  defaultCatalogSort: CatalogSortModePref;
  catalogAutoLoadAll: boolean;
  autoLoadOnSearch: boolean;
  storeLocallyForUpload: boolean;
}

export interface PersistedDraftDescriptor {
  draftKey: string;
  title: string;
  updatedAt: string;
  chapterCount: number;
  metadataOnly?: boolean;
}

export const THEME_STORAGE_KEY = 'manga-metadata-hub:theme:v1';
export const DENSITY_STORAGE_KEY = 'manga-metadata-hub:density:v1';
export const SETTINGS_STORAGE_KEY = 'mmh:workbench:settings:v1';
export const LAYOUT_STORAGE_KEY = 'mmh:workbench:layout:v1';
export const TABS_STORAGE_KEY = 'mmh:workbench:tabs:v1';
export const DRAFTS_INDEX_STORAGE_KEY = 'mmh:workbench:drafts-index:v1';
export const LEGACY_HISTORY_KEY = 'manga-metadata-hub:history:v1';
export const LEGACY_ARTIST_HISTORY_KEY = 'mmh_artist_history_v1';
export const LEGACY_DIRECT_PIPELINE_KEY = 'mmh_direct_pipeline_draft_v1';

export const DEFAULT_LAYOUT: WorkbenchLayoutState = {
  sidePanelOpen: true,
  sidePanelWidth: 264,
  detailsPanelOpen: false,
  detailsPanelWidth: 440,
  detailsPanelExpanded: false,
  bottomDockOpen: false,
  bottomDockHeight: 220,
  bottomDockTab: 'jobs',
};

export const DEFAULT_SETTINGS: WorkbenchSettings = {
  theme: 'dark',
  density: 'compact',
  restoreTabsOnLaunch: true,
  defaultCatalogView: 'table',
  defaultCatalogMode: 'grouped',
  defaultCatalogSort: 'ready',
  catalogAutoLoadAll: false,
  autoLoadOnSearch: false,
  storeLocallyForUpload: true,
};

export function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function safeRemoveStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export function normalizeWorkbenchSettings(
  raw: Partial<WorkbenchSettings> | null | undefined,
  fallback: WorkbenchSettings = DEFAULT_SETTINGS
): WorkbenchSettings {
  const base: WorkbenchSettings = { ...fallback };
  if (!raw || typeof raw !== 'object') return base;

  if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'auto') {
    base.theme = raw.theme;
  }
  if (raw.density === 'compact' || raw.density === 'default' || raw.density === 'comfortable') {
    base.density = raw.density;
  }
  if (typeof raw.restoreTabsOnLaunch === 'boolean') {
    base.restoreTabsOnLaunch = raw.restoreTabsOnLaunch;
  }
  if (
    raw.defaultCatalogView === 'table' ||
    raw.defaultCatalogView === 'grid' ||
    raw.defaultCatalogView === 'compact'
  ) {
    base.defaultCatalogView = raw.defaultCatalogView;
  }
  if (raw.defaultCatalogMode === 'grouped' || raw.defaultCatalogMode === 'flat') {
    base.defaultCatalogMode = raw.defaultCatalogMode;
  }
  if (
    raw.defaultCatalogSort === 'ready' ||
    raw.defaultCatalogSort === 'missing' ||
    raw.defaultCatalogSort === 'chapters' ||
    raw.defaultCatalogSort === 'newest' ||
    raw.defaultCatalogSort === 'oldest' ||
    raw.defaultCatalogSort === 'title'
  ) {
    base.defaultCatalogSort = raw.defaultCatalogSort;
  }
  if (typeof raw.catalogAutoLoadAll === 'boolean') {
    base.catalogAutoLoadAll = raw.catalogAutoLoadAll;
  }
  if (typeof raw.autoLoadOnSearch === 'boolean') {
    base.autoLoadOnSearch = raw.autoLoadOnSearch;
  }
  if (typeof raw.storeLocallyForUpload === 'boolean') {
    base.storeLocallyForUpload = raw.storeLocallyForUpload;
  }
  return base;
}

export function loadWorkbenchSettings(): WorkbenchSettings {
  const savedTheme = safeGetStorage(THEME_STORAGE_KEY);
  const savedDensity = safeGetStorage(DENSITY_STORAGE_KEY);
  const legacyAutoLoad = safeGetStorage('manga-metadata-hub:catalog-autoload:v1');
  const legacyStoreLocally = safeGetStorage('manga-metadata-hub:store-chapters-locally:v1');
  const base: WorkbenchSettings = { ...DEFAULT_SETTINGS };

  if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'auto') {
    base.theme = savedTheme;
  }
  if (savedDensity === 'compact' || savedDensity === 'default' || savedDensity === 'comfortable') {
    base.density = savedDensity;
  }
  if (legacyAutoLoad === 'true') base.autoLoadOnSearch = true;
  if (legacyStoreLocally === 'false') base.storeLocallyForUpload = false;

  const raw = safeGetStorage(SETTINGS_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<WorkbenchSettings>;
      return normalizeWorkbenchSettings(parsed, base);
    } catch {
      // Fall back to defaults
    }
  }
  return base;
}

export function saveWorkbenchSettings(settings: WorkbenchSettings): void {
  safeSetStorage(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  safeSetStorage(THEME_STORAGE_KEY, settings.theme);
  safeSetStorage(DENSITY_STORAGE_KEY, settings.density);
  safeSetStorage('manga-metadata-hub:catalog-autoload:v1', String(settings.autoLoadOnSearch));
  safeSetStorage(
    'manga-metadata-hub:store-chapters-locally:v1',
    String(settings.storeLocallyForUpload)
  );
}

export function loadWorkbenchLayout(): WorkbenchLayoutState {
  const raw = safeGetStorage(LAYOUT_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_LAYOUT };
  try {
    const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
    return {
      sidePanelOpen:
        typeof parsed.sidePanelOpen === 'boolean'
          ? parsed.sidePanelOpen
          : DEFAULT_LAYOUT.sidePanelOpen,
      sidePanelWidth:
        typeof parsed.sidePanelWidth === 'number'
          ? Math.max(200, Math.min(400, parsed.sidePanelWidth))
          : DEFAULT_LAYOUT.sidePanelWidth,
      detailsPanelOpen:
        typeof parsed.detailsPanelOpen === 'boolean' ? parsed.detailsPanelOpen : false,
      detailsPanelWidth:
        typeof parsed.detailsPanelWidth === 'number'
          ? Math.max(320, Math.min(820, parsed.detailsPanelWidth))
          : DEFAULT_LAYOUT.detailsPanelWidth,
      detailsPanelExpanded:
        typeof parsed.detailsPanelExpanded === 'boolean' ? parsed.detailsPanelExpanded : false,
      bottomDockOpen:
        typeof parsed.bottomDockOpen === 'boolean' ? parsed.bottomDockOpen : false,
      bottomDockHeight:
        typeof parsed.bottomDockHeight === 'number'
          ? Math.max(140, Math.min(460, parsed.bottomDockHeight))
          : DEFAULT_LAYOUT.bottomDockHeight,
      bottomDockTab:
        parsed.bottomDockTab === 'jobs' ||
        parsed.bottomDockTab === 'activity' ||
        parsed.bottomDockTab === 'problems'
          ? parsed.bottomDockTab
          : 'jobs',
    };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export function saveWorkbenchLayout(layout: WorkbenchLayoutState): void {
  safeSetStorage(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
}

export function createDefaultTabs(): { tabs: WorkspaceTab[]; activeTabId: string } {
  const catalogTab: WorkspaceTab = {
    id: 'tab-catalog-home',
    kind: 'catalog',
    title: 'Catalog Search',
    params: { artistQuery: '', artistScope: 'artist' },
  };
  return { tabs: [catalogTab], activeTabId: catalogTab.id };
}

export function loadPersistedTabs(restore: boolean): {
  tabs: WorkspaceTab[];
  activeTabId: string;
} {
  if (!restore) return createDefaultTabs();
  const raw = safeGetStorage(TABS_STORAGE_KEY);
  if (!raw) return createDefaultTabs();
  try {
    const parsed = JSON.parse(raw) as {
      tabs?: WorkspaceTab[];
      activeTabId?: string;
    };
    const validKinds = new Set<RailSection>([
      'catalog',
      'compose',
      'resolve',
      'archives',
      'jobs',
      'system',
    ]);
    const clean = (Array.isArray(parsed.tabs) ? parsed.tabs : [])
      .filter(
        (t): t is WorkspaceTab =>
          Boolean(t) &&
          typeof t.id === 'string' &&
          validKinds.has(t.kind) &&
          typeof t.title === 'string'
      )
      .slice(0, 20)
      .map((t) => ({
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
    if (clean.length === 0) return createDefaultTabs();
    const activeTabId =
      parsed.activeTabId && clean.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : clean[0].id;
    return { tabs: clean, activeTabId };
  } catch {
    return createDefaultTabs();
  }
}

export function savePersistedTabs(tabs: WorkspaceTab[], activeTabId: string): void {
  const compact = tabs.slice(0, 20).map((t) => ({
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
  safeSetStorage(TABS_STORAGE_KEY, JSON.stringify({ tabs: compact, activeTabId }));
}

export function loadLookupHistory(): LookupHistoryEntry[] {
  const raw = safeGetStorage(LEGACY_HISTORY_KEY);
  if (!raw) return [];
  try {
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

export function saveLookupHistory(entries: LookupHistoryEntry[]): void {
  safeSetStorage(LEGACY_HISTORY_KEY, JSON.stringify(entries.slice(0, 12)));
}

export function loadArtistHistory(): ArtistHistoryEntry[] {
  const raw = safeGetStorage(LEGACY_ARTIST_HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is ArtistHistoryEntry =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof entry.query === 'string' &&
          entry.query.trim().length > 0
      )
      .slice(0, 24);
  } catch {
    return [];
  }
}

export function saveArtistHistory(entries: ArtistHistoryEntry[]): void {
  safeSetStorage(LEGACY_ARTIST_HISTORY_KEY, JSON.stringify(entries.slice(0, 24)));
}

export function loadComposeDraftsIndex(): PersistedDraftDescriptor[] {
  const raw = safeGetStorage(DRAFTS_INDEX_STORAGE_KEY);
  let list: PersistedDraftDescriptor[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.filter(
          (d): d is PersistedDraftDescriptor =>
            Boolean(d) && typeof d.draftKey === 'string' && typeof d.title === 'string'
        );
      }
    } catch {
      list = [];
    }
  }

  // One-time migration from legacy single DIRECT_PIPELINE_STORAGE_KEY
  if (list.length === 0) {
    const legacy = safeGetStorage(LEGACY_DIRECT_PIPELINE_KEY);
    if (legacy) {
      try {
        const parsed = JSON.parse(legacy) as {
          draft?: { title?: string };
          chapters?: unknown[];
          savedAt?: string;
        };
        const migratedKey = 'mmh:compose:draft:migrated-1';
        safeSetStorage(migratedKey, legacy);
        list = [
          {
            draftKey: migratedKey,
            title: parsed.draft?.title?.trim() || 'Draft 1',
            updatedAt: parsed.savedAt || new Date().toISOString(),
            chapterCount: Array.isArray(parsed.chapters) ? parsed.chapters.length : 0,
          },
        ];
        safeSetStorage(DRAFTS_INDEX_STORAGE_KEY, JSON.stringify(list));
      } catch {
        // Ignore malformed legacy draft
      }
    }
  }

  return list;
}

export function saveComposeDraftsIndex(list: PersistedDraftDescriptor[]): void {
  safeSetStorage(DRAFTS_INDEX_STORAGE_KEY, JSON.stringify(list.slice(0, 30)));
}
