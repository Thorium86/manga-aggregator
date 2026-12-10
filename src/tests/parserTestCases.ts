import type { ParsedQuery } from '../core/types.ts';

export interface ParserTestCase {
  id: string;
  name: string;
  input: string;
  expected: Partial<ParsedQuery>;
}

export const PARSER_TEST_CASES: ParserTestCase[] = [
  {
    id: 'minamoto-digital',
    name: 'Standalone artist title with Digital release flag',
    input: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
    expected: {
      artist: 'Minamoto',
      circle: undefined,
      cleanTitle: 'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta',
      flags: ['Digital'],
      workCode: undefined,
    },
  },
  {
    id: 'comiket-rj',
    name: 'Standard Comiket doujinshi filename with RJ code',
    input: '(C98) [Alice no Takarabako (Alice)] Fubinna Elf [English] [RJ298412].cbz',
    expected: {
      event: 'C98',
      circle: 'Alice no Takarabako',
      artist: 'Alice',
      cleanTitle: 'Fubinna Elf',
      language: 'English',
      workCode: 'RJ298412',
    },
  },
  {
    id: 'fullwidth-parody',
    name: 'Full-width Japanese brackets and trailing parody',
    input: '（C102）【サークル名（作家名）】テストタイトル (オリジナル) 【DL版】.zip',
    expected: {
      event: 'C102',
      circle: 'サークル名',
      artist: '作家名',
      cleanTitle: 'テストタイトル',
      parodyHint: 'オリジナル',
      flags: ['DL版'],
    },
  },
  {
    id: 'filepath-standalone-artist',
    name: 'File path with standalone artist and no RJ code',
    input: '/downloads/manga/[ArtistOnly] Midnight Shrine [Decensored].cbz',
    expected: {
      circle: undefined,
      artist: 'ArtistOnly',
      cleanTitle: 'Midnight Shrine',
      flags: ['Decensored'],
      workCode: undefined,
    },
  },
  {
    id: 'books-bj-code',
    name: 'Commercial books release with BJ work code and multiple flags',
    input: '[Publisher Studio (Kuro)] Starlight Archive [BJ014829] [Digital] [Full Color].epub',
    expected: {
      circle: 'Publisher Studio',
      artist: 'Kuro',
      cleanTitle: 'Starlight Archive',
      workCode: 'BJ014829',
      flags: ['Digital', 'Full Color'],
    },
  },
  {
    id: 'reitaisai-parody',
    name: 'Convention release with Touhou parody and Chinese translation hint',
    input: '(例大祭20) [Gensou Tei (Haru)] Scarlet Tea Party (Touhou Project) [中国翻訳].rar',
    expected: {
      event: '例大祭20',
      circle: 'Gensou Tei',
      artist: 'Haru',
      cleanTitle: 'Scarlet Tea Party',
      parodyHint: 'Touhou Project',
      language: '中国翻訳',
    },
  },
  {
    id: 'windows-path-vj',
    name: 'Windows path with lowercase VJ code normalization',
    input: 'D:\\Library\\Doujin\\(COMIC1☆22) [Studio Zero] Neon Horizon [vj009812] [Sample].pdf',
    expected: {
      event: 'COMIC1☆22',
      circle: undefined,
      artist: 'Studio Zero',
      cleanTitle: 'Neon Horizon',
      workCode: 'VJ009812',
      flags: ['Sample'],
    },
  },
  {
    id: 'ehentai-gallery-url',
    name: 'Public E-Hentai gallery URL extraction',
    input: 'https://e-hentai.org/g/4117167/74486f0b1e/',
    expected: {
      ehGalleryId: '4117167',
      ehGalleryToken: '74486f0b1e',
      cleanTitle: '',
      workCode: undefined,
    },
  },
];
