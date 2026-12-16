import assert from 'node:assert/strict';
import test from 'node:test';
import { searchMetadata } from '../server/metadata.js';

const title = 'Bye Bye Bye';
const artist = 'Lovestoned';
const album = 'Rising Love';
const isrc = 'DEUM70903334';
const editions = [
  { track: 6488406, album: 597835, number: 4, total: 12, date: '2010-04-21', upc: '602527338408' },
  { track: 4232339, album: 394013, number: 3, total: 13, date: '2010-06-18', upc: '602527192406' },
];

function trackFor(edition) {
  return {
    id: edition.track, title, artist: { name: artist }, isrc, duration: 201, track_position: edition.number,
    album: { title: album, id: edition.album, md5_image: '40ca35fba1d120ace6f9c86b3072ecfa' },
  };
}

let now = Date.now();
test.beforeEach(t => {
  t.mock.method(Date, 'now', () => now += 1000);
  const original = process.env;
  process.env = { ...original, SOUNDCHARTS_CLIENT_ID: '', LASTFM_API_KEY: '', BRAVE_SEARCH_API_KEY: '' };
  t.after(() => { process.env = original; });
});

function mockCatalogs(t, { hits = editions, apple = [], recordings = [], omitTotal = false, soundcharts, respond } = {}) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname } = new URL(url);
    requests.push(hostname + pathname);
    const override = respond?.(pathname, hostname);
    if (override) return override;
    if (hostname === 'musicbrainz.org') return Response.json({ recordings });
    if (hostname === 'itunes.apple.com') return Response.json({ results: apple });
    if (soundcharts && hostname === 'account.soundcharts.com') {
      return Response.json({ access_token: 'mock-token', expires_in: 300 });
    }
    if (soundcharts && hostname === 'customer.api.soundcharts.com') {
      return Response.json(pathname.includes('/search/') ? { items: [soundcharts] } : { object: soundcharts });
    }
    if (hostname === 'api.deezer.com') {
      if (pathname === '/search') return Response.json({ data: hits.map(trackFor) });
      if (pathname === '/search/album') return Response.json({ data: [{ id: editions[0].album, title: album }] });
      if (pathname === '/track/isrc:' + isrc) return Response.json(trackFor(editions[0]));
      for (const e of editions) {
        if (pathname === '/track/' + e.track) return Response.json(trackFor(e));
        if (pathname === '/album/' + e.album || pathname === '/album/upc:' + e.upc) {
          const track = trackFor(e);
          return Response.json({
            id: e.album, title: album, artist: track.artist, label: 'Polydor', release_date: e.date, upc: e.upc,
            nb_tracks: omitTotal && e === editions[0] ? undefined : e.total,
            tracks: { data: [{ ...track, title: 'Other song' }, track] },
          });
        }
      }
    }
    return new Response(null, { status: 404 });
  });
  return requests;
}

test('Lovestoned keeps both Deezer editions in either order and never invents a track total', async t => {
  const hits = [...editions];
  mockCatalogs(t, { hits, omitTotal: true });
  for (let i = 0; i < 2; i++) {
    const matches = await searchMetadata(title, artist, { duration: 201 });
    assert.equal(matches.length, 2);
    assert.ok(matches[0].score >= matches[1].score);
    const [nordic, german] = [...matches].sort((a, b) => a.date.localeCompare(b.date));
    assert.deepEqual([nordic.track, nordic.trackCount, nordic.barcode], [4, undefined, editions[0].upc]);
    assert.deepEqual([german.track, german.trackCount, german.barcode], [3, 13, editions[1].upc]);
    assert.equal(nordic.isrc, german.isrc);
    hits.reverse();
  }
});

test('a Soundcharts recording code can fill the Lovestoned search gap without an album hint', async t => {
  process.env.SOUNDCHARTS_CLIENT_ID = 'test-client';
  process.env.SOUNDCHARTS_CLIENT_SECRET = 'test-secret';
  const requests = mockCatalogs(t, {
    hits: [], soundcharts: {
      uuid: '11e8411b-e05c-9168-9aae-aa1c026db3d8', name: title, mainArtists: [{ name: artist }],
      isrcs: [{ value: isrc }], languageCode: 'eng', duration: 201,
    },
  });
  const matches = await searchMetadata(title, artist);
  assert.equal(matches.length, 1);
  assert.ok(requests.includes('api.deezer.com/track/isrc:' + isrc));
  assert.deepEqual([matches[0].album, matches[0].track, matches[0].trackCount], [album, 4, 12]);
  assert.equal(matches[0].language, 'eng');
  assert.equal(matches[0].origins.language, 'Soundcharts');
  assert.deepEqual(matches[0].options.isrc.map(o => o.source), ['Deezer', 'Soundcharts']);
});

