import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistCatalogResponse,
  ArtistSearchScope,
  CanonicalMetadata,
} from '../../core/types.ts';

export interface SavedArtistWorkspaceIndexEntry {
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

export interface SavedArtistWorkspacePayload {
  schemaVersion: 1;
  key: string;
  query: string;
  scope: ArtistSearchScope;
  savedAt: string;
  updatedAt: string;
  catalog: ArtistCatalogResponse;
  resolvedCache: Record<string, CanonicalMetadata>;
  sessionEdits: Record<string, unknown>;
}

export interface PersistedWorkbenchState {
  schemaVersion: 1;
  updatedAt: string;
  settings?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  tabs?: unknown[];
  activeTabId?: string;
  lookupHistory?: unknown[];
  artistHistory?: unknown[];
  draftsIndex?: unknown[];
  uploadRecords?: Record<string, unknown>;
  excludedKeys?: string[];
}

export interface PersistedComposeDraftRecord {
  schemaVersion: 1;
  draftKey: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

export interface PersistedResolveRecord {
  schemaVersion: 1;
  key: string;
  updatedAt: string;
  payload: Record<string, unknown>;
}

export interface WorkspacePersistenceStats {
  savedCatalogsCount: number;
  totalHydratedMetadata: number;
  totalEditedWorks: number;
  savedDraftsCount: number;
  savedResolvesCount: number;
  totalBytes: number;
  updatedAt: string | null;
}

const DEFAULT_WORKSPACE_DIR = path.resolve(process.cwd(), 'data', 'workspace');

// Keys that must NEVER be persisted to disk even if accidentally sent in a payload
const FORBIDDEN_SECRET_KEYS = new Set([
  'uploadtoken',
  'mangadotuploadtoken',
  'mangadotcookies',
  'ehentaicookies',
  'nhentaiapikey',
  'authorization',
  'cookie',
  'cookies',
  'accesstoken',
  'refreshtoken',
  'secret',
  'password',
]);

export function normalizeCatalogWorkspaceKey(
  query: string,
  scope: ArtistSearchScope = 'artist'
): string {
  const cleanScope: ArtistSearchScope = scope === 'circle' ? 'circle' : 'artist';
  const cleanQuery = (query || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${cleanScope}:${cleanQuery}`;
}

function hashStorageKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

/**
 * Recursively strips any credential/token fields before writing to disk.
 */
export function stripSensitiveFields<T>(input: T, depth = 0): T {
  if (depth > 16 || input === null || input === undefined || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => stripSensitiveFields(item, depth + 1)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(k.toLowerCase())) {
      continue;
    }
    out[k] = stripSensitiveFields(v, depth + 1);
  }
  return out as T;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  const serialized = JSON.stringify(data);
  fs.writeFileSync(tempPath, serialized, 'utf8');
  try {
    fs.renameSync(tempPath, filePath);
  } catch {
    // Cross-platform fallback (e.g., Windows target lock)
    fs.copyFileSync(tempPath, filePath);
    fs.rmSync(tempPath, { force: true });
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Server-side local persistence store under `data/workspace/`.
 * Stores workbench settings/layout/tabs, permanently saved artist scrapes,
 * hydrated canonical metadata, chapter edits/splits, compose drafts, and resolve results.
 * Strictly confines all file operations inside rootDir and strips any secret/token fields.
 */
export class WorkspacePersistenceStore {
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    const envDir = process.env.WORKSPACE_DATA_DIR?.trim();
    this.rootDir = path.resolve(rootDir || envDir || DEFAULT_WORKSPACE_DIR);
  }

  public getRootDir(): string {
    return this.rootDir;
  }

  private resolveConfinedPath(...segments: string[]): string {
    const resolved = path.resolve(this.rootDir, ...segments);
    const rootPrefix = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : `${this.rootDir}${path.sep}`;
    if (!resolved.startsWith(rootPrefix)) {
      throw new Error('Invalid storage path outside workspace data root.');
    }
    return resolved;
  }

  private getWorkbenchFile(): string {
    return this.resolveConfinedPath('workbench.json');
  }

  private getCatalogIndexFile(): string {
    return this.resolveConfinedPath('catalogs-index.json');
  }

  private getCatalogFile(workspaceKey: string): string {
    return this.resolveConfinedPath('catalogs', `${hashStorageKey(workspaceKey)}.json`);
  }

  private getDraftFile(draftKey: string): string {
    return this.resolveConfinedPath('drafts', `${hashStorageKey(draftKey)}.json`);
  }

  private getResolveFile(resolveKey: string): string {
    return this.resolveConfinedPath('resolves', `${hashStorageKey(resolveKey)}.json`);
  }

  // ---- Workbench State (settings, layout, tabs, histories, upload records, excluded keys) ----

  public loadWorkbenchState(): PersistedWorkbenchState {
    const existing = readJsonSafe<PersistedWorkbenchState>(this.getWorkbenchFile());
    if (existing && existing.schemaVersion === 1) {
      return existing;
    }
    return {
      schemaVersion: 1,
      updatedAt: '',
    };
  }

  public saveWorkbenchPatch(
    patch: Partial<Omit<PersistedWorkbenchState, 'schemaVersion' | 'updatedAt'>>
  ): PersistedWorkbenchState {
    const current = this.loadWorkbenchState();
    const sanitizedPatch = stripSensitiveFields(patch);
    const next: PersistedWorkbenchState = {
      ...current,
      ...sanitizedPatch,
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.getWorkbenchFile(), next);
    return next;
  }

  // ---- Saved Artist Catalog Workspaces (scrapes + hydrated metadata + chapter edits) ----

  public listSavedCatalogs(): SavedArtistWorkspaceIndexEntry[] {
    const list = readJsonSafe<SavedArtistWorkspaceIndexEntry[]>(this.getCatalogIndexFile());
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item.key === 'string' && typeof item.query === 'string')
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  private writeCatalogIndex(entries: SavedArtistWorkspaceIndexEntry[]): void {
    const sorted = [...entries]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 200);
    atomicWriteJson(this.getCatalogIndexFile(), sorted);
  }

  public loadArtistWorkspace(
    query: string,
    scope: ArtistSearchScope = 'artist'
  ): SavedArtistWorkspacePayload | null {
    const key = normalizeCatalogWorkspaceKey(query, scope);
    if (!key || key.endsWith(':')) return null;
    const filePath = this.getCatalogFile(key);
    const parsed = readJsonSafe<SavedArtistWorkspacePayload>(filePath);
    if (!parsed || parsed.schemaVersion !== 1 || !parsed.catalog) {
      return null;
    }
    return parsed;
  }

  public saveArtistWorkspace(input: {
    query: string;
    scope: ArtistSearchScope;
    catalog?: ArtistCatalogResponse;
    resolvedCache?: Record<string, CanonicalMetadata>;
    sessionEdits?: Record<string, unknown>;
    replaceCatalog?: boolean;
    savedAt?: string;
  }): SavedArtistWorkspacePayload {
    const cleanScope: ArtistSearchScope = input.scope === 'circle' ? 'circle' : 'artist';
    const cleanQuery = input.query.trim();
    if (!cleanQuery) {
      throw new Error('Artist or circle query is required.');
    }

    const key = normalizeCatalogWorkspaceKey(cleanQuery, cleanScope);
    const existing = this.loadArtistWorkspace(cleanQuery, cleanScope);
    const now = new Date().toISOString();

    const catalog = input.catalog ?? existing?.catalog;
    if (!catalog) {
      throw new Error('Catalog payload is required when creating a new saved artist workspace.');
    }

    const mergedResolvedCache: Record<string, CanonicalMetadata> = {
      ...(existing?.resolvedCache ?? {}),
      ...(input.resolvedCache ? stripSensitiveFields(input.resolvedCache) : {}),
    };

    const mergedSessionEdits: Record<string, unknown> = {
      ...(existing?.sessionEdits ?? {}),
      ...(input.sessionEdits ? stripSensitiveFields(input.sessionEdits) : {}),
    };

    const payload: SavedArtistWorkspacePayload = {
      schemaVersion: 1,
      key,
      query: cleanQuery,
      scope: cleanScope,
      savedAt:
        input.savedAt ||
        (input.replaceCatalog ? now : existing?.savedAt || now),
      updatedAt: now,
      catalog: stripSensitiveFields(catalog),
      resolvedCache: mergedResolvedCache,
      sessionEdits: mergedSessionEdits,
    };

    atomicWriteJson(this.getCatalogFile(key), payload);

    const indexEntry: SavedArtistWorkspaceIndexEntry = {
      key,
      query: cleanQuery,
      scope: cleanScope,
      totalEntries: Array.isArray(payload.catalog.entries)
        ? payload.catalog.entries.length
        : payload.catalog.totalEntries ?? 0,
      totalSeriesGroups: Array.isArray(payload.catalog.seriesGroups)
        ? payload.catalog.seriesGroups.length
        : payload.catalog.totalSeriesGroups ?? 0,
      hydratedCount: Object.keys(payload.resolvedCache).length,
      editedCount: Object.keys(payload.sessionEdits).length,
      savedAt: payload.savedAt,
      updatedAt: payload.updatedAt,
    };

    const existingIndex = this.listSavedCatalogs().filter((item) => item.key !== key);
    this.writeCatalogIndex([indexEntry, ...existingIndex]);

    return payload;
  }

  public deleteArtistWorkspace(query: string, scope: ArtistSearchScope = 'artist'): boolean {
    const key = normalizeCatalogWorkspaceKey(query, scope);
    if (!key || key.endsWith(':')) return false;
    const filePath = this.getCatalogFile(key);
    let existed = false;
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
      existed = true;
    }
    const remaining = this.listSavedCatalogs().filter((item) => item.key !== key);
    this.writeCatalogIndex(remaining);
    return existed;
  }

  public clearAllArtistWorkspaces(): number {
    const existing = this.listSavedCatalogs();
    const catalogsDir = this.resolveConfinedPath('catalogs');
    if (fs.existsSync(catalogsDir)) {
      fs.rmSync(catalogsDir, { recursive: true, force: true });
    }
    this.writeCatalogIndex([]);
    return existing.length;
  }

  // ---- Compose Drafts ----

  public loadDraft(draftKey: string): PersistedComposeDraftRecord | null {
    const clean = draftKey.trim();
    if (!clean) return null;
    const record = readJsonSafe<PersistedComposeDraftRecord>(this.getDraftFile(clean));
    if (!record || record.schemaVersion !== 1 || !record.payload) return null;
    return record;
  }

  public saveDraft(draftKey: string, payload: Record<string, unknown>): PersistedComposeDraftRecord {
    const clean = draftKey.trim();
    if (!clean) throw new Error('draftKey is required.');
    const record: PersistedComposeDraftRecord = {
      schemaVersion: 1,
      draftKey: clean,
      updatedAt: new Date().toISOString(),
      payload: stripSensitiveFields(payload),
    };
    atomicWriteJson(this.getDraftFile(clean), record);
    return record;
  }

  public deleteDraft(draftKey: string): boolean {
    const clean = draftKey.trim();
    if (!clean) return false;
    const filePath = this.getDraftFile(clean);
    if (!fs.existsSync(filePath)) return false;
    fs.rmSync(filePath, { force: true });
    return true;
  }

  // ---- Saved Resolve Results (single & bulk) ----

  public loadResolveRecord(key: string): PersistedResolveRecord | null {
    const clean = key.trim();
    if (!clean) return null;
    const record = readJsonSafe<PersistedResolveRecord>(this.getResolveFile(clean));
    if (!record || record.schemaVersion !== 1 || !record.payload) return null;
    return record;
  }

  public saveResolveRecord(
    key: string,
    payload: Record<string, unknown>
  ): PersistedResolveRecord {
    const clean = key.trim();
    if (!clean) throw new Error('Resolve key is required.');
    const record: PersistedResolveRecord = {
      schemaVersion: 1,
      key: clean,
      updatedAt: new Date().toISOString(),
      payload: stripSensitiveFields(payload),
    };
    atomicWriteJson(this.getResolveFile(clean), record);
    return record;
  }

  public clearAllResolveRecords(): number {
    const dir = this.resolveConfinedPath('resolves');
    if (!fs.existsSync(dir)) return 0;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    fs.rmSync(dir, { recursive: true, force: true });
    return files.length;
  }

  // ---- Storage Stats ----

  public getStats(): WorkspacePersistenceStats {
    const catalogs = this.listSavedCatalogs();
    let totalHydratedMetadata = 0;
    let totalEditedWorks = 0;
    for (const c of catalogs) {
      totalHydratedMetadata += c.hydratedCount || 0;
      totalEditedWorks += c.editedCount || 0;
    }

    const countJsonFiles = (subDir: string): number => {
      const dir = this.resolveConfinedPath(subDir);
      if (!fs.existsSync(dir)) return 0;
      try {
        return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
      } catch {
        return 0;
      }
    };

    const sumBytes = (dirPath: string): number => {
      if (!fs.existsSync(dirPath)) return 0;
      let total = 0;
      try {
        for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
          const full = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            total += sumBytes(full);
          } else if (entry.isFile()) {
            total += fs.statSync(full).size;
          }
        }
      } catch {
        // ignore transient read error
      }
      return total;
    };

    const wb = this.loadWorkbenchState();
    return {
      savedCatalogsCount: catalogs.length,
      totalHydratedMetadata,
      totalEditedWorks,
      savedDraftsCount: countJsonFiles('drafts'),
      savedResolvesCount: countJsonFiles('resolves'),
      totalBytes: sumBytes(this.rootDir),
      updatedAt: wb.updatedAt || catalogs[0]?.updatedAt || null,
    };
  }
}

export const sharedWorkspaceStore = new WorkspacePersistenceStore();
