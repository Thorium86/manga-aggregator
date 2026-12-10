import type {
  BorderlineLinkCandidate,
  BundleKind,
  CatalogSourceName,
  ChapterGroupingOverrides,
} from '../../core/types.ts';
import type {
  Bundle,
  Edition,
  LinkEvidenceResult,
  PlaceholderChapter,
  Series,
  Work,
} from './types.ts';
import {
  synthesizeSeriesFields,
  synthesizeWorkFields,
} from './fieldPolicy.ts';
import { buildBorderlinePairId } from '../pipeline/SeriesMergePlanner.ts';

export const SAME_WORK_THRESHOLD = 0.72;
export const SAME_WORK_BORDERLINE_LOW = 0.44;
export const SAME_WORK_BORDERLINE_HIGH = 0.84;
export const SAME_SERIES_BORDERLINE_LOW = 0.50;
const MAX_BORDERLINE_CANDIDATES = 40;

/**
 * Path-compressed Union-Find (Disjoint Set) used for transitive work and series linking.
 */
export class DisjointSet {
  private parent: number[];
  private rank: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
    this.rank = new Array<number>(size).fill(0);
  }

  public find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let curr = x;
    while (this.parent[curr] !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  public union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra] += 1;
    }
    return true;
  }

  public connected(a: number, b: number): boolean {
    return this.find(a) === this.find(b);
  }
}

/**
 * Drops superseded E-Hentai versions using parent_gid, first_gid, and current_gid
 * whenever a newer version in the same chain is present in the edition pool.
 */
export function filterSupersededEditions(editions: Edition[]): {
  kept: Edition[];
  droppedCount: number;
} {
  const presentGids = new Set<string>();
  const supersededGids = new Set<string>();
  const byFirstGidLang = new Map<string, Edition[]>();

  for (const ed of editions) {
    if (ed.source === 'e-hentai' && ed.identifiers.ehGalleryId) {
      presentGids.add(ed.identifiers.ehGalleryId);
    }
  }

  for (const ed of editions) {
    if (ed.source !== 'e-hentai' || !ed.identifiers.ehGalleryId) continue;
    const gid = ed.identifiers.ehGalleryId;

    if (ed.parentGid && ed.parentGid !== gid && presentGids.has(ed.parentGid)) {
      supersededGids.add(ed.parentGid);
    }
    if (ed.currentGid && ed.currentGid !== gid && presentGids.has(ed.currentGid)) {
      supersededGids.add(gid);
    }
    if (ed.firstGid) {
      const key = `${ed.firstGid}:${ed.languageCode}`;
      const list = byFirstGidLang.get(key) ?? [];
      list.push(ed);
      byFirstGidLang.set(key, list);
    }
  }

  for (const chain of byFirstGidLang.values()) {
    if (chain.length <= 1) continue;
    const sorted = [...chain].sort((a, b) => {
      const aCur = a.currentGid && a.currentGid === a.identifiers.ehGalleryId ? 1 : 0;
      const bCur = b.currentGid && b.currentGid === b.identifiers.ehGalleryId ? 1 : 0;
      if (bCur !== aCur) return bCur - aCur;
      return Number(b.identifiers.ehGalleryId || 0) - Number(a.identifiers.ehGalleryId || 0);
    });
    for (let i = 1; i < sorted.length; i++) {
      const olderGid = sorted[i].identifiers.ehGalleryId;
      if (olderGid) supersededGids.add(olderGid);
    }
  }

  const kept: Edition[] = [];
  let droppedCount = 0;
  for (const ed of editions) {
    if (ed.expunged) {
      droppedCount += 1;
      continue;
    }
    if (ed.source === 'e-hentai' && ed.identifiers.ehGalleryId && supersededGids.has(ed.identifiers.ehGalleryId)) {
      droppedCount += 1;
      continue;
    }
    kept.push(ed);
  }
  return { kept, droppedCount };
}

function hasOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setB = new Set(b);
  return a.some((x) => setB.has(x));
}

function hasCreatorOverlap(a: Edition, b: Edition): boolean {
  if (a.creatorsNormalized.length === 0 || b.creatorsNormalized.length === 0) return false;
  for (const ca of a.creatorsNormalized) {
    for (const cb of b.creatorsNormalized) {
      if (ca === cb) return true;
      if (ca.length >= 3 && cb.length >= 3 && (ca.includes(cb) || cb.includes(ca))) {
        return true;
      }
    }
  }
  return false;
}

function daysBetween(dateA?: string, dateB?: string): number | null {
  if (!dateA || !dateB) return null;
  const ta = Date.parse(dateA);
  const tb = Date.parse(dateB);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.abs(ta - tb) / (1000 * 60 * 60 * 24);
}

function isBundleSpan(ed: Edition): boolean {
  return ed.span.kind === 'compilation' || ed.span.kind === 'range';
}

function tokenJaccard(aKeys: string[], bKeys: string[]): number {
  let best = 0;
  for (const a of aKeys) {
    if (a.length < 3) continue;
    for (const b of bKeys) {
      if (b.length < 3) continue;
      if (a === b) return 1.0;
      const minLen = Math.min(a.length, b.length);
      const maxLen = Math.max(a.length, b.length);
      if ((a.includes(b) || b.includes(a)) && minLen / maxLen >= 0.72) {
        best = Math.max(best, minLen / maxLen);
      }
    }
  }
  return best;
}

/**
 * Checks hard cannot-link rules and computes scored same-work linking evidence between two editions.
 * Used identically by both the Artist Catalog Compiler and MasterClient single-work validation.
 */