test('direct track, ISRC, album and barcode lookups pin the requested edition', async t => {
  const requests = mockCatalogs(t, {
    apple: [{ trackName: title, artistName: artist, collectionName: album, trackNumber: 2, trackCount: 15 }],
  });
  for (const [identifier, edition, requestedTitle] of [
    ['DE-UM7-09-03334', editions[0], 'Wrong title'],
    ['https://www.deezer.com/en/track/4232339?ref=test', editions[1], 'Another title'],
    ['https://deezer.com/album/394013', editions[1], title],
    ['602527338408', editions[0], title],
  ]) {
    const matches = await searchMetadata(requestedTitle, artist, { identifier });
    assert.equal(matches.length, 1);
    const [match] = matches;
    assert.deepEqual([match.title, match.track, match.trackCount, match.date, match.isrc, match.duration],
      [title, edition.number, edition.total, edition.date, isrc, 201]);
  }
  assert.ok(!requests.includes('api.deezer.com/search'));
  assert.ok(requests.includes('api.deezer.com/track/isrc:' + isrc));
  assert.ok(requests.includes('api.deezer.com/album/upc:602527338408'));
  const length = requests.length;
  await assert.rejects(searchMetadata(title, artist, { identifier: 'https://untrusted.example/track/4232339' }), /valid/);
  assert.equal(requests.length, length);
});

test('an album hint can find a Deezer track when both text searches miss', async t => {
  const requests = mockCatalogs(t, {
    hits: [], apple: [{ trackName: title, artistName: artist, collectionName: album, primaryGenreName: 'Pop',
      releaseDate: editions[0].date, trackTimeMillis: 201200 }],
  });
  const matches = await searchMetadata(title, artist, { videoDetails: { title, artist } });
  assert.equal(matches.length, 1);
  assert.ok(requests.includes('api.deezer.com/search/album'));
  assert.deepEqual(matches[0].sources.slice().sort(), ['Deezer', 'YouTube', 'iTunes']);
  assert.equal(matches[0].genre, 'Pop');
  assert.equal(matches[0].track, 4);
  assert.equal(matches[0].label, 'Polydor');
  assert.equal(matches[0].duration, 201);
});

test('MusicBrainz contributes on strong Deezer hits and only to a compatible edition', async t => {
  const requests = mockCatalogs(t, {
    recordings: [{
      id: 'b0c897e3-e218-4b7b-90b8-0f617e5e5cce', title, isrcs: [isrc], 'artist-credit': [{ name: artist }],
      releases: [{ id: 'e8e33175-b2e2-414c-8d89-962205a0d809', title: album, date: editions[1].date }],
    }],
  });
  const matches = await searchMetadata(title, artist, { priorities: { metadata: ['MusicBrainz'] } });
  assert.equal(matches.length, 2);
  assert.ok(requests.includes('musicbrainz.org/ws/2/recording/'));
  assert.equal(matches.find(m => m.track === 3).origins.title, 'MusicBrainz');
  assert.deepEqual(matches.find(m => m.track === 4).sources, ['Deezer']);
  assert.ok(!requests.includes('api.deezer.com/track/isrc:' + isrc));
});

test('a confirmed code resolves a text miss without providing another vote', async t => {
  const requests = mockCatalogs(t, { hits: [] });
  const matches = await searchMetadata(title, artist, { previousIsrc: isrc });
  assert.ok(requests.includes('api.deezer.com/track/isrc:' + isrc));
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].sources, ['Deezer']);
  assert.deepEqual(matches[0].options.isrc, [{ source: 'Deezer', value: isrc }]);
});

