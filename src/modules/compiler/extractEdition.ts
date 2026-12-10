import type {
  ArtistCatalogListing,
  CatalogSourceName,
  SourcerResult,
} from '../../core/types.ts';
import {
  isJapaneseOrCjk,
  normalizeSeriesTitleKey,
  splitCompoundTitle,
} from '../normalizers/TitleNormalizer.ts';
import { parseChapterSpan } from './parseChapterSpan.ts';
import type { ChapterSpan, Edition } from './types.ts';

const DLSITE_CODE_GLOBAL_REGEX = /\b(RJ|RE|BJ|VJ)\d{6,8}\b/gi;

// Lightweight deterministic kana->romaji table used strictly as WEAK corroborating evidence
// (kanji characters are omitted; never relied on as a decisive match key).
const KANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
};

const KANA_SINGLES: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'wo', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
};

function katakanaToHiragana(input: string): string {
  return input.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60)
  );
}

/**
 * Transliterates pure hiragana/katakana strings into rough romaji.
 * Returns empty string if the text contains kanji (since a kana table cannot romanize kanji).
 */
export function kanaToWeakRomaji(input: string): string {
  const cleaned = katakanaToHiragana(
    (input || '').replace(/[\s　\-–—_.,!?！？。、「」『』・ー]+/g, '')
  );
  if (!cleaned) return '';
  // Skip strings containing kanji so we never produce partial garbled romaji
  if (/[\u4e00-\u9fff]/.test(cleaned)) return '';
  if (!/[\u3041-\u3096]/.test(cleaned)) return '';

  let out = '';
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === 'っ' && i + 1 < cleaned.length) {
      const nextPair = KANA_DIGRAPHS[cleaned.slice(i + 1, i + 3)] || KANA_SINGLES[cleaned[i + 1]];
      if (nextPair) {
        out += nextPair[0];
        continue;
      }
    }
    const digraph = KANA_DIGRAPHS[cleaned.slice(i, i + 2)];
    if (digraph) {
      out += digraph;
      i += 1;
      continue;
    }
    const single = KANA_SINGLES[ch];
    if (single) {
      out += single;
    } else if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    }
  }
  return out.length >= 4 ? out : '';
}

export function normalizeLanguageCode(raw?: string): string {
  const lower = (raw || '').trim().toLowerCase();
  if (!lower) return 'ja';
  if (lower === 'en' || lower.startsWith('eng')) return 'en';
  if (lower === 'ja' || lower === 'jp' || lower.startsWith('jap')) return 'ja';
  if (lower === 'zh' || lower.startsWith('chi') || lower.includes('中文')) return 'zh';
  if (lower === 'ko' || lower.startsWith('kor')) return 'ko';
  if (lower === 'es' || lower.startsWith('spa')) return 'es';
  if (lower === 'ru' || lower.startsWith('rus')) return 'ru';
  if (lower === 'fr' || lower.startsWith('fre')) return 'fr';
  if (lower === 'th' || lower.startsWith('tha')) return 'th';
  if (lower === 'vi' || lower.startsWith('vie')) return 'vi';
  return lower.slice(0, 8);
}

export function normalizeCreatorToken(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/[\s　\-–—_.,・'"`()（）[\]【】]+/g, '')
    .trim();
}

export function extractEmbeddedDlsiteIds(texts: Array<string | undefined>): string[] {
  const ids = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const matches = text.match(DLSITE_CODE_GLOBAL_REGEX);
    if (!matches) continue;
    for (const m of matches) {
      ids.add(m.toUpperCase());
    }
  }
  return Array.from(ids);
}

function selectBestSpan(candidates: ChapterSpan[], fallback: ChapterSpan): ChapterSpan {
  const officialComp = candidates.find(
    (s) => s.hasExplicitMarker && s.kind === 'compilation' && s.bundleKind === 'official-compilation'
  );
  if (officialComp) return officialComp;

  const explicitRange = candidates.find((s) => s.hasExplicitMarker && s.kind === 'range');
  if (explicitRange) return explicitRange;

  const explicitOrdered = candidates
    .filter((s) => s.hasExplicitMarker)
    .sort((a, b) => b.confidence - a.confidence);
  if (explicitOrdered.length > 0) return explicitOrdered[0];

  return fallback;
}

