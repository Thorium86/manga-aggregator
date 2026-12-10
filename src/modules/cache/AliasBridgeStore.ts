import fs from 'node:fs';
import path from 'node:path';
import type { ArtistSearchScope } from '../../core/types.ts';

export interface PersistedAliasBridgeEntry {
  query: string;
  scope: ArtistSearchScope;
  aliases: string[];
  dlsiteCreatorId?: string;
  muAuthorId?: string;
  mdAuthorId?: string;
  updatedAt: string;
}

interface AliasBridgeFileSchema {
  version: 1;
  entries: Record<string, PersistedAliasBridgeEntry>;
}

const DEFAULT_ALIAS_BRIDGE_FILE = path.resolve(process.cwd(), '.cache', 'alias-bridge.json');
const MAX_STORED_ARTISTS = 2000;

function normalizeBridgeKey(query: string, scope: ArtistSearchScope): string {
  return `${scope}:${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

/**
 * Persists discovered creator aliases (e.g., Latin artist name -> Japanese aliases & creator IDs)
 * so repeat searches immediately fire DLsite in parallel with all other sourcers instead of waiting
 * on a serial alias-discovery step.
 */
export class AliasBridgeStore {
  private readonly filePath: string;
  private loaded = false;
  private entries: Record<string, PersistedAliasBridgeEntry> = {};

  constructor(filePath?: string) {
    this.filePath = path.resolve(filePath || DEFAULT_ALIAS_BRIDGE_FILE);
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AliasBridgeFileSchema>;
      if (raw && raw.entries && typeof raw.entries === 'object') {
        this.entries = raw.entries;
      }
    } catch {
      this.entries = {};
    }
  }

  public get(query: string, scope: ArtistSearchScope): PersistedAliasBridgeEntry | null {
    this.ensureLoaded();
    const key = normalizeBridgeKey(query, scope);
    const direct = this.entries[key];
    if (direct) return direct;

    // Also allow fallback lookup across the opposite scope when alias list is non-empty
    const altScope: ArtistSearchScope = scope === 'artist' ? 'circle' : 'artist';
    const alt = this.entries[normalizeBridgeKey(query, altScope)];
    return alt && alt.aliases.length > 0 ? alt : null;
  }

  public save(entry: {
    query: string;
    scope: ArtistSearchScope;
    aliases?: string[];
    dlsiteCreatorId?: string;
    muAuthorId?: string;
    mdAuthorId?: string;
  }): PersistedAliasBridgeEntry | null {
    this.ensureLoaded();
    const cleanQuery = entry.query.trim();
    if (!cleanQuery) return null;

    const key = normalizeBridgeKey(cleanQuery, entry.scope);
    const existing = this.entries[key];

    const mergedAliases = Array.from(
      new Set(
        [...(existing?.aliases ?? []), ...(entry.aliases ?? [])]
          .map((a) => a.trim())
          .filter((a) => a.length >= 2 && a.length <= 60 && a.toLowerCase() !== cleanQuery.toLowerCase())
      )
    ).slice(0, 12);

    const dlsiteCreatorId = entry.dlsiteCreatorId || existing?.dlsiteCreatorId;
    const muAuthorId = entry.muAuthorId || existing?.muAuthorId;
    const mdAuthorId = entry.mdAuthorId || existing?.mdAuthorId;

    if (mergedAliases.length === 0 && !dlsiteCreatorId && !muAuthorId && !mdAuthorId) {
      return null;
    }

    const updated: PersistedAliasBridgeEntry = {
      query: cleanQuery,
      scope: entry.scope,
      aliases: mergedAliases,
      ...(dlsiteCreatorId ? { dlsiteCreatorId } : {}),
      ...(muAuthorId ? { muAuthorId } : {}),
      ...(mdAuthorId ? { mdAuthorId } : {}),
      updatedAt: new Date().toISOString(),
    };

    this.entries[key] = updated;

    // Bound total stored artists by recency
    const keys = Object.keys(this.entries);
    if (keys.length > MAX_STORED_ARTISTS) {
      keys
        .sort((a, b) =>
          (this.entries[a]?.updatedAt || '').localeCompare(this.entries[b]?.updatedAt || '')
        )
        .slice(0, keys.length - MAX_STORED_ARTISTS)
        .forEach((oldKey) => {
          delete this.entries[oldKey];
        });
    }

    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload: AliasBridgeFileSchema = { version: 1, entries: this.entries };
      fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } catch {
      // Non-fatal if cache cannot be persisted
    }

    return updated;
  }
}

export const sharedAliasBridgeStore = new AliasBridgeStore();
