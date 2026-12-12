import crypto from 'node:crypto';
import type { HubDatabase } from './HubDatabase.ts';

export type CreatorKind = 'artist' | 'circle';

export interface CreatorRecord {
  id: string;
  kind: CreatorKind;
  canonicalName: string;
  normalizedName: string;
}

export interface CreatorAliasResolution {
  canonical: CreatorRecord | null;
  aliases: Array<{ alias: string; source: string; confidence: number; humanConfirmed: boolean }>;
  circles: CreatorRecord[];
  members: CreatorRecord[];
}

const AMBIGUOUS_COMMON_NAMES = new Set([
  'ai',
  'aki',
  'aoi',
  'haru',
  'hana',
  'kuro',
  'momo',
  'nana',
  'ren',
  'rin',
  'sato',
  'shiro',
  'sora',
  'yuki',
  'yuu',
  'ken',
  'kai',
]);

export function normalizeCreatorKey(name: string): string {
  return name
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-・･.]+/g, '');
}

/**
 * Guardrail from Blueprint B6: never auto-merge short or common ambiguous creator names
 * purely on name equality without explicit human confirmation or co-authored work evidence.
 */
export function isAutoMergeSafeCreatorName(name: string): boolean {
  const norm = normalizeCreatorKey(name);
  if (Array.from(norm).length < 3) return false;
  if (AMBIGUOUS_COMMON_NAMES.has(norm)) return false;
  return true;
}

/**
 * Persistent creator/circle identity graph backed by SQLite (`creators`, `creator_aliases`, `artist_in_circle`).
 */
export class CreatorGraphStore {
  private db: HubDatabase;

  constructor(db: HubDatabase) {
    this.db = db;
  }

  public upsertCreator(kind: CreatorKind, canonicalName: string): CreatorRecord {
    const trimmed = canonicalName.trim();
    const norm = normalizeCreatorKey(trimmed);
    const existing = this.db.get<{
      id: string;
      kind: CreatorKind;
      canonical_name: string;
      normalized_name: string;
    }>(
      'SELECT id, kind, canonical_name, normalized_name FROM creators WHERE kind = ? AND normalized_name = ?',
      kind,
      norm
    );
    if (existing) {
      return {
        id: existing.id,
        kind: existing.kind,
        canonicalName: existing.canonical_name,
        normalizedName: existing.normalized_name,
      };
    }

    const id = `${kind}:${crypto.createHash('sha1').update(`${kind}:${norm}`).digest('hex').slice(0, 12)}`;
    const now = Date.now();
    this.db.run(
      `INSERT INTO creators (id, kind, canonical_name, normalized_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      kind,
      trimmed,
      norm,
      now,
      now
    );
    return { id, kind, canonicalName: trimmed, normalizedName: norm };
  }

  /**
   * Attaches an alias to a creator. Refuses automatic (non-human-confirmed) linking of
   * short or common ambiguous names to avoid cross-author collisions.
   */
  public addAlias(
    creatorId: string,
    alias: string,
    options: { source: string; confidence?: number; humanConfirmed?: boolean }
  ): boolean {
    const trimmed = alias.trim();
    const norm = normalizeCreatorKey(trimmed);
    if (!norm) return false;

    const humanConfirmed = Boolean(options.humanConfirmed);
    if (!humanConfirmed && !isAutoMergeSafeCreatorName(trimmed)) {
      return false;
    }

    const now = Date.now();
    this.db.run(
      `INSERT INTO creator_aliases (creator_id, alias, normalized_alias, source, confidence, human_confirmed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(creator_id, normalized_alias) DO UPDATE SET
         confidence = MAX(confidence, excluded.confidence),
         human_confirmed = MAX(human_confirmed, excluded.human_confirmed)`,
      creatorId,
      trimmed,
      norm,
      options.source,
      options.confidence ?? 0.85,
      humanConfirmed ? 1 : 0,
      now
    );
    return true;
  }

  public linkArtistToCircle(
    artistId: string,
    circleId: string,
    options: { source: string; confidence?: number; humanConfirmed?: boolean }
  ): void {
    const now = Date.now();
    this.db.run(
      `INSERT INTO artist_in_circle (artist_id, circle_id, source, confidence, human_confirmed, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(artist_id, circle_id) DO UPDATE SET
         confidence = MAX(confidence, excluded.confidence),
         human_confirmed = MAX(human_confirmed, excluded.human_confirmed)`,
      artistId,
      circleId,
      options.source,
      options.confidence ?? 0.85,
      options.humanConfirmed ? 1 : 0,
      now
    );
  }

  public resolve(name: string): CreatorAliasResolution {
    const norm = normalizeCreatorKey(name);
    if (!norm) {
      return { canonical: null, aliases: [], circles: [], members: [] };
    }

    let creator = this.db.get<{
      id: string;
      kind: CreatorKind;
      canonical_name: string;
      normalized_name: string;
    }>('SELECT id, kind, canonical_name, normalized_name FROM creators WHERE normalized_name = ? LIMIT 1', norm);

    if (!creator) {
      creator = this.db.get<{
        id: string;
        kind: CreatorKind;
        canonical_name: string;
        normalized_name: string;
      }>(
        `SELECT c.id, c.kind, c.canonical_name, c.normalized_name
         FROM creator_aliases a
         JOIN creators c ON c.id = a.creator_id
         WHERE a.normalized_alias = ?
         ORDER BY a.human_confirmed DESC, a.confidence DESC
         LIMIT 1`,
        norm
      );
    }

    if (!creator) {
      return { canonical: null, aliases: [], circles: [], members: [] };
    }

    const aliases = this.db
      .all<{ alias: string; source: string; confidence: number; human_confirmed: number }>(
        `SELECT alias, source, confidence, human_confirmed
         FROM creator_aliases
         WHERE creator_id = ?
         ORDER BY human_confirmed DESC, confidence DESC`,
        creator.id
      )
      .map((a) => ({
        alias: a.alias,
        source: a.source,
        confidence: a.confidence,
        humanConfirmed: a.human_confirmed === 1,
      }));

    const circles = this.db
      .all<{ id: string; kind: CreatorKind; canonical_name: string; normalized_name: string }>(
        `SELECT c.id, c.kind, c.canonical_name, c.normalized_name
         FROM artist_in_circle m
         JOIN creators c ON c.id = m.circle_id
         WHERE m.artist_id = ?`,
        creator.id
      )
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        canonicalName: c.canonical_name,
        normalizedName: c.normalized_name,
      }));

    const members = this.db
      .all<{ id: string; kind: CreatorKind; canonical_name: string; normalized_name: string }>(
        `SELECT c.id, c.kind, c.canonical_name, c.normalized_name
         FROM artist_in_circle m
         JOIN creators c ON c.id = m.artist_id
         WHERE m.circle_id = ?`,
        creator.id
      )
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        canonicalName: c.canonical_name,
        normalizedName: c.normalized_name,
      }));

    return {
      canonical: {
        id: creator.id,
        kind: creator.kind,
        canonicalName: creator.canonical_name,
        normalizedName: creator.normalized_name,
      },
      aliases,
      circles,
      members,
    };
  }
}
