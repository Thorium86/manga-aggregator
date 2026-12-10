export type ScanlatorSourceKind =
  | 'credit'
  | 'title-bracket'
  | 'official'
  | 'uploader'
  | 'cbz-name'
  | 'manual';

export interface ScanlatorCandidate {
  name: string;
  source: ScanlatorSourceKind;
  confidence: 'high' | 'medium' | 'low';
}

export interface ScanlatorInferenceInput {
  /** Full raw gallery title (with brackets/braces intact if available). */
  rawTitle?: string;
  /** Optional display/pretty title or secondary title (e.g. Japanese title). */
  altTitle?: string;
  /** Optional CBZ/ZIP filename. */
  cbzFilename?: string;
  /** Optional internal chapter folder name inside a CBZ/ZIP archive. */
  cbzChapterFolder?: string;
  /** Known artists/authors (excluded so creators aren't mistaken for scanlators). */
  artists?: string[];
  /** Known doujin circles / groups (excluded so circles aren't mistaken for scanlators). */
  circles?: string[];
  /** Known parodies or general tags (excluded from bracket candidates). */
  knownTags?: string[];
  /** Gallery uploader username (e.g. from E-Hentai gdata or ASMHentai). */
  uploader?: string;
  /** Detected chapter language (e.g. 'English', 'en', 'Japanese', 'ja'). */
  language?: string;
}

export interface ScanlatorInferenceResult {
  inferredName?: string;
  source?: ScanlatorSourceKind;
  confidence?: 'high' | 'medium' | 'low';
  candidates: ScanlatorCandidate[];
}

const OFFICIAL_PUBLISHERS: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /^fakku!?$/i, canonical: 'FAKKU' },
  { pattern: /^irodori(?:\s+comics)?$/i, canonical: 'Irodori Comics' },
  { pattern: /^j18(?:\s+publishing)?$/i, canonical: 'J18 Publishing' },
  { pattern: /^project[- ]?h$/i, canonical: 'Project-H' },
  { pattern: /^denpa(?:\s+books)?$/i, canonical: 'Denpa' },
  { pattern: /^kuma(?:\s+books)?$/i, canonical: 'KUMA' },
  { pattern: /^2d\s*market$/i, canonical: '2D Market' },
  { pattern: /^ghost\s+ship$/i, canonical: 'Ghost Ship' },
  { pattern: /^seven\s+seas$/i, canonical: 'Seven Seas' },
  { pattern: /^mangagamer$/i, canonical: 'MangaGamer' },
  { pattern: /^kaiten\s+books$/i, canonical: 'Kaiten Books' },
  { pattern: /^dlsite\s+official$/i, canonical: 'DLsite Official' },
  { pattern: /^h-?market$/i, canonical: 'H-Market' },
  { pattern: /^hentainexus$/i, canonical: 'HentaiNexus' },
  { pattern: /^koharu$/i, canonical: 'Koharu' },
  { pattern: /^anchira$/i, canonical: 'Anchira' },
];

