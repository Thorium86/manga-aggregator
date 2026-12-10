import type {
  ArtistCatalogEntry,
  ArtistSeriesGroup,
  CanonicalMetadata,
  CatalogSourceName,
  ChapterGroupingOverrides,
  ChapterKind,
  ExternalChapter,
  NamespacedTags,
  ParsedChapterDescriptor,
  ResolvedChapterItem,
} from '../../core/types.ts';
import {
  cleanSingleDisplayTitle,
  isJapaneseOrCjk,
  splitCompoundTitle,
} from '../normalizers/TitleNormalizer.ts';
import { buildFormattedDescription } from '../publishers/MangaDotTagMapper.ts';

const SOURCE_PRIORITY_ORDER: readonly CatalogSourceName[] = [
  'dlsite',
  'e-hentai',
  'mangaupdates',
  'nhentai',
  'mangadex',
];

const DEFAULT_HENTAI_TAGS = ['Adult', 'Hentai', 'Doujinshi'] as const;

const CIRCLED_NUMERALS: Record<string, number> = {
  '①': 1,
  '②': 2,
  '③': 3,
  '④': 4,
  '⑤': 5,
  '⑥': 6,
  '⑦': 7,
  '⑧': 8,
  '⑨': 9,
  '⑩': 10,
  '⑪': 11,
  '⑫': 12,
  '⑬': 13,
  '⑭': 14,
  '⑮': 15,
  '⑯': 16,
  '⑰': 17,
  '⑱': 18,
  '⑲': 19,
  '⑳': 20,
};

const KANJI_NUMERALS: Record<string, number> = {
  一: 1,
  壱: 1,
  二: 2,
  弐: 2,
  三: 3,
  参: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

const ROMAN_NUMERALS: Record<string, number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
  XI: 11,
  XII: 12,
  XIII: 13,
  XIV: 14,
  XV: 15,
  XVI: 16,
  XVII: 17,
  XVIII: 18,
  XIX: 19,
  XX: 20,
};

