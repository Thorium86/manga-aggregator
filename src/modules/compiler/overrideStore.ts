import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistProgressRecord,
  ArtistQueueItem,
  ArtistQueueState,
  ArtistSearchScope,
  BorderlineLinkDecision,
  ChapterGroupingOverrides,
  ChapterTypeKind,
  ClassificationRule,
  CurationBackupSummary,
  CurationHistoryEntry,
  SeriesCurationState,
  SeriesCustomizationOverride,
  SeriesStatusRecord,
} from '../../core/types.ts';
import { buildMemberSetKey } from '../pipeline/SeriesMergePlanner.ts';

export const MAX_HISTORY_PER_ARTIST = 50;
export const MAX_ROLLING_BACKUPS = 20;
export const MAX_CLASSIFICATION_RULES = 200;
export const MAX_ARTIST_QUEUE_ITEMS = 250;

export interface CatalogCurationRegistry extends ChapterGroupingOverrides {
  schemaVersion: 3;
  /** Optional audit trail of recent queries that contributed decisions */
  contributors?: Array<{ query: string; scope: ArtistSearchScope; updatedAt: string }>;
  /** Per-series curation status + Done verification fingerprint keyed by canonical member-set key */
  seriesStatuses?: Record<string, SeriesStatusRecord>;
  /** Per-artist undo history snapshots capped at 50 entries per artist key */
  artistHistory?: Record<string, CurationHistoryEntry[]>;
  /** Global & per-artist auto-classification rules */
  classificationRules?: ClassificationRule[];
  /** Persisted artist curation queue + resume cursor */
  artistQueue?: ArtistQueueState;
  /** Cached progress summary per artist for the artist history list */
  artistProgress?: Record<string, ArtistProgressRecord>;
  updatedAt: string;
}

export interface FullCurationPatch {
  overrides?: ChapterGroupingOverrides;
  scopedEntryIds?: string[];
  artistKey?: string;
  historyForArtist?: CurationHistoryEntry[];
  seriesStatuses?: Record<string, SeriesStatusRecord>;
  scopedStatusKeys?: string[];
  classificationRules?: ClassificationRule[];
  artistQueue?: ArtistQueueState;
  artistProgressEntry?: ArtistProgressRecord;
}

/** Backwards-compatible alias returned by saveArtistOverrides */
export interface PersistedArtistOverrides extends ChapterGroupingOverrides {
  schemaVersion: 2 | 3;
  query: string;
  scope: ArtistSearchScope;
  updatedAt: string;
}

const DEFAULT_CURATION_DIR = path.resolve(process.cwd(), 'data');
const DEFAULT_CURATION_FILENAME = 'catalog-curation.json';
export const DEFAULT_CURATION_FILE = path.resolve(DEFAULT_CURATION_DIR, DEFAULT_CURATION_FILENAME);
const LEGACY_CACHE_OVERRIDES_DIR = path.resolve(process.cwd(), '.cache', 'catalog-overrides');

const VALID_CURATION_STATES = new Set<SeriesCurationState>([
  'todo',
  'in_progress',
  'needs_attention',
  'done',
  'excluded',
]);

const VALID_CHAPTER_TYPES = new Set<ChapterTypeKind>(['chapter', 'volume', 'extra', 'complete']);

export function normalizeArtistKey(query: string, scope: ArtistSearchScope = 'artist'): string {
  const clean = (query || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return 'global';
  return `${scope}:${clean}`;
}

function resolveRegistryFilePath(baseDir?: string): string {
  if (baseDir) {
    return path.resolve(baseDir, DEFAULT_CURATION_FILENAME);
  }
  const envFile = process.env.CATALOG_CURATION_FILE?.trim();
  if (envFile) {
    return path.resolve(envFile);
  }
  const envDataDir = process.env.MMH_DATA_DIR?.trim();
  if (envDataDir) {
    return path.resolve(envDataDir, DEFAULT_CURATION_FILENAME);
  }
  return path.resolve(DEFAULT_CURATION_DIR, DEFAULT_CURATION_FILENAME);
}

function resolveBackupsDir(filePath: string): string {
  return path.resolve(path.dirname(filePath), 'backups');
}

function isSafeCoverUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  return /^https?:\/\//i.test(trimmed);
}

/**
 * Structural regex safety analyzer that rejects patterns prone to catastrophic
 * backtracking (ReDoS): nested quantifiers across arbitrary group depths (star-height > 1),
 * quantified alternations with overlapping/ambiguous branches (e.g. `(a|a)+`, `(a|ab)+`, `([a-z]|a)+`),
 * backreferences, lookarounds inside quantified groups, and excessive quantifier counts.
 */
interface RegexGroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  hasWildcardOrClass: boolean;
  hasLookaround: boolean;
  branches: string[];
  currentBranch: string;
}

function readQuantifierAt(pattern: string, index: number): { length: number; repeatsMultiple: boolean } | null {
  const ch = pattern[index];
  if (ch === '*' || ch === '+') {
    const lazy = pattern[index + 1] === '?' ? 1 : 0;
    return { length: 1 + lazy, repeatsMultiple: true };
  }
  if (ch === '?') {
    const lazy = pattern[index + 1] === '?' ? 1 : 0;
    return { length: 1 + lazy, repeatsMultiple: false };
  }
  if (ch === '{') {
    const rest = pattern.slice(index);
    const match = rest.match(/^\{(\d+)(?:,(\d*))?\}(\?)?/);
    if (!match) return null;
    const min = Number(match[1]);
    const hasComma = match[0].includes(',');
    const max = match[2] ? Number(match[2]) : hasComma ? Infinity : min;
    return {
      length: match[0].length,
      repeatsMultiple: max > 1 || min > 1,
    };
  }
  return null;
}

