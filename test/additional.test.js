import assert from 'node:assert/strict';
import test from 'node:test';
import { configuredSources, searchAdditional } from '../server/additional.js';
import { makeQuery } from '../server/matching.js';
import { normalizePriorities, parseIdentifier, sourceWeight } from '../shared/metadata.js';

const query = makeQuery('Bye Bye Bye', 'Lovestoned');
const uuid = '11e8411b-e05c-9168-9aae-aa1c026db3d8';

test.beforeEach(t => {
  const env = process.env;
  process.env = { ...env, LASTFM_API_KEY: '', SOUNDCHARTS_CLIENT_ID: '', SOUNDCHARTS_CLIENT_SECRET: '', SOUNDCHARTS_TEAM_ID: '' };
  t.after(() => { process.env = env; });
});

test('optional catalogs do not run without credentials or after cancellation', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  assert.deepEqual(configuredSources(), []);
  assert.deepEqual(await searchAdditional(query), []);
  process.env.LASTFM_API_KEY = 'demo';
  await assert.rejects(searchAdditional(query, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await searchAdditional(makeQuery('Title', '')), []);
  assert.equal(stub.mock.callCount(), 0);
});

test('Last.fm uses a matched track, preserves positions and ignores arbitrary images and unrelated artists', async t => {
  process.env.LASTFM_API_KEY = 'demo';
  const track = {
    name: query.title, artist: { name: query.artist }, duration: '201000',
    album: { artist: query.artist, title: 'Rising Love', '@attr': { position: '4' }, image: 'https://example.org/' },
  };
  const stub = t.mock.method(globalThis, 'fetch', async () => Response.json({ track }));
  const [match] = await searchAdditional(query);
  assert.deepEqual(match, { source: 'Last.fm', title: query.title, artist: query.artist,
    duration: 201, album: 'Rising Love', albumArtist: query.artist, track: 4 });
  const params = new URL(stub.mock.calls[0].arguments[0]).searchParams;
  assert.equal(params.get('artist'), query.artist);
  assert.equal(params.get('track'), query.title);
  assert.equal(params.get('api_key'), 'demo');
  track.artist.name = 'Other Artist';
  assert.deepEqual(await searchAdditional(query), []);
});

test('Soundcharts uses one server token, queries the closest song, and survives an independent Last.fm outage', async t => {
  Object.assign(process.env, {
    SOUNDCHARTS_CLIENT_ID: 'id', SOUNDCHARTS_CLIENT_SECRET: 'secret', SOUNDCHARTS_TEAM_ID: 'team', LASTFM_API_KEY: 'key',
  });
  assert.deepEqual(configuredSources(), ['Soundcharts', 'Last.fm']);
  const song = { uuid, name: query.title, creditName: query.artist };
  const stub = t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'account.soundcharts.com') return Response.json({ access_token: 'fake', expires_in: 3600 });
    if (hostname === 'ws.audioscrobbler.com') return new Response(null, { status: 503 });
    if (pathname.includes('/search/')) return Response.json({ items: [
      { ...song, uuid: 'a'.repeat(36), creditName: 'Unrelated' }, song,
    ] });
    if (pathname.endsWith('/' + uuid)) return Response.json({ object: {
      ...song, isrcs: [{ value: 'invalid' }, { value: 'DEUM70903334' }], duration: 201,
      genres: [{ root: 'Pop' }], composers: ['A', 'B'], audio: { tempo: 122.3 }, languageCode: 'en',
      releaseDate: '2011-02-03', labels: [{ name: 'A separate edition' }],
    } });
    throw new Error('Unexpected URL');
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await searchAdditional(query), [{
      title: query.title, artist: query.artist, source: 'Soundcharts', isrc: 'DEUM70903334',
      album: '', duration: 201, genre: 'Pop', composer: 'A, B', language: 'en', bpm: 122,
    }]);
  }
  const calls = stub.mock.calls.map(c => c.arguments);
  assert.equal(calls.filter(([url]) => url.includes('/oauth/')).length, 1);
  assert.equal(calls.find(([url]) => url.includes('/oauth/'))[1].body.get('team_id'), 'team');
  for (const [url, options] of calls) {
    assert.equal(options.redirect, 'error');
    if (url.includes('customer.api.')) assert.equal(options.headers.Authorization, 'Bearer fake');
    if (url.includes('audioscrobbler')) assert.equal(options.headers, undefined);
  }
});

test('saved priorities are canonical, descending and independent of cover preferences', () => {
  const { metadata, artwork } = normalizePriorities({ metadata: ['iTunes', 'unknown', 'iTunes', 1], artwork: 'invalid' });
  assert.deepEqual(metadata, ['iTunes', 'Deezer', 'MusicBrainz', 'Soundcharts', 'Last.fm', 'YouTube']);
  assert.deepEqual(artwork, ['Deezer', 'Cover Art Archive']);
  assert.deepEqual(metadata.map(s => sourceWeight(metadata, s)), [100, 90, 80, 70, 60, 50]);
  assert.equal(sourceWeight(artwork, 'iTunes'), 0);
});

test('identifiers preserve leading zeros and reject unrelated URLs', () => {
  assert.deepEqual(parseIdentifier(' ISRC: de-um7-09-03334 '), { isrc: 'DEUM70903334' });
  assert.deepEqual(parseIdentifier('001234567890'), { upc: '001234567890' });
  assert.deepEqual(parseIdentifier('https://www.deezer.com/us/album/394013?from=share'), { albumId: '394013' });
  for (const input of ['https://deezer.com.other.test/track/123', 'https://deezer.com/track/../album/1',
    'https://deezer.com/track/0', 'https://deezer.com/track/123/other', 'abc', {}, null]) {
    assert.equal(parseIdentifier(input), null);
  }
});
