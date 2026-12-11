/**
 * LanguageCatalog — Shared canonical language catalog supporting 30+ popular languages
 * across Artist Catalog, Upload Workbench, ChapterAutoFinder, and sourcers.
 */

export interface LanguageOption {
  code: string;
  label: string;
  fullName: string;
  sortRank: number;
  badgeClass: string;
  aliases: readonly string[];
  titlePatterns?: readonly RegExp[];
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  {
    code: 'en',
    label: 'EN',
    fullName: 'English',
    sortRank: 0,
    badgeClass:
      'bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-[#93C5FD] border-blue-200 dark:border-blue-800/70',
    aliases: ['en', 'eng', 'english', 'en-us', 'en-gb', '英訳', '英語'],
    titlePatterns: [
      /\[(?:english|eng)\]/i,
      /\((?:english|eng)\)/i,
      /\benglish\s*(?:ver|version|edition|translation|tl)\b/i,
      /英訳/,
    ],
  },
  {
    code: 'ja',
    label: 'JA',
    fullName: 'Japanese',
    sortRank: 1,
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/45 text-[#B45309] dark:text-[#FCD34D] border-amber-200 dark:border-amber-800/70',
    aliases: ['ja', 'jp', 'jpn', 'japanese', 'raw', '日本語'],
    titlePatterns: [/\[(?:japanese|jpn|raw)\]/i, /\((?:japanese|jpn)\)/i],
  },
  {
    code: 'zh',
    label: 'ZH',
    fullName: 'Chinese (Simplified)',
    sortRank: 2,
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
    aliases: ['zh', 'zh-cn', 'zh-hans', 'cn', 'chs', 'chinese', 'chinese (simplified)', 'simplified chinese', '中国語', '中国翻訳', '漢化', '汉化', '机翻'],
    titlePatterns: [/\[(?:chinese|chs|zh|zh-cn)\]/i, /中国翻訳|漢化|汉化|中文|簡体|简体/],
  },
  {
    code: 'zh-hk',
    label: 'ZH-TW',
    fullName: 'Chinese (Traditional)',
    sortRank: 3,
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
    aliases: ['zh-hk', 'zh-tw', 'zh-hant', 'cht', 'traditional chinese', 'chinese (traditional)', '繁體', '繁体'],
    titlePatterns: [/\[(?:zh-tw|zh-hk|cht|traditional chinese)\]/i, /繁體|繁体/],
  },
  {
    code: 'ko',
    label: 'KO',
    fullName: 'Korean',
    sortRank: 4,
    badgeClass:
      'bg-purple-50 dark:bg-purple-950/45 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/70',
    aliases: ['ko', 'kr', 'kor', 'korean', '韓国語', '韓国翻訳', '한국어'],
    titlePatterns: [/\[(?:korean|kor|kr)\]/i, /韓国翻訳|한국어|번역/],
  },
  {
    code: 'es',
    label: 'ES',
    fullName: 'Spanish',
    sortRank: 5,
    badgeClass:
      'bg-teal-50 dark:bg-teal-950/45 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/70',
    aliases: ['es', 'spa', 'spanish', 'español', 'espanol', 'castilian'],
    titlePatterns: [/\[(?:spanish|español|espanol|esp)\]/i],
  },
  {
    code: 'es-la',
    label: 'ES-LA',
    fullName: 'Spanish (LATAM)',
    sortRank: 6,
    badgeClass:
      'bg-teal-50 dark:bg-teal-950/45 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/70',
    aliases: ['es-la', 'es-419', 'es-mx', 'spanish (latam)', 'latam spanish'],
    titlePatterns: [/\[(?:es-la|spanish\s*\(latam\)|latino)\]/i],
  },
  {
    code: 'pt-br',
    label: 'PT-BR',
    fullName: 'Portuguese (Brazil)',
    sortRank: 7,
    badgeClass:
      'bg-lime-50 dark:bg-lime-950/45 text-lime-700 dark:text-lime-300 border-lime-200 dark:border-lime-800/70',
    aliases: ['pt-br', 'pt_br', 'brazilian portuguese', 'portuguese (brazil)', 'português (brasil)'],
    titlePatterns: [/\[(?:pt-br|portuguese\s*\(br\)|brazilian portuguese)\]/i],
  },
  {
    code: 'pt',
    label: 'PT',
    fullName: 'Portuguese',
    sortRank: 8,
    badgeClass:
      'bg-lime-50 dark:bg-lime-950/45 text-lime-700 dark:text-lime-300 border-lime-200 dark:border-lime-800/70',
    aliases: ['pt', 'por', 'portuguese', 'português', 'portugues', 'pt-pt'],
    titlePatterns: [/\[(?:portuguese|português|portugues|por)\]/i],
  },
  {
    code: 'fr',
    label: 'FR',
    fullName: 'French',
    sortRank: 9,
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/45 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/70',
    aliases: ['fr', 'fre', 'fra', 'french', 'français', 'francais'],
    titlePatterns: [/\[(?:french|français|francais|vf)\]/i],
  },
  {
    code: 'de',
    label: 'DE',
    fullName: 'German',
    sortRank: 10,
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/45 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/70',
    aliases: ['de', 'ger', 'deu', 'german', 'deutsch'],
    titlePatterns: [/\[(?:german|deutsch|ger)\]/i],
  },
  {
    code: 'it',
    label: 'IT',
    fullName: 'Italian',
    sortRank: 11,
    badgeClass:
      'bg-cyan-50 dark:bg-cyan-950/45 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800/70',
    aliases: ['it', 'ita', 'italian', 'italiano'],
    titlePatterns: [/\[(?:italian|italiano|ita)\]/i],
  },
  {
    code: 'ru',
    label: 'RU',
    fullName: 'Russian',
    sortRank: 12,
    badgeClass:
      'bg-indigo-50 dark:bg-indigo-950/45 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70',
    aliases: ['ru', 'rus', 'russian', 'русский'],
    titlePatterns: [/\[(?:russian|rus|русский)\]/i],
  },
  {
    code: 'id',
    label: 'ID',
    fullName: 'Indonesian',
    sortRank: 13,
    badgeClass:
      'bg-rose-50 dark:bg-rose-950/45 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70',
    aliases: ['id', 'ind', 'indonesian', 'bahasa indonesia'],
    titlePatterns: [/\[(?:indonesian|indo|bahasa indonesia)\]/i],
  },
  {
    code: 'vi',
    label: 'VI',
    fullName: 'Vietnamese',
    sortRank: 14,
    badgeClass:
      'bg-fuchsia-50 dark:bg-fuchsia-950/45 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800/70',
    aliases: ['vi', 'vie', 'vietnamese', 'tiếng việt', 'tieng viet'],
    titlePatterns: [/\[(?:vietnamese|viet|tiếng việt)\]/i],
  },
  {
    code: 'th',
    label: 'TH',
    fullName: 'Thai',
    sortRank: 15,
    badgeClass:
      'bg-violet-50 dark:bg-violet-950/45 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/70',
    aliases: ['th', 'tha', 'thai', 'ภาษาไทย'],
    titlePatterns: [/\[(?:thai|ภาษาไทย)\]/i],
  },
  {
    code: 'pl',
    label: 'PL',
    fullName: 'Polish',
    sortRank: 16,
    badgeClass:
      'bg-pink-50 dark:bg-pink-950/45 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/70',
    aliases: ['pl', 'pol', 'polish', 'polski'],
    titlePatterns: [/\[(?:polish|polski|pol)\]/i],
  },
  {
    code: 'tr',
    label: 'TR',
    fullName: 'Turkish',
    sortRank: 17,
    badgeClass:
      'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/70',
    aliases: ['tr', 'tur', 'turkish', 'türkçe', 'turkce'],
    titlePatterns: [/\[(?:turkish|türkçe|turkce|tur)\]/i],
  },
  {
    code: 'ar',
    label: 'AR',
    fullName: 'Arabic',
    sortRank: 18,
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
    aliases: ['ar', 'ara', 'arabic', 'العربية'],
    titlePatterns: [/\[(?:arabic|العربية)\]/i],
  },
  {
    code: 'uk',
    label: 'UK',
    fullName: 'Ukrainian',
    sortRank: 19,
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/45 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/70',
    aliases: ['uk', 'ukr', 'ukrainian', 'українська'],
    titlePatterns: [/\[(?:ukrainian|ukr|українська)\]/i],
  },
  {
    code: 'nl',
    label: 'NL',
    fullName: 'Dutch',
    sortRank: 20,
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/45 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/70',
    aliases: ['nl', 'nld', 'dut', 'dutch', 'nederlands'],
    titlePatterns: [/\[(?:dutch|nederlands)\]/i],
  },
  {
    code: 'tl',
    label: 'TL',
    fullName: 'Filipino / Tagalog',
    sortRank: 21,
    badgeClass:
      'bg-blue-50 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70',
    aliases: ['tl', 'fil', 'tagalog', 'filipino', 'filipino / tagalog'],
    titlePatterns: [/\[(?:tagalog|filipino)\]/i],
  },
  {
    code: 'ms',
    label: 'MS',
    fullName: 'Malay',
    sortRank: 22,
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/45 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70',
    aliases: ['ms', 'msa', 'may', 'malay', 'bahasa melayu'],
    titlePatterns: [/\[(?:malay|bahasa melayu)\]/i],
  },
  {
    code: 'hi',
    label: 'HI',
    fullName: 'Hindi',
    sortRank: 23,
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/45 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/70',
    aliases: ['hi', 'hin', 'hindi', 'हिन्दी'],
    titlePatterns: [/\[(?:hindi|हिन्दी)\]/i],
  },
  {
    code: 'cs',
    label: 'CS',
    fullName: 'Czech',
    sortRank: 24,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['cs', 'ces', 'cze', 'czech', 'čeština', 'cestina'],
    titlePatterns: [/\[(?:czech|čeština|cestina)\]/i],
  },
  {
    code: 'hu',
    label: 'HU',
    fullName: 'Hungarian',
    sortRank: 25,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['hu', 'hun', 'hungarian', 'magyar'],
    titlePatterns: [/\[(?:hungarian|magyar)\]/i],
  },
  {
    code: 'ro',
    label: 'RO',
    fullName: 'Romanian',
    sortRank: 26,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['ro', 'ron', 'rum', 'romanian', 'română', 'romana'],
    titlePatterns: [/\[(?:romanian|română|romana)\]/i],
  },
  {
    code: 'sv',
    label: 'SV',
    fullName: 'Swedish',
    sortRank: 27,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['sv', 'swe', 'swedish', 'svenska'],
    titlePatterns: [/\[(?:swedish|svenska)\]/i],
  },
  {
    code: 'el',
    label: 'EL',
    fullName: 'Greek',
    sortRank: 28,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['el', 'ell', 'gre', 'greek', 'ελληνικά'],
    titlePatterns: [/\[(?:greek|ελληνικά)\]/i],
  },
  {
    code: 'fi',
    label: 'FI',
    fullName: 'Finnish',
    sortRank: 29,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['fi', 'fin', 'finnish', 'suomi'],
    titlePatterns: [/\[(?:finnish|suomi)\]/i],
  },
  {
    code: 'bg',
    label: 'BG',
    fullName: 'Bulgarian',
    sortRank: 30,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['bg', 'bul', 'bulgarian', 'български'],
    titlePatterns: [/\[(?:bulgarian|български)\]/i],
  },
  {
    code: 'fa',
    label: 'FA',
    fullName: 'Persian',
    sortRank: 31,
    badgeClass:
      'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
    aliases: ['fa', 'fas', 'per', 'persian', 'farsi', 'فارسی'],
    titlePatterns: [/\[(?:persian|farsi|فارسی)\]/i],
  },
];

const OPTION_BY_CODE = new Map<string, LanguageOption>(
  LANGUAGE_OPTIONS.map((opt) => [opt.code, opt])
);

const ALIAS_TO_CODE = new Map<string, string>();
for (const opt of LANGUAGE_OPTIONS) {
  ALIAS_TO_CODE.set(opt.code.toLowerCase(), opt.code);
  ALIAS_TO_CODE.set(opt.fullName.toLowerCase(), opt.code);
  for (const alias of opt.aliases) {
    ALIAS_TO_CODE.set(alias.toLowerCase(), opt.code);
  }
}

export const LANGUAGE_SORT_RANK: Record<string, number> = Object.fromEntries(
  LANGUAGE_OPTIONS.map((opt) => [opt.code, opt.sortRank])
);

/**
 * Normalizes any ISO code, locale tag, or language name into a canonical LanguageOption code.
 */
export function normalizeLanguageCode(raw?: string | null, fallback = 'en'): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!cleaned) return fallback;

  const exact = ALIAS_TO_CODE.get(cleaned);
  if (exact) return exact;

  // Check substring matches for verbose labels (e.g. "Brazilian Portuguese", "Chinese (Simplified)")
  if (cleaned.includes('brazil') && cleaned.includes('portug')) return 'pt-br';
  if (cleaned.includes('latam') || cleaned.includes('latin america')) return 'es-la';
  if (cleaned.includes('traditional') && cleaned.includes('chin')) return 'zh-hk';
  if (cleaned.includes('japan')) return 'ja';
  if (cleaned.includes('chin') || cleaned.includes('mandarin')) return 'zh';
  if (cleaned.includes('kor')) return 'ko';
  if (cleaned.includes('span')) return 'es';
  if (cleaned.includes('portug')) return 'pt';
  if (cleaned.includes('fren')) return 'fr';
  if (cleaned.includes('germ') || cleaned.includes('deutsch')) return 'de';
  if (cleaned.includes('ital')) return 'it';
  if (cleaned.includes('russ')) return 'ru';
  if (cleaned.includes('indon')) return 'id';
  if (cleaned.includes('viet')) return 'vi';
  if (cleaned.includes('thai')) return 'th';
  if (cleaned.includes('pol')) return 'pl';
  if (cleaned.includes('turk')) return 'tr';
  if (cleaned.includes('arab')) return 'ar';
  if (cleaned.includes('ukrain')) return 'uk';
  if (cleaned.includes('dutch') || cleaned.includes('nederland')) return 'nl';
  if (cleaned.includes('tagalog') || cleaned.includes('filipin')) return 'tl';
  if (cleaned.includes('malay')) return 'ms';
  if (cleaned.includes('hindi')) return 'hi';
  if (cleaned.includes('czech')) return 'cs';
  if (cleaned.includes('hungar')) return 'hu';
  if (cleaned.includes('roman')) return 'ro';
  if (cleaned.includes('swed')) return 'sv';
  if (cleaned.includes('greek')) return 'el';
  if (cleaned.includes('finn')) return 'fi';
  if (cleaned.includes('bulgar')) return 'bg';
  if (cleaned.includes('persian') || cleaned.includes('farsi')) return 'fa';
  if (cleaned.includes('eng')) return 'en';

  // Prefix fallback (e.g. "fr-CA" -> "fr")
  const base = cleaned.split('-')[0];
  const baseMatch = ALIAS_TO_CODE.get(base);
  if (baseMatch) return baseMatch;

  return fallback;
}

