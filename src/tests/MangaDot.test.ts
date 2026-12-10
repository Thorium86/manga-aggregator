import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanonicalMetadata } from '../core/types';
import {
  MANGADOT_ALLOWED_TAGS,
  MANGADOT_BASE_GENRES,
  buildAllowedSourcesBlock,
  buildFormattedDescription,
  buildMangaDotDraftFromMetadata,
  buildMangaDotFormFields,
  buildMihonNamespacedTagsTable,
  createBlankMangaDotDraft,
  filterMangaDotTags,
  sanitizeAllowlistedGenres,
} from '../modules/publishers/MangaDotTagMapper';
import { MangaDotClient } from '../modules/publishers/MangaDotClient';

test('MANGADOT_ALLOWED_TAGS contains the exact 99 allowlisted tags with canonical spelling', () => {
  assert.equal(MANGADOT_ALLOWED_TAGS.length, 99);
  assert.equal(new Set(MANGADOT_ALLOWED_TAGS).size, 99);

  // Verify exact MangaDot spellings/casing are preserved verbatim
  for (const exactTag of [
    'Adult',
    'Hentai',
    'Doujinshi',
    'MILF',
    'BDSM',
    'futunari',
    'futanari on male',
    'playboy',
    'uncensored',
    'Seinin',
    'One Shot',
    'Medieval Area',
    'Zombies',
  ]) {
    assert.ok(MANGADOT_ALLOWED_TAGS.includes(exactTag), `Expected allowlist to include "${exactTag}"`);
  }
});

test('filterMangaDotTags matches case-insensitively, maps safe synonyms, drops noise, and guarantees base genres first', () => {
  const result = filterMangaDotTags([
    'milf',
    'gyaru',
    'UNCENSORED',
    'PLAYBOY',
    'futanari',
    'one-shot',
    'magical girl',
    'seinen',
    'monster',
    'latest',
    'bookmarks',
    'sole female',
    'mosaic censorship',
  ]);

  assert.deepEqual(result.matched.slice(0, 3), [...MANGADOT_BASE_GENRES]);
  assert.ok(result.matched.includes('MILF'));
  assert.ok(result.matched.includes('Gyaru'));
  assert.ok(result.matched.includes('uncensored'));
  assert.ok(result.matched.includes('playboy'));
  assert.ok(result.matched.includes('futunari'));
  assert.ok(result.matched.includes('One Shot'));
  assert.ok(result.matched.includes('Magical Girls'));
  assert.ok(result.matched.includes('Seinin'));
  assert.ok(result.matched.includes('Monsters'));

  // Every matched tag must be strictly in the 99-tag allowlist
  for (const tag of result.matched) {
    assert.ok(MANGADOT_ALLOWED_TAGS.includes(tag), `Matched tag "${tag}" is not in allowlist`);
  }

  // Noise tokens must neither match nor appear as unmatched
  assert.ok(!result.unmatched.includes('latest'));
  assert.ok(!result.unmatched.includes('bookmarks'));

  // Non-allowlisted tags are reported transparently
  assert.deepEqual(result.unmatched, ['sole female', 'mosaic censorship']);

  // Synonym hits recorded accurately
  assert.ok(result.aliasHits.some((h) => h.from === 'futanari' && h.to === 'futunari'));
  assert.ok(result.aliasHits.some((h) => h.from === 'one-shot' && h.to === 'One Shot'));
  assert.ok(result.aliasHits.some((h) => h.from === 'seinen' && h.to === 'Seinin'));
});

test('filterMangaDotTags omits Adult/Hentai/Doujinshi prefix when isHentaiEntry is false', () => {
  const result = filterMangaDotTags(['school life', 'Vampire', 'custom unknown'], {
    isHentaiEntry: false,
  });

  assert.deepEqual(result.matched, ['School', 'Vampires']);
  assert.deepEqual(result.unmatched, ['custom unknown']);
});

test('sanitizeAllowlistedGenres canonicalizes valid tags and isolates invalid entries', () => {
  const result = sanitizeAllowlistedGenres(['adult', 'MILF', 'milf', 'not-a-real-tag', 'yuri']);
  assert.deepEqual(result.valid, ['Adult', 'MILF', 'Yuri']);
  assert.deepEqual(result.invalid, ['not-a-real-tag']);
});

