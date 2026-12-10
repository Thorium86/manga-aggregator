import type { IParserModule, ParsedQuery } from '../../core/types.ts';

export class TitleParser implements IParserModule {
  public name = 'default-title-parser';

  private readonly ehUrlRegex =
    /(?:https?:\/\/)?(?:g\.)?e-hentai\.org\/g\/(\d+)\/([a-f0-9]{10})\/?(?:\?[^\s]*)?/i;
  private readonly nhentaiUrlRegex =
    /(?:https?:\/\/)?(?:www\.)?nhentai\.net\/g\/(\d{1,8})\/?(?:\?[^\s]*)?/i;
  private readonly nhentaiTokenRegex = /\bnh:(\d{1,8})\b/i;
  private readonly mangaDexUrlRegex =
    /(?:https?:\/\/)?(?:www\.)?mangadex\.org\/title\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\/[^\s?]*)?(?:\?[^\s]*)?/i;
  private readonly mangaUpdatesModernUrlRegex =
    /(?:https?:\/\/)?(?:www\.)?mangaupdates\.com\/series\/([a-z0-9]{4,14})(?:\/[^\s?]*)?(?:\?[^\s]*)?/i;
  private readonly mangaUpdatesLegacyUrlRegex =
    /(?:https?:\/\/)?(?:www\.)?mangaupdates\.com\/series\.html\?[^\s]*\bid=(\d{1,14})/i;

  private readonly extensionRegex = /\.(zip|cbz|cbr|cb7|rar|7z|epub|pdf)$/i;
  private readonly workCodeRegex = /(RJ|RE|BJ|VJ)(\d{6,8})/i;
  private readonly eventRegex =
    /[(\[（【]((?:C\d{2,3}|COMIC1[\s★☆]?\d*|例大祭\s*\d*|Reitaisai\s*\d*|サンクリ\s*\d*|紅楼夢\s*\d*|M3[-\s]?\d*))[)\]）】]/i;
  private readonly creatorRegex =
    /[\[【]([^\]】()（）]+?)(?:\s*[(\（]([^\]】)）]+?)[)\）])?[\]】]/;
  private readonly languageRegex =
    /[(\[（【](English|Eng|Japanese|Jpn|Chinese|Chn|Korean|Kor|Spanish|Spa|翻訳|中国翻訳|韓国翻訳)[)\]）】]/gi;
  private readonly flagRegex =
    /[(\[（【](Digital|DL版|Decensored|Uncensored|無修正|修正|Colorized|Full Color|カラー|高画質|Sample|体験版)[)\]）】]/gi;

  public parse(rawInput: string): ParsedQuery {
    let workingRaw = rawInput.trim();

    // 0. Extract direct source URLs & explicit ID tokens before stripping path slashes
    let ehGalleryId: string | undefined;
    let ehGalleryToken: string | undefined;
    const ehMatch = workingRaw.match(this.ehUrlRegex);
    if (ehMatch) {
      ehGalleryId = ehMatch[1];
      ehGalleryToken = ehMatch[2].toLowerCase();
      workingRaw = workingRaw.replace(ehMatch[0], ' ').trim();
    }

    let nhentaiId: string | undefined;
    const nhUrlMatch = workingRaw.match(this.nhentaiUrlRegex);
    if (nhUrlMatch) {
      nhentaiId = nhUrlMatch[1];
      workingRaw = workingRaw.replace(nhUrlMatch[0], ' ').trim();
    } else {
      const nhTokenMatch = workingRaw.match(this.nhentaiTokenRegex);
      if (nhTokenMatch) {
        nhentaiId = nhTokenMatch[1];
        workingRaw = workingRaw.replace(nhTokenMatch[0], ' ').trim();
      }
    }

    let mangaDexId: string | undefined;
    const mdMatch = workingRaw.match(this.mangaDexUrlRegex);
    if (mdMatch) {
      mangaDexId = mdMatch[1].toLowerCase();
      workingRaw = workingRaw.replace(mdMatch[0], ' ').trim();
    }

    let mangaUpdatesId: string | undefined;
    const muLegacyMatch = workingRaw.match(this.mangaUpdatesLegacyUrlRegex);
    if (muLegacyMatch) {
      mangaUpdatesId = muLegacyMatch[1];
      workingRaw = workingRaw.replace(muLegacyMatch[0], ' ').trim();
    } else {
      const muModernMatch = workingRaw.match(this.mangaUpdatesModernUrlRegex);
      if (muModernMatch) {
        mangaUpdatesId = muModernMatch[1].toLowerCase();
        workingRaw = workingRaw.replace(muModernMatch[0], ' ').trim();
      }
    }

    // If the entire input was a bare direct URL/ID, leave cleanTitle empty so title-only sourcers skip cleanly
    if ((ehGalleryId || nhentaiId || mangaDexId || mangaUpdatesId) && !workingRaw) {
      return {
        rawInput,
        cleanTitle: '',
        ehGalleryId,
        ehGalleryToken,
        nhentaiId,
        mangaDexId,
        mangaUpdatesId,
        flags: [],
      };
    }

    // Strip path if a full local file path was passed, keeping just the filename
    const baseName = workingRaw.split(/[\\/]/).pop() || workingRaw;
    let working = baseName.replace(this.extensionRegex, '').trim();

    // 1. Extract DLsite Work Code (RJ/RE/BJ/VJ)
    const codeMatch = working.match(this.workCodeRegex);
    const workCode = codeMatch ? `${codeMatch[1].toUpperCase()}${codeMatch[2]}` : undefined;
    if (codeMatch) {
      working = working.replace(new RegExp(`[(\\[（【]?${codeMatch[0]}[)\\]）】]?`, 'gi'), ' ');
    }

    // 2. Extract Event / Convention
    const eventMatch = working.match(this.eventRegex);
    const event = eventMatch ? eventMatch[1].trim() : undefined;
    if (eventMatch) {
      working = working.replace(eventMatch[0], ' ');
    }

    // 3. Extract Language hints
    let language: string | undefined;
    working = working.replace(this.languageRegex, (_, lang: string) => {
      if (!language) language = lang.trim();
      return ' ';
    });

    // 4. Extract Release Flags
    const flags: string[] = [];
    working = working.replace(this.flagRegex, (_, flag: string) => {
      flags.push(flag.trim());
      return ' ';
    });

    // 5. Extract Circle & Artist from leading bracket block: [Circle (Artist)] or [Artist]
    let circle: string | undefined;
    let artist: string | undefined;
    const trimmedLeading = working.trim();
    const creatorMatch = trimmedLeading.match(this.creatorRegex);
    if (creatorMatch && creatorMatch.index !== undefined && creatorMatch.index <= 3) {
      if (creatorMatch[2]) {
        circle = creatorMatch[1].trim();
        artist = creatorMatch[2].trim();
      } else {
        artist = creatorMatch[1].trim();
      }
      working = working.replace(creatorMatch[0], ' ');
    }

    // 6. Clean spacing and check for a trailing Parody tag: "Some Title (Fate/Grand Order)"
    working = working.replace(/\s+/g, ' ').trim();
    let parodyHint: string | undefined;
    const trailingParodyMatch = working.match(/^(.+?)\s+[(\（]([^()（）]+)[)\）]$/);
    if (trailingParodyMatch && trailingParodyMatch[1].trim().length > 0) {
      working = trailingParodyMatch[1].trim();
      parodyHint = trailingParodyMatch[2].trim();
    }

    // 7. Final clean title normalization
    const cleanTitle = working
      .replace(/[\[\]【】]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      rawInput,
      cleanTitle: cleanTitle || baseName,
      workCode,
      ehGalleryId,
      ehGalleryToken,
      nhentaiId,
      mangaDexId,
      mangaUpdatesId,
      artist,
      circle,
      parodyHint,
      event,
      language,
      flags,
    };
  }
}