export function scoreSameWork(a: Edition, b: Edition): LinkEvidenceResult {
  const reasons: string[] = [];

  // 1. Hard cannot-link rules (always evaluated first)
  const dlA = a.identifiers.dlsiteId?.toUpperCase();
  const dlB = b.identifiers.dlsiteId?.toUpperCase();
  if (dlA && dlB && dlA !== dlB) {
    return {
      linked: false,
      cannotLink: true,
      score: 0,
      reasons,
      cannotLinkReason: `Different DLsite product codes (${dlA} vs ${dlB})`,
    };
  }

  // Never merge a bundle/range with a single chapter
  if (isBundleSpan(a) !== isBundleSpan(b)) {
    return {
      linked: false,
      cannotLink: true,
      score: 0,
      reasons,
      cannotLinkReason: `Compilation/range (${a.span.label}) cannot merge with individual chapter (${b.span.label})`,
    };
  }

  // Never merge official compilations with ongoing/partial ranges
  if (
    isBundleSpan(a) &&
    isBundleSpan(b) &&
    a.span.ch00Eligible !== b.span.ch00Eligible
  ) {
    return {
      linked: false,
      cannotLink: true,
      score: 0,
      reasons,
      cannotLinkReason: `Official compilation cannot merge with ongoing/partial range gallery`,
    };
  }

  // Never collapse distinct explicit ranges onto one work (e.g., Ch. 1-2 vs Ch. 1-3)
  if (a.span.kind === 'range' && b.span.kind === 'range') {
    if (a.span.start !== b.span.start || a.span.end !== b.span.end) {
      return {
        linked: false,
        cannotLink: true,
        score: 0,
        reasons,
        cannotLinkReason: `Different chapter ranges (${a.span.start}-${a.span.end} vs ${b.span.start}-${b.span.end})`,
      };
    }
  }

  // Never merge different explicit chapter numbers or special kinds (prologue vs epilogue vs main)
  if (a.span.hasExplicitMarker && b.span.hasExplicitMarker) {
    if (a.span.kind !== b.span.kind) {
      return {
        linked: false,
        cannotLink: true,
        score: 0,
        reasons,
        cannotLinkReason: `Different chapter kinds (${a.span.kind} vs ${b.span.kind})`,
      };
    }
    if (
      a.span.kind === 'single' &&
      b.span.kind === 'single' &&
      a.span.start !== undefined &&
      b.span.start !== undefined &&
      a.span.start !== b.span.start
    ) {
      return {
        linked: false,
        cannotLink: true,
        score: 0,
        reasons,
        cannotLinkReason: `Different chapter numbers (Ch. ${a.span.start} vs Ch. ${b.span.start})`,
      };
    }
  }

  // If one has an explicit chapter > 1 (or epilogue/extra) and the other is an unmarked Ch. 1
  const aIsNonFirst =
    a.span.hasExplicitMarker &&
    ((a.span.kind === 'single' && (a.span.start ?? 1) !== 1) ||
      a.span.kind === 'epilogue' ||
      a.span.kind === 'extra' ||
      a.span.kind === 'omake' ||
      a.span.kind === 'prologue');
  const bIsNonFirst =
    b.span.hasExplicitMarker &&
    ((b.span.kind === 'single' && (b.span.start ?? 1) !== 1) ||
      b.span.kind === 'epilogue' ||
      b.span.kind === 'extra' ||
      b.span.kind === 'omake' ||
      b.span.kind === 'prologue');
  if (
    (aIsNonFirst && !b.span.hasExplicitMarker) ||
    (bIsNonFirst && !a.span.hasExplicitMarker)
  ) {
    return {
      linked: false,
      cannotLink: true,
      score: 0,
      reasons,
      cannotLinkReason: `Unmarked work cannot merge with explicit sequel/special (${a.span.label} vs ${b.span.label})`,
    };
  }

  // 2. Decisive ID links
  if (hasOverlap(a.embeddedDlsiteIds, b.embeddedDlsiteIds)) {
    const shared = a.embeddedDlsiteIds.find((id) => b.embeddedDlsiteIds.includes(id));
    return {
      linked: true,
      cannotLink: false,
      score: 1.0,
      reasons: [`Shared DLsite work code (${shared})`],
    };
  }

  if (
    a.identifiers.ehGalleryId &&
    b.identifiers.ehGalleryId &&
    a.identifiers.ehGalleryId === b.identifiers.ehGalleryId
  ) {
    return { linked: true, cannotLink: false, score: 1.0, reasons: ['Same E-Hentai gallery ID'] };
  }
  if (
    a.identifiers.nhentaiId &&
    b.identifiers.nhentaiId &&
    a.identifiers.nhentaiId === b.identifiers.nhentaiId
  ) {
    return { linked: true, cannotLink: false, score: 1.0, reasons: ['Same nhentai gallery ID'] };
  }
  if (
    a.identifiers.mangaUpdatesId &&
    b.identifiers.mangaUpdatesId &&
    a.identifiers.mangaUpdatesId === b.identifiers.mangaUpdatesId
  ) {
    return { linked: true, cannotLink: false, score: 1.0, reasons: ['Same MangaUpdates ID'] };
  }
  if (
    a.identifiers.mangaDexId &&
    b.identifiers.mangaDexId &&
    a.identifiers.mangaDexId === b.identifiers.mangaDexId
  ) {
    return { linked: true, cannotLink: false, score: 1.0, reasons: ['Same MangaDex UUID'] };
  }

  // Shared E-Hentai version chain
  if (
    a.source === 'e-hentai' &&
    b.source === 'e-hentai' &&
    ((a.firstGid && b.firstGid && a.firstGid === b.firstGid) ||
      (a.parentGid && a.parentGid === b.identifiers.ehGalleryId) ||
      (b.parentGid && b.parentGid === a.identifiers.ehGalleryId))
  ) {
    return { linked: true, cannotLink: false, score: 0.96, reasons: ['Shared E-Hentai version chain'] };
  }

  // 3. Weighted corroborating evidence
  let score = 0;

  const exactNativeMatch = hasOverlap(a.nativeTitleKeys, b.nativeTitleKeys);
  const exactEnglishMatch = hasOverlap(a.englishTitleKeys, b.englishTitleKeys);
  const exactBaseMatch = hasOverlap(a.baseTitleKeys, b.baseTitleKeys);

  if (exactNativeMatch) {
    score += 0.62;
    reasons.push('Exact native Japanese title match');
  } else {
    const nativeSim = tokenJaccard(a.nativeTitleKeys, b.nativeTitleKeys);
    if (nativeSim >= 0.78) {
      score += 0.44;
      reasons.push(`High native title similarity (${Math.round(nativeSim * 100)}%)`);
    }
  }

  if (exactEnglishMatch) {
    score += 0.56;
    reasons.push('Exact English/romanized title match');
  } else if (!exactNativeMatch) {
    const engSim = tokenJaccard(a.englishTitleKeys, b.englishTitleKeys);
    if (engSim >= 0.78) {
      score += 0.38;
      reasons.push(`High English title similarity (${Math.round(engSim * 100)}%)`);
    }
  }

  if (!exactNativeMatch && !exactEnglishMatch && exactBaseMatch) {
    score += 0.48;
    reasons.push('Exact normalized base title match');
  }

  // Weak kana->romaji corroboration ONLY (never links alone without strong creator + page/date support)
  if (!exactNativeMatch && !exactEnglishMatch) {
    const aKanaHitsB = hasOverlap(a.kanaRomajiKeys, b.englishTitleKeys);
    const bKanaHitsA = hasOverlap(b.kanaRomajiKeys, a.englishTitleKeys);
    if (aKanaHitsB || bKanaHitsA) {
      score += 0.2;
      reasons.push('Weak kana-to-romaji corroboration');
    }
  }

  // Same explicit chapter number or compilation span match boosts confidence
  if (
    a.span.hasExplicitMarker &&
    b.span.hasExplicitMarker &&
    a.span.kind === b.span.kind &&
    a.span.start === b.span.start &&
    a.span.end === b.span.end
  ) {
    score += 0.14;
    reasons.push(`Matching chapter span (${a.span.label})`);
  }

  // Creator overlap
  const creatorMatches = hasCreatorOverlap(a, b);
  if (creatorMatches) {
    score += 0.22;
    reasons.push('Creator/circle overlap');
  } else if (
    a.creatorsNormalized.length > 0 &&
    b.creatorsNormalized.length > 0 &&
    !exactNativeMatch &&
    !exactEnglishMatch
  ) {
    // Only penalize creator mismatch if scripts are comparable (avoid penalizing JP vs Romaji creator names)
    const aHasCjk = a.creatorsNormalized.some((c) => /[\u3040-\u30ff\u4e00-\u9faf]/.test(c));
    const bHasCjk = b.creatorsNormalized.some((c) => /[\u3040-\u30ff\u4e00-\u9faf]/.test(c));
    if (aHasCjk === bHasCjk) {
      score -= 0.25;
      reasons.push('Creator mismatch penalty');
    }
  }

  // Page count corroboration (within +/- 10% or +/- 3 pages)
  if (a.pageCount && b.pageCount && a.pageCount > 0 && b.pageCount > 0) {
    const diff = Math.abs(a.pageCount - b.pageCount);
    const maxP = Math.max(a.pageCount, b.pageCount);
    if (diff <= 3 || diff / maxP <= 0.1) {
      score += 0.15;
      reasons.push(`Page count match (${a.pageCount} vs ${b.pageCount})`);
    } else if (diff / maxP > 0.38 && !isBundleSpan(a)) {
      score -= 0.18;
      reasons.push(`Page count divergence (${a.pageCount} vs ${b.pageCount})`);
    }
  }

  // Release date proximity (within 60 days)
  const dayDiff = daysBetween(a.releaseDate, b.releaseDate);
  if (dayDiff !== null && dayDiff <= 60) {
    score += 0.1;
    reasons.push(`Release date within ${Math.round(dayDiff)}d`);
  }

  // Parody overlap
  if (hasOverlap(a.parodiesNormalized, b.parodiesNormalized)) {
    score += 0.08;
    reasons.push('Parody overlap');
  }

  const finalScore = Math.max(0, Math.min(1, Number(score.toFixed(2))));
  return {
    linked: finalScore >= SAME_WORK_THRESHOLD,
    cannotLink: false,
    score: finalScore,
    reasons,
  };
}

