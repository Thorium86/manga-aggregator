export type TagNamespace = 'male' | 'female' | 'mixed' | 'other';

export class TagNormalizer {
  // Common DLsite/Manga JP to English Tag dictionary
  private static readonly DICTIONARY: Record<string, string> = {
    // Body / Features
    '巨乳': 'big breasts',
    '爆乳': 'huge breasts',
    '美乳': 'beautiful breasts',
    '貧乳': 'small breasts',
    '微乳': 'flat chest',
    '金髪': 'blonde hair',
    '銀髪': 'silver hair',
    '黒髪': 'black hair',
    'ツインテール': 'twintails',
    'ポニーテール': 'ponytail',
    'ショートカット': 'short hair',
    'メガネ': 'glasses',
    '褐色': 'dark skin',
    '日焼け': 'tan lines',

    // Archetypes / Races
    'エルフ': 'elf',
    'ダークエルフ': 'dark elf',
    'ギャル': 'gyaru',
    '幼馴染': 'childhood friend',
    'ツンデレ': 'tsundere',
    'ヤンデレ': 'yandere',
    'クーデレ': 'kuudere',
    'メイド': 'maid',
    '巫女': 'shrine maiden',
    'シスター': 'nun',
    '女騎士': 'female knight',
    '魔法少女': 'magical girl',
    '人妻': 'married woman',
    '熟女': 'milf',
    '義母': 'stepmother',
    '義妹': 'younger stepsister',
    '義姉': 'older stepsister',
    'お姉さん': 'older sister',
    '後輩': 'kouhai',
    '先輩': 'senpai',
    '女教師': 'female teacher',
    '女子校生': 'schoolgirl',
    '獣耳': 'animal ears',
    'サキュバス': 'succubus',
    '鬼': 'oni',
    '悪魔': 'demon',
    '天使': 'angel',
    'プリンセス': 'princess',

    // Themes / Genres
    '純愛': 'pure love',
    '恋愛': 'romance',
    'コメディ': 'comedy',
    'ファンタジー': 'fantasy',
    '日常': 'slice of life',
    '日常/生活': 'slice of life',
    '学園': 'school life',
    'ハーレム': 'harem',
    '逆ハーレム': 'reverse harem',
    '催眠': 'hypnosis',
    '洗脳': 'brainwashing',
    '時間停止': 'time stop',
    '憑依': 'possession',
    '強制': 'forced',
    '近親相姦': 'incest',
    '寝取られ': 'netorare (ntr)',
    'NTR': 'netorare (ntr)',
    '寝取り': 'netori',
    '浮気': 'cheating',
    '肉体改造': 'body modification',
    '異種間': 'interspecies',
    '触手': 'tentacles',
    'モンスター': 'monster',
    'オーク': 'orc',
    'ゴブリン': 'goblin',
    '調教': 'training',
    '主従': 'master and servant',
    '百合': 'yuri',
    'ボーイズラブ': 'boys love',
    '中出し': 'creampie',
    'パイズリ': 'paizuri',
    'フェラ': 'fellatio',
    'フェラチオ': 'fellatio',
    'アナル': 'anal',
    '処女': 'virgin',
    'フルカラー': 'full color',
    'CG集': 'cg collection',
    'オナニー': 'masturbation',
    '露出': 'exhibitionism',
    '羞恥': 'humiliation',
    'コスプレ': 'cosplay',
    '下着': 'lingerie',
    'おもちゃ': 'toys',
    '母親': 'mother',
    '妊娠/孕ませ': 'impregnation',
    'クンニ': 'cunnilingus',
    'ぶっかけ': 'bukkake',
    '口内射精': 'oral cumshot',
    'スパンキング': 'spanking',
  };