function toHalfWidthDigits(input: string): string {
  return input.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function normalizeSeriesKey(raw: string): string {
  return toHalfWidthDigits(raw)
    .replace(/×/g, 'x')
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[\s　\-–—_.,!?！？。、「」『』~〜:：;；・'"`+＋/／]+/g, '')
    .toLowerCase()
    .trim();
}

function stripOuterNoise(rawTitle: string): string {
  return cleanSingleDisplayTitle(rawTitle) || rawTitle.trim();
}

function trimTrailingSeparators(raw: string): string {
  return raw.replace(/[\s　\-–—:：~〜・,，/／]+$/g, '').trim();
}

function isLikelyCalendarYear(num: number): boolean {
  return Number.isInteger(num) && num >= 1980 && num <= 2039;
}

function formatChapterNumberLabel(num: number, prefix = 'Ch.'): string {
  const formatted = Number.isInteger(num) ? String(num) : String(num);
  return `${prefix} ${formatted}`;
}

/**
 * Extracts a series base title and chapter/volume/part/epilogue/compilation descriptor from a single work title.
 * Uses bounded linear regexes and guards against calendar years (e.g. "HOT LIMIT 2020").
 */
export function parseChapterDescriptor(rawTitle: string): ParsedChapterDescriptor {
  const stripped = stripOuterNoise(rawTitle);
  const working = toHalfWidthDigits(stripped).trim();

  const makeResult = (
    baseCandidate: string,
    chapterKind: ChapterKind,
    sortOrder: number,
    chapterLabel: string,
    hasExplicitMarker: boolean,
    chapterNumber?: number,
    chapterNumberText?: string,
    chapterTitle?: string
  ): ParsedChapterDescriptor => {
    const cleanBase = trimTrailingSeparators(baseCandidate) || stripped;
    const key = normalizeSeriesKey(cleanBase);
    // Reject stripping if it leaves an unusably tiny base title (< 3 normalized chars)
    if (hasExplicitMarker && key.length < 3) {
      return {
        baseTitle: stripped,
        normalizedBaseKey: normalizeSeriesKey(stripped),
        chapterKind: 'main',
        chapterNumber: 1,
        chapterLabel: 'Ch. 1',
        sortOrder: 1,
        hasExplicitMarker: false,
      };
    }
    return {
      baseTitle: cleanBase,
      normalizedBaseKey: key,
      chapterKind,
      chapterNumber,
      ...(chapterNumberText !== undefined ? { chapterNumberText } : {}),
      ...(chapterTitle !== undefined ? { chapterTitle } : {}),
      chapterLabel,
      sortOrder,
      hasExplicitMarker,
    };
  };

  // 0. Compilation / Omnibus / Complete Edition / Multi-Chapter Range (e.g. Complete Edition, 総集編, 完全版, 合本, Ch. 1-3, 1~4)
  const compilationKeywordMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:complete\s*(?:edition|collection|version|works)|complete|compilation|omnibus|anthology|full\s*edition|all\s*chapters|総集編(?:\s*\d+)?|総集本|完全版|合本版?|合冊版?|まとめ本?)(?:[\]】)）])?$/i
  );
  if (compilationKeywordMatch && compilationKeywordMatch.index !== undefined) {
    const base = working.slice(0, compilationKeywordMatch.index);
    return makeResult(
      base,
      'compilation',
      -1,
      'Ch. 00 — COMPLETE EDITION',
      true,
      0,
      '00',
      'COMPLETE EDITION'
    );
  }

  const compilationRangeMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:(?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*(\d+(?:\.\d+)?)\s*(?:[-~〜～]|to)\s*(\d+(?:\.\d+)?)|第?\s*(\d+)\s*[-~〜～]\s*(\d+)\s*[話巻部章編回]|(\d{1,2})\s*[-~〜～]\s*(\d{1,2}))(?:[\]】)）])?$/i
  );
  if (compilationRangeMatch && compilationRangeMatch.index !== undefined) {
    const startRaw =
      compilationRangeMatch[1] || compilationRangeMatch[3] || compilationRangeMatch[5] || '';
    const endRaw =
      compilationRangeMatch[2] || compilationRangeMatch[4] || compilationRangeMatch[6] || '';
    const startNum = Number(startRaw);
    const endNum = Number(endRaw);
    if (
      Number.isFinite(startNum) &&
      Number.isFinite(endNum) &&
      startNum >= 1 &&
      endNum > startNum &&
      endNum <= 500 &&
      !isLikelyCalendarYear(startNum) &&
      !isLikelyCalendarYear(endNum)
    ) {
      const base = working.slice(0, compilationRangeMatch.index);
      return makeResult(
        base,
        'compilation',
        -1,
        'Ch. 00 — COMPLETE EDITION',
        true,
        0,
        '00',
        'COMPLETE EDITION'
      );
    }
  }

  // 1. Prologue / Epilogue / After Story / Extra / Omake suffixes
  const specialPatterns: Array<{
    re: RegExp;
    kind: ChapterKind;
    baseOrder: number;
    label: string;
  }> = [
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(?:prologue|プロローグ|序章)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'prologue',
      baseOrder: 0,
      label: 'Prologue',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(?:epilogue|エピローグ|終章)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'epilogue',
      baseOrder: 9000,
      label: 'Epilogue',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(?:after\s*story|アフターストーリー|アフター)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'epilogue',
      baseOrder: 9100,
      label: 'After Story',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(?:side\s*story|extra|エクストラ|番外編|外伝)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'extra',
      baseOrder: 9200,
      label: 'Extra',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(?:omake|おまけ)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'omake',
      baseOrder: 9300,
      label: 'Omake',
    },
  ];

  for (const sp of specialPatterns) {
    const m = working.match(sp.re);
    if (m && m.index !== undefined) {
      const subNum = m[1] ? Number(m[1]) : undefined;
      const base = working.slice(0, m.index);
      const label = subNum !== undefined ? `${sp.label} ${subNum}` : sp.label;
      const order = sp.baseOrder + (subNum ?? 0);
      return makeResult(base, sp.kind, order, label, true);
    }
  }

  // 2. Japanese part markers: 前編 / 中編 / 後編 / 完結編 and 上巻 / 中巻 / 下巻 / (上)/(中)/(下)
  const jpPartMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:(前編|中編|後編|完結編)|(上巻|中巻|下巻)|[\[【(（]?(上|中|下)[\]】)）]?)(?:[\]】)）])?$/
  );
  if (jpPartMatch && jpPartMatch.index !== undefined) {
    const token = jpPartMatch[1] || jpPartMatch[2] || jpPartMatch[3];
    const base = working.slice(0, jpPartMatch.index);
    if (token === '前編' || token === '上巻' || token === '上') {
      return makeResult(base, 'main', 1, `Ch. 1 (${token})`, true, 1);
    }
    if (token === '中編' || token === '中巻' || token === '中') {
      return makeResult(base, 'main', 2, `Ch. 2 (${token})`, true, 2);
    }
    if (token === '後編' || token === '下巻' || token === '下') {
      return makeResult(base, 'main', 3, `Ch. 3 (${token})`, true, 3);
    }
    if (token === '完結編') {
      return makeResult(base, 'epilogue', 8900, 'Final Part (完結編)', true);
    }
  }

  // 3. Explicit Volume / Chapter / Part / Episode / # / 第N話 / N巻 markers (including trailing subtitles or brackets)
  const explicitMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:(?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*(\d+(?:\.\d+)?)|第\s*(\d+(?:\.\d+)?)\s*[話巻部章編回]|(\d+(?:\.\d+)?)\s*[話巻部章編]|其[のノ]?\s*([0-9]+|[一二三四五六七八九十壱弐参]))(?:[\]】)）])?(?:[\s　]*[:：\-–—~〜][\s　]*\S.*|[\s　]*[「『（(][^」』）)]+[」』）)])?$/i
  );
  if (explicitMatch && explicitMatch.index !== undefined) {
    const rawNum =
      explicitMatch[1] || explicitMatch[2] || explicitMatch[3] || explicitMatch[4] || '';
    const parsedNum = KANJI_NUMERALS[rawNum] ?? Number(rawNum);
    if (Number.isFinite(parsedNum) && parsedNum >= 0 && parsedNum <= 5000) {
      const base = working.slice(0, explicitMatch.index);
      return makeResult(base, 'main', parsedNum, formatChapterNumberLabel(parsedNum), true, parsedNum);
    }
  }

  // 4. Circled numerals at end (①..⑳)
  const lastChar = working.slice(-1);
  if (CIRCLED_NUMERALS[lastChar] !== undefined) {
    const num = CIRCLED_NUMERALS[lastChar];
    const base = working.slice(0, -1);
    return makeResult(base, 'main', num, formatChapterNumberLabel(num), true, num);
  }

  // 5. Trailing Roman numerals (uppercase, space/separator delimited)
  const romanMatch = working.match(
    /[\s　\-–—:：]+(XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)$/
  );
  if (romanMatch && romanMatch.index !== undefined) {
    const romanToken = romanMatch[1];
    const num = ROMAN_NUMERALS[romanToken];
    if (num !== undefined) {
      const base = working.slice(0, romanMatch.index);
      return makeResult(base, 'main', num, formatChapterNumberLabel(num), true, num);
    }
  }

  // 6. Trailing bare numbers (e.g. "Title 2", "Title 2.5", "タイトル2") with year protection
  const bareNumMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(\d{1,3}(?:\.\d+)?)$/
  );
  if (bareNumMatch && bareNumMatch.index !== undefined) {
    const num = Number(bareNumMatch[1]);
    if (Number.isFinite(num) && num >= 1 && num <= 500 && !isLikelyCalendarYear(num)) {
      const base = working.slice(0, bareNumMatch.index);
      return makeResult(base, 'main', num, formatChapterNumberLabel(num), true, num);
    }
  }

  // No chapter marker found -> treat as standalone / potential Chapter 1 base title
  return {
    baseTitle: stripped,
    normalizedBaseKey: normalizeSeriesKey(stripped),
    chapterKind: 'main',
    chapterNumber: 1,
    chapterLabel: 'Ch. 1',
    sortOrder: 1,
    hasExplicitMarker: false,
  };
}