const NOISE_TOKEN_PATTERNS: RegExp[] = [
  // Languages & translation status
  /^(?:eng(?:lish)?|en|jp|jpn|japanese|chinese|ch|cn|zh|traditional|simplified|korean|kr|ko|spanish|es|esp|russian|ru|french|fr|german|de|italian|it|portuguese|pt|vietnamese|vi|thai|th|indonesian|id|polish|pl|turkish|tr|arabic|ar|czech|dutch|ukrainian)$/i,
  /^(?:translated|translation|raw|raws|untranslated|textless|no\s+text|rewrite|re-?tl|re-?translated|re-?edit|re-?edited|edited|fixed|fix|complete|completed|ongoing|incomplete|wip|partial|missing\s+pages?)$/i,
  /^(?:英訳|中国翻訳|中文|漢化|汉化|韓国語|日本語|無修正|デジタル|デジタル版|修正済|完全版|完結|単行本|雑誌|同人誌)$/,
  // Format, quality, resolution & release flags
  /^(?:digital|dl|dl版|dl-?ban|web|web-?dl|print|scan|scans|scanned|tankoubon|tankobon|anthology|oneshot|one-?shot|doujinshi|doujin|manga|cg|game\s*cg|artbook|magazine|bonus|extra|omake|afterword|epilogue|prologue|special|sample|preview|trial|color|colorized|colored|coloured|full\s*color|monochrome|b&w|uncensored|decensored|censored|mosaic|no\s+mosaic|unmosaic|bar\s+censor|restored|cleaned|redraw|redrawn|upscaled|waifu2x|esrgan|4k|hd|hq|lq|x\d{3,4}|\d{3,4}p|v\d+(?:\.\d+)?|ver\.?\s*\d+|rev\.?\s*\d*|final|alt|alternate|original|misc|various|unknown|none|n\/a)$/i,
  // Chapter / volume / part markers
  /^(?:ch(?:apter)?\.?\s*\d+(?:\.\d+)?(?:\s*-\s*\d+)?|vol(?:ume)?\.?\s*\d+|part\.?\s*\d+|ep(?:isode)?\.?\s*\d+|#\d+|\d+(?:\.\d+)?\s*(?:p|pages?))$/i,
  // Convention / event / date codes
  /^(?:c\d{2,3}|comiket\s*\d{2,3}|air\s+comiket\s*\d*|comic1(?:☆\d+)?|ff\d{2}|sc\d{2,4}|sunshine\s+creation\s*\d*|reitaisai\s*\d*|kouroumu\s*\d*|m3-?\d{2}|comitia\s*\d+|torekette\s*\d*|tora\s+matsuri\s*\d*|comic\s+market\s*\d+|(?:19|20)\d{2}(?:[-/.]\d{1,2}(?:[-/.]\d{1,2})?)?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*年.*)$/i,
  // Common manga magazines & imprints (not scanlators)
  /^(?:comic\s+(?:kairakuten|bavel|shitsurakuten|x-?eros|exe|anthurium|hotmilk|aun|lo|megastore|penguin\s+club|shingeki|koh|reboot|europa|unreal|milf|sigma|tenma|rin|potpourri|papipo|zipper|mate|mujin|bazooka|dream|plum|kairakuten\s+beast)|weekly\s+kairakuten|dascomi|bessatsu\s+comic\s+unreal|angel\s+club|action\s+pizazz|mega\s+store|kairakuten|shitsurakuten|bavel|x-?eros|anthurium|hotmilk|wanimagazine|core\s+magazine|kill\s+time\s+communication|got\s+comics|tiara\s+comics|wanni)$/i,
  // Generic platform identifiers / work codes
  /^(?:rj|bj|vj)\d{5,9}$/i,
  /^(?:dlsite|fanza|dmm|melonbooks|toranoana|booth|pixiv|fanbox|fantia|patreon|gumroad|skeb|nhentai|e-?hentai|exhentai|hitomi|asmhentai)$/i,
];

const IGNORED_UPLOADERS = new Set([
  '(disowned)',
  'disowned',
  'anonymous',
  'anon',
  'unknown',
  'admin',
  'system',
  'guest',
  'deleted',
  'none',
]);

function normalizeCompareKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s_\-.'’`·•・()[\]{}【】（）「」]/g, '')
    .trim();
}