  // E-Hentai-compatible namespace assignments for normalized English tags
  private static readonly NAMESPACE_MAP: Record<string, TagNamespace> = {
    // Female
    'big breasts': 'female',
    'huge breasts': 'female',
    'beautiful breasts': 'female',
    'small breasts': 'female',
    'flat chest': 'female',
    'blonde hair': 'female',
    'silver hair': 'female',
    'black hair': 'female',
    'twintails': 'female',
    'ponytail': 'female',
    'short hair': 'female',
    'glasses': 'female',
    'dark skin': 'female',
    'tan lines': 'female',
    'elf': 'female',
    'dark elf': 'female',
    'gyaru': 'female',
    'childhood friend': 'female',
    'tsundere': 'female',
    'yandere': 'female',
    'kuudere': 'female',
    'maid': 'female',
    'shrine maiden': 'female',
    'nun': 'female',
    'female knight': 'female',
    'magical girl': 'female',
    'married woman': 'female',
    'milf': 'female',
    'mother': 'female',
    'stepmother': 'female',
    'younger stepsister': 'female',
    'older stepsister': 'female',
    'older sister': 'female',
    'kouhai': 'female',
    'senpai': 'female',
    'female teacher': 'female',
    'schoolgirl': 'female',
    'animal ears': 'female',
    'succubus': 'female',
    'oni': 'female',
    'demon': 'female',
    'angel': 'female',
    'princess': 'female',
    'hypnosis': 'female',
    'brainwashing': 'female',
    'possession': 'female',
    'forced': 'female',
    'netorare (ntr)': 'female',
    'netorare': 'female',
    'netorase': 'female',
    'cheating': 'female',
    'body modification': 'female',
    'training': 'female',
    'yuri': 'female',
    'creampie': 'female',
    'paizuri': 'female',
    'fellatio': 'female',
    'anal': 'female',
    'virgin': 'female',
    'masturbation': 'female',
    'exhibitionism': 'female',
    'humiliation': 'female',
    'cosplay': 'female',
    'lingerie': 'female',
    'toys': 'female',
    'impregnation': 'female',
    'pregnant': 'female',
    'cunnilingus': 'female',
    'bukkake': 'female',
    'oral cumshot': 'female',
    'spanking': 'female',
    'sole female': 'female',

    // Male
    'netori': 'male',
    'tentacles': 'male',
    'monster': 'male',
    'orc': 'male',
    'goblin': 'male',
    'boys love': 'male',
    'sole male': 'male',
    'gyaru-oh': 'male',
    'dilf': 'male',
    'shota': 'male',
    'old man': 'male',

    // Mixed
    'harem': 'mixed',
    'reverse harem': 'mixed',
    'time stop': 'mixed',
    'incest': 'mixed',
    'interspecies': 'mixed',
    'master and servant': 'mixed',
    'group': 'mixed',
    'ffm threesome': 'mixed',
    'mmf threesome': 'mixed',

    // Other
    'pure love': 'other',
    'romance': 'other',
    'comedy': 'other',
    'fantasy': 'other',
    'slice of life': 'other',
    'school life': 'other',
    'full color': 'other',
    'cg collection': 'other',
  };

  /**
   * Infers the E-Hentai-compatible namespace (male, female, mixed, other) for a normalized English tag.
   */
  public static inferNamespace(englishTag: string): TagNamespace {
    const key = englishTag.trim().toLowerCase();
    return this.NAMESPACE_MAP[key] ?? 'other';
  }

  /**
   * Translates an array of Japanese tags into clean, normalized English tags.
   */
  public static normalize(rawJpTags: string[]): { englishTags: string[]; nativeTags: string[] } {
    const englishTags = new Set<string>();
    const nativeTags = new Set<string>();

    for (const rawTag of rawJpTags) {
      const cleanTag = rawTag.trim();
      if (!cleanTag) continue;

      nativeTags.add(cleanTag);

      // Check dictionary match
      if (this.DICTIONARY[cleanTag]) {
        englishTags.add(this.DICTIONARY[cleanTag]);
      } else {
        // Fallback: If tag is already ASCII / English, keep it
        if (/^[a-zA-Z0-9\s\-_()]+$/.test(cleanTag)) {
          englishTags.add(cleanTag.toLowerCase());
        }
      }
    }

    return {
      englishTags: Array.from(englishTags),
      nativeTags: Array.from(nativeTags),
    };
  }

  public static getDictionary(): Readonly<Record<string, string>> {
    return this.DICTIONARY;
  }

  public static getDictionarySize(): number {
    return Object.keys(this.DICTIONARY).length;
  }
}