/**
 * Extracts a normalized Work-Graph `Edition` node from a catalog listing.
 */
export function extractEdition(listing: ArtistCatalogListing): Edition {
  const rawTitleStrings = [listing.titleNative, listing.title, listing.titleEnglish].filter(
    (t): t is string => Boolean(t && t.trim())
  );

  const variantTexts: string[] = [];
  for (const raw of rawTitleStrings) {
    variantTexts.push(raw);
    for (const v of splitCompoundTitle(raw)) {
      variantTexts.push(v.text);
    }
  }

  const parsedSpans = variantTexts.map((t) => parseChapterSpan(t));
  const fallbackSpan = parseChapterSpan(listing.title || listing.titleNative || '');
  const span = selectBestSpan(parsedSpans, fallbackSpan);

  const nativeKeys = new Set<string>();
  const englishKeys = new Set<string>();
  const allKeys = new Set<string>();
  const baseKeys = new Set<string>();
  const kanaRomaji = new Set<string>();

  for (let i = 0; i < variantTexts.length; i++) {
    const text = variantTexts[i];
    const s = parsedSpans[i];
    const fullKey = normalizeSeriesTitleKey(text);
    if (fullKey.length >= 2) {
      allKeys.add(fullKey);
      if (isJapaneseOrCjk(text)) {
        nativeKeys.add(fullKey);
        const roma = kanaToWeakRomaji(text);
        if (roma) kanaRomaji.add(roma);
      } else {
        englishKeys.add(fullKey);
      }
    }
    if (s.normalizedBaseKey.length >= 2) {
      baseKeys.add(s.normalizedBaseKey);
      if (isJapaneseOrCjk(s.baseTitle)) {
        nativeKeys.add(s.normalizedBaseKey);
        const baseRoma = kanaToWeakRomaji(s.baseTitle);
        if (baseRoma) kanaRomaji.add(baseRoma);
      } else {
        englishKeys.add(s.normalizedBaseKey);
      }
    }
  }

  const embeddedDlsiteIds = extractEmbeddedDlsiteIds([
    listing.identifiers.dlsiteId,
    listing.title,
    listing.titleNative,
    listing.titleEnglish,
    ...(listing.tags || []),
  ]);

  const creatorsNorm = new Set<string>();
  const addCreatorRaw = (raw?: string) => {
    if (!raw) return;
    const norm = normalizeCreatorToken(raw);
    if (norm.length >= 2) creatorsNorm.add(norm);
  };
  for (const a of listing.authors || []) addCreatorRaw(a);
  addCreatorRaw(listing.circle);

  // Also extract creator/circle names from leading [Circle (Artist)] or [Artist] headers
  // (e.g. E-Hentai title_jpn "[みな本] ..." or "(C102) [畑のお肉 (みな本)] ..." bridges with DLsite creators)
  const extractHeaderCreators = (raw?: string) => {
    if (!raw) return;
    const strippedEvent = raw.trim().replace(/^\s*(?:\([^)]{1,40}\)|（[^）]{1,40}）)\s*/, '');
    const m = strippedEvent.match(/^[\[【]([^\]】]{1,80})[\]】]/);
    if (!m) return;
    const inner = m[1].trim();
    if (!inner || /^(?:dl版|デジタル|english|chinese|korean|digital|decensored|uncensored|完全版|総集編)/i.test(inner)) {
      return;
    }
    const nested = inner.match(/^(.+?)\s*[(（]([^()（）]{1,60})[)）]$/);
    if (nested) {
      addCreatorRaw(nested[1]);
      for (const part of nested[2].split(/[、,・&＆/／]/)) {
        addCreatorRaw(part);
      }
    } else {
      addCreatorRaw(inner);
    }
  };
  extractHeaderCreators(listing.titleNative);
  extractHeaderCreators(listing.title);

  const parodies = (listing.parodies ?? []).filter((p) => p.trim().length > 0);
  const parodiesNorm = Array.from(
    new Set(parodies.map(normalizeCreatorToken).filter((p) => p.length >= 2 && p !== 'original'))
  );

  return {
    editionKey: `${listing.source}:${listing.sourceId}`,
    source: listing.source,
    sourceId: listing.sourceId,
    title: listing.title,
    titleNative: listing.titleNative,
    titleEnglish: listing.titleEnglish,
    url: listing.url,
    coverUrl: listing.coverUrl,
    releaseDate: listing.releaseDate,
    language: listing.language || 'Japanese',
    languageCode: normalizeLanguageCode(listing.language),
    category: listing.category,
    pageCount: listing.pageCount,
    authors: listing.authors || [],
    circle: listing.circle,
    creatorsNormalized: Array.from(creatorsNorm),
    parodies,
    parodiesNormalized: parodiesNorm,
    tags: listing.tags || [],
    namespacedTags: listing.namespacedTags,
    seriesId: listing.seriesId,
    seriesName: listing.seriesName,
    parentGid: listing.parentGid,
    firstGid: listing.firstGid,
    currentGid: listing.currentGid,
    expunged: Boolean(listing.expunged),
    uploader: listing.uploader,
    embeddedDlsiteIds,
    identifiers: { ...listing.identifiers },
    nativeTitleKeys: Array.from(nativeKeys),
    englishTitleKeys: Array.from(englishKeys),
    allTitleKeys: Array.from(allKeys),
    kanaRomajiKeys: Array.from(kanaRomaji),
    baseTitleKeys: Array.from(baseKeys),
    span,
    rawListing: listing,
  };
}