test('a first lookup discovers the exact artist, follows track and album IDs and ranks separate editions', async t => {
  const stages = [];
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/search/artist') return Response.json({ data: [
      { name: 'Lovestoned Covers', id: 11 }, { name: artist, id: 12 },
    ] });
    if (path === '/artist/12/top') return Response.json({ data: [
      { id: 10, title, artist: { id: 11 } }, { id: 11, title: title + ' (Live)', artist: { id: 12 } },
      { id: editions[0].track, title, artist: { id: 12 } },
    ] });
    if (path === '/artist/12/albums') return Response.json({ data: [
      { title: 'Unrelated', id: 402 }, { title: album, id: editions[1].album },
    ] });
  } });
  const matches = await searchMetadata(title, artist, { videoHints: { album, title, artist }, onDiscovery: s => stages.push(s) });
  assert.deepEqual(stages, ['searching', 'retrying']);
  assert.deepEqual(matches.map(m => [m.track, m.trackCount, m.deezerTrackId, m.deezerAlbumId]).sort(),
    [[3, 13, '4232339', '394013'], [4, 12, '6488406', '597835']]);
  assert.deepEqual(matches.map(m => m.sources), [['Deezer'], ['Deezer']]);
  assert.ok(!requests.some(p => /artist\/11|track\/1[01]$|album\/402/.test(p)));
  assert.equal(requests.filter(p => p.endsWith('/album/597835')).length, 1);
  assert.equal(requests.filter(p => p.endsWith('/track/6488406')).length, 1);
});

test('artist tracklists work on a first search without any identifier, album hint or API key', async t => {
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/search/artist') return Response.json({ data: [{ name: artist, id: 12 }] });
    if (path === '/artist/12/top') return new Response(null, { status: 503 });
    if (path === '/artist/12/albums') return Response.json({ data: [
      { id: 123, title: 'Not on this one' }, { id: editions[1].album, title: album }, { id: 789, title: 'Limit' },
    ] });
  } });
  const [match] = await searchMetadata(title, artist);
  assert.deepEqual([match.track, match.trackCount], [3, 13]);
  assert.ok(!requests.some(p => p.endsWith('/album/789')));
});

test('hints from different sources share requests, deduplicate codes and never pin a release', async t => {
  process.env.BRAVE_SEARCH_API_KEY = 'test';
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/album/upc:0602527192406') return Response.json({ error: { code: 800, message: 'no data' } });
  } });
  const matches = await searchMetadata(title, artist, {
    previousIdentifiers: [isrc, 'DE-UM7-09-03334', '0602527192406', 'https://deezer.com/album/394013'],
    videoHints: { identifiers: ['602527192406', 'https://deezer.com/us/track/4232339?tracking=yes'] },
  });
  assert.deepEqual(matches.map(m => [m.track, m.trackCount]).sort(), [[3, 13], [4, 12]]);
  for (const path of ['/track/isrc:' + isrc, '/album/upc:0602527192406', '/album/upc:602527192406',
    '/album/394013', '/track/4232339']) {
    assert.equal(requests.filter(p => p.endsWith(path)).length, 1, path);
  }
  assert.ok(!requests.some(p => /brave|search\/artist/.test(p)));
  for (const match of matches) assert.deepEqual(match.options.isrc, [{ source: 'Deezer', value: isrc }]);
});

test('explicit and automatically discovered EAN and UPC lookups try the equivalent spelling only on a miss', async t => {
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/album/upc:602527192406') return new Response(null, { status: 404 });
    if (path === '/album/upc:0602527192406') return Response.json({
      id: editions[1].album, title: album, upc: '602527192406', tracks: { data: [trackFor(editions[1])] },
    });
  } });
  const [match] = await searchMetadata(title, artist, { identifier: '602527192406' });
  assert.equal(match.track, 3);
  assert.deepEqual(requests.filter(p => p.includes('upc:')), [
    'api.deezer.com/album/upc:602527192406', 'api.deezer.com/album/upc:0602527192406',
  ]);
  const before = requests.length;
  assert.deepEqual(await searchMetadata(title, artist, { identifier: '1602527192406' }), []);
  assert.deepEqual(requests.slice(before), ['api.deezer.com/album/upc:1602527192406']);
});

test('web listings only supply hints after a miss, and Deezer must confirm each recording', async t => {
  process.env.BRAVE_SEARCH_API_KEY = 'test';
  const requests = mockCatalogs(t, { hits: [], respond(path, host) {
    if (host === 'api.search.brave.com') return Response.json({ web: { results: [
      { title: title + ' - ' + artist, url: 'https://soundcharts.com/en/song/example', description: 'ISRC: ' + isrc },
      { title: artist + ' - ' + album, url: 'https://hitparade.ch/album/example', description: title + ' EAN 0602527192406' },
      { title: title + ' - ' + artist, url: 'https://deezer.com/track/111' },
    ] } });
    if (path === '/track/111') return Response.json({ ...trackFor(editions[1]), id: 111, artist: { name: 'Another Artist' } });
  } });
  const matches = await searchMetadata(title, artist);
  assert.equal(requests.filter(p => p.startsWith('api.search.brave.com/')).length, 1);
  assert.equal(matches.length, 2);
  assert.ok(matches.every(m => m.artist === artist && m.sources.join() === 'Deezer'));
  assert.ok(!requests.some(p => /soundcharts|hitparade/.test(p)));
});

