import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArtwork, searchMetadata } from '../server/metadata.js';

const hash = 'a'.repeat(32);
const artwork = `https://cdn-images.dzcdn.net/images/cover/${hash}/1000x1000-000000-80-0-0.jpg`;
const song = {
  id: 17, title: 'À deux', artist: { name: 'A & B' },
  album: { id: 42, title: 'Paris', md5_image: hash },
};
const appleSong = {
  trackName: 'A Deux', artistName: 'A & B', collectionName: 'Paris',
  primaryGenreName: 'Pop', releaseDate: '2011-09-21T00:00:00Z',
  trackNumber: 3, discCount: 1, artworkUrl100: 'https://example.org/art.jpg',
};

// Isolate the shared catalog quotas and retry windows in these offline fixtures.
let now = Date.now();
test.beforeEach(t => {
  t.mock.method(Date, 'now', () => now += 1000);
  const original = process.env;
  process.env = { ...original, SOUNDCHARTS_CLIENT_ID: '', LASTFM_API_KEY: '' };
  t.after(() => { process.env = original; });
});

test('deduplicates track IDs and keeps conflicting same-name editions separate', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(new URL(url));
    assert.ok(options.signal instanceof AbortSignal);
    switch (new URL(url).pathname) {
      case '/search':
        if (url.startsWith('https://api.deezer.com/')) return Response.json({ data: [song, song] });
        return Response.json({ results: [
          { ...appleSong, collectionName: 'Alternative' },
          { ...appleSong, artistName: 'Cover Band' },
          { ...appleSong, trackName: 'Deux' },
          appleSong,
        ] });
      case '/album/42':
        return Response.json({
          genres: { data: [{ name: 'Dance' }] }, release_date: '2012-01-01',
          artist: { name: 'Various Artists' }, nb_tracks: 9, label: 'ABC', upc: '001234567890',
        });
      case '/track/17':
        return Response.json({ track_position: 4, disk_number: 1, isrc: 'DEUM70903334', bpm: 95.6 });
      case '/ws/2/recording/':
        return Response.json({ recordings: [] });
      default:
        throw new Error('Unexpected request');
    }
  });

  const matches = await searchMetadata('A Deux', 'A & B');
  assert.equal(requests.length, 5);
  assert.equal(requests.find(u => u.hostname === 'api.deezer.com').searchParams.get('q'), 'A Deux A & B');
  assert.equal(requests.find(u => u.hostname === 'itunes.apple.com').searchParams.get('term'), 'A Deux A & B');
  assert.deepEqual(matches.map(m => m.album).sort(), ['Alternative', 'Paris', 'Paris']);
  const [first] = matches;
  const paris = matches.find(m => m.source === 'iTunes' && m.album === 'Paris');
  assert.deepEqual([first.title, first.artist, first.album, first.albumArtist],
    ['À deux', 'A & B', 'Paris', 'Various Artists']);
  assert.deepEqual([first.genre, first.year, first.date, first.track, first.trackCount, first.disc, first.discCount],
    ['Dance', '2012', '2012-01-01', 4, 9, 1, undefined]);
  assert.deepEqual([first.label, first.barcode, first.isrc, first.bpm, first.artwork, first.thumbnail],
    ['ABC', '001234567890', 'DEUM70903334', 96, artwork, artwork.replace('1000x1000', '250x250')]);
  assert.deepEqual([paris.year, paris.genre, paris.track, paris.discCount, paris.artwork], ['2011', 'Pop', 3, 1, '']);
  assert.ok(first.score > paris.score);
});

test('uses a structured query when the free-text results contain only covers', async t => {
  const queries = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://api.deezer.com/search')) {
      queries.push(new URL(url).searchParams.get('q'));
      const cover = { ...song, artist: { name: 'Piano Covers' } };
      return Response.json({ data: [queries.length === 1 ? cover : song] });
    }
    return new Response(null, { status: 503 });
  });
  const [match] = await searchMetadata('A Deux', 'A & B');
  assert.deepEqual(queries, ['A Deux A & B', 'artist:"A & B" track:"A Deux"']);
  assert.equal(match.artwork, artwork);
  assert.equal(match.artist, 'A & B');
});

test('a Unicode title alone finds releases by multiple artists and prioritizes exact titles', async t => {
  const title = '星の夜';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (pathname !== '/search') return Response.json({});
    if (hostname === 'api.deezer.com') {
      requests.push(searchParams.get('q'));
      return Response.json({ data: [
        { ...song, title: title + ' (Live)' },
        { ...song, id: 18, title, artist: { name: '月' } },
      ] });
    }
    requests.push(searchParams.get('term'));
    return Response.json({ results: [
      { ...appleSong, trackName: title, artistName: '月' },
      { ...appleSong, trackName: title, artistName: '太陽' },
      appleSong,
    ] });
  });
  const matches = await searchMetadata(title);
  assert.deepEqual(requests, [title, title]);
  assert.deepEqual(matches.map(m => [m.title, m.artist]), [
    [title, '月'], [title, '太陽'], [title + ' (Live)', 'A & B'],
  ]);
  assert.equal(matches[0].artwork, artwork);
});

