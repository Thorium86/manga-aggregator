import type {
  ArtistCatalogResponse,
  ArtistSearchScope,
  CanonicalMetadata,
} from '../core/types';
import type { WorkbenchEditSnapshot } from '../components/MangaDotUploadWorkbench';

export interface SavedArtistWorkspaceClientRecord {
  key: string;
  query: string;
  scope: ArtistSearchScope;
  savedAt: string;
  updatedAt: string;
  catalog: ArtistCatalogResponse;
  resolvedCache: Record<string, CanonicalMetadata>;
  sessionEdits: Record<string, WorkbenchEditSnapshot>;
}

export interface SavedArtistWorkspaceSummary {
  key: string;
  query: string;
  scope: ArtistSearchScope;
  totalEntries: number;
  totalSeriesGroups: number;
  hydratedCount: number;
  editedCount: number;
  savedAt: string;
  updatedAt: string;
}

export interface WorkspaceStatsResponse {
  ok: boolean;
  stats?: {
    savedCatalogsCount: number;
    totalHydratedMetadata: number;
    totalEditedWorks: number;
    savedDraftsCount: number;
    savedResolvesCount: number;
    totalBytes: number;
    updatedAt: string | null;
  };
  catalogs?: SavedArtistWorkspaceSummary[];
}

const IDB_NAME = 'mmh_workspace_cache_v1';
const IDB_VERSION = 1;
const STORE_CATALOGS = 'catalogs';
const STORE_DRAFTS = 'drafts';
const STORE_RESOLVES = 'resolves';

type StoreName = typeof STORE_CATALOGS | typeof STORE_DRAFTS | typeof STORE_RESOLVES;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CATALOGS)) {
          db.createObjectStore(STORE_CATALOGS);
        }
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS);
        }
        if (!db.objectStoreNames.contains(STORE_RESOLVES)) {
          db.createObjectStore(STORE_RESOLVES);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbGet<T>(store: StoreName, key: string): Promise<T | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(store: StoreName, key: string, value: unknown): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(store: StoreName, key: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbClear(store: StoreName): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function makeCatalogCacheKey(query: string, scope: ArtistSearchScope = 'artist'): string {
  const cleanScope: ArtistSearchScope = scope === 'circle' ? 'circle' : 'artist';
  return `${cleanScope}:${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

// ---- Workbench state sync ----

export async function fetchServerWorkbenchState(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch('/api/workspace/state');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; state?: Record<string, unknown> };
    return data.ok && data.state ? data.state : null;
  } catch {
    return null;
  }
}

export async function pushServerWorkbenchPatch(patch: Record<string, unknown>): Promise<void> {
  try {
    await fetch('/api/workspace/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  } catch {
    // Non-fatal offline/server-unavailable fallback
  }
}

// ---- Saved Artist Workspace (IndexedDB instant read + Server durable store) ----

export async function loadCachedArtistWorkspaceFromIdb(
  query: string,
  scope: ArtistSearchScope
): Promise<SavedArtistWorkspaceClientRecord | null> {
  const key = makeCatalogCacheKey(query, scope);
  return idbGet<SavedArtistWorkspaceClientRecord>(STORE_CATALOGS, key);
}

export async function loadSavedArtistWorkspaceFromServer(
  query: string,
  scope: ArtistSearchScope
): Promise<SavedArtistWorkspaceClientRecord | null> {
  try {
    const res = await fetch(
      `/api/workspace/catalog?query=${encodeURIComponent(query.trim())}&scope=${encodeURIComponent(scope)}`
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      found?: boolean;
      workspace?: SavedArtistWorkspaceClientRecord | null;
    };
    if (!data.ok || !data.found || !data.workspace?.catalog) return null;
    // Mirror server copy into browser IndexedDB for instant next launch
    const key = makeCatalogCacheKey(query, scope);
    void idbPut(STORE_CATALOGS, key, data.workspace);
    return data.workspace;
  } catch {
    return null;
  }
}

/**
 * Loads the most up-to-date saved artist workspace from IndexedDB and the server store.
 * Returns whichever copy is newer (or whichever exists).
 */
export async function loadSavedArtistWorkspace(
  query: string,
  scope: ArtistSearchScope
): Promise<SavedArtistWorkspaceClientRecord | null> {
  const [localCopy, serverCopy] = await Promise.all([
    loadCachedArtistWorkspaceFromIdb(query, scope),
    loadSavedArtistWorkspaceFromServer(query, scope),
  ]);

  if (localCopy && serverCopy) {
    const localTs = Date.parse(localCopy.updatedAt || localCopy.savedAt || '') || 0;
    const serverTs = Date.parse(serverCopy.updatedAt || serverCopy.savedAt || '') || 0;
    if (localTs > serverTs) {
      return localCopy;
    }
    return serverCopy;
  }
  return serverCopy ?? localCopy ?? null;
}

export async function saveArtistWorkspace(input: {
  query: string;
  scope: ArtistSearchScope;
  catalog: ArtistCatalogResponse;
  resolvedCache: Record<string, CanonicalMetadata>;
  sessionEdits: Record<string, WorkbenchEditSnapshot>;
  replaceCatalog?: boolean;
  savedAt?: string;
}): Promise<{ savedAt: string; updatedAt: string }> {
  const key = makeCatalogCacheKey(input.query, input.scope);
  const now = new Date().toISOString();
  const effectiveSavedAt = input.savedAt || now;
  const record: SavedArtistWorkspaceClientRecord = {
    key,
    query: input.query.trim(),
    scope: input.scope,
    savedAt: effectiveSavedAt,
    updatedAt: now,
    catalog: input.catalog,
    resolvedCache: input.resolvedCache,
    sessionEdits: input.sessionEdits,
  };

  // Write to browser IndexedDB immediately
  await idbPut(STORE_CATALOGS, key, record);

  // Sync to durable server store
  try {
    const res = await fetch('/api/workspace/catalog', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: record.query,
        scope: record.scope,
        catalog: record.catalog,
        resolvedCache: record.resolvedCache,
        sessionEdits: record.sessionEdits,
        replaceCatalog: Boolean(input.replaceCatalog),
        savedAt: effectiveSavedAt,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { savedAt?: string; updatedAt?: string };
      return {
        savedAt: data.savedAt || effectiveSavedAt,
        updatedAt: data.updatedAt || now,
      };
    }
  } catch {
    // Browser IDB copy still holds state
  }

  return { savedAt: effectiveSavedAt, updatedAt: now };
}

export async function clearAllSavedCatalogsClient(): Promise<void> {
  await idbClear(STORE_CATALOGS);
  try {
    await fetch('/api/workspace/catalogs', { method: 'DELETE' });
  } catch {
    // ignore
  }
}

export async function deleteSavedCatalogClient(
  query: string,
  scope: ArtistSearchScope
): Promise<void> {
  const key = makeCatalogCacheKey(query, scope);
  await idbDelete(STORE_CATALOGS, key);
  try {
    await fetch(
      `/api/workspace/catalog?query=${encodeURIComponent(query.trim())}&scope=${encodeURIComponent(scope)}`,
      { method: 'DELETE' }
    );
  } catch {
    // ignore
  }
}

// ---- Compose Drafts (IndexedDB + Server store) ----

export async function loadPersistedDraft<T extends Record<string, unknown>>(
  draftKey: string
): Promise<T | null> {
  const [localCopy, serverCopy] = await Promise.all([
    idbGet<{ updatedAt?: string; payload?: T }>(STORE_DRAFTS, draftKey),
    fetch(`/api/workspace/draft?key=${encodeURIComponent(draftKey)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; found?: boolean; record?: { updatedAt?: string; payload?: T } } | null) =>
        d?.ok && d.found && d.record?.payload ? d.record : null
      )
      .catch(() => null),
  ]);

  if (localCopy?.payload && serverCopy?.payload) {
    const localTs = Date.parse(localCopy.updatedAt || '') || 0;
    const serverTs = Date.parse(serverCopy.updatedAt || '') || 0;
    return localTs > serverTs ? localCopy.payload : serverCopy.payload;
  }
  return serverCopy?.payload ?? localCopy?.payload ?? null;
}