interface SeriesLinkEvidence {
  linked: boolean;
  borderline: boolean;
  score: number;
  reasons: string[];
}

function editionStableId(ed: Edition): string {
  return (
    ed.identifiers.dlsiteId ||
    (ed.identifiers.ehGalleryId ? `EH-${ed.identifiers.ehGalleryId}` : undefined) ||
    (ed.identifiers.mangaUpdatesId ? `MU-${ed.identifiers.mangaUpdatesId}` : undefined) ||
    (ed.identifiers.nhentaiId ? `NH-${ed.identifiers.nhentaiId}` : undefined) ||
    (ed.identifiers.mangaDexId ? `MD-${ed.identifiers.mangaDexId}` : undefined) ||
    ed.editionKey
  );
}

function worksShareCreator(a: Work, b: Work): boolean {
  const creatorsA = new Set<string>(
    a.editions.flatMap((e) => e.creatorsNormalized).filter(Boolean)
  );
  if (creatorsA.size === 0) return false;
  for (const ed of b.editions) {
    for (const c of ed.creatorsNormalized) {
      if (creatorsA.has(c)) return true;
    }
  }
  return false;
}

function extractTitleWords(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function scoreSameSeries(a: Work, b: Work): SeriesLinkEvidence {
  // 1. Authoritative DLsite seriesId
  const seriesIdsA = new Set(a.editions.map((e) => e.seriesId).filter(Boolean));
  const seriesIdsB = new Set(b.editions.map((e) => e.seriesId).filter(Boolean));
  for (const sid of seriesIdsA) {
    if (seriesIdsB.has(sid)) {
      return {
        linked: true,
        borderline: false,
        score: 1.0,
        reasons: [`Shared DLsite series ID (${sid})`],
      };
    }
  }

  // 2. Shared normalized base title key (minimum length 3)
  const baseKeysA = new Set<string>();
  const baseKeysB = new Set<string>();
  for (const ed of a.editions) {
    for (const k of ed.baseTitleKeys) {
      if (k.length >= 3) baseKeysA.add(k);
    }
  }
  for (const ed of b.editions) {
    for (const k of ed.baseTitleKeys) {
      if (k.length >= 3) baseKeysB.add(k);
    }
  }

  let matchedKey: string | null = null;
  for (const k of baseKeysA) {
    if (baseKeysB.has(k)) {
      if (!matchedKey || k.length > matchedKey.length) {
        matchedKey = k;
      }
    }
  }

  if (matchedKey) {
    const hasMarkers = a.span.hasExplicitMarker || b.span.hasExplicitMarker;
    const isShortAmbiguous = matchedKey.length < 6 && !hasMarkers;
    return {
      linked: true,
      borderline: isShortAmbiguous,
      score: isShortAmbiguous ? 0.74 : 0.92,
      reasons: isShortAmbiguous
        ? [`Short shared base title ("${matchedKey}") without explicit chapter markers`]
        : ['Exact normalized base title match'],
    };
  }

  // 3. Near-miss fuzzy series overlap (kept separate automatically, queued for user review)
  const keysArrA = Array.from(baseKeysA);
  const keysArrB = Array.from(baseKeysB);
  const reasons: string[] = [];
  let bestSim = 0;

  for (const ka of keysArrA) {
    if (ka.length < 4) continue;
    for (const kb of keysArrB) {
      if (kb.length < 4) continue;
      if (ka.includes(kb) || kb.includes(ka)) {
        const ratio = Math.min(ka.length, kb.length) / Math.max(ka.length, kb.length);
        if (ratio >= 0.45 && Math.min(ka.length, kb.length) >= 5) {
          bestSim = Math.max(bestSim, ratio);
        }
      }
    }
  }

  if (bestSim < 0.5) {
    const wordsA = new Set(extractTitleWords(a.displayTitle));
    const wordsB = new Set(extractTitleWords(b.displayTitle));
    if (wordsA.size >= 2 && wordsB.size >= 2) {
      let overlap = 0;
      for (const w of wordsA) {
        if (wordsB.has(w)) overlap += 1;
      }
      const union = wordsA.size + wordsB.size - overlap;
      const wordJaccard = union > 0 ? overlap / union : 0;
      if (overlap >= 2 && wordJaccard >= 0.5) {
        bestSim = Math.max(bestSim, wordJaccard);
      }
    }
  }

  if (bestSim >= SAME_SERIES_BORDERLINE_LOW) {
    let score = Math.min(0.68, Number((bestSim * 0.65).toFixed(2)));
    reasons.push(`Similar base title (${Math.round(bestSim * 100)}% overlap)`);
    if (worksShareCreator(a, b)) {
      score = Math.min(0.76, Number((score + 0.1).toFixed(2)));
      reasons.push('Same creator/circle');
    }
    if (a.span.hasExplicitMarker || b.span.hasExplicitMarker) {
      reasons.push(`Chapter markers present (${a.span.label} / ${b.span.label})`);
    }
    return {
      linked: false,
      borderline: true,
      score,
      reasons,
    };
  }

  return { linked: false, borderline: false, score: 0, reasons: [] };
}

function computeSpanWidth(bundle: Bundle, individualChapterNumbers: number[]): number {
  if (bundle.span.start !== undefined && bundle.span.end !== undefined) {
    return bundle.span.end - bundle.span.start + 1;
  }
  if (bundle.coveredChapterNumbers.length > 0) {
    return bundle.coveredChapterNumbers.length;
  }
  if (bundle.bundleKind === 'official-compilation') {
    // Official compilations without explicit numeric range cover the known series chapters
    return Math.max(individualChapterNumbers.length, 2);
  }
  return 1;
}

function buildBundleSpanSummary(bundleKind: BundleKind, start?: number, end?: number, ongoing?: boolean): string {
  if (start !== undefined && end !== undefined) {
    if (bundleKind === 'ongoing-range' || ongoing) {
      return `Covers Ch. ${start}–${end} (Ongoing)`;
    }
    if (bundleKind === 'official-compilation') {
      return `Complete Edition · Covers Ch. ${start}–${end}`;
    }
    return `Covers Ch. ${start}–${end}`;
  }
  if (bundleKind === 'official-compilation') {
    return 'Official Complete Edition';
  }
  return ongoing ? 'Ongoing Range' : 'Partial Range';
}

function editionMatchesId(ed: Edition, id: string): boolean {
  if (ed.editionKey === id || ed.sourceId === id) return true;
  if (ed.identifiers.dlsiteId && ed.identifiers.dlsiteId.toUpperCase() === id.toUpperCase()) return true;
  if (ed.identifiers.ehGalleryId && (`EH-${ed.identifiers.ehGalleryId}` === id || ed.identifiers.ehGalleryId === id)) return true;
  if (ed.identifiers.nhentaiId && (`NH-${ed.identifiers.nhentaiId}` === id || ed.identifiers.nhentaiId === id)) return true;
  if (ed.identifiers.mangaUpdatesId && (`MU-${ed.identifiers.mangaUpdatesId}` === id || ed.identifiers.mangaUpdatesId === id)) return true;
  if (ed.identifiers.mangaDexId && (`MD-${ed.identifiers.mangaDexId}` === id || ed.identifiers.mangaDexId === id)) return true;
  return false;
}

function workMatchesId(work: Work, id: string): boolean {
  if (work.id === id) return true;
  return work.editions.some((ed) => editionMatchesId(ed, id));
}

/**
 * Runs constrained union-find linking over normalized editions to produce Work, Bundle, and Series nodes.
 * Enforces:
 * - Superseded E-Hentai version dropping
 * - Hard cannot-link guards
 * - Disk-persisted forced-merge & forced-split constraints
 * - Official compilation vs. ongoing/partial range separation
 * - At most ONE uploadable Ch. 00 — Complete Edition per series per language (widest span, newest version)
 * - Sequential Ch. 1, Ch. 2 renumbering ONLY on manual merges
 */
export function linkEditionsIntoSeries(
  rawEditions: Edition[],
  options?: {
    queryCreator?: string;
    overrides?: ChapterGroupingOverrides;
  }
): {
  editionsAfterVersionFilter: number;
  supersededDroppedCount: number;
  works: Work[];
  bundles: Bundle[];
  series: Series[];
  borderlineLinks: BorderlineLinkCandidate[];
} {
  const { kept: editions, droppedCount } = filterSupersededEditions(rawEditions);
  if (editions.length === 0) {
    return {
      editionsAfterVersionFilter: 0,
      supersededDroppedCount: droppedCount,
      works: [],
      bundles: [],
      series: [],
      borderlineLinks: [],
    };
  }

  const forcedSplits = new Set(options?.overrides?.forcedSplits ?? []);
  const forcedMerges = options?.overrides?.forcedMerges ?? [];
  const borderlineDecisions = options?.overrides?.borderlineDecisions ?? {};

  // 1. Constrained Union-Find: link editions representing the same Work (or same Bundle)
  const workDsu = new DisjointSet(editions.length);
  const cannotLinkPairs = new Set<string>();
  const pairKey = (i: number, j: number) => (i < j ? `${i}:${j}` : `${j}:${i}`);

  const candidateEdges: Array<{ i: number; j: number; score: number }> = [];
  const rawWorkBorderlines: Array<{
    i: number;
    j: number;
    pairId: string;
    score: number;
    reasons: string[];
    decision?: 'confirmed' | 'rejected';
  }> = [];

  for (let i = 0; i < editions.length; i++) {
    const idI = editionStableId(editions[i]);
    for (let j = i + 1; j < editions.length; j++) {
      const idJ = editionStableId(editions[j]);
      const pairId = buildBorderlinePairId(idI, idJ);
      const decision = borderlineDecisions[pairId];
      const res = scoreSameWork(editions[i], editions[j]);

      const isBorderlineWork =
        (res.linked && res.score < SAME_WORK_BORDERLINE_HIGH) ||
        (!res.linked && !res.cannotLink && res.score >= SAME_WORK_BORDERLINE_LOW);

      if (decision === 'rejected' && isBorderlineWork) {
        cannotLinkPairs.add(pairKey(i, j));
      } else if (decision === 'confirmed' && isBorderlineWork && !res.cannotLink) {
        candidateEdges.push({ i, j, score: Math.max(res.score, 0.99) });
      } else if (res.cannotLink) {
        cannotLinkPairs.add(pairKey(i, j));
      } else if (res.linked) {
        candidateEdges.push({ i, j, score: res.score });
      }

      if (isBorderlineWork && idI !== idJ) {
        rawWorkBorderlines.push({
          i,
          j,
          pairId,
          score: res.score,
          reasons: res.reasons,
          decision,
        });
      }
    }
  }

  // Process highest-evidence edges first and refuse any union that would violate a cannot-link pair
  candidateEdges.sort((a, b) => b.score - a.score);

  const componentMembers = new Map<number, number[]>();
  for (let i = 0; i < editions.length; i++) {
    componentMembers.set(i, [i]);
  }

  for (const edge of candidateEdges) {
    const ri = workDsu.find(edge.i);
    const rj = workDsu.find(edge.j);
    if (ri === rj) continue;

    const membersI = componentMembers.get(ri) ?? [ri];
    const membersJ = componentMembers.get(rj) ?? [rj];

    let violates = false;
    for (const mi of membersI) {
      for (const mj of membersJ) {
        if (cannotLinkPairs.has(pairKey(mi, mj))) {
          violates = true;
          break;
        }
      }
      if (violates) break;
    }

    if (!violates) {
      workDsu.union(ri, rj);
      const newRoot = workDsu.find(ri);
      const merged = [...membersI, ...membersJ];
      componentMembers.delete(ri);
      componentMembers.delete(rj);
      componentMembers.set(newRoot, merged);
    }
  }

  const borderlineMap = new Map<string, BorderlineLinkCandidate>();
  for (const item of rawWorkBorderlines) {
    const edA = editions[item.i];
    const edB = editions[item.j];
    const idA = editionStableId(edA);
    const idB = editionStableId(edB);
    const [leftEd, rightEd, leftId, rightId] =
      idA.localeCompare(idB) <= 0 ? [edA, edB, idA, idB] : [edB, edA, idB, idA];

    const connected = workDsu.connected(item.i, item.j);
    const candidate: BorderlineLinkCandidate = {
      id: item.pairId,
      kind: 'same-work',
      leftEntryId: leftId,
      rightEntryId: rightId,
      leftTitle: leftEd.titleEnglish || leftEd.title,
      rightTitle: rightEd.titleEnglish || rightEd.title,
      leftCoverUrl: leftEd.coverUrl ?? null,
      rightCoverUrl: rightEd.coverUrl ?? null,
      leftSources: [leftEd.source],
      rightSources: [rightEd.source],
      score: item.score,
      actionTaken: connected ? 'auto-merged' : 'kept-separate',
      reasons: item.reasons,
      status: item.decision ?? 'pending',
    };

    const existing = borderlineMap.get(candidate.id);
    if (!existing || candidate.score > existing.score) {
      borderlineMap.set(candidate.id, candidate);
    }
  }

  // 2. Synthesize Work objects for each connected component
  const discardedIds = new Set(options?.overrides?.discardedEntryIds ?? []);
  const allWorks: Work[] = [];
  for (const memberIndices of componentMembers.values()) {
    const componentEditions = memberIndices.map((idx) => editions[idx]);
    const work = synthesizeWorkFields(componentEditions, options?.queryCreator);
    if (discardedIds.size > 0 && Array.from(discardedIds).some((id) => workMatchesId(work, id))) {
      continue;
    }
    allWorks.push(work);
  }

  // 3. Constrained Union-Find: group Works (and Bundles) into Series
  const seriesDsu = new DisjointSet(allWorks.length);
  const splitWorkIndices = new Set<number>();
  const manualMergedWorkIndices = new Set<number>();

  // Honor forced splits first (isolate matching works unless explicitly placed in a forcedMerge)
  for (let i = 0; i < allWorks.length; i++) {
    for (const splitId of forcedSplits) {
      if (workMatchesId(allWorks[i], splitId)) {
        splitWorkIndices.add(i);
        break;
      }
    }
  }

  // Honor explicit forced merges (overrides forcedSplits if user explicitly merged them)
  const forcedMergeGroupRoots = new Set<number>();
  for (const mergeIds of forcedMerges) {
    const matchedIndices: number[] = [];
    for (let i = 0; i < allWorks.length; i++) {
      if (mergeIds.some((id) => workMatchesId(allWorks[i], id))) {
        matchedIndices.push(i);
      }
    }
    if (matchedIndices.length >= 2) {
      const anchor = matchedIndices[0];
      for (const idx of matchedIndices) {
        splitWorkIndices.delete(idx);
        manualMergedWorkIndices.add(idx);
        seriesDsu.union(anchor, idx);
      }
      forcedMergeGroupRoots.add(seriesDsu.find(anchor));
    }
  }

  // Automatic transitive series linking for non-split, non-manually-grouped works
  const rejectedSeriesPairs = new Set<string>();
  const seriesComponentMembers = new Map<number, number[]>();
  for (let i = 0; i < allWorks.length; i++) {
    const root = seriesDsu.find(i);
    const list = seriesComponentMembers.get(root) ?? [];
    list.push(i);
    seriesComponentMembers.set(root, list);
  }

  const autoSeriesEdges: Array<{ i: number; j: number; score: number }> = [];
  const rawSeriesBorderlines: Array<{
    i: number;
    j: number;
    pairId: string;
    score: number;
    reasons: string[];
    decision?: 'confirmed' | 'rejected';
  }> = [];

  for (let i = 0; i < allWorks.length; i++) {
    for (let j = i + 1; j < allWorks.length; j++) {
      const pairId = buildBorderlinePairId(allWorks[i].id, allWorks[j].id);
      const decision = borderlineDecisions[pairId];

      if (decision === 'rejected') {
        rejectedSeriesPairs.add(pairKey(i, j));
      }

      const ev = scoreSameSeries(allWorks[i], allWorks[j]);

      if (ev.borderline && allWorks[i].id !== allWorks[j].id) {
        rawSeriesBorderlines.push({
          i,
          j,
          pairId,
          score: ev.score,
          reasons: ev.reasons,
          decision,
        });
      }

      if (decision === 'confirmed') {
        autoSeriesEdges.push({ i, j, score: Math.max(ev.score, 0.99) });
        continue;
      }

      if (
        decision === 'rejected' ||
        splitWorkIndices.has(i) ||
        splitWorkIndices.has(j) ||
        manualMergedWorkIndices.has(i) ||
        manualMergedWorkIndices.has(j)
      ) {
        continue;
      }

      if (ev.linked) {
        autoSeriesEdges.push({ i, j, score: ev.score });
      }
    }
  }

  autoSeriesEdges.sort((a, b) => b.score - a.score);
  for (const edge of autoSeriesEdges) {
    const ri = seriesDsu.find(edge.i);
    const rj = seriesDsu.find(edge.j);
    if (ri === rj) continue;

    const membersI = seriesComponentMembers.get(ri) ?? [ri];
    const membersJ = seriesComponentMembers.get(rj) ?? [rj];
    let blocked = false;
    for (const mi of membersI) {
      for (const mj of membersJ) {
        if (rejectedSeriesPairs.has(pairKey(mi, mj))) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
    }

    if (!blocked) {
      seriesDsu.union(ri, rj);
      const newRoot = seriesDsu.find(ri);
      const merged = [...membersI, ...membersJ];
      seriesComponentMembers.delete(ri);
      seriesComponentMembers.delete(rj);
      seriesComponentMembers.set(newRoot, merged);
    }
  }

  for (const item of rawSeriesBorderlines) {
    if (borderlineMap.has(item.pairId)) continue;
    const workA = allWorks[item.i];
    const workB = allWorks[item.j];
    const [leftWork, rightWork] =
      workA.id.localeCompare(workB.id) <= 0 ? [workA, workB] : [workB, workA];

    const connected = seriesDsu.connected(item.i, item.j);
    borderlineMap.set(item.pairId, {
      id: item.pairId,
      kind: 'same-series',
      leftEntryId: leftWork.id,
      rightEntryId: rightWork.id,
      leftTitle: leftWork.displayTitle,
      rightTitle: rightWork.displayTitle,
      leftCoverUrl: leftWork.coverUrl,
      rightCoverUrl: rightWork.coverUrl,
      leftSources: [...leftWork.sources],
      rightSources: [...rightWork.sources],
      score: item.score,
      actionTaken: connected ? 'auto-merged' : 'kept-separate',
      reasons: item.reasons,
      status: item.decision ?? 'pending',
    });
  }

  const borderlineLinks = Array.from(borderlineMap.values())
    .sort((a, b) => {
      const aPending = a.status === 'pending' ? 0 : 1;
      const bPending = b.status === 'pending' ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      if (a.actionTaken !== b.actionTaken) {
        return a.actionTaken === 'auto-merged' ? -1 : 1;
      }
      if (b.score !== a.score) return b.score - a.score;
      return a.id.localeCompare(b.id);
    })
    .slice(0, MAX_BORDERLINE_CANDIDATES);

  // Collect series buckets
  const seriesBuckets = new Map<number, Work[]>();
  for (let i = 0; i < allWorks.length; i++) {
    const root = seriesDsu.find(i);
    const list = seriesBuckets.get(root) ?? [];
    list.push(allWorks[i]);
    seriesBuckets.set(root, list);
  }

  // 4. Build final Series objects with typed Bundles, single Ch. 00 per series per language, and Placeholders
  const allBundles: Bundle[] = [];
  const allSeries: Series[] = [];

  for (const [root, groupWorks] of seriesBuckets.entries()) {
    const isManualGroup =
      forcedMergeGroupRoots.has(root) ||
      groupWorks.some((w) => {
        const idx = allWorks.indexOf(w);
        return splitWorkIndices.has(idx) || manualMergedWorkIndices.has(idx);
      });

    const regularWorks: Work[] = [];
    const bundleWorks: Work[] = [];

    for (const w of groupWorks) {
      if (w.span.kind === 'compilation' || w.span.kind === 'range') {
        bundleWorks.push(w);
      } else {
        regularWorks.push(w);
      }
    }

    // Sort regular works chronologically / numerically
    regularWorks.sort((a, b) => {
      if (a.span.sortOrder !== b.span.sortOrder) return a.span.sortOrder - b.span.sortOrder;
      const dA = a.releaseDate || '9999-99-99';
      const dB = b.releaseDate || '9999-99-99';
      if (dA !== dB) return dA.localeCompare(dB);
      return a.displayTitle.localeCompare(b.displayTitle);
    });

    // Normalize 前編 / 後編 without 中編 so 後編 cleanly labels as Ch. 2
    const hasZenpen = regularWorks.some((w) => w.span.label.includes('前編'));
    const hasChuhen = regularWorks.some((w) => w.span.label.includes('中編'));
    if (hasZenpen && !hasChuhen) {
      for (const w of regularWorks) {
        if (w.span.label.includes('後編')) {
          w.span = {
            ...w.span,
            start: 2,
            sortOrder: 2,
            label: 'Ch. 2 (後編)',
          };
        }
      }
    }

    // ONLY assign sequential Ch. 1, Ch. 2... when the user explicitly created a manual merge!
    // Never invent sequential chapter numbers on automatic groups.
    if (isManualGroup && regularWorks.length > 1) {
      const mainUnmarked = regularWorks.filter(
        (w) => (w.span.kind === 'single' || w.span.kind === 'unknown') && !w.span.hasExplicitMarker
      );
      if (mainUnmarked.length === regularWorks.length) {
        mainUnmarked.forEach((w, idx) => {
          w.span = {
            ...w.span,
            kind: 'single',
            start: idx + 1,
            sortOrder: idx + 1,
            label: `Ch. ${idx + 1}`,
          };
        });
      }
    }

    const individualChapterNumbers = Array.from(
      new Set(
        regularWorks
          .filter((w) => w.span.kind === 'single' || w.span.kind === 'unknown')
          .map((w) => w.span.start)
          .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
      )
    ).sort((a, b) => a - b);

    // Construct typed Bundle objects
    const seriesBundles: Bundle[] = bundleWorks.map((bw) => {
      const bundleKind: BundleKind =
        bw.span.bundleKind ??
        (bw.span.kind === 'compilation'
          ? 'official-compilation'
          : bw.span.ongoing
            ? 'ongoing-range'
            : 'partial-range');
      const ch00Eligible = bundleKind === 'official-compilation' && !bw.span.ongoing;

      const covered: number[] = [];
      if (
        bw.span.start !== undefined &&
        bw.span.end !== undefined &&
        Number.isInteger(bw.span.start) &&
        Number.isInteger(bw.span.end) &&
        bw.span.end >= bw.span.start &&
        bw.span.end - bw.span.start <= 200
      ) {
        for (let n = bw.span.start; n <= bw.span.end; n++) {
          covered.push(n);
        }
      } else if (bundleKind === 'official-compilation' && individualChapterNumbers.length > 0) {
        covered.push(...individualChapterNumbers);
      }

      return {
        id: bw.id,
        editions: bw.editions,
        primaryEdition: bw.primaryEdition,
        bundleKind,
        ch00Eligible,
        selectedForCh00: false,
        selectedCh00Languages: [],
        languages: bw.languages,
        sources: bw.sources,
        span: bw.span,
        coveredChapterNumbers: covered,
        displayTitle: bw.displayTitle,
        nativeTitle: bw.nativeTitle,
        englishTitle: bw.englishTitle,
        coverUrl: bw.coverUrl,
        releaseDate: bw.releaseDate,
        pageCount: bw.pageCount,
        label: bw.span.label,
        spanSummary: buildBundleSpanSummary(bundleKind, bw.span.start, bw.span.end, bw.span.ongoing),
        work: bw,
      };
    });

    // Enforce: AT MOST ONE uploadable Ch. 00 — Complete Edition per series PER LANGUAGE
    // Eligibility: official compilations only (ch00Eligible === true).
    // Ranking: widest span first -> newest version (releaseDate, then pageCount, then source priority).
    const eligibleBundles = seriesBundles.filter((b) => b.ch00Eligible);
    const languagesWithEligible = Array.from(
      new Set(eligibleBundles.flatMap((b) => b.languages))
    );

    const sourceOrder: CatalogSourceName[] = ['dlsite', 'e-hentai', 'mangaupdates', 'nhentai', 'mangadex'];
    const bestSourceRank = (b: Bundle) => {
      const ranks = b.sources.map((s) => {
        const idx = sourceOrder.indexOf(s);
        return idx === -1 ? 99 : idx;
      });
      return Math.min(...ranks, 99);
    };

    for (const lang of languagesWithEligible) {
      const candidates = eligibleBundles.filter((b) => b.languages.includes(lang));
      if (candidates.length === 0) continue;

      candidates.sort((a, b) => {
        const widthDiff =
          computeSpanWidth(b, individualChapterNumbers) -
          computeSpanWidth(a, individualChapterNumbers);
        if (widthDiff !== 0) return widthDiff;

        const dateA = a.releaseDate || '';
        const dateB = b.releaseDate || '';
        if (dateA !== dateB) return dateB.localeCompare(dateA);

        const pagesDiff = (b.pageCount ?? 0) - (a.pageCount ?? 0);
        if (pagesDiff !== 0) return pagesDiff;

        return bestSourceRank(a) - bestSourceRank(b);
      });

      const winner = candidates[0];
      winner.selectedForCh00 = true;
      if (!winner.selectedCh00Languages.includes(lang)) {
        winner.selectedCh00Languages.push(lang);
      }
    }

    // Sort bundles cleanly: selected Ch. 00 winners first, then other official compilations, then ranges
    seriesBundles.sort((a, b) => {
      if (a.selectedForCh00 !== b.selectedForCh00) return a.selectedForCh00 ? -1 : 1;
      if (a.ch00Eligible !== b.ch00Eligible) return a.ch00Eligible ? -1 : 1;
      const widthDiff =
        computeSpanWidth(b, individualChapterNumbers) -
        computeSpanWidth(a, individualChapterNumbers);
      if (widthDiff !== 0) return widthDiff;
      return (b.releaseDate || '').localeCompare(a.releaseDate || '');
    });

    // Generate placeholder chapters for chapters covered by any bundle range where no standalone work exists
    const existingChapterSet = new Set<number>(individualChapterNumbers);
    const placeholderMap = new Map<number, Set<string>>();
    for (const bundle of seriesBundles) {
      for (const chNum of bundle.coveredChapterNumbers) {
        if (!existingChapterSet.has(chNum)) {
          const set = placeholderMap.get(chNum) ?? new Set<string>();
          set.add(bundle.id);
          placeholderMap.set(chNum, set);
        }
      }
    }
    const placeholders: PlaceholderChapter[] = Array.from(placeholderMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([chapterNumber, bundleIds]) => ({
        chapterNumber,
        chapterLabel: `Ch. ${chapterNumber}`,
        coveredByBundleIds: Array.from(bundleIds),
      }));

    allBundles.push(...seriesBundles);
    allSeries.push(
      synthesizeSeriesFields({
        works: regularWorks,
        bundles: seriesBundles,
        placeholders,
        isManualGroup,
      })
    );
  }

  // Sort series: multi-source & newest release dates first
  allSeries.sort((a, b) => {
    const multiSourceDiff = b.sources.length - a.sources.length;
    if (multiSourceDiff !== 0) return multiSourceDiff;
    const dateA = a.latestReleaseDate || a.releaseDate || '';
    const dateB = b.latestReleaseDate || b.releaseDate || '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return a.baseTitle.localeCompare(b.baseTitle);
  });

  return {
    editionsAfterVersionFilter: editions.length,
    supersededDroppedCount: droppedCount,
    works: allWorks,
    bundles: allBundles,
    series: allSeries,
    borderlineLinks,
  };
}
