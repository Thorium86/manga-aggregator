import type { BorderlineLinkDecision, ChapterGroupingOverrides } from '../../core/types.ts';
import type { HubDatabase } from './HubDatabase.ts';

export type CurationOpType =
  | 'merge'
  | 'split'
  | 'borderline_decision'
  | 'discard'
  | 'restore'
  | 'set_title'
  | 'reset_catalog';

export interface CurationOpPayload {
  entryIds?: string[];
  entryId?: string;
  pairKey?: string;
  decision?: BorderlineLinkDecision;
  title?: string;
}

export interface CurationOpRecord {
  id: number;
  catalogKey: string;
  seq: number;
  opType: CurationOpType;
  payload: CurationOpPayload;
  inverseOf: number | null;
  undone: boolean;
  createdAt: number;
}

export interface FoldedCurationState {
  overrides: ChapterGroupingOverrides;
  titleOverrides: Record<string, string>;
  activeOpCount: number;
}

/**
 * Pure deterministic projection folding an ordered stream of curation operations
 * into `ChapterGroupingOverrides` and title overrides.
 */
export function foldCurationOps(ops: CurationOpRecord[]): FoldedCurationState {
  const mergeGroups: string[][] = [];
  const splitSet = new Set<string>();
  const discardedSet = new Set<string>();
  const borderlineDecisions: Record<string, BorderlineLinkDecision> = {};
  const titleOverrides: Record<string, string> = {};
  let activeOpCount = 0;

  for (const op of ops) {
    if (op.undone || op.inverseOf !== null) continue;
    activeOpCount += 1;

    switch (op.opType) {
      case 'reset_catalog': {
        mergeGroups.length = 0;
        splitSet.clear();
        discardedSet.clear();
        for (const k of Object.keys(borderlineDecisions)) delete borderlineDecisions[k];
        for (const k of Object.keys(titleOverrides)) delete titleOverrides[k];
        break;
      }
      case 'merge': {
        const ids = Array.from(new Set((op.payload.entryIds ?? []).filter(Boolean)));
        if (ids.length >= 2) {
          for (const id of ids) splitSet.delete(id);
          mergeGroups.push(ids);
        }
        break;
      }
      case 'split': {
        const ids = op.payload.entryIds ?? (op.payload.entryId ? [op.payload.entryId] : []);
        for (const id of ids) {
          if (id) splitSet.add(id);
        }
        break;
      }
      case 'borderline_decision': {
        if (
          op.payload.pairKey &&
          (op.payload.decision === 'confirmed' || op.payload.decision === 'rejected')
        ) {
          borderlineDecisions[op.payload.pairKey] = op.payload.decision;
        }
        break;
      }
      case 'discard': {
        const ids = op.payload.entryIds ?? (op.payload.entryId ? [op.payload.entryId] : []);
        for (const id of ids) {
          if (id) discardedSet.add(id);
        }
        break;
      }
      case 'restore': {
        const ids = op.payload.entryIds ?? (op.payload.entryId ? [op.payload.entryId] : []);
        for (const id of ids) {
          if (id) discardedSet.delete(id);
        }
        break;
      }
      case 'set_title': {
        if (op.payload.entryId && typeof op.payload.title === 'string') {
          titleOverrides[op.payload.entryId] = op.payload.title;
        }
        break;
      }
    }
  }

  return {
    overrides: {
      forcedMerges: mergeGroups,
      forcedSplits: Array.from(splitSet),
      discardedEntryIds: Array.from(discardedSet),
      borderlineDecisions,
    },
    titleOverrides,
    activeOpCount,
  };
}

/**
 * Event-sourced curation operation log backed by SQLite `curation_ops`.
 * Supports unbounded undo/redo via compensating inverse rows without losing audit history.
 */
export class CurationOpLog {
  private db: HubDatabase;

  constructor(db: HubDatabase) {
    this.db = db;
  }

