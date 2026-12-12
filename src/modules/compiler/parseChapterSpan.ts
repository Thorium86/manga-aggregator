import type { BundleKind } from '../../core/types.ts';
import {
  cleanSingleDisplayTitle,
  normalizeSeriesTitleKey,
  toHalfWidthDigits,
} from '../normalizers/TitleNormalizer.ts';
import type { ChapterSpan, SpanKind } from './types.ts';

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

// Nouns that legitimately take a trailing number as part of the title itself (not a chapter number)
const NON_CHAPTER_PRECEDING_NOUNS =
  /\b(?:day|days|year|years|hour|hours|minute|minutes|second|seconds|age|room|floor|grade|class|route|area|zone|unit|model|type|level|stage|rank|percent|ver|version|size|cup|cm|kg|km|mm)$/i;

const ONGOING_MARKER_REGEX =
  /(?:[\[【(（]\s*(?:ongoing|incomplete|wip|連載中|継続中|続刊|未完)\s*[\]】)）]|\bongoing\b|連載中|継続中|続刊)/i;

function trimTrailingSeparators(raw: string): string {
  return raw.replace(/[\s　\-–—:：~〜～・,，/／]+$/g, '').trim();
}

function isLikelyCalendarYear(num: number): boolean {
  return Number.isInteger(num) && num >= 1980 && num <= 2039;
}

function formatChapterLabel(num: number): string {
  return `Ch. ${num}`;
}