function areAlternationBranchesSafelyDisjoint(branches: string[]): boolean {
  if (branches.length < 2) return true;
  const seenLeadingChars = new Set<string>();
  for (const raw of branches) {
    // Empty branch inside a quantified alternation like (a|)+ is classic ReDoS
    if (!raw) return false;
    // Any metacharacter/class/escape wildcard at branch start could overlap
    const first = raw[0];
    if (
      first === '.' ||
      first === '[' ||
      first === '(' ||
      first === '\\' ||
      first === '^' ||
      first === '$'
    ) {
      return false;
    }
    const lower = first.toLowerCase();
    if (seenLeadingChars.has(lower)) return false;
    seenLeadingChars.add(lower);
  }
  return true;
}

export function isSafeRegexPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 160) return false;

  // Reject numeric or named backreferences (NP-complete matching risk)
  if (/\\(?:[1-9]|k<[^>]+>)/.test(trimmed)) return false;

  const stack: RegexGroupFrame[] = [
    {
      hasQuantifier: false,
      hasAlternation: false,
      hasWildcardOrClass: false,
      hasLookaround: false,
      branches: [],
      currentBranch: '',
    },
  ];

  let inCharClass = false;
  let totalQuantifiers = 0;
  let maxDepth = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const top = stack[stack.length - 1];

    if (ch === '\\') {
      const next = trimmed[i + 1];
      if (!next) return false;
      if (!inCharClass && /[dDwWsSpP]/.test(next)) {
        top.hasWildcardOrClass = true;
      }
      top.currentBranch += `\\${next}`;
      i += 1;
      continue;
    }

    if (inCharClass) {
      top.currentBranch += ch;
      if (ch === ']') {
        inCharClass = false;
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      top.hasWildcardOrClass = true;
      top.currentBranch += ch;
      continue;
    }

    if (ch === '.') {
      top.hasWildcardOrClass = true;
      top.currentBranch += ch;
      continue;
    }

    if (ch === '(') {
      let isLookaround = false;
      if (trimmed[i + 1] === '?') {
        const prefix = trimmed.slice(i + 2, i + 4);
        if (prefix.startsWith('=') || prefix.startsWith('!') || prefix === '<=' || prefix === '<!') {
          isLookaround = true;
          top.hasLookaround = true;
        }
      }
      stack.push({
        hasQuantifier: false,
        hasAlternation: false,
        hasWildcardOrClass: false,
        hasLookaround: isLookaround,
        branches: [],
        currentBranch: '',
      });
      maxDepth = Math.max(maxDepth, stack.length - 1);
      if (maxDepth > 4) return false;
      continue;
    }

    if (ch === '|') {
      top.hasAlternation = true;
      top.branches.push(top.currentBranch);
      top.currentBranch = '';
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) return false;
      const closed = stack.pop()!;
      closed.branches.push(closed.currentBranch);
      const parent = stack[stack.length - 1];

      const quant = readQuantifierAt(trimmed, i + 1);
      if (quant) {
        totalQuantifiers += 1;
        if (totalQuantifiers > 12) return false;
        if (quant.repeatsMultiple) {
          // Star-height > 1: quantified group containing any inner quantifier
          if (closed.hasQuantifier) return false;
          // Lookaround inside a repeated group
          if (closed.hasLookaround) return false;
          // Quantified alternation with overlapping or wildcard branches (e.g. (a|a)+, (a|ab)+, (\w|a)+)
          if (closed.hasAlternation && !areAlternationBranchesSafelyDisjoint(closed.branches)) {
            return false;
          }
        }
        parent.hasQuantifier = true;
        i += quant.length;
      }

      if (closed.hasQuantifier) parent.hasQuantifier = true;
      if (closed.hasWildcardOrClass) parent.hasWildcardOrClass = true;
      if (closed.hasLookaround) parent.hasLookaround = true;
      parent.currentBranch += '(...)';
      continue;
    }

    const quant = readQuantifierAt(trimmed, i);
    if (quant) {
      totalQuantifiers += 1;
      if (totalQuantifiers > 12) return false;
      if (quant.repeatsMultiple) {
        top.hasQuantifier = true;
      }
      // Reject adjacent ambiguous unbounded quantifiers like .*.* or \w+\w+
      if (quant.repeatsMultiple && trimmed[i + quant.length] === '.' && readQuantifierAt(trimmed, i + quant.length + 1)?.repeatsMultiple) {
        return false;
      }
      i += quant.length - 1;
      continue;
    }

    top.currentBranch += ch;
  }

  if (inCharClass || stack.length !== 1) return false;

  try {
    // eslint-disable-next-line no-new
    new RegExp(trimmed, 'i');
    return true;
  } catch {
    return false;
  }
}