/**
 * Extracts a Work-Graph `Edition` from a single-work `SourcerResult` so `MasterClient`
 * uses the exact same feature extractor and same-work linker as the Artist Catalog.
 */
export function extractEditionFromSourcerResult(result: SourcerResult): Edition {
  const source = result.sourceName as CatalogSourceName;
  const sourceId =
    String(
      result.identifiers.dlsiteId ||
        (result.identifiers.ehGalleryId && result.identifiers.ehGalleryToken
          ? `${result.identifiers.ehGalleryId}/${result.identifiers.ehGalleryToken}`
          : result.identifiers.ehGalleryId) ||
        result.identifiers.mangaUpdatesId ||
        result.identifiers.nhentaiId ||
        result.identifiers.mangaDexId ||
        result.sourceUrl
    );

  const syntheticListing: ArtistCatalogListing = {
    source,
    sourceId,
    title: result.titleEnglish || result.titleNative,
    titleNative: result.titleNative,
    titleEnglish: result.titleEnglish,
    url: result.sourceUrl,
    coverUrl: result.coverUrl,
    releaseDate: result.releaseDate,
    language: result.originalLanguage === 'en' ? 'English' : 'Japanese',
    category: result.ageRating,
    authors: result.artists || [],
    circle: result.circle,
    parodies: result.parodies,
    tags: result.tags || [],
    namespacedTags: result.namespacedTags,
    seriesId: result.series?.seriesId,
    seriesName: result.series?.seriesName,
    identifiers: {
      dlsiteId: result.identifiers.dlsiteId,
      ehGalleryId: result.identifiers.ehGalleryId,
      ehGalleryToken: result.identifiers.ehGalleryToken,
      mangaUpdatesId: result.identifiers.mangaUpdatesId,
      nhentaiId: result.identifiers.nhentaiId,
      mangaDexId: result.identifiers.mangaDexId,
      anilistId: result.identifiers.anilistId,
    },
  };

  const edition = extractEdition(syntheticListing);
  edition.rawSourcerResult = result;

  // Also ingest altTitles into title keys so cross-script validation in MasterClient sees them
  if (result.altTitles?.length) {
    const allSet = new Set(edition.allTitleKeys);
    const nativeSet = new Set(edition.nativeTitleKeys);
    const engSet = new Set(edition.englishTitleKeys);
    const baseSet = new Set(edition.baseTitleKeys);

    for (const alt of result.altTitles) {
      const k = normalizeSeriesTitleKey(alt);
      if (k.length < 2) continue;
      allSet.add(k);
      const sp = parseChapterSpan(alt);
      if (sp.normalizedBaseKey.length >= 2) baseSet.add(sp.normalizedBaseKey);
      if (isJapaneseOrCjk(alt)) nativeSet.add(k);
      else engSet.add(k);
    }
    edition.allTitleKeys = Array.from(allSet);
    edition.nativeTitleKeys = Array.from(nativeSet);
    edition.englishTitleKeys = Array.from(engSet);
    edition.baseTitleKeys = Array.from(baseSet);
  }

  return edition;
}
