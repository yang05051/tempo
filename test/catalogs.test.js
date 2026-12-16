import assert from 'node:assert/strict';
import test from 'node:test';
import { searchMetadata, fetchArtwork } from '../server/metadata.js';
import { makeQuery, rank } from '../server/matching.js';

const title = 'Hong Kong (feat. 王菲季候風)';
const artist = 'The Weeknd';
const isrc = 'USUG12611250';
const release = { id: 'e8e33175-b2e2-414c-8d89-962205a0d809', title: 'Hong Kong', date: '2026-10-31' };
const recording = {
  id: 'b0c897e3-e218-4b7b-90b8-0f617e5e5cce', title: 'Hong Kong', isrcs: [isrc],
  'artist-credit': [{ name: artist, joinphrase: ' feat. ' }, { name: '王菲季候風' }],
  releases: [release],
};
const apple = { artistName: artist, trackName: title, collectionName: title + ' - Single', discCount: 1 };
const track = {
  id: 4383007041, title, artist: { name: artist }, isrc, track_position: 1,
  album: { id: 1135301541, title, md5_image: 'a'.repeat(32) },
};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);

// Keep the provider quotas independent between cases.
let now = Date.now();
test.beforeEach(t => {
  now += 61_000;
  t.mock.method(Date, 'now', () => now);
  const original = process.env;
  process.env = { ...original, ITUNES_FALLBACK_COUNTRIES: 'HK,JP,GB', SOUNDCHARTS_CLIENT_ID: '', LASTFM_API_KEY: '' };
  t.after(() => { process.env = original; });
});

function catalogs(t, { recordings = [recording], deezer = track, storefront = 'HK' } = {}) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'itunes.apple.com') {
      const country = searchParams.get('country');
      requests.push(country);
      return Response.json({ results: country === storefront ? [apple] : [] });
    }
    requests.push(pathname);
    if (hostname === 'musicbrainz.org') {
      return recordings ? Response.json({ recordings }) : new Response(null, { status: 502 });
    }
    if (hostname === 'coverartarchive.org') {
      if (pathname.endsWith('.jpg')) return new Response(jpeg);
      return Response.json({ images: [{ id: 46594140941, front: true }] });
    }
    if (pathname === '/search') return Response.json({ data: [] });
    if (pathname === '/track/isrc:' + isrc && deezer) return Response.json(deezer);
    if (pathname === '/album/' + track.album.id) return Response.json({ label: 'XO / Republic Records' });
    return new Response(null, { status: 404 });
  });
  return requests;
}

