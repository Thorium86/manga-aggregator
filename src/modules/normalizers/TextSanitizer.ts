/**
 * TextSanitizer — Unified metadata & translation text cleanup.
 *
 * Handles:
 * 1. Decoding literal Unicode escapes (\uXXXX, \u{XXXX}, %uXXXX) and HTML entities
 *    (named, decimal, hex, including double-encoded entities like &amp;#039;).
 * 2. Stripping DLsite-style repeated dash separators (e.g. `-----`, `---`, `--`, `───`, `ーーー`)
 *    while preserving legitimate single `-` hyphens and single-dash bullet lines.
 * 3. Collapsing character duplication (e.g. `aaaaaaa`, `!!!!!!!!`) and runaway word/phrase
 *    repetition loops (e.g. MarianMT repeating a single word or phrase dozens/hundreds of times).
 */

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  copy: '©',
  reg: '®',
  trade: '™',
  yen: '¥',
  euro: '€',
  pound: '£',
  cent: '¢',
  sect: '§',
  para: '¶',
  hearts: '♥',
  spades: '♠',
  clubs: '♣',
  diams: '♦',
  starf: '★',
  star: '☆',
  tilde: '~',
  sim: '∼',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  zwj: '',
  zwnj: '',
  shy: '',
};

const VALID_DOUBLE_WORDS = new Set([
  'that',
  'had',
  'very',
  'so',
  'no',
  'ha',
  'bye',
  'doki',
  'ara',
  'fufu',
  'hehe',
  'haha',
  'mofu',
  'kyun',
  'pafu',
  'chuu',
  'nyan',
  'wan',
  'yoshi',
  'hora',
  'ne',
  'ya',
  'yo',
  'oh',
  'ah',
  'uh',
  'um',
  'mm',
  'hm',
  'hey',
  'oui',
  'non',
  'can',
  'do',
  'is',
]);

function safeFromCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return '';
  // Reject surrogate halves and non-printable control chars (except tab/LF/CR)
  if (cp >= 0xd800 && cp <= 0xdfff) return '';
  if (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) return '';
  if (cp === 0x7f) return '';
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

/**
 * Decodes literal Unicode escape sequences (`\uXXXX`, `\u{XXXXX}`, `%uXXXX`)
 * and HTML entities (`&amp;`, `&#039;`, `&#x2665;`, including multi-encoded entities).
 */
export function decodeUnicodeAndHtmlEntities(raw: string): string {
  if (!raw) return '';
  let text = String(raw);

  // 1. Decode JS/JSON surrogate-pair unicode escapes first: \uD83D\uDE0A -> 😊
  text = text.replace(
    /\\u([dD][89aAbB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/g,
    (_m, hiHex: string, loHex: string) => {
      const hi = parseInt(hiHex, 16);
      const lo = parseInt(loHex, 16);
      const cp = ((hi - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
      return safeFromCodePoint(cp);
    }
  );

  // 2. Decode ES6 braced unicode escapes: \u{1F495}
  text = text.replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_m, hex: string) =>
    safeFromCodePoint(parseInt(hex, 16))
  );

  // 3. Decode standard 4-digit unicode escapes: \u2665, \u3000, \uFF01 (also U+2665 when isolated? No, only \uXXXX and %uXXXX)
  text = text.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
    safeFromCodePoint(parseInt(hex, 16))
  );
  text = text.replace(/%u([0-9a-fA-F]{4})/gi, (_m, hex: string) =>
    safeFromCodePoint(parseInt(hex, 16))
  );

  // 4. Decode literal escaped newlines/tabs that occasionally leak from JSON-in-HTML blobs
  text = text.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, ' ');

  // 5. Iteratively decode HTML entities (up to 3 passes for double-encoded &amp;#039;, &amp;quot;, etc.)
  for (let pass = 0; pass < 3; pass++) {
    const prev = text;
    text = text.replace(/&#x([0-9a-fA-F]{1,6});/gi, (_m, hex: string) =>
      safeFromCodePoint(parseInt(hex, 16))
    );
    text = text.replace(/&#(\d{1,7});/g, (_m, dec: string) =>
      safeFromCodePoint(parseInt(dec, 10))
    );
    text = text.replace(/&([a-zA-Z]{2,12});/g, (full, name: string) => {
      const mapped = NAMED_HTML_ENTITIES[name.toLowerCase()];
      return mapped !== undefined ? mapped : full;
    });
    if (text === prev) break;
  }

  // Strip stray zero-width characters & BOM while keeping normal whitespace/newlines
  text = text.replace(/[\u200B-\u200D\uFEFF]/g, '');

  return text;
}