function getEntryDescriptors(entry: ArtistCatalogEntry): {
  primary: ParsedChapterDescriptor;
  displayDesc: ParsedChapterDescriptor;
  nativeDesc?: ParsedChapterDescriptor;
  englishDesc?: ParsedChapterDescriptor;
  baseKeys: string[];
} {
  const displayDesc = parseChapterDescriptor(entry.displayTitle);
  const nativeDesc = entry.nativeTitle ? parseChapterDescriptor(entry.nativeTitle) : undefined;
  const englishDesc = entry.englishTitle ? parseChapterDescriptor(entry.englishTitle) : undefined;

  const editionDescriptors: ParsedChapterDescriptor[] = [];
  const ingestRaw = (raw?: string) => {
    if (!raw || !raw.trim()) return;
    editionDescriptors.push(parseChapterDescriptor(raw));
    for (const variant of splitCompoundTitle(raw)) {
      editionDescriptors.push(parseChapterDescriptor(variant.text));
    }
  };

  ingestRaw(entry.displayTitle);
  ingestRaw(entry.nativeTitle);
  ingestRaw(entry.englishTitle);
  for (const ed of entry.editions) {
    ingestRaw(ed.title);
    ingestRaw(ed.titleNative);
    ingestRaw(ed.titleEnglish);
  }

  const explicitCompilation = [displayDesc, nativeDesc, englishDesc, ...editionDescriptors].find(
    (d): d is ParsedChapterDescriptor => Boolean(d && d.hasExplicitMarker && d.chapterKind === 'compilation')
  );
  const explicitFromEdition = editionDescriptors.find((d) => d.hasExplicitMarker);

  // Prefer compilation marker if present on any edition/title, then explicit chapter/epilogue marker
  const primary =
    explicitCompilation ||
    (displayDesc.hasExplicitMarker && displayDesc) ||
    (nativeDesc?.hasExplicitMarker && nativeDesc) ||
    (englishDesc?.hasExplicitMarker && englishDesc) ||
    explicitFromEdition ||
    displayDesc;

  const keySet = new Set<string>();
  for (const desc of [displayDesc, nativeDesc, englishDesc, ...editionDescriptors]) {
    if (desc && desc.normalizedBaseKey.length >= 3) {
      keySet.add(desc.normalizedBaseKey);
    }
  }
  if (keySet.size === 0) {
    keySet.add(`entry:${entry.id}`);
  }

  return {
    primary,
    displayDesc,
    nativeDesc,
    englishDesc,
    baseKeys: Array.from(keySet),
  };
}