test('the original misspelling resolves a regional single by ISRC and merges credits across catalogs', async t => {
  const requests = catalogs(t);
  const matches = await searchMetadata('Hong Kong', 'The Weekend');
  assert.equal(matches.length, 1);
  const [match] = matches;
  assert.deepEqual([...match.sources].sort(), ['Deezer', 'MusicBrainz', 'iTunes']);
  assert.equal(match.artist, artist);
  assert.equal(match.title, title);
  assert.equal(match.isrc, isrc);
  assert.equal(match.musicbrainzReleaseId, release.id);
  assert.equal(match.label, 'XO / Republic Records');
  assert.equal(match.date, release.date);
  assert.equal(match.discCount, 1);
  assert.match(match.artwork, /^https:\/\/cdn-images\.dzcdn\.net\//);
  assert.deepEqual(requests.filter(r => !r.startsWith('/')), ['US', 'HK']);
  assert.equal(requests.filter(r => r.startsWith('/track/')).length, 1);
  assert.ok(requests.includes('/release/' + release.id));
  assert.deepEqual(match.options.artwork.map(option => option.source), ['Deezer', 'Cover Art Archive']);
  assert.equal(match.origins.discCount, 'iTunes');
  assert.equal(match.origins.date, 'MusicBrainz');
  // The saved recording can still provide archive art if the Deezer CDN fails.
  assert.deepEqual(await fetchArtwork(match), jpeg);
  assert.equal(await fetchArtwork(match, { explicit: true }), null);
});

test('MusicBrainz alone supplies the release and archive artwork when other providers miss', async t => {
  const requests = catalogs(t, { deezer: null, storefront: null });
  const [match] = await searchMetadata(title, artist);
  assert.equal(match.source, 'MusicBrainz');
  assert.equal(match.artworkSource, 'Cover Art Archive');
  assert.equal(match.artwork, 'https://coverartarchive.org/release/' + release.id + '/46594140941-1200.jpg');
  assert.deepEqual(await fetchArtwork(match), jpeg);
  assert.equal(requests.filter(r => r.startsWith('/track/isrc:')).length, 1);
});

test('a failed Deezer image can use the archive only for the same recording and album', async t => {
  const requests = catalogs(t);
  const match = { title, artist, album: title, isrc,
    artwork: 'https://cdn-images.dzcdn.net/images/cover/' + 'a'.repeat(32) + '/1000x1000-000000-80-0-0.jpg' };
  assert.equal(await fetchArtwork({ ...match, album: 'Another Release' }), null);
  assert.ok(!requests.includes('/release/' + release.id));
  now += 1000;
  assert.deepEqual(await fetchArtwork(match), jpeg);
});

test('a regional match survives MusicBrainz downtime and stops further country searches', async t => {
  process.env.ITUNES_FALLBACK_COUNTRIES = 'us, ZZ1, hk, HK, jp, gb';
  const requests = catalogs(t, { recordings: null, storefront: 'JP' });
  const [match] = await searchMetadata('Hong Kong', 'The Weekend');
  assert.deepEqual(requests.filter(r => !r.startsWith('/')), ['US', 'HK', 'JP']);
  assert.equal(match.source, 'iTunes');
  assert.equal(match.artwork, '');
});

test('an ISRC shared with a compilation does not mix album tags or covers', async t => {
  const compilation = { ...track, album: { ...track.album, title: 'Collected Hits' } };
  catalogs(t, { deezer: compilation });
  const matches = await searchMetadata('Hong Kong', artist);
  const single = matches.find(m => m.sources.includes('iTunes'));
  const hits = matches.find(m => m.source === 'Deezer');
  assert.equal(matches.length, 2);
  assert.equal(single.artworkSource, 'Cover Art Archive');
  assert.equal(single.label, undefined);
  assert.equal(hits.album, 'Collected Hits');
  assert.equal(hits.musicbrainzReleaseId, undefined);
});

test('rejects a contradictory ISRC and avoids resolving unrelated recordings', async t => {
  const unrelated = { ...recording, title: 'Another Song', isrcs: ['USUG12611251'] };
  const requests = catalogs(t, { recordings: [unrelated, recording], deezer: { ...track, isrc: 'USUG12611252' } });
  const matches = await searchMetadata('Hong Kong', artist);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].isrc, isrc);
  assert.equal(matches[0].artworkSource, 'Cover Art Archive');
  assert.deepEqual(requests.filter(r => r.startsWith('/track/')), ['/track/isrc:' + isrc]);
});

test('one artist typo requires a full title and ranks below the exact spelling', () => {
  const song = { title: 'Hong Kong', artist: 'The Weekend', album: 'Hong Kong' };
  const candidates = [
    { ...song, artist, artwork: 'cover' }, { ...song, artist, title: 'Hong Kong Garden' },
    { ...song, artist: 'another silent weekend' }, song,
  ];
  assert.deepEqual(rank(candidates, makeQuery(song.title, song.artist)).map(m => m.artist), [song.artist, artist]);
  assert.deepEqual(rank([{ ...song, artist: 'ABC' }], makeQuery(song.title, 'ABD')), []);
  assert.equal(rank([song], makeQuery(song.title, 'The Weekned')).length, 1);
});

test('automatic cover retries skip an ambiguous release and never switch to video thumbnails', async t => {
  const requests = catalogs(t);
  const match = { title, artist, album: title, isrc,
    options: { album: [{ value: title, source: 'MusicBrainz', ambiguous: true }] },
    artwork: 'https://cdn-images.dzcdn.net/images/cover/' + 'a'.repeat(32) + '/1000x1000-000000-80-0-0.jpg' };
  assert.equal(await fetchArtwork(match), null);
  assert.ok(!requests.includes('/ws/2/recording/'));
  const thumbnail = { artwork: 'https://i.ytimg.com/vi/abcde-01234/mqdefault.jpg', artworkSource: 'YouTube' };
  assert.equal(await fetchArtwork(thumbnail), null);
  assert.ok(!requests.includes('/vi/abcde-01234/mqdefault.jpg'));
  await fetchArtwork(thumbnail, { explicit: true });
  assert.ok(requests.includes('/vi/abcde-01234/mqdefault.jpg'));
});