function cleanCandidateName(raw: string): string {
  return raw
    .replace(/^[\s\-:|/~•·]+|[\s\-:|/~•·]+$/g, '')
    .replace(/^(?:tl(?:'d)?|translated|scanlated|typeset|ts|by|credit|group|scans?\s*by)\s*[:\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchOfficialPublisher(raw: string): string | null {
  const trimmed = raw.trim();
  for (const entry of OFFICIAL_PUBLISHERS) {
    if (entry.pattern.test(trimmed)) return entry.canonical;
  }
  return null;
}

function isNoiseToken(token: string, excludedKeys: Set<string>): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 64) return true;
  if (/^\d+$/.test(trimmed)) return true;

  const norm = normalizeCompareKey(trimmed);
  if (!norm || norm.length < 2) return true;
  if (excludedKeys.has(norm)) return true;

  // Check if token is a compound of artist/circle like "Circle (Artist)"
  const parenMatch = trimmed.match(/^(.+?)\s*\((.+?)\)$/);
  if (parenMatch) {
    const outerKey = normalizeCompareKey(parenMatch[1]);
    const innerKey = normalizeCompareKey(parenMatch[2]);
    if (excludedKeys.has(outerKey) || excludedKeys.has(innerKey)) {
      return true;
    }
  }

  for (const re of NOISE_TOKEN_PATTERNS) {
    if (re.test(trimmed)) return true;
  }

  // Filter tokens that are purely language + flag combos like "English | Digital" or "EN / Uncensored"
  const parts = trimmed
    .split(/\s*[|/+,&]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    const allPartsNoise = parts.every(
      (p) =>
        excludedKeys.has(normalizeCompareKey(p)) ||
        NOISE_TOKEN_PATTERNS.some((re) => re.test(p))
    );
    if (allPartsNoise) return true;
  }

  return false;
}

function extractExplicitCredits(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /(?:translated|scanlated|typeset|tl(?:'d)?)\s+(?:and\s+(?:typeset|edited|cleaned)\s+)?by\s+([^[\](){}|/\n,;]{2,48})/gi,
    /(?:^|[\s[\](){}])(?:tl|scanlator|translator)\s*[:=]\s*([^[\](){}|/\n,;]{2,48})/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const cleaned = cleanCandidateName(m[1]);
      if (cleaned.length >= 2) {
        found.push(cleaned);
      }
    }
  }
  return found;
}

interface ExtractedBracketToken {
  text: string;
  kind: 'brace' | 'square' | 'paren';
  index: number;
  isLeadingAuthorSlot: boolean;
}

function extractBracketTokens(raw: string): ExtractedBracketToken[] {
  const tokens: ExtractedBracketToken[] = [];
  const trimmed = raw.trim();
  if (!trimmed) return tokens;

  // Find where the main title starts (after optional leading (Event) and [Circle (Artist)] blocks)
  const leadingPrefixMatch = trimmed.match(
    /^(?:\([^)]{1,40}\)\s*)?(?:\[[^\]]{1,80}\]\s*)?/
  );
  const leadingEndIdx = leadingPrefixMatch ? leadingPrefixMatch[0].length : 0;

  const regex = /\{([^{}]{2,64})\}|\[([^\[\]]{2,64})\]|【([^【】]{2,64})】|\(([^()]{2,64})\)/g;
  let m: RegExpExecArray | null;
  let tokenOrder = 0;

  while ((m = regex.exec(trimmed)) !== null) {
    const startIdx = m.index;
    const isLeading = startIdx < leadingEndIdx;

    if (m[1]) {
      tokens.push({
        text: m[1].trim(),
        kind: 'brace',
        index: tokenOrder++,
        isLeadingAuthorSlot: false,
      });
    } else if (m[2] || m[3]) {
      const val = (m[2] || m[3]).trim();
      tokens.push({
        text: val,
        kind: 'square',
        index: tokenOrder++,
        isLeadingAuthorSlot: isLeading,
      });
    } else if (m[4]) {
      tokens.push({
        text: m[4].trim(),
        kind: 'paren',
        index: tokenOrder++,
        isLeadingAuthorSlot: isLeading,
      });
    }
  }

  return tokens;
}

/**
 * Deterministically infers the chapter scanlator/translator group from gallery titles,
 * tags, uploader metadata, and CBZ filenames/folder names while filtering out artists,
 * doujin circles, language labels, conventions, and release flags.
 */
