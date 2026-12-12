import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixtureEdition } from '../eval/labels.ts';
import {
  filterSupersededEditions,
  linkEditionsIntoSeries,
  scoreSameWork,
} from '../modules/compiler/linker.ts';
import type { Edition } from '../modules/compiler/types.ts';

interface AdversarialCase {
  name: string;
  a: Edition;
  b: Edition;
  expected: 'same' | 'different';
}

describe('Workstream A3 — Adversarial & Golden Linker Fixture Suite (12 Failure Classes)', () => {
  // 1. Shared-prefix distinct works
  describe('Class 1: Shared-prefix distinct works', () => {
    const cases: AdversarialCase[] = [
      {
        name: 'JP shared prefix with longer distinct sequel/spin-off title',
        a: makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ100001',
          title: '夏休みの秘密',
          authors: ['Minamoto'],
          pageCount: 32,
        }),
        b: makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ100002',
          title: '夏休みの秘密基地で見た不思議な夢',
          authors: ['Minamoto'],
          pageCount: 44,
        }),
        expected: 'different',
      },
      {
        name: 'English shared prefix with distinct subtitle',
        a: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '110001',
          title: '[CircleA (ArtistX)] Midnight Café',
          language: 'English',
          authors: ['ArtistX'],
          circle: 'CircleA',
          pageCount: 28,
        }),
        b: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '110002',
          title: '[CircleA (ArtistX)] Midnight Café After Hours Special',
          language: 'English',
          authors: ['ArtistX'],
          circle: 'CircleA',
          pageCount: 54,
        }),
        expected: 'different',
      },
      {
        name: 'Short prefix title vs longer compound title by same author',
        a: makeFixtureEdition({
          source: 'nhentai',
          sourceId: '110003',
          title: '[Kaze] Rain',
          language: 'English',
          authors: ['Kaze'],
          pageCount: 20,
        }),
        b: makeFixtureEdition({
          source: 'nhentai',
          sourceId: '110004',
          title: '[Kaze] Rainbow Over Summer Station',
          language: 'English',
          authors: ['Kaze'],
          pageCount: 36,
        }),
        expected: 'different',
      },
    ];

    for (const c of cases) {
      it(c.name, () => {
        const ev = scoreSameWork(c.a, c.b);
        assert.equal(ev.linked && !ev.cannotLink, false, `Unexpected merge: score=${ev.score} [${ev.reasons.join(', ')}]`);
      });
    }
  });

  // 2. Volume vs chapter confusion
  describe('Class 2: Volume vs chapter confusion', () => {
    const cases: AdversarialCase[] = [
      {
        name: 'Ch. 1 vs Ch. 2 must never link as same work',
        a: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '120001',
          title: '[ArtistB] Crimson Garden Ch. 1',
          language: 'English',
          authors: ['ArtistB'],
        }),
        b: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '120002',
          title: '[ArtistB] Crimson Garden Ch. 2',
          language: 'English',
          authors: ['ArtistB'],
        }),
        expected: 'different',
      },
      {
        name: 'Ch. 1-5 range vs Ch. 1 single chapter must not merge as same work',
        a: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '120003',
          title: '[ArtistB] Crimson Garden Ch. 1-5',
          language: 'Japanese',
          authors: ['ArtistB'],
          pageCount: 120,
        }),
        b: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '120004',
          title: '[ArtistB] Crimson Garden Ch. 1',
          language: 'Japanese',
          authors: ['ArtistB'],
          pageCount: 24,
        }),
        expected: 'different',
      },
      {
        name: 'Same chapter across two languages links cleanly',
        a: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '120005',
          title: '[ArtistB] Crimson Garden Ch. 3',
          language: 'Japanese',
          authors: ['ArtistB'],
          pageCount: 26,
        }),
        b: makeFixtureEdition({
          source: 'nhentai',
          sourceId: '120006',
          title: '[ArtistB] Crimson Garden Ch. 3 [English]',
          language: 'English',
          authors: ['ArtistB'],
          pageCount: 26,
        }),
        expected: 'same',
      },
    ];

    for (const c of cases) {
      it(c.name, () => {
        const ev = scoreSameWork(c.a, c.b);
        assert.equal(ev.linked && !ev.cannotLink, c.expected === 'same');
      });
    }
  });

  // 3. Decorative chars & full-width/half-width variants
  describe('Class 3: Decorative chars & width variants', () => {
    const cases: AdversarialCase[] = [
      {
        name: 'Heart and wave-dash decorations match ASCII punctuation variant',
        a: makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ130001',
          title: '放課後レッスン♡〜秘密の補習〜！',
          authors: ['Sakura'],
          pageCount: 36,
        }),
        b: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '130001',
          title: '[Sakura] Houkago Lesson',
          titleNative: '[Sakura] 放課後レッスン ~秘密の補習~',
          language: 'English',
          authors: ['Sakura'],
          pageCount: 38,
        }),
        expected: 'same',
      },
      {
        name: 'Full-width Latin/digits match half-width Latin/digits',
        a: makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ130002',
          title: 'ＡＦＴＥＲ　ＳＣＨＯＯＬ　ＤＡＹＳ　１',
          authors: ['Mori'],
          pageCount: 28,
        }),
        b: makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '130002',
          title: '[Mori] AFTER SCHOOL DAYS 1 [English]',
          language: 'English',
          authors: ['Mori'],
          pageCount: 28,
        }),
        expected: 'same',
      },
      {
        name: 'Star/exclamation decorations do not break matching',
        a: makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ130003',
          title: '★キラキラ夏の思い出☆！！',
          authors: ['Hana'],
          pageCount: 30,
        }),
        b: makeFixtureEdition({
          source: 'nhentai',
          sourceId: '130003',
          title: '[Hana] キラキラ夏の思い出',
          language: 'Japanese',
          authors: ['Hana'],
          pageCount: 30,
        }),
        expected: 'same',
      },
    ];

    for (const c of cases) {
      it(c.name, () => {
        const ev = scoreSameWork(c.a, c.b);
        assert.equal(ev.linked && !ev.cannotLink, true, `Expected link: score=${ev.score} [${ev.reasons.join(', ')}]`);
      });
    }
  });

  // 4. Same title, different creators
  describe('Class 4: Same title, different creator/circle', () => {
    const pairs: Array<[string, Edition, Edition]> = [
      [
        'Distinct English creators with identical generic title',
        makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '140001',
          title: '[AlphaCircle (Alice)] First Love',
          language: 'English',
          authors: ['Alice'],
          circle: 'AlphaCircle',
        }),
        makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '140002',
          title: '[BetaCircle (Bob)] First Love',
          language: 'English',
          authors: ['Bob'],
          circle: 'BetaCircle',
        }),
      ],
      [
        'Distinct JP circles with identical short title',
        makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ140001',
          title: '夏の終わり',
          authors: ['Sato'],
          circle: 'SatoWorks',
        }),
        makeFixtureEdition({
          source: 'dlsite',
          sourceId: 'RJ140002',
          title: '夏の終わり',
          authors: ['Suzuki'],
          circle: 'SuzukiLab',
        }),
      ],
      [
        'Distinct artists on nhentai vs e-hentai with identical parody title',
        makeFixtureEdition({
          source: 'nhentai',
          sourceId: '140003',
          title: '[ArtistRed] Secret Beach',
          language: 'English',
          authors: ['ArtistRed'],
          parodies: ['original'],
        }),
        makeFixtureEdition({
          source: 'e-hentai',
          sourceId: '140004',
          title: '[ArtistBlue] Secret Beach',
          language: 'English',
          authors: ['ArtistBlue'],
          parodies: ['original'],
        }),
      ],
    ];

    for (const [name, a, b] of pairs) {
      it(name, () => {
        const ev = scoreSameWork(a, b);
        assert.equal(ev.linked && !ev.cannotLink, false, `Wrong merge across creators: score=${ev.score}`);
      });
    }
  });

  // 5. Japanese <-> romaji / katakana transliteration
  describe('Class 5: Japanese <-> romaji / katakana corroboration', () => {
    it('matches identical kana title with explicit JP native title carried on EH listing', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ150001',
        title: 'なつやすみのひみつ',
        authors: ['Minamoto'],
        pageCount: 34,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '150001',
        title: '[Minamoto] Natsuyasumi no Himitsu [English]',
        titleNative: '[Minamoto] なつやすみのひみつ',
        language: 'English',
        authors: ['Minamoto'],
        pageCount: 34,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('uses kana->romaji corroboration with creator + page count when native title absent', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ150002',
        title: 'さくらびより',
        authors: ['Haru'],
        circle: 'HaruStudio',
        pageCount: 32,
        releaseDate: '2024-04-01',
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '150002',
        title: '[HaruStudio (Haru)] Sakura Biyori [English]',
        language: 'English',
        authors: ['Haru'],
        circle: 'HaruStudio',
        pageCount: 32,
        releaseDate: '2024-04-05',
      });
      const ev = scoreSameWork(a, b);
      assert.ok(ev.score > 0.4, `Expected positive corroboration score, got ${ev.score}`);
    });

    it('never merges unrelated romaji titles just because creator matches', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ150003',
        title: 'あきぞらのうた',
        authors: ['Haru'],
        pageCount: 32,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '150003',
        title: '[Haru] Fuyu no Kiseki [English]',
        language: 'English',
        authors: ['Haru'],
        pageCount: 32,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });
  });

  // 6. Cross-language translations
  describe('Class 6: Translations across EN/JP/CN/KR', () => {
    const langs = ['English', 'Chinese', 'Korean'] as const;
    for (const lang of langs) {
      it(`links JP DLsite original with ${lang} translation carrying native title`, () => {
        const orig = makeFixtureEdition({
          source: 'dlsite',
          sourceId: `RJ16000${lang.length}`,
          title: '放課後の秘密教室',
          authors: ['Kuroda'],
          circle: 'KuroLab',
          pageCount: 40,
          releaseDate: '2024-06-01',
        });
        const tl = makeFixtureEdition({
          source: 'e-hentai',
          sourceId: `16000${lang.length}`,
          title: `[KuroLab (Kuroda)] Houkago no Himitsu Kyoushitsu [${lang}]`,
          titleNative: `[KuroLab (Kuroda)] 放課後の秘密教室 [${lang}]`,
          language: lang,
          authors: ['Kuroda'],
          circle: 'KuroLab',
          pageCount: 42,
          releaseDate: '2024-06-05',
        });
        const ev = scoreSameWork(orig, tl);
        assert.equal(ev.linked && !ev.cannotLink, true);
      });
    }
  });

  // 7. Compilations vs individual chapters
  describe('Class 7: Compilations / soushuuhen vs single chapters', () => {
    const compTitles = [
      '学園DAYS 総集編',
      '[Yuki] Gakuen DAYS Complete Edition',
      '[Yuki] Gakuen DAYS Omnibus 1-4',
    ];
    compTitles.forEach((title, idx) => {
      it(`keeps compilation "${title}" separate from chapter 1`, () => {
        const comp = makeFixtureEdition({
          source: 'e-hentai',
          sourceId: `17010${idx}`,
          title,
          authors: ['Yuki'],
          pageCount: 180,
        });
        const ch1 = makeFixtureEdition({
          source: 'e-hentai',
          sourceId: `17020${idx}`,
          title: '[Yuki] Gakuen DAYS Ch. 1',
          titleNative: '[Yuki] 学園DAYS 1',
          authors: ['Yuki'],
          pageCount: 28,
        });
        const ev = scoreSameWork(comp, ch1);
        assert.equal(ev.linked && !ev.cannotLink, false);
      });
    });
  });

  // 8. E-Hentai version chains
  describe('Class 8: E-Hentai version chains', () => {
    it('links parentGid child gallery to its parent', () => {
      const parent = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180001',
        title: '[Nori] Starlight Wish [English]',
        language: 'English',
        authors: ['Nori'],
      });
      const child = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180002',
        title: '[Nori] Starlight Wish [English] [Decensored]',
        language: 'English',
        authors: ['Nori'],
        parentGid: '180001',
        firstGid: '180001',
      });
      const ev = scoreSameWork(parent, child);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('drops superseded older gallery when newer version exists in chain', () => {
      const older = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180010',
        title: '[Nori] Moonlit Path v1 [English]',
        language: 'English',
        authors: ['Nori'],
        currentGid: '180011',
      });
      const newer = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180011',
        title: '[Nori] Moonlit Path v2 [English]',
        language: 'English',
        authors: ['Nori'],
        parentGid: '180010',
        firstGid: '180010',
      });
      const filtered = filterSupersededEditions([older, newer]);
      assert.equal(filtered.droppedCount, 1);
      assert.equal(filtered.kept.length, 1);
      assert.equal(filtered.kept[0].sourceId, '180011');
    });

    it('drops expunged gallery when non-expunged sibling exists', () => {
      const expunged = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180020',
        title: '[Nori] Solar Flare [English]',
        language: 'English',
        authors: ['Nori'],
        expunged: true,
      });
      const active = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '180021',
        title: '[Nori] Solar Flare [English]',
        language: 'English',
        authors: ['Nori'],
        parentGid: '180020',
      });
      const filtered = filterSupersededEditions([expunged, active]);
      assert.equal(filtered.kept.some((e) => e.sourceId === '180021'), true);
      assert.equal(filtered.kept.some((e) => e.sourceId === '180020'), false);
    });
  });

  // 9. Page-count traps
  describe('Class 9: Page-count traps', () => {
    it('tolerates small credit/cover page delta (+/- 3 pages) for same work', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ190001',
        title: '星空のカフェテリア',
        authors: ['Sora'],
        pageCount: 30,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '190001',
        title: '[Sora] Hoshizora no Cafeteria [English]',
        titleNative: '[Sora] 星空のカフェテリア',
        language: 'English',
        authors: ['Sora'],
        pageCount: 33,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('does not link unrelated works purely because page counts match', () => {
      const a = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '190002',
        title: '[Sora] Winter Train',
        language: 'English',
        authors: ['Sora'],
        pageCount: 32,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '190003',
        title: '[Sora] Summer Festival',
        language: 'English',
        authors: ['Sora'],
        pageCount: 32,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });

    it('penalizes huge page count discrepancy (24p single vs 220p anthology)', () => {
      const a = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '190004',
        title: '[Sora] Evening Sketchbook',
        language: 'Japanese',
        authors: ['Sora'],
        pageCount: 24,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '190005',
        title: '[Sora] Evening Sketchbook Anthology',
        language: 'Japanese',
        authors: ['Sora'],
        pageCount: 220,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });
  });

  // 10. Date traps
  describe('Class 10: Date traps', () => {
    it('links delayed translation uploaded 2 years later when title and creator match', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ200001',
        title: '雪の日の帰り道',
        authors: ['Aoi'],
        releaseDate: '2022-12-20',
        pageCount: 36,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '200001',
        title: '[Aoi] Yuki no Hi no Kaerimichi [English]',
        titleNative: '[Aoi] 雪の日の帰り道',
        language: 'English',
        authors: ['Aoi'],
        releaseDate: '2024-11-10',
        pageCount: 37,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('does not link two distinct works released on the exact same Comiket day', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ200002',
        title: '青い海と白い雲',
        authors: ['Aoi'],
        releaseDate: '2024-08-12',
        pageCount: 28,
      });
      const b = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ200003',
        title: '赤い夕焼けの校舎',
        authors: ['Aoi'],
        releaseDate: '2024-08-12',
        pageCount: 28,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });

    it('handles missing release dates gracefully without false linking', () => {
      const a = makeFixtureEdition({
        source: 'nhentai',
        sourceId: '200004',
        title: '[Aoi] Clockwork Tower',
        authors: ['Aoi'],
      });
      const b = makeFixtureEdition({
        source: 'nhentai',
        sourceId: '200005',
        title: '[Aoi] Paper Airplane',
        authors: ['Aoi'],
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });
  });

  // 11. Circle <-> artist alias consistency
  describe('Class 11: Circle <-> artist attribution', () => {
    it('links DLsite circle-only work with EH [Circle (Artist)] edition', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ210001',
        title: '雨の日の図書室',
        circle: 'AtelierMomo',
        authors: ['AtelierMomo'],
        pageCount: 34,
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '210001',
        title: '[AtelierMomo (Momoka)] Ame no Hi no Toshoshitsu [English]',
        titleNative: '[AtelierMomo (Momoka)] 雨の日の図書室',
        language: 'English',
        circle: 'AtelierMomo',
        authors: ['Momoka'],
        pageCount: 35,
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('links embedded RJ code even when circle spelling differs', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ210002',
        title: '夜明けの約束',
        circle: '桃色工房',
        authors: ['桃色工房'],
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '210002',
        title: '[Momoiro Koubou (Momo)] Yoake no Yakusoku [RJ210002]',
        language: 'English',
        circle: 'Momoiro Koubou',
        authors: ['Momo'],
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, true);
    });

    it('keeps works separate when both title and circle/artist differ', () => {
      const a = makeFixtureEdition({
        source: 'dlsite',
        sourceId: 'RJ210003',
        title: '朝の珈琲',
        circle: 'CircleOne',
        authors: ['ArtistOne'],
      });
      const b = makeFixtureEdition({
        source: 'e-hentai',
        sourceId: '210003',
        title: '[CircleTwo (ArtistTwo)] Evening Tea',
        language: 'English',
        circle: 'CircleTwo',
        authors: ['ArtistTwo'],
      });
      const ev = scoreSameWork(a, b);
      assert.equal(ev.linked && !ev.cannotLink, false);
    });
  });

  // 12. Short / ambiguous 1-2 word titles
  describe('Class 12: Short / ambiguous titles', () => {
    const shortWords = ['Milk', 'Home', 'Blue'];
    shortWords.forEach((word, idx) => {
      it(`prevents wrong merge on short ambiguous title "${word}" across distinct creators`, () => {
        const a = makeFixtureEdition({
          source: 'e-hentai',
          sourceId: `22001${idx}`,
          title: `[CreatorA${idx}] ${word}`,
          language: 'English',
          authors: [`CreatorA${idx}`],
        });
        const b = makeFixtureEdition({
          source: 'e-hentai',
          sourceId: `22002${idx}`,
          title: `[CreatorB${idx}] ${word}`,
          language: 'English',
          authors: [`CreatorB${idx}`],
        });
        const compiled = linkEditionsIntoSeries([a, b]);
        assert.equal(compiled.works.length, 2, `Short title "${word}" merged across creators!`);
      });
    });
  });
});