/**
 * Strips repeated dash sequences (`--`, `---`, `-----`, `－－`, `──`, `━━`, `——`, `––`)
 * and DLsite-style decorative divider lines, while strictly allowing single `-` characters
 * (such as hyphenated words, dates, or `- Bullet` list items) and preserving Mihon markdown
 * table separator rows (`| --- | --- |`).
 */
export function stripRepeatedDashes(raw: string): string {
  if (!raw) return '';
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const cleanedLines: string[] = [];

  for (const line of lines) {
    // Preserve Mihon Markdown table syntax untouched
    if (/^\s*\|.*\|\s*$/.test(line)) {
      cleanedLines.push(line);
      continue;
    }

    let current = line;

    // Drop pure decorative divider lines composed of 2+ dashes / box-drawing rules / underscores / equals / tildes
    const trimmed = current.trim();
    if (
      /^(?:[-－─━—–―=~～_＿・･*＊◆◇■□●○▲△▼▽]+\s*){2,}$/.test(trimmed) &&
      /[-－─━—–―=~～_＿]/.test(trimmed)
    ) {
      // Preserve single dash bullet with nothing else? No, empty dash line has no content.
      continue;
    }
    if (/^[-－─━—–―]{2,}$/.test(trimmed)) {
      continue;
    }

    // Strip trailing repeated dashes (e.g. `Story ends here -----`, `Summary---`, `foo - - -`)
    current = current.replace(/(?:\s*[-－─━—–―]){2,}\s*$/g, '');

    // Strip leading repeated dashes (e.g. `----- Story begins`) while leaving single `- item` untouched
    current = current.replace(/^\s*[-－─━—–―]{2,}\s*/g, '');
    current = current.replace(/^\s*(?:[-－─━—–―]\s+){2,}/g, '');

    // Collapse any remaining inline multiple dashes (`--`, `---`, `-----`, `──`, `━━`, `－－`)
    // Replace spaced repeated dashes `foo --- bar` with `foo - bar` (single `-`),
    // and tight repeated dashes `foo---bar` with `foo - bar`.
    current = current.replace(/\s*[-－─━—–―]{2,}\s*/g, (match, offset: number, fullStr: string) => {
      const before = fullStr.slice(0, offset).trim();
      const after = fullStr.slice(offset + match.length).trim();
      if (!before || !after) return '';
      return ' - ';
    });

    // Also collapse spaced dash sequences like ` - - - `
    current = current.replace(/(?:\s+[-－─━—–―]){2,}\s*/g, ' ');

    // Normalize repeated fullwidth/CJK prolonged-sound divider runs (e.g., `ーーーーー`)
    current = current.replace(/[ーｰ]{3,}/g, (m, offset: number, fullStr: string) => {
      const prevChar = offset > 0 ? fullStr[offset - 1] : '';
      // If attached to kana, cap at 2 (expressive elongation); otherwise strip divider
      return /[\u3040-\u30ff]/.test(prevChar) ? 'ーー' : '';
    });

    current = current.replace(/[ \t]{2,}/g, ' ').trimEnd();

    // If trimming left only a lone stray dash with no text, skip it
    if (/^\s*[-－─━—–―]\s*$/.test(current)) {
      continue;
    }

    cleanedLines.push(current);
  }

  // Remove leading/trailing blank lines and collapse 3+ blank lines to 2
  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Collapses runaway character duplication and repeated word / phrase loops
 * (such as MarianMT ONNX decoder hallucination loops where a word or short phrase
 * is repeated dozens or hundreds of times).
 */
export function collapseTextDuplications(raw: string): string {
  if (!raw) return '';

  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const outLines: string[] = [];

  for (const rawLine of lines) {
    if (/^\s*\|.*\|\s*$/.test(rawLine)) {
      outLines.push(rawLine);
      continue;
    }

    let line = rawLine;

    // 1. Character-level deduplication
    // Punctuation/symbols repeated 4+ times -> max 3 (e.g. `!!!!!!!` -> `!!!`, `......` -> `...`)
    line = line.replace(/([!?！？.。…~〜・･*＊♥♡★☆♪♫])\1{3,}/g, '$1$1$1');
    // Identical letters or kana/kanji repeated 5+ times -> max 3 (e.g. `aaaaaaaaa` -> `aaa`)
    line = line.replace(/([A-Za-z\u3040-\u30ff\u4e00-\u9faf])\1{4,}/g, '$1$1$1');
    // Repeated 2-char alternating garbage like `ababababababab` (6+ repeats)
    line = line.replace(/([A-Za-z]{2})\1{5,}/gi, '$1$1');

    // 2. CJK multi-character phrase loop deduplication (2-18 chars repeated 3+ times consecutively)
    line = line.replace(
      /([\u3040-\u30ff\u4e00-\u9faf][^\n]{1,17}?)(?:[\s、。,.]*\1){2,}/g,
      '$1'
    );

    // 3. Word-level consecutive duplication (case-insensitive)
    // Run iteratively to collapse nested loops (e.g. `a b a b` inside `a b a b a b`)
    for (let iter = 0; iter < 5; iter++) {
      const before = line;

      // 3a. Single word repeated 3+ times consecutively (with optional comma/space/slash separators)
      // e.g., "girl girl girl girl..." or "and, and, and, and"
      line = line.replace(
        /\b([A-Za-z0-9']{1,32})\b(?:[\s,;/]+\1\b){2,}/gi,
        '$1'
      );

      // 3b. Single word repeated 2 times back-to-back (skip valid natural English/JP doubles)
      line = line.replace(
        /\b([A-Za-z]{3,32})\b\s+\1\b/gi,
        (match, word: string) => {
          if (VALID_DOUBLE_WORDS.has(word.toLowerCase())) return match;
          return word;
        }
      );

      // 3c. Multi-word phrase loops (2 to 10 words repeated 2+ times consecutively)
      // e.g., "the girl is the girl is the girl is..."
      line = line.replace(
        /\b([A-Za-z0-9']+(?:[\s,.:;'"!?-]+[A-Za-z0-9']+){1,9})\b(?:[\s,.:;!?-]+\1\b){1,}/gi,
        '$1'
      );

      // 3d. Comma/punctuation-separated repeated short tokens (including non-ASCII words)
      line = line.replace(
        /([^\s,.;:!?()[\]{}]{2,24})(?:[\s,.;:!?]+\1){2,}/gi,
        '$1'
      );

      if (line === before) break;
    }

    // 4. Token-frequency runaway guard for severe non-adjacent repetition within a line
    // (e.g., "the boy and the boy with the boy for the boy..." or "big big big ... big")
    line = trimRunawayRepetitiveTail(line);

    // Clean leftover double spaces or dangling repeated punctuation from collapses
    line = line
      .replace(/([,;:])(?:\s*\1)+/g, '$1')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trimEnd();

    // 5. Deduplicate exact consecutive non-empty lines
    const trimmed = line.trim();
    const prevTrimmed = outLines.length > 0 ? outLines[outLines.length - 1].trim() : '';
    if (trimmed && trimmed.toLowerCase() === prevTrimmed.toLowerCase()) {
      continue;
    }

    outLines.push(line);
  }

  return outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Detects and trims runaway repetitive tails within a single line when a decoder
 * oscillates between 1-4 tokens without strict adjacency.
 */
function trimRunawayRepetitiveTail(line: string): string {
  const words = line.match(/[A-Za-z0-9']+/g);
  if (!words || words.length < 14) return line;

  const lowerWords = words.map((w) => w.toLowerCase());
  const freq = new Map<string, number>();
  for (const w of lowerWords) {
    freq.set(w, (freq.get(w) ?? 0) + 1);
  }

  let maxWord = '';
  let maxCount = 0;
  for (const [w, count] of freq.entries()) {
    if (count > maxCount) {
      maxCount = count;
      maxWord = w;
    }
  }

  const uniqueRatio = freq.size / lowerWords.length;
  const maxWordRatio = maxCount / lowerWords.length;

  // Normal prose rarely has <22% unique words or a single word making up >45% of a 14+ word line
  if (maxWordRatio <= 0.45 && uniqueRatio >= 0.22) {
    return line;
  }

  // Split by sentence/clause boundaries and keep unique meaningful clauses until repetition begins
  const clauses = line
    .split(/(?<=[.!?。！？])\s+|,\s+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (clauses.length >= 3) {
    const seenClauses = new Set<string>();
    const kept: string[] = [];
    for (const clause of clauses) {
      const norm = clause.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ').trim();
      if (!norm) continue;
      if (seenClauses.has(norm)) continue;
      seenClauses.add(norm);
      kept.push(clause);
    }
    if (kept.length > 0 && kept.length < clauses.length) {
      return kept.join(', ');
    }
  }

  // Fallback: if a single word still dominates the line (e.g., 20x occurrences of the same token),
  // cap occurrences of that runaway word while preserving order.
  if (maxCount >= 8 && maxWordRatio > 0.45) {
    let keptMaxWord = 0;
    const tokens = line.split(/(\s+)/);
    const filtered: string[] = [];
    for (const tok of tokens) {
      const clean = tok.toLowerCase().replace(/[^a-z0-9']/g, '');
      if (clean && clean === maxWord) {
        keptMaxWord += 1;
        if (keptMaxWord > 2) continue;
      }
      filtered.push(tok);
    }
    return filtered.join('').replace(/[ \t]{2,}/g, ' ').trim();
  }

  return line;
}

/**
 * Returns true if text shows clear signs of severe decoder repetition loops
 * (used to invalidate poisoned translation cache entries).
 */
export function hasSevereRepetition(text: string): boolean {
  if (!text) return false;
  // Single word repeated 5+ times consecutively
  if (/\b([A-Za-z0-9']{2,32})\b(?:[\s,;/]+\1\b){4,}/i.test(text)) {
    return true;
  }
  // Short phrase repeated 4+ times consecutively
  if (/\b([A-Za-z0-9']+(?:\s+[A-Za-z0-9']+){1,5})\b(?:[\s,.;!?-]+\1\b){3,}/i.test(text)) {
    return true;
  }
  // Extreme single-character flood (8+ identical non-space chars)
  if (/([^\s])\1{7,}/.test(text)) {
    return true;
  }
  // Global token diversity check on longer outputs
  const words = text.match(/[A-Za-z0-9']+/g);
  if (words && words.length >= 20) {
    const freq = new Map<string, number>();
    for (const w of words) {
      const k = w.toLowerCase();
      freq.set(k, (freq.get(k) ?? 0) + 1);
    }
    let maxCount = 0;
    for (const c of freq.values()) {
      if (c > maxCount) maxCount = c;
    }
    if (maxCount / words.length > 0.42 || freq.size / words.length < 0.18) {
      return true;
    }
  }
  return false;
}

/**
 * Full sanitizer for narrative descriptions (DLsite, MangaUpdates, translated synopses).
 */
export function sanitizeDescriptionText(raw?: string | null): string {
  if (!raw) return '';
  let text = decodeUnicodeAndHtmlEntities(raw);
  text = stripRepeatedDashes(text);
  text = collapseTextDuplications(text);
  return text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Full sanitizer for single-line metadata strings (titles, alt titles, creator names, chapter titles).
 */
export function sanitizeTitleText(raw?: string | null): string {
  if (!raw) return '';
  let text = decodeUnicodeAndHtmlEntities(raw);
  // Collapse newlines into spaces for title fields
  text = text.replace(/[\r\n]+/g, ' ');
  text = stripRepeatedDashes(text);
  text = collapseTextDuplications(text);
  return text.replace(/\s+/g, ' ').trim();
}