test('a blank artist is omitted from free-text and structured searches', async t => {
  const queries = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname !== '/search') return Response.json({});
    if (searchParams.has('term')) return Response.json({ results: [] });
    queries.push(searchParams.get('q'));
    return Response.json({ data: queries.length === 1 ? [] : [song] });
  });
  const [match] = await searchMetadata('À deux', '   ');
  assert.deepEqual(queries, ['À deux', 'track:"À deux"']);
  assert.equal(match.artist, 'A & B');
});

test('preserves results during partial outages and ignores invalid cover IDs', async t => {
  const noCover = { ...song, album: { ...song.album, md5_image: '../other' } };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://api.deezer.com/search')) return Response.json({ data: [noCover] });
    if (url.startsWith('https://itunes.apple.com/')) return Response.json({ results: [appleSong] });
    return new Response(null, { status: 503 });
  });
  const [result] = await searchMetadata('A Deux', 'A & B');
  assert.equal(result.artwork, '');
  assert.equal(result.genre, 'Pop');
  assert.equal(result.track, 3);
  assert.equal(result.date, '2011-09-21');
});

test('invalid catalog placeholders leave room for valid complementary fields', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'itunes.apple.com') return Response.json({ results: [appleSong] });
    if (hostname === 'musicbrainz.org') return Response.json({ recordings: [] });
    if (pathname === '/search') return Response.json({ data: [song] });
    if (pathname === '/album/42') return Response.json({ release_date: '0000-00-00', upc: 'none', nb_tracks: -1 });
    return Response.json({ track_position: 0, isrc: 'invalid' });
  });
  const matches = await searchMetadata('À deux', 'A & B');
  assert.equal(matches.length, 1);
  const [match] = matches;
  assert.equal(match.date, '2011-09-21');
  assert.equal(match.year, '2011');
  assert.equal(match.track, 3);
  assert.equal(match.origins.date, 'iTunes');
  assert.equal(match.origins.track, 'iTunes');
  assert.equal(match.options.trackCount, undefined);
  assert.equal(match.options.isrc, undefined);
  assert.equal(match.options.barcode, undefined);
});

test('distinguishes no matches, unavailable services and cancellation', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [], results: [] }));
  assert.deepEqual(await searchMetadata('Unknown', 'Artist'), []);
  stub.mock.mockImplementation(async () => { throw new Error('offline'); });
  await assert.rejects(searchMetadata('Unknown', 'Artist'), /unavailable/);
  const signal = AbortSignal.abort();
  await assert.rejects(searchMetadata('Unknown', 'Artist', { signal }), { name: 'AbortError' });
  await assert.rejects(fetchArtwork({ artwork }, { signal }), { name: 'AbortError' });
});

test('downloads JPEGs only from the configured image CDN and refuses oversized streams', async t => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  const stub = t.mock.method(globalThis, 'fetch', async () => new Response(jpeg));
  for (const url of ['', artwork.replace('cdn-images.dzcdn.net', 'example.org'), artwork + '?other']) {
    assert.equal(await fetchArtwork({ artwork: url }), null);
  }
  assert.equal(stub.mock.callCount(), 0);
  assert.deepEqual(await fetchArtwork({ artwork }), jpeg);
  assert.equal(stub.mock.calls[0].arguments[1].redirect, 'error');
  stub.mock.mockImplementation(async () => new Response('<html>error</html>'));
  assert.equal(await fetchArtwork({ artwork }), null);
  stub.mock.mockImplementation(async () => new Response(Buffer.concat([jpeg, Buffer.alloc(4 * 1024 * 1024)])));
  assert.equal(await fetchArtwork({ artwork }), null);
});

test('automatic artwork recovery skips ambiguous options and respects an explicit selection', async t => {
  const alternate = artwork.replace(hash, 'b'.repeat(32));
  const ambiguous = artwork.replace(hash, 'c'.repeat(32));
  const requests = [];
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    return url === artwork ? new Response(null, { status: 404 }) : new Response(jpeg);
  });
  const match = { artwork, options: { artwork: [
    { value: artwork }, { value: ambiguous, ambiguous: true }, { value: alternate },
  ] } };
  assert.deepEqual(await fetchArtwork(match), jpeg);
  assert.deepEqual(requests, [artwork, alternate]);
  assert.equal(await fetchArtwork(match, { explicit: true }), null);
  assert.deepEqual(requests, [artwork, alternate, artwork]);
});
