import test from 'node:test';
import assert from 'node:assert/strict';
import { TitleParser } from '../modules/parsers/TitleParser';
import { PARSER_TEST_CASES } from './parserTestCases';

const parser = new TitleParser();

test('parses standard Comiket doujinshi filename with RJ code', () => {
  const res = parser.parse('(C98) [Alice no Takarabako (Alice)] Fubinna Elf [English] [RJ298412].cbz');
  assert.equal(res.event, 'C98');
  assert.equal(res.circle, 'Alice no Takarabako');
  assert.equal(res.artist, 'Alice');
  assert.equal(res.cleanTitle, 'Fubinna Elf');
  assert.equal(res.language, 'English');
  assert.equal(res.workCode, 'RJ298412');
});

test('parses full-width Japanese brackets and trailing parody', () => {
  const res = parser.parse('（C102）【サークル名（作家名）】テストタイトル (オリジナル) 【DL版】.zip');
  assert.equal(res.event, 'C102');
  assert.equal(res.circle, 'サークル名');
  assert.equal(res.artist, '作家名');
  assert.equal(res.cleanTitle, 'テストタイトル');
  assert.equal(res.parodyHint, 'オリジナル');
  assert.deepEqual(res.flags, ['DL版']);
});

test('parses file path with standalone artist and no RJ code', () => {
  const res = parser.parse('/downloads/manga/[ArtistOnly] Midnight Shrine [Decensored].cbz');
  assert.equal(res.circle, undefined);
  assert.equal(res.artist, 'ArtistOnly');
  assert.equal(res.cleanTitle, 'Midnight Shrine');
  assert.deepEqual(res.flags, ['Decensored']);
  assert.equal(res.workCode, undefined);
});

for (const tc of PARSER_TEST_CASES) {
  test(`parses ${tc.name.toLowerCase()}`, () => {
    const res = parser.parse(tc.input);
    for (const [key, expectedVal] of Object.entries(tc.expected)) {
      const actualVal = res[key as keyof typeof res];
      if (Array.isArray(expectedVal)) {
        assert.deepEqual(actualVal, expectedVal);
      } else {
        assert.equal(actualVal, expectedVal);
      }
    }
  });
}