export function sanitizeOverrides(
  input?: Partial<ChapterGroupingOverrides> | null
): ChapterGroupingOverrides {
  const forcedMerges: string[][] = [];
  if (Array.isArray(input?.forcedMerges)) {
    for (const group of input.forcedMerges) {
      if (!Array.isArray(group)) continue;
      const clean = Array.from(
        new Set(
          group
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter((id) => id.length > 0 && id.length <= 200)
        )
      );
      if (clean.length >= 2) {
        forcedMerges.push(clean);
      }
    }
  }

  const forcedSplits = Array.from(
    new Set(
      (Array.isArray(input?.forcedSplits) ? input.forcedSplits : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 200)
    )
  ).slice(0, 2000);

  const discardedEntryIds = Array.from(
    new Set(
      (Array.isArray(input?.discardedEntryIds) ? input.discardedEntryIds : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.length <= 200)
    )
  ).slice(0, 2000);

  const seriesCustomizations: Record<string, SeriesCustomizationOverride> = {};
  if (
    input?.seriesCustomizations &&
    typeof input.seriesCustomizations === 'object' &&
    !Array.isArray(input.seriesCustomizations)
  ) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(input.seriesCustomizations)) {
      if (count >= 500) break;
      const key = rawKey.trim().slice(0, 200);
      if (!key || !rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;

      const custom: SeriesCustomizationOverride = {};
      if (Array.isArray(rawVal.memberIds)) {
        const cleanMembers = Array.from(
          new Set(
            rawVal.memberIds
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter((id) => id.length > 0 && id.length <= 200)
          )
        ).slice(0, 200);
        if (cleanMembers.length > 0) {
          custom.memberIds = cleanMembers;
        }
      }

      if (typeof rawVal.title === 'string' && rawVal.title.trim()) {
        custom.title = rawVal.title.trim().slice(0, 300);
      }

      // Never persist coverUrl: null (only persist explicit, safe HTTP/HTTPS cover URLs)
      if (isSafeCoverUrl(rawVal.coverUrl)) {
        custom.coverUrl = rawVal.coverUrl.trim();
      }

      if (Array.isArray(rawVal.chapterOrder)) {
        const cleanOrder = Array.from(
          new Set(
            rawVal.chapterOrder
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter((id) => id.length > 0 && id.length <= 200)
          )
        ).slice(0, 200);
        if (cleanOrder.length > 0) {
          custom.chapterOrder = cleanOrder;
        }
      }

      if (
        rawVal.chapterNumbers &&
        typeof rawVal.chapterNumbers === 'object' &&
        !Array.isArray(rawVal.chapterNumbers)
      ) {
        const cleanNumbers: Record<string, string> = {};
        let numCount = 0;
        for (const [entryId, chNum] of Object.entries(rawVal.chapterNumbers)) {
          if (numCount >= 200) break;
          const cleanId = entryId.trim().slice(0, 200);
          const cleanNum = typeof chNum === 'string' ? chNum.trim().slice(0, 24) : '';
          if (cleanId && cleanNum) {
            cleanNumbers[cleanId] = cleanNum;
            numCount += 1;
          }
        }
        if (Object.keys(cleanNumbers).length > 0) {
          custom.chapterNumbers = cleanNumbers;
        }
      }

      if (typeof rawVal.updatedAt === 'string' && rawVal.updatedAt.trim()) {
        custom.updatedAt = rawVal.updatedAt.trim().slice(0, 64);
      }

      const hasSubstantiveFields = Boolean(
        custom.title ||
          custom.coverUrl ||
          (custom.chapterOrder && custom.chapterOrder.length > 0) ||
          (custom.chapterNumbers && Object.keys(custom.chapterNumbers).length > 0)
      );

      if (hasSubstantiveFields) {
        if (!custom.memberIds || custom.memberIds.length === 0) {
          if (custom.chapterOrder && custom.chapterOrder.length > 0) {
            custom.memberIds = [...custom.chapterOrder];
          } else if (key.startsWith('set:')) {
            const parsed = key.slice(4).split('|').filter(Boolean);
            if (parsed.length > 0) custom.memberIds = parsed;
          } else {
            custom.memberIds = [key];
          }
        }
        const canonicalKey =
          custom.memberIds && custom.memberIds.length > 0
            ? buildMemberSetKey(custom.memberIds)
            : key;
        seriesCustomizations[canonicalKey] = custom;
        count += 1;
      }
    }
  }

  const borderlineDecisions: Record<string, BorderlineLinkDecision> = {};
  if (
    input?.borderlineDecisions &&
    typeof input.borderlineDecisions === 'object' &&
    !Array.isArray(input.borderlineDecisions)
  ) {
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(input.borderlineDecisions)) {
      if (count >= 2000) break;
      const key = rawKey.trim().slice(0, 240);
      if (key && (rawVal === 'confirmed' || rawVal === 'rejected')) {
        borderlineDecisions[key] = rawVal;
        count += 1;
      }
    }
  }

  const result: ChapterGroupingOverrides = { forcedMerges, forcedSplits };
  if (discardedEntryIds.length > 0) {
    result.discardedEntryIds = discardedEntryIds;
  }
  if (Object.keys(seriesCustomizations).length > 0) {
    result.seriesCustomizations = seriesCustomizations;
  }
  if (Object.keys(borderlineDecisions).length > 0) {
    result.borderlineDecisions = borderlineDecisions;
  }
  return result;
}

