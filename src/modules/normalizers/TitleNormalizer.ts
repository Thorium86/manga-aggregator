const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
const HANGUL_REGEX = /[\uac00-\ud7af\u1100-\u11ff]/;
const ASCII_LETTER_REGEX = /[a-zA-Z]/;

const SOURCE_PRIORITY_TIEBREAK: Record<string, number> = {
  dlsite: 2.5,
  'e-hentai': 2.0,
  mangaupdates: 1.5,
  nhentai: 1.0,
  mangadex: 0.5,
};

// Unambiguous English words (intentionally excluding short words that overlap with common
// Japanese Romaji particles/stems such as "no", "to", "me", "do", "go", "so", "he", "be").
const COMMON_ENGLISH_WORDS = new Set<string>([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'from',
  'about',
  'into',
  'over',
  'after',
  'before',
  'between',
  'under',
  'without',
  'within',
  'through',
  'during',
  'until',
  'against',
  'among',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
  'this',
  'that',
  'these',
  'those',
  'who',
  'whom',
  'whose',
  'which',
  'what',
  'where',
  'when',
  'why',
  'how',
  'is',
  'are',
  'was',
  'were',
  'been',
  'being',
  'have',
  'has',
  'had',
  'does',
  'did',
  'done',
  'will',
  'would',
  'shall',
  'should',
  'can',
  'could',
  'may',
  'might',
  'must',
  'not',
  'never',
  'always',
  'just',
  'only',
  'very',
  'too',
  'also',
  'still',
  'even',
  'back',
  'here',
  'there',
  'now',
  'then',
  'out',
  'up',
  'down',
  'off',
  'away',
  'all',
  'some',
  'any',
  'every',
  'each',
  'both',
  'few',
  'more',
  'most',
  'other',
  'another',
  'such',
  'than',
  'while',
  'if',
  'because',
  'though',
  'although',
  'since',
  'you',
  'she',
  'they',
  'them',
  'we',
  'us',
  'him',
  'myself',
  'yourself',
  'herself',
  'himself',
  // Common manga/doujinshi English title nouns, verbs, adjectives
  'wife',
  'husband',
  'married',
  'woman',
  'women',
  'man',
  'men',
  'girl',
  'girls',
  'boy',
  'boys',
  'sister',
  'brother',
  'mother',
  'mom',
  'father',
  'daughter',
  'son',
  'family',
  'friend',
  'friends',
  'childhood',
  'neighbor',
  'teacher',
  'student',
  'classmate',
  'school',
  'academy',
  'club',
  'office',
  'lady',
  'boss',
  'maid',
  'nurse',
  'doctor',
  'princess',
  'queen',
  'king',
  'knight',
  'hero',
  'witch',
  'elf',
  'angel',
  'devil',
  'demon',
  'succubus',
  'vampire',
  'dragon',
  'monster',
  'fox',
  'cat',
  'wolf',
  'bunny',
  'love',
  'lover',
  'lovers',
  'secret',
  'secrets',
  'hidden',
  'forbidden',
  'summer',
  'winter',
  'spring',
  'autumn',
  'fall',
  'night',
  'nights',
  'day',
  'days',
  'morning',
  'evening',
  'midnight',
  'moon',
  'moonlight',
  'sun',
  'star',
  'stars',
  'sky',
  'rain',
  'snow',
  'flower',
  'flowers',
  'garden',
  'forest',
  'island',
  'beach',
  'pool',
  'bath',
  'hot',
  'cold',
  'sweet',
  'bitter',
  'dark',
  'light',
  'black',
  'white',
  'red',
  'blue',
  'pink',
  'golden',
  'silver',
  'little',
  'big',
  'small',
  'young',
  'old',
  'new',
  'first',
  'last',
  'final',
  'next',
  'door',
  'room',
  'house',
  'home',
  'hotel',
  'inn',
  'train',
  'trip',
  'vacation',
  'holiday',
  'event',
  'festival',
  'party',
  'wedding',
  'bride',
  'honeymoon',
  'story',
  'stories',
  'tale',
  'tales',
  'diary',
  'chronicle',
  'memories',
  'memory',
  'dream',
  'dreams',
  'world',
  'life',
  'heart',
  'body',
  'soul',
  'mind',
  'eyes',
  'hand',
  'hands',
  'voice',
  'smile',
  'kiss',
  'touch',
  'tears',
  'sorrow',
  'sorrows',
  'happiness',
  'happy',
  'sad',
  'lonely',
  'special',
  'complete',
  'edition',
  'collection',
  'anthology',
  'sketchbook',
  'guide',
  'book',
  'uniform',
  'skirt',
  'dress',
  'lingerie',
  'virgin',
  'cheating',
  'affair',
  'lesson',
  'lessons',
  'training',
  'punishment',
  'reward',
  'service',
  'contract',
  'promise',
  'magic',
  'magical',
  'fantasy',
  'dungeon',
  'village',
  'city',
  'town',
  'daily',
  'slice',
  'sample',
  'work',
  'official',
  'english',
  'title',
  'direct',
  'gallery',
  'ages',
  'gone',
  'going',
  'went',
  'come',
  'coming',
  'came',
  'tell',
  'telling',
  'told',
  'want',
  'wanted',
  'need',
  'make',
  'making',
  'made',
  'take',
  'taking',
  'took',
  'taken',
  'give',
  'giving',
  'gave',
  'get',
  'getting',
  'got',
  'let',
  'keep',
  'play',
  'playing',
  'sleep',
  'sleeping',
  'wake',
  'caught',
  'trapped',
  'stolen',
  'broken',
  'lost',
  'found',
  'turned',
  'became',
  'become',
  'falling',
  'fell',
  'one',
  'two',
  'three',
  'four',
  'five',
  'chapter',
  'volume',
  'part',
  'epilogue',
  'prologue',
  'extra',
  'side',
]);