export function inferScanlator(input: ScanlatorInferenceInput): ScanlatorInferenceResult {
  const excludedKeys = new Set<string>();
  const addExcluded = (val?: string) => {
    if (!val) return;
    const norm = normalizeCompareKey(val);
    if (norm.length >= 2) excludedKeys.add(norm);
    // Also split "Circle (Artist)" or "A, B" into individual excluded keys
    for (const part of val.split(/[,/()（）\[\]【】]/)) {
      const pNorm = normalizeCompareKey(part);
      if (pNorm.length >= 2) excludedKeys.add(pNorm);
    }
  };

  for (const a of input.artists ?? []) addExcluded(a);
  for (const c of input.circles ?? []) addExcluded(c);
  for (const t of input.knownTags ?? []) addExcluded(t);

  const candidates: ScanlatorCandidate[] = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (
    rawName: string,
    source: ScanlatorSourceKind,
    confidence: 'high' | 'medium' | 'low'
  ) => {
    const official = matchOfficialPublisher(rawName);
    const finalName = official ?? cleanCandidateName(rawName);
    if (!finalName || finalName.length < 2 || finalName.length > 64) return;
    if (!official && isNoiseToken(finalName, excludedKeys)) return;

    const key = normalizeCompareKey(finalName);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);

    candidates.push({
      name: finalName,
      source: official ? 'official' : source,
      confidence: official ? 'high' : confidence,
    });
  };

  const inspectText = (
    text: string | undefined,
    bracketSource: 'title-bracket' | 'cbz-name'
  ) => {
    if (!text || !text.trim()) return;

    // 1. Explicit credit phrases ("Translated by ...", "TL: ...")
    for (const credit of extractExplicitCredits(text)) {
      pushCandidate(credit, 'credit', 'high');
    }

    // 2. Bracketed & braced tokens
    const tokens = extractBracketTokens(text);

    // Check if an explicit language tag appears in the title (e.g. [English]); brackets AFTER it are prime scanlator slots
    const langIdx = tokens.findIndex((t) =>
      /^(?:eng(?:lish)?|en|chinese|cn|zh|korean|kr|ko|spanish|es|russian|ru|translated)$/i.test(
        t.text
      )
    );

    // First pass: curly braces `{Translator}` — highest convention signal on E-Hentai / nhentai
    for (const tok of tokens) {
      if (tok.kind === 'brace') {
        const official = matchOfficialPublisher(tok.text);
        if (official) {
          pushCandidate(official, 'official', 'high');
        } else {
          // Strip leading "TL:" or trailing "Translations" normalization stays intact
          pushCandidate(tok.text, bracketSource, 'high');
        }
      }
    }

    // Second pass: official publishers anywhere in brackets/parens (e.g. [FAKKU], (Irodori Comics))
    for (const tok of tokens) {
      const official = matchOfficialPublisher(tok.text);
      if (official) {
        pushCandidate(official, 'official', 'high');
      }
    }

    // Third pass: non-leading square brackets `[Group Name]`
    for (const tok of tokens) {
      if (tok.kind !== 'square') continue;
      if (tok.isLeadingAuthorSlot) continue;

      // Handle compound brackets like "[English] [SomeScans]" or "[SomeScans | Digital]"
      const subParts = tok.text
        .split(/\s*[|/]\s*/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const part of subParts) {
        if (isNoiseToken(part, excludedKeys)) continue;
        // Skip CJK-only bracket tokens when target language is English (typically JP event/imprint notes)
        const isEnglishTarget = Boolean(
          input.language && /^(?:en|eng|english)$/i.test(input.language.trim())
        );
        if (isEnglishTarget && /^[\u3040-\u30ff\u4e00-\u9faf\s・☆!！]+$/.test(part)) {
          continue;
        }
        const afterLang = langIdx !== -1 && tok.index > langIdx;
        pushCandidate(part, bracketSource, afterLang ? 'high' : 'medium');
      }
    }
  };

  // Prioritize primary gallery title, then CBZ internal folder, then CBZ filename, then altTitle
  inspectText(input.rawTitle, 'title-bracket');
  inspectText(input.cbzChapterFolder, 'cbz-name');
  inspectText(input.cbzFilename?.replace(/\.(cbz|zip)$/i, ''), 'cbz-name');
  if (input.altTitle && input.altTitle !== input.rawTitle) {
    inspectText(input.altTitle, 'title-bracket');
  }

  // Uploader fallback (e.g. E-Hentai uploader username)
  const rawUploader = input.uploader?.trim();
  if (
    rawUploader &&
    rawUploader.length >= 2 &&
    rawUploader.length <= 48 &&
    !IGNORED_UPLOADERS.has(rawUploader.toLowerCase()) &&
    !/^\d+$/.test(rawUploader)
  ) {
    const normUp = normalizeCompareKey(rawUploader);
    if (normUp && !excludedKeys.has(normUp)) {
      // If a translated work has no bracketed translator, uploader is medium confidence;
      // if title already yielded a group, keep uploader as a low-confidence quick-pick alternative.
      const isJapaneseOnly = Boolean(
        input.language && /^(?:ja|jp|jpn|japanese)$/i.test(input.language.trim())
      );
      if (!isJapaneseOnly) {
        pushCandidate(rawUploader, 'uploader', candidates.length === 0 ? 'medium' : 'low');
      }
    }
  }

  // Sort candidates by confidence rank (high > medium > low), preserving discovery order on ties
  const rank: Record<'high' | 'medium' | 'low', number> = { high: 3, medium: 2, low: 1 };
  candidates.sort((a, b) => rank[b.confidence] - rank[a.confidence]);
  const topCandidates = candidates.slice(0, 4);

  const best = topCandidates[0];
  if (best && (best.confidence === 'high' || best.confidence === 'medium')) {
    return {
      inferredName: best.name,
      source: best.source,
      confidence: best.confidence,
      candidates: topCandidates,
    };
  }

  return {
    candidates: topCandidates,
  };
}

export function formatScanlatorSourceLabel(source?: ScanlatorSourceKind): string {
  switch (source) {
    case 'credit':
      return 'Inferred · Credit';
    case 'title-bracket':
      return 'Inferred · Title';
    case 'official':
      return 'Official Publisher';
    case 'uploader':
      return 'Inferred · Uploader';
    case 'cbz-name':
      return 'Inferred · CBZ';
    case 'manual':
      return 'Manual';
    default:
      return '';
  }
}
