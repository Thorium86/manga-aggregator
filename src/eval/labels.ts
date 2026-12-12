import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtistCatalogListing,
  CatalogSourceName,
  ChapterGroupingOverrides,
} from '../core/types.ts';
import { extractEdition } from '../modules/compiler/extractEdition.ts';
import type { Edition } from '../modules/compiler/types.ts';
import type { CatalogCurationRegistry } from '../modules/compiler/overrideStore.ts';

export type LabelOrigin =
  | 'borderline-decision'
  | 'forced-merge'
  | 'forced-split'
  | 'adversarial'
  | 'golden';

export interface LabeledPair {
  id: string;
  a: Edition;
  b: Edition;
  label: 'same' | 'different';
  origin: LabelOrigin;
  category?: string;
  createdAt: string;
  note?: string;
}

export interface LabeledCorpusFile {
  version: 1;
  generatedAt: string;
  pairs: LabeledPair[];
}

/**
 * Strips heavy raw payloads from an Edition snapshot so stored evaluation fixtures stay compact
 * and deterministic across runs.
 */
export function freezeEditionSnapshot(edition: Edition): Edition {
  return {
    ...edition,
    authors: [...edition.authors],
    creatorsNormalized: [...edition.creatorsNormalized],
    parodies: [...edition.parodies],
    parodiesNormalized: [...edition.parodiesNormalized],
    tags: [...edition.tags],
    embeddedDlsiteIds: [...edition.embeddedDlsiteIds],
    identifiers: { ...edition.identifiers },
    nativeTitleKeys: [...edition.nativeTitleKeys],
    englishTitleKeys: [...edition.englishTitleKeys],
    allTitleKeys: [...edition.allTitleKeys],
    kanaRomajiKeys: [...edition.kanaRomajiKeys],
    baseTitleKeys: [...edition.baseTitleKeys],
    span: { ...edition.span },
    rawListing: undefined,
    rawSourcerResult: undefined,
  };
}

/**
 * Helper to create a realistic Edition from minimal fields for golden/adversarial evaluation sets.
 */
export function makeFixtureEdition(input: {
  source: CatalogSourceName;
  sourceId: string;
  title: string;
  titleNative?: string;
  titleEnglish?: string;
  language?: string;
  authors?: string[];
  circle?: string;
  parodies?: string[];
  tags?: string[];
  pageCount?: number;
  releaseDate?: string;
  dlsiteId?: string;
  parentGid?: string;
  firstGid?: string;
  currentGid?: string;
  expunged?: boolean;
  seriesId?: string;
  seriesName?: string;
}): Edition {
  const listing: ArtistCatalogListing = {
    source: input.source,
    sourceId: input.sourceId,
    title: input.title,
    titleNative: input.titleNative,
    titleEnglish: input.titleEnglish,
    url:
      input.source === 'dlsite'
        ? `https://www.dlsite.com/maniax/work/=/product_id/${input.sourceId}.html`
        : input.source === 'e-hentai'
          ? `https://e-hentai.org/g/${input.sourceId}/abcdef1234/`
          : input.source === 'nhentai'
            ? `https://nhentai.net/g/${input.sourceId}/`
            : `https://example.org/${input.source}/${input.sourceId}`,
    language: input.language ?? 'Japanese',
    authors: input.authors ?? [],
    circle: input.circle,
    parodies: input.parodies ?? [],
    tags: input.tags ?? [],
    pageCount: input.pageCount,
    releaseDate: input.releaseDate,
    parentGid: input.parentGid,
    firstGid: input.firstGid,
    currentGid: input.currentGid,
    expunged: input.expunged,
    seriesId: input.seriesId,
    seriesName: input.seriesName,
    identifiers: {
      ...(input.dlsiteId ? { dlsiteId: input.dlsiteId } : {}),
      ...(input.source === 'dlsite' ? { dlsiteId: input.sourceId } : {}),
      ...(input.source === 'e-hentai' ? { ehGalleryId: input.sourceId } : {}),
      ...(input.source === 'nhentai' ? { nhentaiId: input.sourceId } : {}),
    },
  };
  return freezeEditionSnapshot(extractEdition(listing));
}

function canonicalPairId(aKey: string, bKey: string): string {
  return aKey <= bKey ? `${aKey}::${bKey}` : `${bKey}::${aKey}`;
}

/**
 * Extracts labeled pairs from a `ChapterGroupingOverrides` set and a map of `editionKey -> Edition`.
 * Maps:
 * - `borderlineDecisions` (`merge` -> `same`, `split` -> `different`)
 * - `forcedMerges` (all unordered pairs inside each forced group -> `same`)
 * - `forcedSplits` (pairs between split IDs and other forced-split or co-base-title editions when present -> `different`)
 */