/**
 * Classifies flat ArtistCatalogEntry records into unified ArtistSeriesGroup entries,
 * honoring optional user manual merge and split overrides deterministically.
 */
export function groupEntriesIntoSeries(
  entries: ArtistCatalogEntry[],
  overrides?: ChapterGroupingOverrides
): ArtistSeriesGroup[] {
  if (entries.length === 0) return [];

  const entryById = new Map<string, ArtistCatalogEntry>(entries.map((e) => [e.id, e]));
  const descById = new Map(entries.map((e) => [e.id, getEntryDescriptors(e)]));

  const forcedSplitSet = new Set(overrides?.forcedSplits ?? []);
  const assignedIds = new Set<string>();

  interface RawGroup {
    entryIds: string[];
    isManualGroup: boolean;
  }

  const rawGroups: RawGroup[] = [];

  // 1. Honor explicit user manual merge groups first
  for (const mergeIds of overrides?.forcedMerges ?? []) {
    const validIds = Array.from(
      new Set(mergeIds.filter((id) => entryById.has(id) && !assignedIds.has(id)))
    );
    if (validIds.length === 0) continue;
    validIds.forEach((id) => assignedIds.add(id));
    rawGroups.push({ entryIds: validIds, isManualGroup: true });
  }

  // 2. Isolate entries the user explicitly split out (unless placed into a manual merge above)
  for (const entry of entries) {
    if (assignedIds.has(entry.id)) continue;
    if (forcedSplitSet.has(entry.id)) {
      assignedIds.add(entry.id);
      rawGroups.push({ entryIds: [entry.id], isManualGroup: true });
    }
  }

  // 3. Automatic dual-script base-title grouping for remaining entries
  const keyToGroup = new Map<string, RawGroup>();
  for (const entry of entries) {
    if (assignedIds.has(entry.id)) continue;
    const { baseKeys } = descById.get(entry.id)!;

    let targetGroup: RawGroup | undefined;
    for (const k of baseKeys) {
      const hit = keyToGroup.get(k);
      if (hit) {
        targetGroup = hit;
        break;
      }
    }

    if (targetGroup) {
      targetGroup.entryIds.push(entry.id);
      assignedIds.add(entry.id);
      for (const k of baseKeys) {
        keyToGroup.set(k, targetGroup);
      }
    } else {
      const created: RawGroup = { entryIds: [entry.id], isManualGroup: false };
      rawGroups.push(created);
      assignedIds.add(entry.id);
      for (const k of baseKeys) {
        keyToGroup.set(k, created);
      }
    }
  }

  // 4. Synthesize ordered chapters & unified metadata for each group
  const seriesGroups = rawGroups.map((group) =>
    synthesizeSeriesGroup(group.entryIds, group.isManualGroup, entryById, descById)
  );

  // Sort: multi-chapter & multi-source works with newest release dates first
  seriesGroups.sort((a, b) => {
    const multiSourceDiff = b.sources.length - a.sources.length;
    if (multiSourceDiff !== 0) return multiSourceDiff;
    const dateA = a.latestReleaseDate || a.releaseDate || '';
    const dateB = b.latestReleaseDate || b.releaseDate || '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return a.baseTitle.localeCompare(b.baseTitle);
  });

  return seriesGroups;
}