export function sanitizeSeriesStatuses(
  raw?: Record<string, SeriesStatusRecord> | null
): Record<string, SeriesStatusRecord> {
  const result: Record<string, SeriesStatusRecord> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;

  let count = 0;
  for (const [rawKey, val] of Object.entries(raw)) {
    if (count >= 2000) break;
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const status = VALID_CURATION_STATES.has(val.status) ? val.status : 'todo';
    const memberIds = Array.isArray(val.memberIds)
      ? Array.from(
          new Set(
            val.memberIds
              .filter((id): id is string => typeof id === 'string')
              .map((id) => id.trim())
              .filter((id) => id.length > 0 && id.length <= 200)
          )
        ).slice(0, 200)
      : [];
    if (memberIds.length === 0) continue;

    const canonicalKey = buildMemberSetKey(memberIds);
    const key = canonicalKey || rawKey.trim().slice(0, 200);
    if (!key) continue;

    const record: SeriesStatusRecord = {
      memberIds,
      status,
      updatedAt:
        typeof val.updatedAt === 'string' && val.updatedAt.trim()
          ? val.updatedAt.trim().slice(0, 64)
          : new Date().toISOString(),
    };
    if (typeof val.note === 'string' && val.note.trim()) {
      record.note = val.note.trim().slice(0, 500);
    }
    if (typeof val.verifiedFingerprint === 'string' && val.verifiedFingerprint.trim()) {
      record.verifiedFingerprint = val.verifiedFingerprint.trim().slice(0, 128);
    }
    if (Array.isArray(val.acknowledgedChecks)) {
      const acks = Array.from(
        new Set(
          val.acknowledgedChecks
            .filter((c): c is string => typeof c === 'string')
            .map((c) => c.trim())
            .filter((c) => c.length > 0 && c.length <= 64)
        )
      ).slice(0, 20);
      if (acks.length > 0) record.acknowledgedChecks = acks;
    }
    if (Array.isArray(val.intentionalCompleteEditionIds)) {
      const ids = Array.from(
        new Set(
          val.intentionalCompleteEditionIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter((id) => id.length > 0 && id.length <= 200)
        )
      ).slice(0, 100);
      if (ids.length > 0) record.intentionalCompleteEditionIds = ids;
    }

    result[key] = record;
    count += 1;
  }

  return result;
}

export function sanitizeArtistHistoryEntries(
  raw?: CurationHistoryEntry[] | null
): CurationHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: CurationHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : '';
    const label =
      typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 200) : '';
    if (!id || !label) continue;

    const entry: CurationHistoryEntry = {
      id,
      timestamp:
        typeof item.timestamp === 'string' && item.timestamp.trim()
          ? item.timestamp.trim().slice(0, 64)
          : new Date().toISOString(),
      label,
      overridesBefore: sanitizeOverrides(item.overridesBefore),
    };

    if (
      item.sessionEditsBefore &&
      typeof item.sessionEditsBefore === 'object' &&
      !Array.isArray(item.sessionEditsBefore)
    ) {
      entry.sessionEditsBefore = item.sessionEditsBefore;
    }

    if (item.selectionBefore && typeof item.selectionBefore === 'object') {
      entry.selectionBefore = {
        selectedSeriesId:
          typeof item.selectionBefore.selectedSeriesId === 'string'
            ? item.selectionBefore.selectedSeriesId.slice(0, 200)
            : null,
        selectedMergeSeriesIds: Array.isArray(item.selectionBefore.selectedMergeSeriesIds)
          ? item.selectionBefore.selectedMergeSeriesIds
              .filter((s): s is string => typeof s === 'string')
              .slice(0, 100)
          : [],
      };
    }

    if (Array.isArray(item.affectedMemberIds)) {
      const members = Array.from(
        new Set(
          item.affectedMemberIds
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      ).slice(0, 200);
      if (members.length > 0) entry.affectedMemberIds = members;
    }

    if (typeof item.mergedCount === 'number' && Number.isFinite(item.mergedCount)) {
      entry.mergedCount = Math.max(0, Math.min(500, Math.floor(item.mergedCount)));
    }
    if (typeof item.targetTitle === 'string' && item.targetTitle.trim()) {
      entry.targetTitle = item.targetTitle.trim().slice(0, 200);
    }

    cleaned.push(entry);
  }
  return cleaned.slice(-MAX_HISTORY_PER_ARTIST);
}

export function sanitizeArtistHistoryMap(
  raw?: Record<string, CurationHistoryEntry[]> | null
): Record<string, CurationHistoryEntry[]> {
  const result: Record<string, CurationHistoryEntry[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  let artistCount = 0;
  for (const [key, list] of Object.entries(raw)) {
    if (artistCount >= 100) break;
    const cleanKey = key.trim().slice(0, 160);
    if (!cleanKey) continue;
    const entries = sanitizeArtistHistoryEntries(list);
    if (entries.length > 0) {
      result[cleanKey] = entries;
      artistCount += 1;
    }
  }
  return result;
}

export function sanitizeClassificationRules(
  raw?: ClassificationRule[] | null
): ClassificationRule[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: ClassificationRule[] = [];
  for (const r of raw) {
    if (cleaned.length >= MAX_CLASSIFICATION_RULES) break;
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 80) : '';
    const pattern = typeof r.pattern === 'string' ? r.pattern.trim().slice(0, 160) : '';
    if (!id || !pattern) continue;
    const operator =
      r.operator === 'regex' || r.operator === 'equals' ? r.operator : 'contains';
    if (operator === 'regex' && !isSafeRegexPattern(pattern)) continue;
    const matchField =
      r.matchField === 'source' || r.matchField === 'scanlator' ? r.matchField : 'title';
    const scope = r.scope === 'artist' ? 'artist' : 'global';

    const actions: ClassificationRule['actions'] = {};
    if (typeof r.actions?.language === 'string' && r.actions.language.trim()) {
      actions.language = r.actions.language.trim().slice(0, 24);
    }
    if (typeof r.actions?.scanlator === 'string' && r.actions.scanlator.trim()) {
      actions.scanlator = r.actions.scanlator.trim().slice(0, 120);
    }
    if (r.actions?.chapterType && VALID_CHAPTER_TYPES.has(r.actions.chapterType)) {
      actions.chapterType = r.actions.chapterType;
    }
    if (!actions.language && !actions.scanlator && !actions.chapterType) continue;

    cleaned.push({
      id,
      scope,
      ...(scope === 'artist' && typeof r.artistKey === 'string' && r.artistKey.trim()
        ? { artistKey: r.artistKey.trim().slice(0, 160) }
        : {}),
      matchField,
      operator,
      pattern,
      actions,
      enabled: r.enabled !== false,
      createdAt:
        typeof r.createdAt === 'string' && r.createdAt.trim()
          ? r.createdAt.trim().slice(0, 64)
          : new Date().toISOString(),
    });
  }
  return cleaned;
}