export async function savePersistedDraft(
  draftKey: string,
  payload: Record<string, unknown>
): Promise<void> {
  const updatedAt = new Date().toISOString();
  await idbPut(STORE_DRAFTS, draftKey, { updatedAt, payload });
  try {
    await fetch('/api/workspace/draft', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftKey, payload }),
    });
  } catch {
    // ignore
  }
}

export async function deletePersistedDraft(draftKey: string): Promise<void> {
  await idbDelete(STORE_DRAFTS, draftKey);
  try {
    await fetch(`/api/workspace/draft?key=${encodeURIComponent(draftKey)}`, {
      method: 'DELETE',
    });
  } catch {
    // ignore
  }
}

// ---- Resolve Tab State & Results (IndexedDB + Server store) ----

export async function loadPersistedResolve<T extends Record<string, unknown>>(
  key: string
): Promise<T | null> {
  const [localCopy, serverCopy] = await Promise.all([
    idbGet<{ updatedAt?: string; payload?: T }>(STORE_RESOLVES, key),
    fetch(`/api/workspace/resolve?key=${encodeURIComponent(key)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; found?: boolean; record?: { updatedAt?: string; payload?: T } } | null) =>
        d?.ok && d.found && d.record?.payload ? d.record : null
      )
      .catch(() => null),
  ]);

  if (localCopy?.payload && serverCopy?.payload) {
    const localTs = Date.parse(localCopy.updatedAt || '') || 0;
    const serverTs = Date.parse(serverCopy.updatedAt || '') || 0;
    return localTs > serverTs ? localCopy.payload : serverCopy.payload;
  }
  return serverCopy?.payload ?? localCopy?.payload ?? null;
}

export async function savePersistedResolve(
  key: string,
  payload: Record<string, unknown>
): Promise<void> {
  const updatedAt = new Date().toISOString();
  await idbPut(STORE_RESOLVES, key, { updatedAt, payload });
  try {
    await fetch('/api/workspace/resolve', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, payload }),
    });
  } catch {
    // ignore
  }
}

export async function clearAllSavedResolvesClient(): Promise<void> {
  await idbClear(STORE_RESOLVES);
  try {
    await fetch('/api/workspace/resolves', { method: 'DELETE' });
  } catch {
    // ignore
  }
}

export async function fetchWorkspaceStats(): Promise<WorkspaceStatsResponse | null> {
  try {
    const res = await fetch('/api/workspace/stats');
    if (!res.ok) return null;
    return (await res.json()) as WorkspaceStatsResponse;
  } catch {
    return null;
  }
}