export function extractLabeledPairsFromOverrides(
  overrides: ChapterGroupingOverrides,
  editionsByKey: Map<string, Edition>,
  options?: { namespace?: string; timestamp?: string }
): LabeledPair[] {
  const createdAt = options?.timestamp ?? new Date().toISOString();
  const prefix = options?.namespace ? `${options.namespace}:` : '';
  const dedup = new Map<string, LabeledPair>();

  // 1. Borderline decisions (highest signal: user explicitly resolved an ambiguous link)
  const borderline = overrides.borderlineDecisions ?? {};
  for (const [pairKey, decision] of Object.entries(borderline)) {
    const parts = pairKey.split('::');
    if (parts.length !== 2) continue;
    const a = editionsByKey.get(parts[0]);
    const b = editionsByKey.get(parts[1]);
    if (!a || !b) continue;
    const cid = canonicalPairId(a.editionKey, b.editionKey);
    dedup.set(cid, {
      id: `${prefix}bd:${cid}`,
      a: freezeEditionSnapshot(a),
      b: freezeEditionSnapshot(b),
      label: decision === 'confirmed' ? 'same' : 'different',
      origin: 'borderline-decision',
      category: 'user-borderline',
      createdAt,
    });
  }

  // 2. Forced merges -> positive pairs
  for (const group of overrides.forcedMerges ?? []) {
    const resolved = group
      .map((id) => editionsByKey.get(id))
      .filter((e): e is Edition => Boolean(e));
    for (let i = 0; i < resolved.length; i++) {
      for (let j = i + 1; j < resolved.length; j++) {
        const a = resolved[i];
        const b = resolved[j];
        const cid = canonicalPairId(a.editionKey, b.editionKey);
        if (dedup.has(cid)) continue;
        dedup.set(cid, {
          id: `${prefix}fm:${cid}`,
          a: freezeEditionSnapshot(a),
          b: freezeEditionSnapshot(b),
          label: 'same',
          origin: 'forced-merge',
          category: 'user-forced-merge',
          createdAt,
        });
      }
    }
  }

  // 3. Forced splits -> negative pairs among forced-split items sharing normalized base key
  const splitEditions = (overrides.forcedSplits ?? [])
    .map((id) => editionsByKey.get(id))
    .filter((e): e is Edition => Boolean(e));
  for (let i = 0; i < splitEditions.length; i++) {
    for (let j = i + 1; j < splitEditions.length; j++) {
      const a = splitEditions[i];
      const b = splitEditions[j];
      if (a.span.normalizedBaseKey && a.span.normalizedBaseKey === b.span.normalizedBaseKey) {
        const cid = canonicalPairId(a.editionKey, b.editionKey);
        if (dedup.has(cid)) continue;
        dedup.set(cid, {
          id: `${prefix}fs:${cid}`,
          a: freezeEditionSnapshot(a),
          b: freezeEditionSnapshot(b),
          label: 'different',
          origin: 'forced-split',
          category: 'user-forced-split',
          createdAt,
        });
      }
    }
  }

  return Array.from(dedup.values());
}

/**
 * Extracts labeled pairs from a `CatalogCurationRegistry` given a catalog edition index.
 */
export function extractLabeledPairsFromRegistry(
  registry: CatalogCurationRegistry,
  editionsByKey: Map<string, Edition>
): LabeledPair[] {
  return extractLabeledPairsFromOverrides(registry, editionsByKey, {
    namespace: 'global',
    timestamp: registry.updatedAt,
  });
}

/**
 * Built-in deterministic seed labeled pairs covering the 12 core failure classes
 * so the evaluation harness always measures real precision/recall even without live curation history.
 */