function synthesizeSeriesGroup(
  entryIds: string[],
  isManualGroup: boolean,
  entryById: Map<string, ArtistCatalogEntry>,
  descById: Map<string, ReturnType<typeof getEntryDescriptors>>
): ArtistSeriesGroup {
  const groupEntries = entryIds
    .map((id) => entryById.get(id))
    .filter((e): e is ArtistCatalogEntry => Boolean(e));

  const rawChapters: ResolvedChapterItem[] = groupEntries.map((entry) => {
    const desc = descById.get(entry.id)!.primary;
    return {
      entryId: entry.id,
      entry,
      chapterKind: desc.chapterKind,
      chapterNumber: desc.chapterNumber,
      ...(desc.chapterNumberText !== undefined ? { chapterNumberText: desc.chapterNumberText } : {}),
      ...(desc.chapterTitle !== undefined ? { chapterTitle: desc.chapterTitle } : {}),
      chapterLabel: desc.chapterLabel,
      sortOrder: desc.sortOrder,
      isPrimary: false,
    };
  });

  // Sort chapters chronologically / numerically (compilation sortOrder = -1 comes first)
  rawChapters.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const dateA = a.entry.releaseDate || '9999-99-99';
    const dateB = b.entry.releaseDate || '9999-99-99';
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return a.entry.displayTitle.localeCompare(b.entry.displayTitle);
  });

  // Normalize 前編 / 後編 without 中編 so 後編 cleanly labels as Ch. 2 instead of Ch. 3
  const hasZenpen = rawChapters.some((c) => c.chapterLabel.includes('前編'));
  const hasChuhen = rawChapters.some((c) => c.chapterLabel.includes('中編'));
  if (hasZenpen && !hasChuhen) {
    for (const ch of rawChapters) {
      if (ch.chapterLabel.includes('後編')) {
        ch.chapterNumber = 2;
        ch.sortOrder = 2;
        ch.chapterLabel = 'Ch. 2 (後編)';
      }
    }
  }

  // If a manual merge has multiple unnumbered works all defaulting to Ch. 1, assign sequential Ch. 1, Ch. 2...
  if (rawChapters.length > 1) {
    const mainChapters = rawChapters.filter((c) => c.chapterKind === 'main');
    const allDefaultOne = mainChapters.every(
      (c) => !descById.get(c.entryId)?.primary.hasExplicitMarker
    );
    if (allDefaultOne && mainChapters.length > 1) {
      mainChapters.forEach((ch, idx) => {
        ch.chapterNumber = idx + 1;
        ch.sortOrder = idx + 1;
        ch.chapterLabel = `Ch. ${idx + 1}`;
      });
    }
  }

  // Pick Chapter 1 (earliest main chapter) as the primary anchor for cover and description fallback
  const primaryChapter =
    rawChapters.find((c) => c.chapterKind === 'main') ?? rawChapters[0];
  primaryChapter.isPrimary = true;

  const isMultiChapter =
    rawChapters.length > 1 || rawChapters.some((c) => c.chapterKind === 'compilation');
  const primaryDesc = descById.get(primaryChapter.entryId)!;

  // Base title: prioritize clean English / non-CJK base title over Japanese native markers
  const pickNonCjkBase = (desc: ReturnType<typeof getEntryDescriptors>): string | undefined => {
    const candidates = [
      desc.englishDesc?.baseTitle,
      desc.displayDesc.baseTitle,
      desc.primary.baseTitle,
    ];
    return candidates.find((c): c is string => Boolean(c && c.trim() && !isJapaneseOrCjk(c)));
  };

  const englishBaseCandidate = isMultiChapter
    ? pickNonCjkBase(primaryDesc) ||
      rawChapters
        .map((c) => pickNonCjkBase(descById.get(c.entryId)!))
        .find((t): t is string => Boolean(t))
    : [primaryChapter.entry.englishTitle, primaryChapter.entry.displayTitle].find(
        (t): t is string => Boolean(t && t.trim() && !isJapaneseOrCjk(t))
      );

  const baseTitle = isMultiChapter
    ? englishBaseCandidate || primaryDesc.primary.baseTitle || primaryChapter.entry.displayTitle
    : englishBaseCandidate || primaryChapter.entry.displayTitle;

  const nativeCandidate = isMultiChapter
    ? primaryDesc.nativeDesc?.baseTitle ||
      rawChapters
        .map((c) => descById.get(c.entryId)?.nativeDesc?.baseTitle)
        .find((t): t is string => Boolean(t))
    : primaryChapter.entry.nativeTitle;

  const nativeBaseTitle =
    nativeCandidate && nativeCandidate !== baseTitle ? nativeCandidate : undefined;

  const coverUrl =
    primaryChapter.entry.coverUrl ||
    rawChapters.map((c) => c.entry.coverUrl).find((u): u is string => Boolean(u)) ||
    null;

  const dates = rawChapters
    .map((c) => c.entry.releaseDate)
    .filter((d): d is string => Boolean(d))
    .sort();
  const releaseDate = dates[0] ?? null;
  const latestReleaseDate = dates[dates.length - 1] ?? null;

  const sourcesSet = new Set<CatalogSourceName>();
  const languageSet = new Set<string>();
  const artistSet = new Set<string>();
  let circle: string | undefined;
  let totalPagesSum = 0;
  let hasAnyPages = false;

  const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
    male: new Set(),
    female: new Set(),
    mixed: new Set(),
    other: new Set(),
  };
  const flatSet = new Set<string>();
  const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));

  for (const ch of rawChapters) {
    const e = ch.entry;
    e.sources.forEach((s) => sourcesSet.add(s));
    e.languages.forEach((l) => languageSet.add(l));
    e.creators.artists.forEach((a) => artistSet.add(a));
    if (!circle && e.creators.circle) circle = e.creators.circle;
    if (typeof e.pageCount === 'number' && e.pageCount > 0) {
      totalPagesSum += e.pageCount;
      hasAnyPages = true;
    }

    (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
      for (const tag of e.previewNamespacedTags[ns]) {
        const clean = tag.trim().toLowerCase();
        if (clean) {
          nsBuckets[ns].add(clean);
          flatSet.add(clean);
        }
      }
    });

    for (const tag of e.previewTags) {
      const clean = tag.trim();
      if (!clean) continue;
      if (!defaultPrefixLower.has(clean.toLowerCase())) {
        flatSet.add(clean.toLowerCase());
      }
    }
  }

  const category = primaryChapter.entry.category || rawChapters.find((c) => c.entry.category)?.entry.category;
  const isNonHentai = Boolean(category && /^non-h$/i.test(category.trim()));
  const mergedTags = isNonHentai
    ? Array.from(flatSet)
    : [
        ...DEFAULT_HENTAI_TAGS,
        ...Array.from(flatSet).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
      ];

  const orderedSources: CatalogSourceName[] = SOURCE_PRIORITY_ORDER.filter((s) =>
    sourcesSet.has(s)
  );

  const stableId = isMultiChapter
    ? `series:${primaryChapter.entryId}`
    : primaryChapter.entryId;

  return {
    id: stableId,
    baseTitle,
    nativeBaseTitle,
    titleTranslated: Boolean(
      primaryChapter.entry.titleTranslated || rawChapters.some((c) => c.entry.titleTranslated)
    ),
    coverUrl,
    releaseDate,
    latestReleaseDate,
    sources: orderedSources,
    languages: Array.from(languageSet),
    creators: {
      circle,
      artists: Array.from(artistSet),
    },
    category,
    totalPages: hasAnyPages ? totalPagesSum : undefined,
    mergedTags,
    mergedNamespacedTags: {
      male: Array.from(nsBuckets.male),
      female: Array.from(nsBuckets.female),
      mixed: Array.from(nsBuckets.mixed),
      other: Array.from(nsBuckets.other),
    },
    chapters: rawChapters,
    primaryChapterId: primaryChapter.entryId,
    isMultiChapter,
    isManualGroup,
  };
}