  public appendOp(
    catalogKey: string,
    opType: CurationOpType,
    payload: CurationOpPayload
  ): CurationOpRecord {
    return this.db.transaction(() => {
      const nextRow = this.db.get<{ max_seq: number | null }>(
        'SELECT MAX(seq) AS max_seq FROM curation_ops WHERE catalog_key = ?',
        catalogKey
      );
      const seq = Number(nextRow?.max_seq ?? 0) + 1;
      const now = Date.now();
      const res = this.db.run(
        `INSERT INTO curation_ops (catalog_key, seq, op_type, payload_json, inverse_of, undone, created_at)
         VALUES (?, ?, ?, ?, NULL, 0, ?)`,
        catalogKey,
        seq,
        opType,
        JSON.stringify(payload),
        now
      );
      return {
        id: Number(res.lastInsertRowid),
        catalogKey,
        seq,
        opType,
        payload,
        inverseOf: null,
        undone: false,
        createdAt: now,
      };
    });
  }

  public listOps(catalogKey: string): CurationOpRecord[] {
    const rows = this.db.all<{
      id: number;
      catalog_key: string;
      seq: number;
      op_type: CurationOpType;
      payload_json: string;
      inverse_of: number | null;
      undone: number;
      created_at: number;
    }>(
      `SELECT id, catalog_key, seq, op_type, payload_json, inverse_of, undone, created_at
       FROM curation_ops
       WHERE catalog_key = ?
       ORDER BY seq ASC, id ASC`,
      catalogKey
    );

    return rows.map((r) => ({
      id: r.id,
      catalogKey: r.catalog_key,
      seq: r.seq,
      opType: r.op_type,
      payload: JSON.parse(r.payload_json) as CurationOpPayload,
      inverseOf: r.inverse_of,
      undone: r.undone === 1,
      createdAt: r.created_at,
    }));
  }

  public undo(catalogKey: string): CurationOpRecord | null {
    return this.db.transaction(() => {
      const target = this.db.get<{
        id: number;
        seq: number;
        op_type: CurationOpType;
        payload_json: string;
      }>(
        `SELECT id, seq, op_type, payload_json
         FROM curation_ops
         WHERE catalog_key = ? AND inverse_of IS NULL AND undone = 0
         ORDER BY seq DESC, id DESC
         LIMIT 1`,
        catalogKey
      );
      if (!target) return null;

      this.db.run('UPDATE curation_ops SET undone = 1 WHERE id = ?', target.id);

      const nextRow = this.db.get<{ max_seq: number | null }>(
        'SELECT MAX(seq) AS max_seq FROM curation_ops WHERE catalog_key = ?',
        catalogKey
      );
      const seq = Number(nextRow?.max_seq ?? 0) + 1;
      const now = Date.now();
      const res = this.db.run(
        `INSERT INTO curation_ops (catalog_key, seq, op_type, payload_json, inverse_of, undone, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
        catalogKey,
        seq,
        target.op_type,
        target.payload_json,
        target.id,
        now
      );
      return {
        id: Number(res.lastInsertRowid),
        catalogKey,
        seq,
        opType: target.op_type,
        payload: JSON.parse(target.payload_json) as CurationOpPayload,
        inverseOf: target.id,
        undone: false,
        createdAt: now,
      };
    });
  }

  public redo(catalogKey: string): CurationOpRecord | null {
    return this.db.transaction(() => {
      const target = this.db.get<{
        id: number;
        seq: number;
        op_type: CurationOpType;
        payload_json: string;
        created_at: number;
      }>(
        `SELECT id, seq, op_type, payload_json, created_at
         FROM curation_ops
         WHERE catalog_key = ? AND inverse_of IS NULL AND undone = 1
         ORDER BY seq ASC, id ASC
         LIMIT 1`,
        catalogKey
      );
      if (!target) return null;

      this.db.run('UPDATE curation_ops SET undone = 0 WHERE id = ?', target.id);
      return {
        id: target.id,
        catalogKey,
        seq: target.seq,
        opType: target.op_type,
        payload: JSON.parse(target.payload_json) as CurationOpPayload,
        inverseOf: null,
        undone: false,
        createdAt: target.created_at,
      };
    });
  }

  public getFoldedState(catalogKey: string): FoldedCurationState {
    return foldCurationOps(this.listOps(catalogKey));
  }
}
