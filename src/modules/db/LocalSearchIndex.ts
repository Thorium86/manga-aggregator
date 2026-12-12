import type { Edition } from '../compiler/types.ts';
import type { HubDatabase } from './HubDatabase.ts';

export interface LocalSearchHit {
  editionKey: string;
  source: string;
  sourceId: string;
  title: string;
  titleNative: string;
  titleEnglish: string;
  creatorsText: string;
  language: string;
  pageCount: number | null;
  releaseDate: string | null;
  matchKind: 'fts5-trigram' | 'short-like';
}

function normalizeForSearch(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase();
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

function quoteFts5Literal(raw: string): string {
  return `"${raw.replace(/"/g, '""')}"`;
}

/**
 * Local offline full-text search index backed by SQLite FTS5 (`trigram` tokenizer)
 * with an automatic normalized `LIKE` fallback for queries shorter than 3 characters
 * (critical for 1-2 character CJK queries like `肉` or `お肉` where trigram FTS returns 0 rows).
 */
export class LocalSearchIndex {
  private db: HubDatabase;

  constructor(db: HubDatabase) {
    this.db = db;
  }

  public upsertEdition(edition: Edition): void {
    this.upsertMany([edition]);
  }

  public upsertMany(editions: Edition[]): void {
    if (editions.length === 0) return;
    const now = Date.now();
    this.db.transaction(() => {
      const upsertEditionStmt = this.db.prepare(`
        INSERT INTO editions (
          edition_key, source, source_id, title, title_native, title_english,
          normalized_title, creators_text, tags_text, language, page_count, release_date,
          payload_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(edition_key) DO UPDATE SET
          title = excluded.title,
          title_native = excluded.title_native,
          title_english = excluded.title_english,
          normalized_title = excluded.normalized_title,
          creators_text = excluded.creators_text,
          tags_text = excluded.tags_text,
          language = excluded.language,
          page_count = excluded.page_count,
          release_date = excluded.release_date,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `);
      const deleteFtsStmt = this.db.prepare('DELETE FROM search_fts WHERE edition_key = ?');
      const insertFtsStmt = this.db.prepare(`
        INSERT INTO search_fts (
          edition_key, title, title_native, title_english, creators_text, tags_text, source_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      for (const ed of editions) {
        const titleNative = ed.titleNative ?? '';
        const titleEnglish = ed.titleEnglish ?? '';
        const creatorsText = Array.from(
          new Set([...(ed.authors ?? []), ...(ed.circle ? [ed.circle] : [])])
        ).join(' ');
        const tagsText = (ed.tags ?? []).join(' ');
        const normalizedTitle = normalizeForSearch(
          `${ed.title} ${titleNative} ${titleEnglish} ${creatorsText} ${ed.sourceId}`
        );

        const compactPayload = {
          ...ed,
          rawListing: undefined,
          rawSourcerResult: undefined,
        };

        upsertEditionStmt.run(
          ed.editionKey,
          ed.source,
          ed.sourceId,
          ed.title,
          titleNative,
          titleEnglish,
          normalizedTitle,
          creatorsText,
          tagsText,
          ed.language ?? '',
          ed.pageCount ?? null,
          ed.releaseDate ?? null,
          JSON.stringify(compactPayload),
          now
        );

        deleteFtsStmt.run(ed.editionKey);
        insertFtsStmt.run(
          ed.editionKey,
          ed.title,
          titleNative,
          titleEnglish,
          creatorsText,
          tagsText,
          ed.sourceId
        );
      }
    });
  }

  public search(rawQuery: string, limit = 30): LocalSearchHit[] {
    const cleaned = rawQuery.normalize('NFKC').trim();
    if (!cleaned) return [];
    const safeLimit = Math.max(1, Math.min(200, limit));

    // FTS5 trigram tokenizer requires >= 3 characters per token; fall back to LIKE for 1-2 char queries (e.g. CJK)
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    const useShortFallback = tokens.some((t) => Array.from(t).length < 3);

    if (useShortFallback) {
      const pattern = `%${escapeLikePattern(cleaned.toLowerCase())}%`;
      const rows = this.db.all<{
        edition_key: string;
        source: string;
        source_id: string;
        title: string;
        title_native: string;
        title_english: string;
        creators_text: string;
        language: string;
        page_count: number | null;
        release_date: string | null;
      }>(
        `SELECT edition_key, source, source_id, title, title_native, title_english,
                creators_text, language, page_count, release_date
         FROM editions
         WHERE normalized_title LIKE ? ESCAPE '\\'
         ORDER BY updated_at DESC
         LIMIT ?`,
        pattern,
        safeLimit
      );

      return rows.map((r) => ({
        editionKey: r.edition_key,
        source: r.source,
        sourceId: r.source_id,
        title: r.title,
        titleNative: r.title_native,
        titleEnglish: r.title_english,
        creatorsText: r.creators_text,
        language: r.language,
        pageCount: r.page_count,
        releaseDate: r.release_date,
        matchKind: 'short-like',
      }));
    }

    const ftsQuery = tokens.map(quoteFts5Literal).join(' AND ');
    const rows = this.db.all<{
      edition_key: string;
      source: string;
      source_id: string;
      title: string;
      title_native: string;
      title_english: string;
      creators_text: string;
      language: string;
      page_count: number | null;
      release_date: string | null;
    }>(
      `SELECT e.edition_key, e.source, e.source_id, e.title, e.title_native, e.title_english,
              e.creators_text, e.language, e.page_count, e.release_date
       FROM search_fts f
       JOIN editions e ON e.edition_key = f.edition_key
       WHERE search_fts MATCH ?
       ORDER BY bm25(search_fts) ASC
       LIMIT ?`,
      ftsQuery,
      safeLimit
    );

    return rows.map((r) => ({
      editionKey: r.edition_key,
      source: r.source,
      sourceId: r.source_id,
      title: r.title,
      titleNative: r.title_native,
      titleEnglish: r.title_english,
      creatorsText: r.creators_text,
      language: r.language,
      pageCount: r.page_count,
      releaseDate: r.release_date,
      matchKind: 'fts5-trigram',
    }));
  }

  public countIndexed(): number {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM editions');
    return Number(row?.cnt ?? 0);
  }
}
