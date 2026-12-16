import assert from 'node:assert/strict';
import test from 'node:test';
import { searchMusicBrainz } from '../server/musicbrainz.js';

const release = {
  id: 'e8e33175-b2e2-414c-8d89-962205a0d809', status: 'Official', title: 'Hong Kong', date: '2026-10-31',
  'release-group': { 'primary-type': 'Single' },
  media: [{ position: 1, track: [{ number: '1' }], 'track-count': 1 }],
};
const recording = {
  id: 'b0c897e3-e218-4b7b-90b8-0f617e5e5cce', title: 'Hong Kong',
  'artist-credit': [{ name: 'The Weeknd', joinphrase: ' feat. ' }, { name: '王菲季候風', artist: { name: '王菲' } }],
  releases: [release], isrcs: ['invalid', 'USUG12611250'],
};

// Advance by more than the shared request interval between independent tests.
let now = Date.now();
test.beforeEach(t => {
  now += 5000;
  t.mock.method(Date, 'now', () => now);
});

test('searches once with a boosted exact artist and a bounded spelling alternative', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin + pathname, 'https://musicbrainz.org/ws/2/recording/');
    assert.equal(searchParams.get('query'), 'recording:"Hong Kong" AND (artist:"The Weekend"^3 OR artist:(the AND weekend~1))');
    assert.equal(searchParams.get('fmt'), 'json');
    assert.match(options.headers['User-Agent'], /Tempo\/.+https:\/\//);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'error');
    return Response.json({ recordings: [recording] });
  });
  assert.deepEqual(await searchMusicBrainz('Hong Kong', 'The Weekend'), [{
    source: 'MusicBrainz', title: 'Hong Kong', artist: 'The Weeknd feat. 王菲季候風',
    album: 'Hong Kong', albumArtist: 'The Weeknd feat. 王菲季候風',
    releaseId: release.id, musicbrainzRecordingId: recording.id, musicbrainzReleaseId: release.id, isrc: 'USUG12611250',
    date: '2026-10-31', year: '2026', track: 1, trackCount: 1, disc: 1, thumbnail: '', artwork: '',
  }]);
  assert.equal(fetch.mock.callCount(), 1);
});

test('escapes Lucene input, ignores broken records and prefers distinct official releases', async t => {
  const album = {
    ...release, id: 'cc539081-588a-4fe9-927e-a90ce01775c1',
    title: '早晨', date: '2026', 'artist-credit': [{ artist: { name: 'Various Artists' } }],
    media: [{ position: 2, track: [{ number: '03' }], 'track-count': 12 }], 'track-count': 24,
  };
  const song = {
    ...recording, isrcs: [], releases: [
      null, { id: 'bad' }, { ...album, status: 'Bootleg', date: '2011' },
      album, { ...album, date: '2027' }, release,
    ],
  };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).searchParams.get('query'), 'recording:"A \\"B\\" \\/ 星\\:夜"');
    return Response.json({ recordings: [null, {}, { ...song, video: true }, { ...song, id: '??' }, song] });
  });
  const matches = await searchMusicBrainz('A "B" / 星:夜', '   ');
  assert.deepEqual(matches.map(m => m.album), ['早晨', 'Hong Kong']);
  const [first] = matches;
  assert.equal(first.albumArtist, 'Various Artists');
  assert.equal(first.year, '2026');
  assert.equal(first.isrc, undefined);
  assert.deepEqual([first.disc, first.track, first.trackCount], [2, 3, 12]);
});

test('keeps separate regional editions and recording duration when album names repeat', async t => {
  const second = {
    ...release, id: 'cc539081-588a-4fe9-927e-a90ce01775c1',
    barcode: '001234567890', 'label-info': [{ label: { name: 'Example Records' } }],
    media: [{ position: 1, track: [{ number: '4' }], 'track-count': 12 }],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    recordings: [{ ...recording, length: 217300, releases: [release, second, release] }],
  }));
  const rows = await searchMusicBrainz('Hong Kong');
  assert.deepEqual(rows.map(r => [r.releaseId, r.duration, r.track, r.trackCount]), [
    [release.id, 217, 1, 1], [second.id, 217, 4, 12],
  ]);
  assert.equal(rows[1].barcode, second.barcode);
  assert.equal(rows[1].label, 'Example Records');
});

test('retries a busy server once and keeps a standalone ISRC for other catalogs', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    now += 1000;
    return Response.json({ recordings: [{ ...recording, releases: [] }] });
  });
  fetch.mock.mockImplementationOnce(async () => {
    now += 1000;
    return new Response(null, { status: 503 });
  });
  const [match] = await searchMusicBrainz('Hong Kong');
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(match.isrc, 'USUG12611250');
  assert.equal(match.musicbrainzReleaseId, undefined);
  assert.equal(match.album, '');
});

test('limits concurrent requests and cancels waiting searches before sending them', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ recordings: [] }));
  assert.deepEqual(await searchMusicBrainz('no match'), []);
  const controller = new AbortController();
  const waiting = searchMusicBrainz('queued', '', { signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
  now += 1000;
  fetch.mock.mockImplementation(async () => Response.json({ error: 'temporarily unavailable' }));
  await assert.rejects(searchMusicBrainz('failure'), /Invalid MusicBrainz/);
});

test('does not retry while the service requests a longer pause', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(null, { status: 503, headers: { 'retry-after': '30' } }));
  await assert.rejects(searchMusicBrainz('Hong Kong', 'The Weeknd'), /503/);
  assert.equal(fetch.mock.callCount(), 1);
});