test('an unrelated title, alternate version or conflicting track details cannot override the query', async t => {
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/track/isrc:' + isrc) return Response.json({ ...trackFor(editions[0]), title: title + ' (Remix)' });
    if (path === '/track/4232339') return Response.json({ ...trackFor(editions[1]), title: 'Other song' });
    if (path === '/album/597835') return Response.json({
      id: editions[0].album, title: album, tracks: { data: [trackFor(editions[1])] },
    });
  } });
  const matches = await searchMetadata(title, artist, { previousIdentifiers: [
    isrc, 'https://deezer.com/album/597835', 'https://deezer.com/album/394013', 'https://evil.test/track/1234',
  ], videoHints: { title, artist: 'Other Artist', identifiers: ['https://deezer.com/track/6488406'] } });
  assert.deepEqual(matches, []);
  assert.ok(!requests.some(p => /evil|track\/6488406/.test(p)));
});

test('multiple MusicBrainz recording codes are tried once each and only a verified ISRC votes', async t => {
  const requests = mockCatalogs(t, { hits: [], recordings: [{
    id: 'b0c897e3-e218-4b7b-90b8-0f617e5e5cce', title, 'artist-credit': [{ name: artist }],
    isrcs: ['USABC1234567', 'USABC1234567', isrc],
  }] });
  const [match] = await searchMetadata(title, artist);
  assert.equal(requests.filter(p => p.includes('/track/isrc:')).length, 2);
  assert.equal(match.track, 4);
  assert.deepEqual(match.options.isrc, [{ value: isrc, source: 'Deezer' }]);
});

test('strong and explicit lookups skip discovery and ignore conflicting local hints', async t => {
  process.env.BRAVE_SEARCH_API_KEY = 'test';
  const requests = mockCatalogs(t, { hits: [editions[0]] });
  const opts = { previousIdentifiers: [editions[1].upc], videoHints: { identifiers: [editions[1].upc] },
    onDiscovery: () => assert.fail('unexpected retry') };
  for (const identifier of [undefined, isrc]) {
    const [match] = await searchMetadata(title, artist, { ...opts, identifier });
    assert.equal(match.track, 4);
  }
  assert.ok(!requests.some(p => /brave|search\/artist|upc:/.test(p)));
});

test('cancellation during discovery prevents identifier retries', async t => {
  const controller = new AbortController();
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/search/artist') controller.abort();
  } });
  await assert.rejects(searchMetadata(title, artist, { signal: controller.signal, videoHints: { album } }),
    { name: 'AbortError' });
  assert.ok(!requests.includes('api.deezer.com/album/597835'));
});

test('a late video credit can lead to an album barcode without an extra metadata vote', async t => {
  const videoHints = { identifiers: [] };
  const ready = Promise.withResolvers();
  const requests = mockCatalogs(t, { hits: [], respond(path) {
    if (path === '/search/album') return Response.json({ data: [] });
    if (path === '/ws/2/release/') return Response.json({ releases: [
      { title: album, 'artist-credit': [{ name: 'Unrelated' }], barcode: editions[0].upc },
      { title: album, 'artist-credit': [{ name: artist }], barcode: '0602527192406' },
    ] });
  } });
  const result = searchMetadata(title, artist, { videoHints, videoReady: ready.promise });
  setImmediate(() => {
    Object.assign(videoHints, { title, artist, album });
    ready.resolve();
  });
  const [match] = await result;
  assert.deepEqual([match.discoveredBy, match.track, match.trackCount], ['barcode', 3, 13]);
  assert.deepEqual(match.sources, ['Deezer']);
  assert.ok(!requests.some(path => path.endsWith(editions[0].upc)));
});

test('a video identifier can supply a missing artist only with matching title credits', async t => {
  mockCatalogs(t, { hits: [] });
  const videoHints = { title, artist, identifiers: [isrc] };
  const [match] = await searchMetadata(title, '', { videoHints });
  assert.equal(match.discoveredBy, 'ISRC');
  assert.equal(match.artist, artist);
  assert.deepEqual(await searchMetadata(title, '', { videoHints: { ...videoHints, title: 'Other' } }), []);
});