/**
 * Returns full display metadata (short label, fullName, badge styling, sortRank) for a language code or name.
 */
export function getLanguageOption(raw?: string | null): LanguageOption {
  const code = normalizeLanguageCode(raw, 'en');
  return (
    OPTION_BY_CODE.get(code) ?? {
      code,
      label: code.toUpperCase(),
      fullName: code.toUpperCase(),
      sortRank: 99,
      badgeClass:
        'bg-slate-100 dark:bg-[#181C27] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262C3D]',
      aliases: [],
    }
  );
}

/**
 * Infers a canonical language code from bracketed/parenthesized markers in a gallery or edition title.
 */
export function inferLanguageCodeFromTitle(title?: string | null): string | undefined {
  if (!title) return undefined;
  // Check specific multi-variant locales first (zh-hk, pt-br, es-la) before generic base languages
  const priorityOrder = [
    'zh-hk',
    'pt-br',
    'es-la',
    'en',
    'zh',
    'ko',
    'es',
    'pt',
    'fr',
    'de',
    'it',
    'ru',
    'id',
    'vi',
    'th',
    'pl',
    'tr',
    'ar',
    'uk',
    'nl',
    'tl',
    'ms',
    'hi',
    'cs',
    'hu',
    'ro',
    'sv',
    'el',
    'fi',
    'bg',
    'fa',
    'ja',
  ];
  for (const code of priorityOrder) {
    const opt = OPTION_BY_CODE.get(code);
    if (!opt?.titlePatterns) continue;
    for (const pattern of opt.titlePatterns) {
      if (pattern.test(title)) return opt.code;
    }
  }
  return undefined;
}

/**
 * Infers human-readable language display name from a title (defaults to 'Japanese' for untagged doujin).
 */
export function inferLanguageNameFromTitle(title?: string | null, fallback = 'Japanese'): string {
  const code = inferLanguageCodeFromTitle(title);
  if (!code) return fallback;
  return getLanguageOption(code).fullName;
}