export function sanitizeArtistQueue(raw?: ArtistQueueState | null): ArtistQueueState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const items: ArtistQueueItem[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.items)) {
    for (const item of raw.items) {
      if (items.length >= MAX_ARTIST_QUEUE_ITEMS) break;
      if (!item || typeof item !== 'object') continue;
      const artistName =
        typeof item.artistName === 'string' ? item.artistName.trim().slice(0, 120) : '';
      if (!artistName) continue;
      const scope: ArtistSearchScope = item.scope === 'circle' ? 'circle' : 'artist';
      const dedupeKey = `${scope}:${artistName.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const status =
        item.status === 'active' || item.status === 'completed' ? item.status : 'queued';
      const cleanItem: ArtistQueueItem = { artistName, scope, status };
      if (item.stats && typeof item.stats === 'object') {
        cleanItem.stats = {
          total: Math.max(0, Math.floor(Number(item.stats.total) || 0)),
          done: Math.max(0, Math.floor(Number(item.stats.done) || 0)),
          excluded: Math.max(0, Math.floor(Number(item.stats.excluded) || 0)),
          flagged: Math.max(0, Math.floor(Number(item.stats.flagged) || 0)),
          chaptersReady: Math.max(0, Math.floor(Number(item.stats.chaptersReady) || 0)),
        };
      }
      if (typeof item.completedAt === 'string' && item.completedAt.trim()) {
        cleanItem.completedAt = item.completedAt.trim().slice(0, 64);
      }
      items.push(cleanItem);
    }
  }

  return {
    items,
    ...(typeof raw.activeArtistName === 'string' && raw.activeArtistName.trim()
      ? { activeArtistName: raw.activeArtistName.trim().slice(0, 120) }
      : {}),
    ...(typeof raw.lastSeriesKey === 'string' && raw.lastSeriesKey.trim()
      ? { lastSeriesKey: raw.lastSeriesKey.trim().slice(0, 200) }
      : {}),
    ...(typeof raw.lastFilter === 'string' && raw.lastFilter.trim()
      ? { lastFilter: raw.lastFilter.trim().slice(0, 80) }
      : {}),
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt.trim().slice(0, 64)
        : new Date().toISOString(),
  };
}

export function sanitizeArtistProgressMap(
  raw?: Record<string, ArtistProgressRecord> | null
): Record<string, ArtistProgressRecord> {
  const result: Record<string, ArtistProgressRecord> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  let count = 0;
  for (const [key, rec] of Object.entries(raw)) {
    if (count >= 300) break;
    if (!rec || typeof rec !== 'object') continue;
    const query = typeof rec.query === 'string' ? rec.query.trim().slice(0, 120) : '';
    if (!query) continue;
    const scope: ArtistSearchScope = rec.scope === 'circle' ? 'circle' : 'artist';
    const canonicalKey = normalizeArtistKey(query, scope) || key.trim().slice(0, 160);
    result[canonicalKey] = {
      query,
      scope,
      total: Math.max(0, Math.floor(Number(rec.total) || 0)),
      done: Math.max(0, Math.floor(Number(rec.done) || 0)),
      excluded: Math.max(0, Math.floor(Number(rec.excluded) || 0)),
      flagged: Math.max(0, Math.floor(Number(rec.flagged) || 0)),
      updatedAt:
        typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? rec.updatedAt.trim().slice(0, 64)
          : new Date().toISOString(),
    };
    count += 1;
  }
  return result;
}

/**
 * Merges two ChapterGroupingOverrides objects without losing unrelated artist/circle decisions.
 */
export function mergeCurationOverrides(
  existing: ChapterGroupingOverrides,
  incoming: ChapterGroupingOverrides,
  scopedEntryIds?: string[]
): ChapterGroupingOverrides {
  const cleanExisting = sanitizeOverrides(existing);
  const cleanIncoming = sanitizeOverrides(incoming);

  if (!scopedEntryIds || scopedEntryIds.length === 0) {
    return cleanIncoming;
  }

  const scopeSet = new Set(scopedEntryIds.map((id) => id.trim()).filter(Boolean));
  if (scopeSet.size === 0) return cleanIncoming;

  const untouchedMerges = cleanExisting.forcedMerges.filter(
    (grp) => !grp.some((id) => scopeSet.has(id))
  );
  const mergedForcedMerges = [...untouchedMerges, ...cleanIncoming.forcedMerges];

  const untouchedSplits = cleanExisting.forcedSplits.filter((id) => !scopeSet.has(id));
  const mergedForcedSplits = Array.from(new Set([...untouchedSplits, ...cleanIncoming.forcedSplits]));

  const untouchedDiscarded = (cleanExisting.discardedEntryIds ?? []).filter(
    (id) => !scopeSet.has(id)
  );
  const mergedDiscarded = Array.from(
    new Set([...untouchedDiscarded, ...(cleanIncoming.discardedEntryIds ?? [])])
  );

  const mergedCustomizations: Record<string, SeriesCustomizationOverride> = {};
  for (const [k, v] of Object.entries(cleanExisting.seriesCustomizations ?? {})) {
    const members = v.memberIds ?? [k];
    if (!members.some((id) => scopeSet.has(id))) {
      mergedCustomizations[k] = v;
    }
  }
  for (const [k, v] of Object.entries(cleanIncoming.seriesCustomizations ?? {})) {
    mergedCustomizations[k] = v;
  }

  const mergedBorderline: Record<string, BorderlineLinkDecision> = {
    ...(cleanExisting.borderlineDecisions ?? {}),
    ...(cleanIncoming.borderlineDecisions ?? {}),
  };

  return sanitizeOverrides({
    forcedMerges: mergedForcedMerges,
    forcedSplits: mergedForcedSplits,
    discardedEntryIds: mergedDiscarded,
    seriesCustomizations: mergedCustomizations,
    borderlineDecisions: mergedBorderline,
  });
}

function createRollingBackupIfExists(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const backupsDir = resolveBackupsDir(filePath);
    fs.mkdirSync(backupsDir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rand = Math.random().toString(36).slice(2, 6);
    const backupName = `catalog-curation-${stamp}-${rand}.json`;
    const backupPath = path.resolve(backupsDir, backupName);
    if (!backupPath.startsWith(backupsDir + path.sep)) return;

    fs.copyFileSync(filePath, backupPath);

    // Prune oldest backups beyond MAX_ROLLING_BACKUPS
    const files = fs
      .readdirSync(backupsDir)
      .filter((f) => /^catalog-curation-.*\.json$/.test(f))
      .sort();
    if (files.length > MAX_ROLLING_BACKUPS) {
      const toDelete = files.slice(0, files.length - MAX_ROLLING_BACKUPS);
      for (const oldFile of toDelete) {
        try {
          fs.unlinkSync(path.join(backupsDir, oldFile));
        } catch {
          // Ignore individual cleanup errors
        }
      }
    }
  } catch {
    // Non-fatal: never block a primary curation save because of backup rotation
  }
}

function writeFileAtomically(filePath: string, payload: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  createRollingBackupIfExists(filePath);

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function migrateLegacyCacheOverridesIfPresent(): ChapterGroupingOverrides | null {
  try {
    if (!fs.existsSync(LEGACY_CACHE_OVERRIDES_DIR)) return null;
    const files = fs
      .readdirSync(LEGACY_CACHE_OVERRIDES_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();
    if (files.length === 0) return null;

    const mergedMerges: string[][] = [];
    const mergedSplits = new Set<string>();
    const mergedDiscarded = new Set<string>();
    const mergedCustomizations: Record<string, SeriesCustomizationOverride> = {};
    const mergedBorderline: Record<string, BorderlineLinkDecision> = {};

    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(LEGACY_CACHE_OVERRIDES_DIR, file), 'utf8');
        const parsed = sanitizeOverrides(JSON.parse(raw) as Partial<ChapterGroupingOverrides>);
        parsed.forcedMerges.forEach((g) => mergedMerges.push(g));
        parsed.forcedSplits.forEach((id) => mergedSplits.add(id));
        (parsed.discardedEntryIds ?? []).forEach((id) => mergedDiscarded.add(id));
        Object.assign(mergedCustomizations, parsed.seriesCustomizations ?? {});
        Object.assign(mergedBorderline, parsed.borderlineDecisions ?? {});
      } catch {
        // Skip malformed legacy files
      }
    }

    return sanitizeOverrides({
      forcedMerges: mergedMerges,
      forcedSplits: Array.from(mergedSplits),
      discardedEntryIds: Array.from(mergedDiscarded),
      seriesCustomizations: mergedCustomizations,
      borderlineDecisions: mergedBorderline,
    });
  } catch {
    return null;
  }
}

/**
 * Loads the complete v3 curation registry (overrides + Done statuses + per-artist undo history +
 * classification rules + artist queue + artist progress). Backward-compatible with v2 files.
 */
export function loadFullCurationRegistry(baseDir?: string): CatalogCurationRegistry {
  const filePath = resolveRegistryFilePath(baseDir);
  const nowIso = new Date().toISOString();
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CatalogCurationRegistry>;
      const overrides = sanitizeOverrides(parsed);
      const seriesStatuses = sanitizeSeriesStatuses(parsed.seriesStatuses);
      const artistHistory = sanitizeArtistHistoryMap(parsed.artistHistory);
      const classificationRules = sanitizeClassificationRules(parsed.classificationRules);
      const artistQueue = sanitizeArtistQueue(parsed.artistQueue);
      const artistProgress = sanitizeArtistProgressMap(parsed.artistProgress);
      const contributors = Array.isArray(parsed.contributors) ? parsed.contributors : undefined;

      return {
        schemaVersion: 3,
        ...overrides,
        ...(contributors?.length ? { contributors } : {}),
        ...(Object.keys(seriesStatuses).length > 0 ? { seriesStatuses } : {}),
        ...(Object.keys(artistHistory).length > 0 ? { artistHistory } : {}),
        ...(classificationRules.length > 0 ? { classificationRules } : {}),
        ...(artistQueue ? { artistQueue } : {}),
        ...(Object.keys(artistProgress).length > 0 ? { artistProgress } : {}),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso,
      };
    }

    if (!baseDir && !process.env.CATALOG_CURATION_FILE) {
      const migrated = migrateLegacyCacheOverridesIfPresent();
      if (migrated) {
        return saveGlobalCuration(migrated);
      }
    }
  } catch {
    // Fall through to empty registry
  }

  return {
    schemaVersion: 3,
    forcedMerges: [],
    forcedSplits: [],
    updatedAt: nowIso,
  };
}

export function loadGlobalCuration(baseDir?: string): ChapterGroupingOverrides {
  return sanitizeOverrides(loadFullCurationRegistry(baseDir));
}

function buildRegistryRecord(
  base: CatalogCurationRegistry,
  nowIso: string
): CatalogCurationRegistry {
  const cleanOverrides = sanitizeOverrides(base);
  const seriesStatuses = sanitizeSeriesStatuses(base.seriesStatuses);
  const artistHistory = sanitizeArtistHistoryMap(base.artistHistory);
  const classificationRules = sanitizeClassificationRules(base.classificationRules);
  const artistQueue = sanitizeArtistQueue(base.artistQueue);
  const artistProgress = sanitizeArtistProgressMap(base.artistProgress);

  return {
    schemaVersion: 3,
    forcedMerges: cleanOverrides.forcedMerges,
    forcedSplits: cleanOverrides.forcedSplits,
    ...(cleanOverrides.discardedEntryIds?.length
      ? { discardedEntryIds: cleanOverrides.discardedEntryIds }
      : {}),
    ...(cleanOverrides.seriesCustomizations &&
    Object.keys(cleanOverrides.seriesCustomizations).length > 0
      ? { seriesCustomizations: cleanOverrides.seriesCustomizations }
      : {}),
    ...(cleanOverrides.borderlineDecisions &&
    Object.keys(cleanOverrides.borderlineDecisions).length > 0
      ? { borderlineDecisions: cleanOverrides.borderlineDecisions }
      : {}),
    ...(base.contributors?.length ? { contributors: base.contributors } : {}),
    ...(Object.keys(seriesStatuses).length > 0 ? { seriesStatuses } : {}),
    ...(Object.keys(artistHistory).length > 0 ? { artistHistory } : {}),
    ...(classificationRules.length > 0 ? { classificationRules } : {}),
    ...(artistQueue ? { artistQueue } : {}),
    ...(Object.keys(artistProgress).length > 0 ? { artistProgress } : {}),
    updatedAt: nowIso,
  };
}

/**
 * Persists overrides while preserving all v3 curation fields (statuses, history, rules, queue)
 * using atomic write-then-rename and rolling timestamped backups.
 */
export function saveGlobalCuration(
  overrides: ChapterGroupingOverrides,
  options?: {
    baseDir?: string;
    contributor?: { query: string; scope: ArtistSearchScope };
    scopedEntryIds?: string[];
  }
): CatalogCurationRegistry {
  const filePath = resolveRegistryFilePath(options?.baseDir);
  const existing = loadFullCurationRegistry(options?.baseDir);

  const nextOverrides = options?.scopedEntryIds?.length
    ? mergeCurationOverrides(existing, overrides, options.scopedEntryIds)
    : sanitizeOverrides(overrides);

  const nowIso = new Date().toISOString();
  const contributors = Array.isArray(existing.contributors) ? [...existing.contributors] : [];
  if (options?.contributor?.query?.trim()) {
    const q = options.contributor.query.trim();
    const s = options.contributor.scope;
    const filtered = contributors.filter(
      (c) => !(c.query.toLowerCase() === q.toLowerCase() && c.scope === s)
    );
    filtered.unshift({ query: q, scope: s, updatedAt: nowIso });
    contributors.length = 0;
    contributors.push(...filtered.slice(0, 100));
  }

  const record = buildRegistryRecord(
    {
      ...existing,
      ...nextOverrides,
      contributors,
      updatedAt: nowIso,
    },
    nowIso
  );

  writeFileAtomically(filePath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

/**
 * Atomically patches any combination of overrides, seriesStatuses, per-artist history,
 * classification rules, artist queue, and artist progress in a single disk write + backup.
 */
export function saveFullCurationPatch(
  patch: FullCurationPatch,
  options?: {
    baseDir?: string;
    contributor?: { query: string; scope: ArtistSearchScope };
  }
): CatalogCurationRegistry {
  const filePath = resolveRegistryFilePath(options?.baseDir);
  const existing = loadFullCurationRegistry(options?.baseDir);
  const nowIso = new Date().toISOString();

  const nextOverrides = patch.overrides
    ? patch.scopedEntryIds?.length
      ? mergeCurationOverrides(existing, patch.overrides, patch.scopedEntryIds)
      : sanitizeOverrides(patch.overrides)
    : sanitizeOverrides(existing);

  const nextStatuses: Record<string, SeriesStatusRecord> = {
    ...(existing.seriesStatuses ?? {}),
  };
  if (patch.seriesStatuses) {
    if (patch.scopedStatusKeys && patch.scopedStatusKeys.length > 0) {
      for (const k of patch.scopedStatusKeys) {
        delete nextStatuses[k];
      }
    }
    const cleanIncomingStatuses = sanitizeSeriesStatuses(patch.seriesStatuses);
    Object.assign(nextStatuses, cleanIncomingStatuses);
  }

  const nextHistory: Record<string, CurationHistoryEntry[]> = {
    ...(existing.artistHistory ?? {}),
  };
  if (patch.artistKey && Array.isArray(patch.historyForArtist)) {
    const cleanKey = patch.artistKey.trim().slice(0, 160);
    if (cleanKey) {
      const cleanList = sanitizeArtistHistoryEntries(patch.historyForArtist);
      if (cleanList.length > 0) {
        nextHistory[cleanKey] = cleanList;
      } else {
        delete nextHistory[cleanKey];
      }
    }
  }

  const nextRules =
    patch.classificationRules !== undefined
      ? sanitizeClassificationRules(patch.classificationRules)
      : existing.classificationRules;

  const nextQueue =
    patch.artistQueue !== undefined ? sanitizeArtistQueue(patch.artistQueue) : existing.artistQueue;

  const nextProgress: Record<string, ArtistProgressRecord> = {
    ...(existing.artistProgress ?? {}),
  };
  if (patch.artistProgressEntry && patch.artistProgressEntry.query?.trim()) {
    const cleanEntry = sanitizeArtistProgressMap({
      entry: patch.artistProgressEntry,
    });
    Object.assign(nextProgress, cleanEntry);
  }

  const contributors = Array.isArray(existing.contributors) ? [...existing.contributors] : [];
  if (options?.contributor?.query?.trim()) {
    const q = options.contributor.query.trim();
    const s = options.contributor.scope;
    const filtered = contributors.filter(
      (c) => !(c.query.toLowerCase() === q.toLowerCase() && c.scope === s)
    );
    filtered.unshift({ query: q, scope: s, updatedAt: nowIso });
    contributors.length = 0;
    contributors.push(...filtered.slice(0, 100));
  }

  const record = buildRegistryRecord(
    {
      schemaVersion: 3,
      ...nextOverrides,
      contributors,
      seriesStatuses: nextStatuses,
      artistHistory: nextHistory,
      classificationRules: nextRules,
      artistQueue: nextQueue,
      artistProgress: nextProgress,
      updatedAt: nowIso,
    },
    nowIso
  );

  writeFileAtomically(filePath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

export function listCurationBackups(baseDir?: string): CurationBackupSummary[] {
  const filePath = resolveRegistryFilePath(baseDir);
  const backupsDir = resolveBackupsDir(filePath);
  try {
    if (!fs.existsSync(backupsDir)) return [];
    const files = fs
      .readdirSync(backupsDir)
      .filter((f) => /^catalog-curation-.*\.json$/.test(f))
      .sort()
      .reverse();
    return files.map((filename) => {
      const fullPath = path.join(backupsDir, filename);
      const stat = fs.statSync(fullPath);
      return {
        filename,
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
      };
    });
  } catch {
    return [];
  }
}

export function restoreCurationBackup(
  backupFilename: string,
  baseDir?: string
): CatalogCurationRegistry {
  if (!/^catalog-curation-[A-Za-z0-9_-]+\.json$/.test(backupFilename)) {
    throw new Error('Invalid backup filename.');
  }
  const filePath = resolveRegistryFilePath(baseDir);
  const backupsDir = resolveBackupsDir(filePath);
  const backupPath = path.resolve(backupsDir, backupFilename);
  if (!backupPath.startsWith(backupsDir + path.sep) || !fs.existsSync(backupPath)) {
    throw new Error('Requested curation backup was not found.');
  }

  const raw = fs.readFileSync(backupPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<CatalogCurationRegistry>;
  const nowIso = new Date().toISOString();
  const record = buildRegistryRecord(
    {
      schemaVersion: 3,
      ...sanitizeOverrides(parsed),
      contributors: Array.isArray(parsed.contributors) ? parsed.contributors : undefined,
      seriesStatuses: sanitizeSeriesStatuses(parsed.seriesStatuses),
      artistHistory: sanitizeArtistHistoryMap(parsed.artistHistory),
      classificationRules: sanitizeClassificationRules(parsed.classificationRules),
      artistQueue: sanitizeArtistQueue(parsed.artistQueue),
      artistProgress: sanitizeArtistProgressMap(parsed.artistProgress),
      updatedAt: nowIso,
    },
    nowIso
  );

  writeFileAtomically(filePath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

export function loadArtistOverrides(
  _query: string,
  _scope: ArtistSearchScope = 'artist',
  baseDir?: string
): ChapterGroupingOverrides {
  return loadGlobalCuration(baseDir);
}

export function saveArtistOverrides(
  query: string,
  scope: ArtistSearchScope,
  overrides: ChapterGroupingOverrides,
  baseDir?: string,
  scopedEntryIds?: string[]
): PersistedArtistOverrides {
  const trimmed = (query || '').trim() || 'global';
  const saved = saveGlobalCuration(overrides, {
    baseDir,
    contributor: { query: trimmed, scope },
    scopedEntryIds,
  });

  return {
    schemaVersion: 3,
    query: trimmed,
    scope,
    forcedMerges: saved.forcedMerges,
    forcedSplits: saved.forcedSplits,
    ...(saved.discardedEntryIds?.length ? { discardedEntryIds: saved.discardedEntryIds } : {}),
    ...(saved.seriesCustomizations && Object.keys(saved.seriesCustomizations).length > 0
      ? { seriesCustomizations: saved.seriesCustomizations }
      : {}),
    ...(saved.borderlineDecisions && Object.keys(saved.borderlineDecisions).length > 0
      ? { borderlineDecisions: saved.borderlineDecisions }
      : {}),
    updatedAt: saved.updatedAt,
  };
}