/**
 * Builds a unified CanonicalMetadata payload for a grouped series entry (used when handing off
 * a multi-chapter series to Create on MangaDot or Live Inspector).
 */
export function buildSeriesCanonicalMetadata(
  series: ArtistSeriesGroup,
  resolvedByEntryId: Record<string, { metadata: CanonicalMetadata; durationMs: number }>
): CanonicalMetadata {
  const primaryCh =
    series.chapters.find((c) => c.entryId === series.primaryChapterId) ?? series.chapters[0];
  const primaryResolved = resolvedByEntryId[primaryCh.entryId]?.metadata;

  // Union tags from any deep-resolved chapters plus indexed series preview tags
  const nsBuckets: Record<keyof NamespacedTags, Set<string>> = {
    male: new Set(series.mergedNamespacedTags.male),
    female: new Set(series.mergedNamespacedTags.female),
    mixed: new Set(series.mergedNamespacedTags.mixed),
    other: new Set(series.mergedNamespacedTags.other),
  };
  const flatSet = new Set<string>();
  const nativeTagSet = new Set<string>();
  const parodySet = new Set<string>();
  const defaultPrefixLower = new Set(DEFAULT_HENTAI_TAGS.map((t) => t.toLowerCase()));

  for (const tag of series.mergedTags) {
    if (!defaultPrefixLower.has(tag.toLowerCase())) {
      flatSet.add(tag);
    }
  }

  for (const ch of series.chapters) {
    const res = resolvedByEntryId[ch.entryId]?.metadata;
    if (!res) continue;
    res.taxonomies.parodies.forEach((p) => parodySet.add(p));
    res.taxonomies.nativeTags.forEach((nt) => nativeTagSet.add(nt));
    (['male', 'female', 'mixed', 'other'] as const).forEach((ns) => {
      res.taxonomies.namespacedTags[ns].forEach((t) => {
        nsBuckets[ns].add(t);
        if (!defaultPrefixLower.has(t.toLowerCase())) flatSet.add(t);
      });
    });
    res.taxonomies.tags.forEach((t) => {
      if (!defaultPrefixLower.has(t.toLowerCase())) flatSet.add(t);
    });
  }

  const ageRating =
    primaryResolved?.ageRating ||
    (series.category && /^non-h$/i.test(series.category) ? 'All Ages' : 'R18');
  const isNonHentai = Boolean(ageRating && /^(all ages|r15|general)$/i.test(ageRating.trim()));
  const finalTags = isNonHentai
    ? Array.from(flatSet)
    : [
        ...DEFAULT_HENTAI_TAGS,
        ...Array.from(flatSet).filter((t) => !defaultPrefixLower.has(t.toLowerCase())),
      ];

  const sourceUrls: Array<{ source: string; url: string }> = [];
  const seenUrls = new Set<string>();
  if (primaryResolved) {
    for (const s of primaryResolved.sourceUrls) {
      if (!seenUrls.has(s.url)) {
        seenUrls.add(s.url);
        sourceUrls.push(s);
      }
    }
  }
  for (const ch of series.chapters) {
    for (const ed of ch.entry.editions) {
      if (!seenUrls.has(ed.url)) {
        seenUrls.add(ed.url);
        sourceUrls.push({ source: ed.source, url: ed.url });
      }
    }
  }

  const altTitleSet = new Set<string>();
  const externalChapterMap = new Map<string, ExternalChapter>();
  for (const ch of series.chapters) {
    const res = resolvedByEntryId[ch.entryId]?.metadata;
    if (!res) continue;
    res.title.altTitles?.forEach((t) => {
      if (t.trim()) altTitleSet.add(t.trim());
    });
    res.series.externalChapters?.forEach((ec) => {
      const k = `${ec.volume ?? ''}:${ec.chapterNumber ?? ec.id}`;
      if (!externalChapterMap.has(k)) externalChapterMap.set(k, ec);
    });
  }

  const mergedIdentifiers: Record<string, string | number> = {
    ...(primaryCh.entry.identifiers.dlsiteId
      ? { dlsiteId: primaryCh.entry.identifiers.dlsiteId }
      : {}),
    ...(primaryCh.entry.identifiers.ehGalleryId
      ? { ehGalleryId: primaryCh.entry.identifiers.ehGalleryId }
      : {}),
    ...(primaryCh.entry.identifiers.mangaUpdatesId
      ? { mangaUpdatesId: primaryCh.entry.identifiers.mangaUpdatesId }
      : {}),
    ...(primaryCh.entry.identifiers.nhentaiId
      ? { nhentaiId: primaryCh.entry.identifiers.nhentaiId }
      : {}),
    ...(primaryCh.entry.identifiers.mangaDexId
      ? { mangaDexId: primaryCh.entry.identifiers.mangaDexId }
      : {}),
    ...(primaryCh.entry.identifiers.anilistId
      ? { anilistId: primaryCh.entry.identifiers.anilistId }
      : {}),
    ...(primaryResolved?.identifiers ?? {}),
  };

  const primaryEnglishBase = primaryResolved?.title.english
    ? parseChapterDescriptor(primaryResolved.title.english).baseTitle
    : undefined;

  const hasDescriptionText = (meta?: CanonicalMetadata): boolean =>
    Boolean(meta?.description.english?.trim() || meta?.description.native?.trim());

  const isMangaDexOnlyDescription = (meta?: CanonicalMetadata): boolean => {
    if (!meta) return false;
    if (meta.description.sourceName === 'mangadex') return true;
    if (
      !meta.description.sourceName &&
      Array.isArray(meta.sourcerResponses) &&
      meta.sourcerResponses.length > 0
    ) {
      const descSourcers = meta.sourcerResponses.filter(
        (r) =>
          r.status === 'matched' &&
          Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
      );
      if (descSourcers.length > 0 && descSourcers.every((r) => r.sourceName === 'mangadex')) {
        return true;
      }
    }
    return false;
  };

  const hasEligibleDescription = (meta?: CanonicalMetadata): boolean =>
    hasDescriptionText(meta) && !isMangaDexOnlyDescription(meta);

  const hasDlsiteDescription = (meta?: CanonicalMetadata): boolean => {
    if (!meta || !hasEligibleDescription(meta)) return false;
    if (meta.description.sourceName === 'dlsite') return true;
    if (Array.isArray(meta.sourcerResponses) && meta.sourcerResponses.length > 0) {
      return meta.sourcerResponses.some(
        (r) =>
          r.sourceName === 'dlsite' &&
          r.status === 'matched' &&
          Boolean(r.result?.description?.trim() || r.result?.descriptionEnglish?.trim())
      );
    }
    return Boolean(
      meta.identifiers.dlsiteId || meta.sourceUrls.some((s) => s.source === 'dlsite')
    );
  };

  // Series description always prioritizes DLsite (primary chapter first, then earliest DLsite chapter),
  // falling back to Chapter 1 or the earliest chapter with an eligible non-MangaDex description.
  // If no non-MangaDex source has a description, leave summary blank.
  const orderedResolvedMetas = [
    ...(primaryResolved ? [primaryResolved] : []),
    ...series.chapters
      .filter((ch) => ch.entryId !== primaryCh.entryId)
      .map((ch) => resolvedByEntryId[ch.entryId]?.metadata)
      .filter((m): m is CanonicalMetadata => Boolean(m)),
  ];
  const dlsiteDescriptionMeta = orderedResolvedMetas.find((m) => hasDlsiteDescription(m));
  const fallbackDescriptionMeta = orderedResolvedMetas.find((m) => hasEligibleDescription(m));
  const selectedDescription = dlsiteDescriptionMeta?.description ??
    fallbackDescriptionMeta?.description ?? { native: '' };

  const resolvedDisplay =
    primaryResolved?.title.english?.trim() || primaryResolved?.title.display?.trim();
  const seriesDisplayTitle = series.isMultiChapter
    ? !isJapaneseOrCjk(series.baseTitle)
      ? series.baseTitle
      : primaryEnglishBase || series.baseTitle
    : resolvedDisplay || series.baseTitle;

  const seriesEnglishTitle = series.isMultiChapter
    ? primaryEnglishBase || (!isJapaneseOrCjk(series.baseTitle) ? series.baseTitle : undefined)
    : primaryResolved?.title.english ||
      primaryCh.entry.englishTitle ||
      (!isJapaneseOrCjk(seriesDisplayTitle) ? seriesDisplayTitle : undefined);

  const synthesized: CanonicalMetadata = {
    identifiers: mergedIdentifiers,
    title: {
      display: seriesDisplayTitle,
      native:
        series.nativeBaseTitle ||
        primaryResolved?.title.native ||
        primaryCh.entry.nativeTitle ||
        series.baseTitle,
      english: seriesEnglishTitle,
      altTitles: Array.from(altTitleSet),
      sourceName: primaryResolved?.title.sourceName,
      translatedFromNative:
        primaryResolved?.title.translatedFromNative ?? series.titleTranslated ?? undefined,
    },
    creators: {
      circle: primaryResolved?.creators.circle || series.creators.circle,
      artists:
        primaryResolved && primaryResolved.creators.artists.length > 0
          ? Array.from(new Set([...primaryResolved.creators.artists, ...series.creators.artists]))
          : series.creators.artists,
    },
    description: {
      native: selectedDescription.native,
      english: selectedDescription.english,
      sourceName: selectedDescription.sourceName,
      translatedFromNative: selectedDescription.translatedFromNative,
    },
    releaseDate: series.releaseDate,
    ageRating,
    publicationStatus: primaryResolved?.publicationStatus,
    originalLanguage: primaryResolved?.originalLanguage,
    coverUrl: primaryResolved?.coverUrl || series.coverUrl,
    taxonomies: {
      parodies: Array.from(parodySet),
      tags: finalTags,
      namespacedTags: {
        male: Array.from(nsBuckets.male),
        female: Array.from(nsBuckets.female),
        mixed: Array.from(nsBuckets.mixed),
        other: Array.from(nsBuckets.other),
      },
      nativeTags: Array.from(nativeTagSet),
    },
    series: {
      seriesName: series.isMultiChapter ? series.baseTitle : primaryResolved?.series.seriesName,
      totalInSeries: series.isMultiChapter
        ? series.chapters.length
        : primaryResolved?.series.totalInSeries,
      chapters: primaryResolved?.series.chapters ?? [],
      externalChapters: Array.from(externalChapterMap.values()),
      relatedWorks: series.chapters.map((ch, idx) => ({
        relationship: 'series_entry',
        workCode:
          ch.entry.identifiers.dlsiteId ||
          ch.entry.identifiers.ehGalleryId ||
          ch.entry.identifiers.nhentaiId ||
          ch.entry.identifiers.mangaUpdatesId ||
          ch.entry.identifiers.mangaDexId,
        title: `${ch.chapterLabel} — ${ch.entry.displayTitle}`,
        order: idx + 1,
        sourceUrl: ch.entry.editions[0]?.url,
      })),
    },
    sourceUrls,
    sourcerResponses: primaryResolved?.sourcerResponses ?? [],
    parseContext: primaryResolved?.parseContext ?? {
      rawInput: primaryCh.entry.resolveInput,
      cleanTitle: series.baseTitle,
      artist: series.creators.artists[0],
      circle: series.creators.circle,
      workCode: primaryCh.entry.identifiers.dlsiteId,
      ehGalleryId: primaryCh.entry.identifiers.ehGalleryId,
      ehGalleryToken: primaryCh.entry.identifiers.ehGalleryToken,
      mangaUpdatesId: primaryCh.entry.identifiers.mangaUpdatesId,
      nhentaiId: primaryCh.entry.identifiers.nhentaiId,
      mangaDexId: primaryCh.entry.identifiers.mangaDexId,
      flags: [],
    },
    status: primaryResolved?.status ?? 'matched',
    errors: primaryResolved?.errors ?? [],
  };

  synthesized.description.formatted = buildFormattedDescription(synthesized);
  return synthesized;
}