test('buildMangaDotDraftFromMetadata and buildMangaDotFormFields serialize manual entry payload accurately', () => {
  const sampleMetadata: CanonicalMetadata = {
    status: 'matched',
    parseContext: {
      rawInput: '[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]',
      artist: 'Minamoto',
      cleanTitle: 'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta',
      flags: ['Digital'],
    },
    identifiers: {
      dlsiteId: 'BJ01067399',
      ehGalleryId: '4117167',
      ehGalleryToken: '74486f0b1e',
    },
    title: {
      display: '妻に黙って即売会に行くんじゃなかった',
      native: '妻に黙って即売会に行くんじゃなかった',
      english: "I Shouldn't Have Gone to the Event Without Telling My Wife",
    },
    creators: {
      circle: 'Minamoto Circle',
      artists: ['Minamoto'],
    },
    description: {
      native: '日本語のあらすじ',
      english: 'English synopsis for MangaDot.',
    },
    releaseDate: '2025-10-01',
    ageRating: 'R18',
    coverUrl: 'https://img.dlsite.jp/sample.jpg',
    taxonomies: {
      tags: ['Adult', 'Hentai', 'Doujinshi', 'milf', 'gyaru', 'sole female'],
      namespacedTags: {
        male: [],
        female: ['milf', 'gyaru', 'sole female'],
        mixed: [],
        other: [],
      },
      nativeTags: ['人妻'],
      parodies: [],
    },
    sourceUrls: [
      {
        source: 'dlsite',
        url: 'https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
      },
    ],
    series: {
      chapters: [],
      relatedWorks: [],
    },
    sourcerResponses: [],
    errors: [],
  };

  const { draft, tagReport } = buildMangaDotDraftFromMetadata(sampleMetadata);

  assert.equal(draft.title, "I Shouldn't Have Gone to the Event Without Telling My Wife");
  assert.deepEqual(draft.alt_titles, [
    '妻に黙って即売会に行くんじゃなかった',
    'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta',
  ]);
  assert.equal(draft.authors, 'Minamoto');
  assert.equal(draft.artists, 'Minamoto');
  const expectedDescription = [
    'English synopsis for MangaDot.',
    'Sources:\n- DLsite: https://www.dlsite.com/books/work/=/product_id/BJ01067399.html',
    '| Category | Genre |\n| --- | --- |\n| Female | milf, gyaru, sole female |',
  ].join('\n\n');
  assert.equal(draft.description, expectedDescription);
  assert.equal(draft.status, 'Completed');
  assert.equal(draft.country_of_origin, 'JP');
  assert.equal(draft.scanlator, '');
  assert.equal(draft.mangabaka_id, '');
  assert.equal(draft.anilist_id, '');
  assert.equal(draft.mangaupdates_id, '');
  assert.deepEqual(draft.genres, ['Adult', 'Hentai', 'Doujinshi', 'MILF', 'Gyaru']);
  assert.deepEqual(tagReport.unmatched, ['sole female']);

  const fields = buildMangaDotFormFields(draft);
  assert.equal(fields.description, expectedDescription);
  assert.equal(fields.description.includes('\r'), false, 'Description must strictly use LF newlines');
  assert.ok(
    JSON.stringify(fields).includes('\\n| Category | Genre |\\n| --- | --- |\\n| Female | milf, gyaru, sole female |'),
    'JSON serialization must encode Mihon table line breaks as \\n'
  );
  assert.equal(fields.genres, JSON.stringify(['Adult', 'Hentai', 'Doujinshi', 'MILF', 'Gyaru']));
  assert.equal(
    fields.alt_titles,
    JSON.stringify([
      '妻に黙って即売会に行くんじゃなかった',
      'Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta',
    ])
  );
  assert.equal('scanlator' in fields, false, 'Blank scanlator should not be sent');
  assert.equal('mangabaka_id' in fields, false, 'Blank mangabaka_id should not be sent');
  assert.equal('anilist_id' in fields, false, 'Blank anilist_id should not be sent');
  assert.equal('mangaupdates_id' in fields, false, 'Blank mangaupdates_id should not be sent');
});