// Common Japanese Romaji particles, auxiliaries, and frequent doujinshi words
const COMMON_ROMAJI_WORDS = new Set<string>([
  'no',
  'ni',
  'wa',
  'wo',
  'ga',
  'de',
  'to',
  'mo',
  'ka',
  'na',
  'ne',
  'yo',
  'ja',
  'da',
  'desu',
  'masu',
  'kara',
  'made',
  'dake',
  'shika',
  'yori',
  'kedo',
  'keredo',
  'node',
  'noni',
  'demo',
  'sore',
  'kore',
  'are',
  'watashi',
  'boku',
  'ore',
  'kimi',
  'anata',
  'kanojo',
  'kareshi',
  'tsuma',
  'yome',
  'hitozuma',
  'haha',
  'okaasan',
  'ane',
  'imouto',
  'musume',
  'sensei',
  'senpai',
  'kouhai',
  'onii',
  'onee',
  'ojisan',
  'obasan',
  'shoujo',
  'otoko',
  'onna',
  'joshi',
  'danshi',
  'gakuen',
  'kyoushitsu',
  'onsen',
  'ryokou',
  'natsu',
  'fuyu',
  'haru',
  'aki',
  'yoru',
  'asa',
  'himitsu',
  'omoide',
  'nikki',
  'monogatari',
  'densetsu',
  'mahou',
  'isekai',
  'nakatta',
  'shite',
  'shita',
  'shimatta',
  'datta',
  'janai',
  'koto',
  'mono',
  'toki',
  'basho',
  'hito',
  'koe',
  'karada',
  'kokoro',
  'yume',
  'koi',
  'suki',
  'daisuki',
  'oppai',
  'chikan',
  'saimin',
  'netorare',
  'furin',
  'uwaki',
  'nakadashi',
  'paizuri',
  'seifuku',
  'osananajimi',
  'doukyuusei',
  'kaichou',
  'miko',
  'kunoichi',
  'maou',
  'yuusha',
  'fubinna',
  'damatte',
  'sokubaikai',
  'ikun',
  'kawaii',
  'sugoi',
  'yabai',
  'zutto',
  'motto',
  'chotto',
  'hontou',
  'zettai',
  'mou',
  'mada',
  'itsumo',
  'totsuzen',
  'hajimete',
  'saigo',
  'zenpen',
  'kouhen',
  'chuhen',
  'kanketsu',
  'bangai',
  'houmon',
  'kanyuu',
  'takarabako',
  'hatake',
  'oniku',
]);