function extractEmbeddedRange(text: string): { start: number; end: number } | undefined {
  const m = text.match(
    /(?:(?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*(\d{1,3})\s*(?:[-~〜～]|to)\s*(\d{1,3})|第?\s*(\d{1,3})\s*[-~〜～]\s*(\d{1,3})\s*[話巻部章編回]|\b(\d{1,2})\s*[-~〜～]\s*(\d{1,2})\b)/i
  );
  if (!m) return undefined;
  const start = Number(m[1] || m[3] || m[5]);
  const end = Number(m[2] || m[4] || m[6]);
  if (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 1 &&
    end > start &&
    end <= 500 &&
    !isLikelyCalendarYear(start) &&
    !isLikelyCalendarYear(end)
  ) {
    return { start, end };
  }
  return undefined;
}

/**
 * Confidence-scored ChapterSpan parser handling:
 * - Official compilations (総集編, 完全版, Complete Edition, Omnibus -> ch00Eligible: true)
 * - Ongoing / partial ranges (Ch. 1-3 [Ongoing], 1-2 -> kind: 'range', ch00Eligible: false)
 * - Sequel prefixes & ordinals (続・, 続々・, 2nd, 3rd, その2, II, 前編/中編/後編, ①..⑳)
 * - Prologue / Epilogue / After Story / Extra / Omake
 * - Guards against false chapter numbers (Day 365, 100%, 365日, 24時間, years 1980-2039)
 */
export function parseChapterSpan(rawTitle: string): ChapterSpan {
  const rawOriginal = (rawTitle || '').trim();
  const ongoing = ONGOING_MARKER_REGEX.test(rawOriginal);

  const stripped = cleanSingleDisplayTitle(rawOriginal) || rawOriginal;
  const working = toHalfWidthDigits(stripped)
    .replace(ONGOING_MARKER_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const makeSpan = (params: {
    baseCandidate: string;
    kind: SpanKind;
    start?: number;
    end?: number;
    bundleKind?: BundleKind;
    ch00Eligible?: boolean;
    confidence: number;
    hasExplicitMarker: boolean;
    rawToken?: string;
    label: string;
    sortOrder: number;
  }): ChapterSpan => {
    const cleanBase = trimTrailingSeparators(params.baseCandidate) || stripped;
    const key = normalizeSeriesTitleKey(cleanBase);

    // Reject stripping when it leaves an unusably tiny base title (< 3 normalized chars)
    if (params.hasExplicitMarker && key.length < 3) {
      return {
        kind: 'unknown',
        baseTitle: stripped,
        normalizedBaseKey: normalizeSeriesTitleKey(stripped),
        start: 1,
        ongoing,
        ch00Eligible: false,
        confidence: 0,
        hasExplicitMarker: false,
        label: 'Ch. 1',
        sortOrder: 1,
      };
    }

    return {
      kind: params.kind,
      baseTitle: cleanBase,
      normalizedBaseKey: key,
      ...(params.start !== undefined ? { start: params.start } : {}),
      ...(params.end !== undefined ? { end: params.end } : {}),
      ongoing,
      ...(params.bundleKind ? { bundleKind: params.bundleKind } : {}),
      ch00Eligible: Boolean(params.ch00Eligible),
      confidence: params.confidence,
      hasExplicitMarker: params.hasExplicitMarker,
      ...(params.rawToken ? { rawToken: params.rawToken } : {}),
      label: params.label,
      sortOrder: params.sortOrder,
    };
  };

  // 0a. Official Compilation / Omnibus / Complete Edition -> eligible for Ch. 00
  const compilationKeywordMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(complete\s*(?:edition|collection|version|works)|complete|compilation|omnibus|anthology|full\s*edition|all\s*chapters|soushuu?hen|soshuhen|総集編(?:\s*\d+(?:\s*[-~〜～]\s*\d+)?)?|総集本|完全版|合本版?|合冊版?|まとめ本?)(?:[\]】)）])?$/i
  );
  if (compilationKeywordMatch && compilationKeywordMatch.index !== undefined) {
    const base = working.slice(0, compilationKeywordMatch.index);
    const embeddedRange = extractEmbeddedRange(working);
    return makeSpan({
      baseCandidate: base,
      kind: 'compilation',
      start: embeddedRange?.start,
      end: embeddedRange?.end,
      bundleKind: 'official-compilation',
      ch00Eligible: !ongoing,
      confidence: 0.96,
      hasExplicitMarker: true,
      rawToken: compilationKeywordMatch[1],
      label: 'Ch. 00 — COMPLETE EDITION',
      sortOrder: -1,
    });
  }

  // 0b. Explicit multi-chapter range (e.g., Ch. 1-3, Vol. 1-2, 1~4, 第1-3話) -> NOT Ch. 00 by default
  const rangeMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])((?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*(\d+(?:\.\d+)?)\s*(?:[-~〜～]|to)\s*(\d+(?:\.\d+)?)|第?\s*(\d+)\s*[-~〜～]\s*(\d+)\s*[話巻部章編回]|(\d{1,2})\s*[-~〜～]\s*(\d{1,2}))(?:[\]】)）])?$/i
  );
  if (rangeMatch && rangeMatch.index !== undefined) {
    const startRaw = rangeMatch[2] || rangeMatch[4] || rangeMatch[6] || '';
    const endRaw = rangeMatch[3] || rangeMatch[5] || rangeMatch[7] || '';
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
      const base = working.slice(0, rangeMatch.index);
      const bundleKind: BundleKind = ongoing ? 'ongoing-range' : 'partial-range';
      const label = ongoing
        ? `Ch. ${startNum}–${endNum} (Ongoing)`
        : `Ch. ${startNum}–${endNum}`;
      return makeSpan({
        baseCandidate: base,
        kind: 'range',
        start: startNum,
        end: endNum,
        bundleKind,
        ch00Eligible: false,
        confidence: 0.92,
        hasExplicitMarker: true,
        rawToken: rangeMatch[1],
        label,
        sortOrder: -0.5,
      });
    }
  }

  // 1. Japanese sequel prefixes: 続々・<Title> (Ch. 3), 続・<Title> / 続 <Title> (Ch. 2)
  const zokuZokuMatch = working.match(/^続々[\s　・:：\-–—]+(.+)$/);
  if (zokuZokuMatch && zokuZokuMatch[1].trim().length >= 2) {
    return makeSpan({
      baseCandidate: zokuZokuMatch[1],
      kind: 'single',
      start: 3,
      confidence: 0.86,
      hasExplicitMarker: true,
      rawToken: '続々',
      label: 'Ch. 3',
      sortOrder: 3,
    });
  }
  const zokuMatch = working.match(/^続[\s　・:：\-–—]+(.+)$/);
  if (zokuMatch && zokuMatch[1].trim().length >= 2) {
    return makeSpan({
      baseCandidate: zokuMatch[1],
      kind: 'single',
      start: 2,
      confidence: 0.86,
      hasExplicitMarker: true,
      rawToken: '続',
      label: 'Ch. 2',
      sortOrder: 2,
    });
  }

  // 2. Prologue / Epilogue / After Story / Extra / Omake suffixes
  const specialPatterns: Array<{
    re: RegExp;
    kind: SpanKind;
    baseOrder: number;
    label: string;
  }> = [
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(prologue|プロローグ|序章)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'prologue',
      baseOrder: 0,
      label: 'Prologue',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(epilogue|エピローグ|終章)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'epilogue',
      baseOrder: 9000,
      label: 'Epilogue',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(after\s*story|アフターストーリー|アフター)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'epilogue',
      baseOrder: 9100,
      label: 'After Story',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(side\s*story|extra|エクストラ|番外編|外伝)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'extra',
      baseOrder: 9200,
      label: 'Extra',
    },
    {
      re: /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(omake|おまけ)(?:\s*(\d+(?:\.\d+)?))?$/i,
      kind: 'omake',
      baseOrder: 9300,
      label: 'Omake',
    },
  ];

  for (const sp of specialPatterns) {
    const m = working.match(sp.re);
    if (m && m.index !== undefined) {
      const subNum = m[2] ? Number(m[2]) : undefined;
      const base = working.slice(0, m.index);
      const label = subNum !== undefined ? `${sp.label} ${subNum}` : sp.label;
      const order = sp.baseOrder + (subNum ?? 0);
      return makeSpan({
        baseCandidate: base,
        kind: sp.kind,
        start: subNum,
        confidence: 0.9,
        hasExplicitMarker: true,
        rawToken: m[1],
        label,
        sortOrder: order,
      });
    }
  }

  // 3. Japanese part markers: 前編 / 中編 / 後編 / 完結編 and 上巻 / 中巻 / 下巻 / (上)/(中)/(下)
  const jpPartMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:(前編|中編|後編|完結編)|(上巻|中巻|下巻)|[\[【(（]?(上|中|下)[\]】)）]?)(?:[\]】)）])?$/
  );
  if (jpPartMatch && jpPartMatch.index !== undefined) {
    const token = jpPartMatch[1] || jpPartMatch[2] || jpPartMatch[3];
    const base = working.slice(0, jpPartMatch.index);
    if (token === '前編' || token === '上巻' || token === '上') {
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: 1,
        confidence: 0.9,
        hasExplicitMarker: true,
        rawToken: token,
        label: `Ch. 1 (${token})`,
        sortOrder: 1,
      });
    }
    if (token === '中編' || token === '中巻' || token === '中') {
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: 2,
        confidence: 0.9,
        hasExplicitMarker: true,
        rawToken: token,
        label: `Ch. 2 (${token})`,
        sortOrder: 2,
      });
    }
    if (token === '後編' || token === '下巻' || token === '下') {
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: 3,
        confidence: 0.9,
        hasExplicitMarker: true,
        rawToken: token,
        label: `Ch. 3 (${token})`,
        sortOrder: 3,
      });
    }
    if (token === '完結編') {
      return makeSpan({
        baseCandidate: base,
        kind: 'epilogue',
        confidence: 0.88,
        hasExplicitMarker: true,
        rawToken: token,
        label: 'Final Part (完結編)',
        sortOrder: 8900,
      });
    }
  }

  // 4. Explicit Volume / Chapter / Part / Episode / # / 第N話 / N巻 / そのN / 其のN
  const explicitMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf])|[\s　]*[\[【(（])(?:(?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*(\d+(?:\.\d+)?)|第\s*(\d+(?:\.\d+)?)\s*[話巻部章編回]|(\d+(?:\.\d+)?)\s*[話巻部章編]|(?:其[のノ]?|その)\s*([0-9]+|[一二三四五六七八九十壱弐参]))(?:[\]】)）])?(?:[\s　]*[:：\-–—~〜][\s　]*\S.*|[\s　]*[「『（(][^」』）)]+[」』）)])?$/i
  );
  if (explicitMatch && explicitMatch.index !== undefined) {
    const rawNum =
      explicitMatch[1] || explicitMatch[2] || explicitMatch[3] || explicitMatch[4] || '';
    const parsedNum = KANJI_NUMERALS[rawNum] ?? Number(rawNum);
    if (Number.isFinite(parsedNum) && parsedNum >= 0 && parsedNum <= 5000) {
      const base = working.slice(0, explicitMatch.index);
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: parsedNum,
        confidence: 0.95,
        hasExplicitMarker: true,
        rawToken: explicitMatch[0].trim(),
        label: formatChapterLabel(parsedNum),
        sortOrder: parsedNum,
      });
    }
  }

  // 5. Sequel ordinals: "2nd", "3rd", "4th" (e.g. "NTR 2nd", "Night Lesson 2nd")
  const ordinalMatch = working.match(/[\s　\-–—:：]+([2-9]|1[0-9])(?:nd|rd|th)$/i);
  if (ordinalMatch && ordinalMatch.index !== undefined) {
    const num = Number(ordinalMatch[1]);
    if (Number.isInteger(num) && num >= 2 && num <= 20) {
      const base = working.slice(0, ordinalMatch.index);
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: num,
        confidence: 0.85,
        hasExplicitMarker: true,
        rawToken: ordinalMatch[0].trim(),
        label: formatChapterLabel(num),
        sortOrder: num,
      });
    }
  }

  // 6. Circled numerals at end (①..⑳)
  const lastChar = working.slice(-1);
  if (CIRCLED_NUMERALS[lastChar] !== undefined) {
    const num = CIRCLED_NUMERALS[lastChar];
    const base = working.slice(0, -1);
    return makeSpan({
      baseCandidate: base,
      kind: 'single',
      start: num,
      confidence: 0.9,
      hasExplicitMarker: true,
      rawToken: lastChar,
      label: formatChapterLabel(num),
      sortOrder: num,
    });
  }

  // 7. Trailing Roman numerals (uppercase, space/separator delimited)
  const romanMatch = working.match(
    /[\s　\-–—:：]+(XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)$/
  );
  if (romanMatch && romanMatch.index !== undefined) {
    const romanToken = romanMatch[1];
    const num = ROMAN_NUMERALS[romanToken];
    if (num !== undefined) {
      const base = working.slice(0, romanMatch.index);
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: num,
        confidence: 0.84,
        hasExplicitMarker: true,
        rawToken: romanToken,
        label: formatChapterLabel(num),
        sortOrder: num,
      });
    }
  }

  // 8. Protect explicit non-chapter numeric suffixes like "100%", "365日", "24時間", "1000円"
  if (/(?:\d+\s*(?:%|％|日|日間|時間|年|歳|才|円|万円|回|人|cm|kg|km|mm|ml|g))$/i.test(working)) {
    return {
      kind: 'unknown',
      baseTitle: stripped,
      normalizedBaseKey: normalizeSeriesTitleKey(stripped),
      start: 1,
      ongoing,
      ch00Eligible: false,
      confidence: 0,
      hasExplicitMarker: false,
      label: 'Ch. 1',
      sortOrder: 1,
    };
  }

  // 9. Trailing bare numbers (e.g., "Night Shift 2", "秘密の放課後2") with strict false-positive guards
  const bareNumMatch = working.match(
    /(?:[\s　\-–—:：~〜]+|(?<=[\u3040-\u30ff\u4e00-\u9faf]))(\d{1,3}(?:\.\d+)?)$/
  );
  if (bareNumMatch && bareNumMatch.index !== undefined) {
    const num = Number(bareNumMatch[1]);
    const base = trimTrailingSeparators(working.slice(0, bareNumMatch.index));
    const precededByNonChapterNoun = NON_CHAPTER_PRECEDING_NOUNS.test(base);
    if (
      Number.isFinite(num) &&
      num >= 1 &&
      num <= 250 &&
      !isLikelyCalendarYear(num) &&
      !precededByNonChapterNoun
    ) {
      return makeSpan({
        baseCandidate: base,
        kind: 'single',
        start: num,
        confidence: 0.72,
        hasExplicitMarker: true,
        rawToken: bareNumMatch[1],
        label: formatChapterLabel(num),
        sortOrder: num,
      });
    }
  }

  // No chapter marker found -> standalone / potential Chapter 1
  return {
    kind: 'unknown',
    baseTitle: stripped,
    normalizedBaseKey: normalizeSeriesTitleKey(stripped),
    start: 1,
    ongoing,
    ch00Eligible: false,
    confidence: 0,
    hasExplicitMarker: false,
    label: 'Ch. 1',
    sortOrder: 1,
  };
}