export function buildSeedLabeledPairs(): LabeledPair[] {
  const ts = '2026-01-01T00:00:00.000Z';
  const pair = (
    id: string,
    category: string,
    label: 'same' | 'different',
    a: Edition,
    b: Edition,
    note?: string
  ): LabeledPair => ({
    id,
    a,
    b,
    label,
    origin: label === 'different' ? 'adversarial' : 'golden',
    category,
    createdAt: ts,
    note,
  });

  return [
    // 1. Shared-prefix distinct works
    pair(
      'seed:prefix-1',
      'shared-prefix',
      'different',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0101001',
        title: '夏休みの秘密',
        authors: ['Minamoto'],
        releaseDate: '2024-07-01',
        pageCount: 32,
      }),
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0101002',
        title: '夏休みの秘密基地で見た夢',
        authors: ['Minamoto'],
        releaseDate: '2024-08-15',
        pageCount: 44,
      })
    ),
    pair(
      'seed:prefix-2',
      'shared-prefix',
      'different',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '100001',
        title: '[CircleA (ArtistX)] Midnight Café',
        language: 'English',
        authors: ['ArtistX'],
        circle: 'CircleA',
        pageCount: 28,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '100002',
        title: '[CircleA (ArtistX)] Midnight Café After Hours Special',
        language: 'English',
        authors: ['ArtistX'],
        circle: 'CircleA',
        pageCount: 54,
      })
    ),

    // 2. Volume vs chapter confusion
    pair(
      'seed:volch-1',
      'volume-vs-chapter',
      'different',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '200001',
        title: '[ArtistB] Crimson Garden Ch. 1',
        language: 'English',
        authors: ['ArtistB'],
        pageCount: 24,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '200002',
        title: '[ArtistB] Crimson Garden Ch. 2',
        language: 'English',
        authors: ['ArtistB'],
        pageCount: 26,
      })
    ),
    pair(
      'seed:volch-2',
      'volume-vs-chapter',
      'different',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '200003',
        title: '[ArtistB] Crimson Garden Ch. 1-5 Soushuuhen',
        language: 'Japanese',
        authors: ['ArtistB'],
        pageCount: 140,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '200004',
        title: '[ArtistB] Crimson Garden Ch. 1',
        language: 'Japanese',
        authors: ['ArtistB'],
        pageCount: 24,
      })
    ),

    // 3. Decorative chars & full-width/half-width variants
    pair(
      'seed:decor-1',
      'decorative-variants',
      'same',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0303001',
        title: '放課後レッスン♡〜秘密の補習〜！',
        authors: ['Sakura'],
        pageCount: 36,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '300001',
        title: '[Sakura] Houkago Lesson ~Himitsu no Hoshuu~ [English]',
        titleNative: '[Sakura] 放課後レッスン ~秘密の補習~',
        language: 'English',
        authors: ['Sakura'],
        pageCount: 38,
      })
    ),

    // 4. Same title, different creator
    pair(
      'seed:diff-creator-1',
      'same-title-different-creator',
      'different',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '400001',
        title: '[AlphaCircle (Alice)] First Love',
        language: 'English',
        authors: ['Alice'],
        circle: 'AlphaCircle',
        pageCount: 22,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '400002',
        title: '[BetaCircle (Bob)] First Love',
        language: 'English',
        authors: ['Bob'],
        circle: 'BetaCircle',
        pageCount: 34,
      })
    ),

    // 5. Translations across EN/JP/CN
    pair(
      'seed:translation-1',
      'cross-language-translation',
      'same',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0505001',
        title: '隣のお姉さんと雨宿り',
        authors: ['Kuroda'],
        circle: 'KuroLab',
        pageCount: 40,
        releaseDate: '2024-05-10',
      }),
      makeFixtureEdition({
        source: 'nhentai',
        sourceId: '505001',
        title: '[KuroLab (Kuroda)] Tonari no Onee-san to Amayadori [Chinese]',
        titleNative: '[KuroLab (Kuroda)] 隣のお姉さんと雨宿り [中国翻訳]',
        language: 'Chinese',
        authors: ['Kuroda'],
        circle: 'KuroLab',
        pageCount: 42,
        releaseDate: '2024-05-15',
      })
    ),

    // 6. Explicit RJ code cross-site match
    pair(
      'seed:dlsite-embed-1',
      'embedded-dlsite-id',
      'same',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0606001',
        title: '真夜中の図書館',
        authors: ['Hoshino'],
        pageCount: 48,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '606001',
        title: '[Hoshino] Midnight Library [English] [RJ0606001]',
        language: 'English',
        authors: ['Hoshino'],
        pageCount: 50,
      })
    ),

    // 7. Conflicting RJ codes must never link
    pair(
      'seed:dlsite-conflict-1',
      'conflicting-dlsite-id',
      'different',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0707001',
        title: '放課後の約束',
        authors: ['Tanaka'],
        pageCount: 30,
      }),
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0707002',
        title: '放課後の約束',
        authors: ['Tanaka'],
        pageCount: 30,
      })
    ),

    // 8. E-Hentai version chain
    pair(
      'seed:eh-chain-1',
      'eh-version-chain',
      'same',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '800001',
        title: '[StudioN (Nori)] Starlight Wish [English]',
        language: 'English',
        authors: ['Nori'],
        circle: 'StudioN',
        pageCount: 32,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '800002',
        title: '[StudioN (Nori)] Starlight Wish [English] [Decensored]',
        language: 'English',
        authors: ['Nori'],
        circle: 'StudioN',
        parentGid: '800001',
        firstGid: '800001',
        pageCount: 32,
      })
    ),

    // 9. Compilation vs single chapter
    pair(
      'seed:compilation-1',
      'compilation-vs-chapter',
      'different',
      makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ0909001',
        title: '学園DAYS 総集編',
        authors: ['Yuki'],
        pageCount: 180,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '909001',
        title: '[Yuki] 学園DAYS 1',
        language: 'Japanese',
        authors: ['Yuki'],
        pageCount: 30,
      })
    ),

    // 10. Short/ambiguous titles with distinct creators
    pair(
      'seed:short-1',
      'short-ambiguous-title',
      'different',
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '101001',
        title: '[AuthorOne] Milk',
        language: 'English',
        authors: ['AuthorOne'],
        pageCount: 20,
      }),
      makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '101002',
        title: '[AuthorTwo] Milk',
        language: 'English',
        authors: ['AuthorTwo'],
        pageCount: 20,
      })
    ),
  ];
}

/**
 * Loads a JSON labeled corpus file from disk if it exists.
 */
export function loadLabeledCorpusFile(filePath: string): LabeledCorpusFile | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as LabeledCorpusFile;
    if (!parsed || !Array.isArray(parsed.pairs)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Saves a labeled corpus JSON file atomically.
 */
export function saveLabeledCorpusFile(filePath: string, corpus: LabeledCorpusFile): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(corpus, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}