const ROMAJI_SUFFIX_REGEX =
  /(?:chan|kun|sama|tachi|desu|masu|shita|shimatta|nakatta|rareru|saseru|tsuzukeru)$/;

const ENGLISH_CONTRACTION_REGEX =
  /\b(?:don't|can't|won't|didn't|doesn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|wouldn't|couldn't|shouldn't|i'm|you're|we're|they're|it's|that's|what's|who's|there's|here's|let's|[a-z]{2,}'s)\b/i;

// Known edition, language, censorship, store, and work-code tags inside trailing [...] / 【...】
const KNOWN_NOISE_BRACKET_REGEX =
  /^(?:(?:english|eng|japanese|jpn|chinese|chn|korean|kor|thai|spanish|french|russian|vietnamese|indonesian|portuguese|german|italian|polish|arabic|translated|digital|dl|decensored|uncensored|censored|sample|colorized|full\s*color|textless|incomplete|ongoing|rewrite|raw|various|mtl|ai\s*translated|machine\s*translated|dlsite|fanza|fakku|irodori|j18|2d\s*market|patreon|fanbox|fantia|pixiv|comiket|c\d{2,3}|(?:rj|bj|vj|re)\d{5,8})\b|(?:dl版|無修正|修正|中国翻訳|タイ翻訳|韓国翻訳|漢化|翻訳|デジタル特装版|デジタル版|デジタル|特装版|電子版|特典付|特典付き|フルカラー|カラー|高画質|体験版))/i;

// Keep trailing brackets that carry chapter / volume / part / compilation numbering for ChapterResolver
const CHAPTER_MARKER_BRACKET_REGEX =
  /^(?:(?:vol\.?|volume|ch\.?|chapter|part|pt\.?|ep\.?|episode|#)\s*\d|\d{1,3}(?:\.\d+)?(?:\s*(?:[-~〜～]|to)\s*\d{1,3}(?:\.\d+)?)?$|前編|中編|後編|完結編|上巻|中巻|下巻|上|中|下|第\s*\d+|総集編|総集本|完全版|合本版?|合冊版?|まとめ本?|complete(?:\s+(?:edition|collection|version))?|compilation|omnibus|anthology|full\s+edition|all\s+chapters)/i;

const LEADING_EVENT_PAREN_REGEX =
  /^[(\（](?:C\d{2,3}|COMIC1[\s★☆]?\d*|例大祭\s*\d*|Reitaisai\s*\d*|サンクリ\s*\d*|紅楼夢\s*\d*|M3[-\s]?\d*|コミティア\s*\d*|COMITIA\s*\d*|同人誌|同人|一般コミック|成年コミック|商業誌|雑誌)[^()（）]*[)\）]\s*/i;

const TRAILING_PARODY_NOISE_PAREN_REGEX =
  /\s*[(\（](?:original|オリジナル|various|よろず)[)\）]\s*$/i;

export interface SplitTitleVariant {
  text: string;
  isRightOfPipe: boolean;
}

export interface TitleCandidateInput {
  source?: string;
  title?: string;
  titleNative?: string;
  titleEnglish?: string;
  altTitles?: string[];
}

export interface SelectedCanonicalTitles {
  display: string;
  native: string;
  english?: string;
  altTitles: string[];
  needsTranslation: boolean;
  winningSource?: string;
}

export function isJapaneseOrCjk(text: string): boolean {
  return Boolean(text && CJK_REGEX.test(text));
}

export function hasNonEnglishScript(text: string): boolean {
  return Boolean(text && (CJK_REGEX.test(text) || HANGUL_REGEX.test(text)));
}

export function toHalfWidthDigits(input: string): string {
  return (input || '').replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
}

/**
 * Single canonical normalizer for title and series comparison keys across
 * ArtistCatalogAggregator, ChapterResolver, and the Work-Graph Compiler.
 */
export function normalizeSeriesTitleKey(raw: string): string {
  if (!raw) return '';
  return toHalfWidthDigits(raw.normalize('NFKC'))
    .replace(/×/g, 'x')
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[(\（][^()（）]*[)\）]/g, ' ')
    .replace(/[\{｛][^}｝]*[\}｝]/g, ' ')
    .replace(/[\s　\-–—_.,!?！？。、「」『』~〜～:：;；・'"`+＋/／♡♥❤☆★♪♫]+/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Strips gallery-style noise brackets from a single title string:
 * - Leading event parens `(C102)` and creator brackets `[Circle (Artist)]` / `【Circle】`
 * - Trailing `{Scanlator}` curly braces
 * - Trailing `[English]`, `[Digital]`, `[Decensored]`, `[DL版]`, `[RJ123456]` and trailing
 *   `[ScanGroup]` brackets on gallery-formatted titles
 * Preserves legitimate chapter/volume markers and never returns an empty string for non-empty input.
 */
export function stripGalleryTitleNoise(rawTitle: string): string {
  const original = (rawTitle || '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  let working = original;
  let hadGalleryFraming = false;

  // 1. Strip leading event parentheses like (C102), (COMIC1☆22), (例大祭20)
  while (LEADING_EVENT_PAREN_REGEX.test(working)) {
    const next = working.replace(LEADING_EVENT_PAREN_REGEX, '').trim();
    if (!next) break;
    working = next;
    hadGalleryFraming = true;
  }

  // 2. Strip leading creator / work-code brackets: [Circle (Artist)], 【Circle】, [RJ123456]
  while (/^[\[【][^\]】]+[\]】]\s*/.test(working)) {
    const m = working.match(/^[\[【]([^\]】]+)[\]】]\s*(.*)$/);
    if (!m || !m[2].trim()) break;
    working = m[2].trim();
    hadGalleryFraming = true;
  }

  // 3. Iteratively strip trailing {Scanlator}, known edition/language brackets, and
  //    trailing [ScanGroup] brackets when gallery framing is present.
  for (let guard = 0; guard < 12; guard++) {
    const before = working;

    // Strip trailing {Scanlator} / ｛Scanlator｝
    const curlyMatch = working.match(/^(.+?)\s*[\{｛][^}｝]+[\}｝]\s*$/);
    if (curlyMatch && curlyMatch[1].trim().length >= 2) {
      working = curlyMatch[1].trim();
      hadGalleryFraming = true;
      continue;
    }

    // Strip trailing [...] / 【...】
    const bracketMatch = working.match(/^(.+?)\s*[\[【]([^\]】]+)[\]】]\s*$/);
    if (bracketMatch && bracketMatch[1].trim().length >= 2) {
      const inner = bracketMatch[2].trim();
      const isChapterBracket = CHAPTER_MARKER_BRACKET_REGEX.test(inner);
      const isKnownNoise = KNOWN_NOISE_BRACKET_REGEX.test(inner);
      if (!isChapterBracket && (isKnownNoise || hadGalleryFraming)) {
        working = bracketMatch[1].trim();
        if (isKnownNoise) hadGalleryFraming = true;
        continue;
      }
    }

    // Strip trailing (Original) / (オリジナル)
    if (TRAILING_PARODY_NOISE_PAREN_REGEX.test(working)) {
      const next = working.replace(TRAILING_PARODY_NOISE_PAREN_REGEX, '').trim();
      if (next.length >= 2) {
        working = next;
        continue;
      }
    }

    if (working === before) break;
  }

  return working.replace(/\s+/g, ' ').trim() || original;
}

/**
 * Splits a potentially compound/multi-title string (e.g. `Romaji | English`, `JP ｜ EN`,
 * `Title A // Title B`, or bilingual `JP / English`) into clean, deduplicated individual title variants.
 */
export function splitCompoundTitle(rawTitle: string): SplitTitleVariant[] {
  const normalized = (rawTitle || '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  // Strip outer gallery framing across the full string first so trailing [English] [Group]
  // attached after the last pipe is removed before splitting.
  const outerCleaned = stripGalleryTitleNoise(normalized);

  // Primary split on explicit multi-title separators: newlines, pipes, double slashes
  const primaryParts: Array<{ raw: string; isRightOfPipe: boolean }> = [];
  const lines = outerCleaned.split('\n');
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    const pipeChunks = trimmedLine.split(/\s*(?:\||｜|\/\/|／／)\s*/);
    pipeChunks.forEach((chunk, idx) => {
      const trimmed = chunk.trim();
      if (trimmed) {
        primaryParts.push({ raw: trimmed, isRightOfPipe: idx > 0 });
      }
    });
  }

  // Secondary split on spaced slashes ` / ` or ` ／ ` when they separate two distinct titles
  const expanded: Array<{ raw: string; isRightOfPipe: boolean }> = [];
  for (const part of primaryParts) {
    const slashMatch = part.raw.match(/^(.+?)\s+[\/／]\s+(.+)$/);
    if (slashMatch) {
      const left = slashMatch[1].trim();
      const right = slashMatch[2].trim();
      const bilingualSplit =
        left.length >= 3 &&
        right.length >= 3 &&
        hasNonEnglishScript(left) !== hasNonEnglishScript(right);
      const multiWordTitleSplit =
        left.length >= 8 && right.length >= 8 && (/\s/.test(left) || /\s/.test(right));

      if (bilingualSplit || multiWordTitleSplit) {
        expanded.push({ raw: left, isRightOfPipe: part.isRightOfPipe });
        expanded.push({ raw: right, isRightOfPipe: true });
        continue;
      }
    }
    expanded.push(part);
  }

  const seen = new Set<string>();
  const results: SplitTitleVariant[] = [];
  for (const item of expanded) {
    const clean = stripGalleryTitleNoise(item.raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ text: clean, isRightOfPipe: item.isRightOfPipe });
  }

  return results;
}