test('buildFormattedDescription filters sources strictly to DLsite and E-Hentai and formats Mihon namespaced tag table with LF newlines', () => {
  const sources = [
    { source: 'dlsite', url: 'https://www.dlsite.com/maniax/work/=/product_id/RJ999001.html' },
    { source: 'e-hentai', url: 'https://e-hentai.org/g/4117167/74486f0b1e/' },
    { source: 'mangaupdates', url: 'https://www.mangaupdates.com/series/njeqwry/sample' },
    { source: 'nhentai', url: 'https://nhentai.net/g/555111/' },
    { source: 'mangadex', url: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92' },
  ];

  const sourcesBlock = buildAllowedSourcesBlock(sources);
  assert.equal(
    sourcesBlock,
    'Sources:\n- DLsite: https://www.dlsite.com/maniax/work/=/product_id/RJ999001.html\n- E-Hentai: https://e-hentai.org/g/4117167/74486f0b1e/'
  );
  assert.equal(sourcesBlock.includes('nhentai'), false);
  assert.equal(sourcesBlock.includes('mangadex'), false);
  assert.equal(sourcesBlock.includes('mangaupdates'), false);

  const table = buildMihonNamespacedTagsTable({
    female: ['milf', 'big breasts', 'milf'],
    male: ['sole male'],
    mixed: ['group', 'a|b'],
    other: ['full color'],
  });
  assert.equal(
    table,
    [
      '| Category | Genre |',
      '| --- | --- |',
      '| Female | milf, big breasts |',
      '| Male | sole male |',
      '| Mixed | group, a/b |',
      '| Other | full color |',
    ].join('\n')
  );

  // Full formatted description with summary
  const full = buildFormattedDescription({
    description: { english: 'Line 1\r\nLine 2' },
    sourceUrls: sources,
    taxonomies: {
      namespacedTags: {
        female: ['milf'],
        male: [],
        mixed: ['ffm threesome'],
        other: ['mosaic censorship'],
      },
    },
  });
  assert.equal(
    full,
    [
      'Line 1\nLine 2',
      'Sources:\n- DLsite: https://www.dlsite.com/maniax/work/=/product_id/RJ999001.html\n- E-Hentai: https://e-hentai.org/g/4117167/74486f0b1e/',
      '| Category | Genre |\n| --- | --- |\n| Female | milf |\n| Mixed | ffm threesome |\n| Other | mosaic censorship |',
    ].join('\n\n')
  );
  assert.equal(full.includes('Male'), false, 'Empty category rows should be omitted');
  assert.equal(full.includes('\r'), false, 'CRLF must be normalized to LF');

  // Missing summary omits summary block cleanly (no leading blank lines)
  const withoutSummary = buildFormattedDescription({
    description: {},
    sourceUrls: [
      { source: 'nhentai', url: 'https://nhentai.net/g/12345/' },
      { source: 'e-hentai', url: 'https://e-hentai.org/g/100/abc/' },
    ],
    taxonomies: {
      namespacedTags: {
        female: ['gyaru'],
        male: [],
        mixed: [],
        other: [],
      },
    },
  });
  assert.equal(
    withoutSummary,
    [
      'Sources:\n- E-Hentai: https://e-hentai.org/g/100/abc/',
      '| Category | Genre |\n| --- | --- |\n| Female | gyaru |',
    ].join('\n\n')
  );

  // buildMangaDotFormFields normalizes CRLF to LF for valid JSON \n encoding
  const fields = buildMangaDotFormFields({
    ...createBlankMangaDotDraft(),
    title: 'CRLF Test',
    description: 'Row 1\r\n| Category | Genre |\r\n| --- | --- |\r\n| Female | milf |',
  });
  assert.equal(
    fields.description,
    'Row 1\n| Category | Genre |\n| --- | --- |\n| Female | milf |'
  );
  assert.ok(
    JSON.stringify({ description: fields.description }).includes(
      'Row 1\\n| Category | Genre |\\n| --- | --- |\\n| Female | milf |'
    )
  );
});

test('MangaDotClient.validateDraft enforces required title, allowlisted genres, and safe URLs', () => {
  const client = new MangaDotClient();
  const base = createBlankMangaDotDraft();

  assert.match(client.validateDraft(base) ?? '', /Title is required/i);

  const withTitle = { ...base, title: 'Sample Entry' };
  assert.equal(client.validateDraft(withTitle), null);

  assert.match(
    client.validateDraft({ ...withTitle, genres: ['Adult', 'NotInAllowlist'] }) ?? '',
    /Unsupported MangaDot tags/i
  );

  assert.match(
    client.validateDraft({ ...withTitle, source_url: 'javascript:alert(1)' }) ?? '',
    /valid http or https URL/i
  );

  assert.match(
    client.validateDraft({ ...withTitle, anilist_id: 'bad id / ..' }) ?? '',
    /invalid characters/i
  );
});

test('MangaDotClient.createEntry returns 503 when server credentials are missing and rejects untrusted cover hosts', async () => {
  const prevToken = process.env.MANGADOT_UPLOAD_TOKEN;
  const prevCookies = process.env.MANGADOT_COOKIES;

  try {
    delete process.env.MANGADOT_UPLOAD_TOKEN;
    delete process.env.MANGADOT_COOKIES;

    const client = new MangaDotClient();
    const status = client.getStatus();
    assert.equal(status.configured, false);
    assert.equal(status.authMode, 'none');
    assert.equal(status.allowedTagsCount, 99);

    const draft = {
      ...createBlankMangaDotDraft(),
      title: 'Test Entry',
      coverUrl: 'https://img.dlsite.jp/sample.jpg',
    };

    const unconfigured = await client.createEntry(draft);
    assert.equal(unconfigured.ok, false);
    assert.equal(unconfigured.statusCode, 503);
    assert.match(unconfigured.error ?? '', /MANGADOT_UPLOAD_TOKEN/i);

    // With a token set, untrusted cover hosts must be rejected before any outbound request
    process.env.MANGADOT_UPLOAD_TOKEN = 'test-token-placeholder';
    const untrustedCover = await client.createEntry({
      ...draft,
      coverUrl: 'https://127.0.0.1/internal.jpg',
    });
    assert.equal(untrustedCover.ok, false);
    assert.equal(untrustedCover.statusCode, 400);
    assert.match(untrustedCover.error ?? '', /allowlist/i);
  } finally {
    if (prevToken === undefined) {
      delete process.env.MANGADOT_UPLOAD_TOKEN;
    } else {
      process.env.MANGADOT_UPLOAD_TOKEN = prevToken;
    }
    if (prevCookies === undefined) {
      delete process.env.MANGADOT_COOKIES;
    } else {
      process.env.MANGADOT_COOKIES = prevCookies;
    }
  }
});