/**
 * Scores a single cleaned title candidate on how strongly it represents a clean English title.
 * Non-English scripts (CJK / Hangul) receive a negative disqualifying score (-1000).
 * Real English words score positively while Japanese Romaji particles/words score negatively.
 */
export function scoreEnglishTitleCandidate(
  title: string,
  opts?: {
    source?: string;
    isRightOfPipe?: boolean;
    field?: 'english' | 'native' | 'alt' | 'title';
  }
): number {
  const clean = title.trim();
  if (!clean) return -10000;
  if (hasNonEnglishScript(clean)) return -1000;
  if (!ASCII_LETTER_REGEX.test(clean)) return -500;

  let score = 10;

  const words = clean.toLowerCase().match(/[a-z']+/g) ?? [];
  let englishHits = 0;
  let romajiHits = 0;

  for (const w of words) {
    const bare = w.replace(/^'+|'+$/g, '');
    if (!bare) continue;
    if (COMMON_ENGLISH_WORDS.has(bare)) {
      englishHits += 1;
    }
    if (COMMON_ROMAJI_WORDS.has(bare) || (bare.length >= 5 && ROMAJI_SUFFIX_REGEX.test(bare))) {
      romajiHits += 1;
    }
  }

  score += Math.min(48, englishHits * 8);
  score -= Math.min(48, romajiHits * 7);

  if (ENGLISH_CONTRACTION_REGEX.test(clean)) {
    score += 6;
  }

  // E-Hentai / nhentai convention places English translation on the right side of `Romaji | English`
  if (opts?.isRightOfPipe) {
    score += 12;
  }

  // Slight field preference
  if (opts?.field === 'english') score += 3;
  else if (opts?.field === 'title') score += 1;
  else if (opts?.field === 'native') score -= 2;

  // Small provider tie-break so equally clean English titles follow DLsite > EH > MU > NH > MD
  if (opts?.source) {
    score += SOURCE_PRIORITY_TIEBREAK[opts.source.toLowerCase()] ?? 0;
  }

  return score;
}

/**
 * Splits a raw (potentially compound) title and returns a single clean display title,
 * prioritizing the best English variant over Romaji and Japanese variants.
 */
export function cleanSingleDisplayTitle(rawTitle: string, source?: string): string {
  const variants = splitCompoundTitle(rawTitle);
  if (variants.length === 0) return (rawTitle || '').trim();
  if (variants.length === 1) return variants[0].text;

  let best = variants[0];
  let bestScore = scoreEnglishTitleCandidate(best.text, {
    source,
    isRightOfPipe: best.isRightOfPipe,
    field: 'title',
  });

  for (let i = 1; i < variants.length; i++) {
    const v = variants[i];
    const s = scoreEnglishTitleCandidate(v.text, {
      source,
      isRightOfPipe: v.isRightOfPipe,
      field: 'title',
    });
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }

  return best.text;
}

/**
 * Evaluates title candidates across all matched sourcers and deterministically selects:
 * - ONE clean primary `display` title (strictly prioritizing English across all sourcers)
 * - ONE clean `english` title (if any non-CJK title exists)
 * - ONE clean `native` Japanese title (preserving DLsite's native title cleanly)
 * - Deduplicated single-variant `altTitles` (never dumping compound `A | B` strings)
 * - `needsTranslation: true` when no non-CJK English title exists and a Japanese/CJK title is present
 */
export function selectCanonicalTitles(
  inputs: TitleCandidateInput[],
  fallbackTitle: string
): SelectedCanonicalTitles {
  interface ScoredEnglish {
    text: string;
    score: number;
    source?: string;
    order: number;
  }

  const englishCandidates: ScoredEnglish[] = [];
  const nativeCandidates: Array<{
    text: string;
    isCjk: boolean;
    fromNativeField: boolean;
    source?: string;
    order: number;
  }> = [];
  const allCleanVariants: string[] = [];
  let seq = 0;

  const ingestField = (
    raw: string | undefined,
    field: 'english' | 'native' | 'alt' | 'title',
    source?: string
  ) => {
    if (!raw || !raw.trim()) return;
    const trimmed = raw.trim();

    // If a native title has no compound pipe/newline/slash dump and no leading gallery brackets,
    // preserve its exact official wording (e.g. DLsite native title) for `nativeCandidates`.
    const hasCompoundSep = /[\n|｜]|\/\/|／／/.test(trimmed);
    const hasLeadingBracket = /^[\[【]/.test(trimmed) || LEADING_EVENT_PAREN_REGEX.test(trimmed);

    if (field === 'native' && !hasCompoundSep && !hasLeadingBracket) {
      nativeCandidates.push({
        text: trimmed,
        isCjk: isJapaneseOrCjk(trimmed),
        fromNativeField: true,
        source,
        order: seq++,
      });
    }

    const variants = splitCompoundTitle(trimmed);
    for (const v of variants) {
      allCleanVariants.push(v.text);

      if (hasNonEnglishScript(v.text)) {
        if (isJapaneseOrCjk(v.text)) {
          nativeCandidates.push({
            text: v.text,
            isCjk: true,
            fromNativeField: field === 'native',
            source,
            order: seq++,
          });
        }
      } else {
        const score = scoreEnglishTitleCandidate(v.text, {
          source,
          isRightOfPipe: v.isRightOfPipe,
          field,
        });
        if (score > -500) {
          englishCandidates.push({
            text: v.text,
            score,
            source,
            order: seq++,
          });
        }
      }
    }
  };

  for (const input of inputs) {
    ingestField(input.titleEnglish, 'english', input.source);
    ingestField(input.titleNative, 'native', input.source);
    ingestField(input.title, 'title', input.source);
    if (input.altTitles) {
      for (const alt of input.altTitles) {
        ingestField(alt, 'alt', input.source);
      }
    }
  }

  // Pick best English/non-CJK candidate (highest score, then earliest provider priority order)
  englishCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.order - b.order;
  });

  const bestEnglish = englishCandidates[0];

  // Pick cleanest native title: prioritize official source order (DLsite > EH > MU > NH > MD),
  // then explicit titleNative fields, then earliest input order.
  const cjkNativeCandidates = nativeCandidates
    .filter((c) => c.isCjk)
    .sort((a, b) => {
      const pa = a.source ? SOURCE_PRIORITY_TIEBREAK[a.source] ?? 0 : 0;
      const pb = b.source ? SOURCE_PRIORITY_TIEBREAK[b.source] ?? 0 : 0;
      if (pb !== pa) return pb - pa;
      if (a.fromNativeField !== b.fromNativeField) return a.fromNativeField ? -1 : 1;
      return a.order - b.order;
    });
  const firstCjkNative = cjkNativeCandidates[0];
  const firstAnyNative = nativeCandidates[0];
  const cleanFallback = cleanSingleDisplayTitle(fallbackTitle);

  const nativeTitle =
    firstCjkNative?.text ||
    firstAnyNative?.text ||
    bestEnglish?.text ||
    cleanFallback ||
    fallbackTitle.trim();

  const englishTitle = bestEnglish?.text;
  const displayTitle =
    englishTitle ||
    (nativeTitle ? cleanSingleDisplayTitle(nativeTitle) : '') ||
    cleanFallback ||
    fallbackTitle.trim();

  // Deduplicated single-variant alt titles excluding exact matches to display and native
  const seenAlt = new Set<string>([
    displayTitle.trim().toLowerCase(),
    nativeTitle.trim().toLowerCase(),
  ]);
  const altTitles: string[] = [];
  for (const cand of allCleanVariants) {
    const trimmed = cand.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seenAlt.has(lower)) continue;
    seenAlt.add(lower);
    altTitles.push(trimmed);
    if (altTitles.length >= 25) break;
  }

  const needsTranslation = Boolean(!englishTitle && isJapaneseOrCjk(nativeTitle || displayTitle));

  return {
    display: displayTitle,
    native: nativeTitle,
    english: englishTitle,
    altTitles,
    needsTranslation,
    winningSource: bestEnglish?.source ?? firstCjkNative?.source ?? firstAnyNative?.source,
  };
}

/**
 * Prepares a clean Japanese title for local ONNX translation by removing gallery brackets,
 * edition suffixes like `【デジタル特装版】`, and compound pipes.
 */
export function prepareJapaneseTitleForTranslation(rawJapaneseTitle: string): string {
  const variants = splitCompoundTitle(rawJapaneseTitle);
  const cjkVariant = variants.find((v) => isJapaneseOrCjk(v.text));
  return stripGalleryTitleNoise(cjkVariant?.text || rawJapaneseTitle);
}

/**
 * Cleans neural-machine-translated title output (removes surrounding quotes, collapses
 * newlines/whitespace, and trims stray trailing sentence periods added by MarianMT).
 */
export function cleanTranslatedTitle(rawTranslated: string): string {
  let cleaned = (rawTranslated || '')
    .replace(/\r\n?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  // Remove outer wrapping quotes if the entire translated title is quoted
  const quotePairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['「', '」'],
    ['『', '』'],
  ];
  for (const [open, close] of quotePairs) {
    if (cleaned.startsWith(open) && cleaned.endsWith(close) && cleaned.length > 2) {
      cleaned = cleaned.slice(open.length, -close.length).trim();
    }
  }

  // Strip a single trailing period (not an ellipsis like "...")
  if (cleaned.endsWith('.') && !cleaned.endsWith('..')) {
    cleaned = cleaned.slice(0, -1).trim();
  }

  return cleaned;
}
