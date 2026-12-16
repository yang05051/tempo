import assert from 'node:assert/strict';
import test from 'node:test';
import { compatibleEdition, makeQuery, recommend } from '../server/matching.js';

const song = { title: 'Bye Bye Bye', artist: 'Lovestoned', album: 'Rising Love' };
const query = makeQuery(song.title, song.artist);
const deezer = { ...song, source: 'Deezer' };
const apple = { ...song, source: 'iTunes' };
const mb = { ...song, source: 'MusicBrainz' };
const isrc = 'DEUM70903334';
const barcode = '123456789012';

test('combines complementary evidence, including an incomplete date and a missing barcode', () => {
  const a = { ...deezer, barcode, date: '2010', track: 4 };
  const b = { ...apple, date: '2010-04-21', trackCount: 12 };
  const pristine = structuredClone([a, b]);
  const [match, other] = recommend([a, b], query);
  assert.equal(other, undefined);
  assert.equal(match.barcode, barcode);
  assert.equal(match.date, b.date);
  assert.equal(match.year, '2010');
  assert.deepEqual([match.track, match.trackCount], [4, 12]);
  assert.equal(match.origins.barcode, 'Deezer');
  assert.equal(match.origins.date, 'iTunes');
  assert.equal(match.options.date.length, 2);
  assert.ok(match.scores.completeness > recommend([a], query)[0].scores.completeness);
  assert.deepEqual([a, b], pristine);
});

test('weighted agreement beats the top source and repeated storefronts cannot multiply votes', () => {
  const a = { ...deezer, genre: 'Rock', date: '2011', barcode };
  const b = { ...apple, genre: 'Pop', date: '2010', barcode: '0' + barcode };
  const c = { ...mb, genre: 'POP', date: '2010', barcode };
  const [match] = recommend([a, b, c], query);
  assert.equal(match.genre, 'POP');
  assert.equal(match.origins.genre, 'MusicBrainz');
  assert.equal(match.date, '2010');
  assert.equal(match.origins.date, 'MusicBrainz');
  assert.deepEqual(match.options.genre.map(o => o.value), ['POP', 'Pop', 'Rock']);
  const [single] = recommend([a, b], query);
  assert.equal(single.genre, 'Rock');
  assert.equal(single.date, '2011');
  assert.deepEqual(recommend([a, b, b, b, b], query)[0], single);
  assert.ok(match.scores.agreement > single.scores.agreement);
});

test('the same catalog receives one field vote even when its storefront values disagree', () => {
  const rows = [{ ...apple, genre: 'Rock' }, { ...apple, genre: 'Pop' }, { ...mb, genre: 'Soul' }];
  const [match] = recommend(rows, query, { priorities: { metadata: ['iTunes', 'MusicBrainz'] } });
  assert.equal(match.genre, 'Soul');
  assert.equal(match.options.genre.length, 3);
  assert.deepEqual(match.sources, ['iTunes', 'MusicBrainz']);
});

test('text and artwork priorities operate independently and retain alternative values', () => {
  const rows = [
    { ...deezer, genre: 'Dance', artwork: 'photo', thumbnail: 'small-photo' },
    { ...mb, genre: 'Rock', artwork: 'drawing', thumbnail: 'small-drawing', artworkSource: 'Cover Art Archive' },
  ];
  const [initial] = recommend(rows, query);
  assert.deepEqual([initial.genre, initial.artwork], ['Dance', 'photo']);
  const [artFirst] = recommend(rows, query, { priorities: { artwork: ['Cover Art Archive'] } });
  assert.equal(artFirst.thumbnail, 'small-drawing');
  assert.equal(artFirst.origins.artwork, 'Cover Art Archive');
  assert.equal(artFirst.artworkSource, 'Cover Art Archive');
  assert.equal(artFirst.options.artwork[1].value, 'photo');
  assert.equal(artFirst.genre, 'Dance');
  const [textFirst] = recommend(rows, query, { priorities: { metadata: ['MusicBrainz'] } });
  assert.equal(textFirst.genre, 'Rock');
  assert.equal(textFirst.artwork, 'photo');
  assert.deepEqual(initial.sources, textFirst.sources);
});

test('two regional editions of Rising Love remain intact regardless of arrival order or a missing total', () => {
  const nordic = { ...deezer, isrc, track: 4, date: '2010-04-21', releaseId: '597835' };
  const german = { ...deezer, isrc, track: 3, trackCount: 13, date: '2010-06-18', releaseId: '394013' };
  const expected = [['2010-06-18', 3, 13], ['2010-04-21', 4, undefined]];
  for (const rows of [[nordic, german], [german, nordic]]) {
    const matches = recommend(rows, query);
    assert.deepEqual(matches.map(m => [m.date, m.track, m.trackCount]), expected);
  }
});

test('a sparse row cannot bridge editions or hide a subsequently confirmed match', () => {
  const nordic = { ...deezer, isrc, track: 4, trackCount: 12 };
  const german = { ...deezer, isrc, track: 3, trackCount: 13 };
  const ambiguous = { ...apple, label: 'Unverified', artwork: 'ambiguous' };
  const rows = [ambiguous, nordic, german, { ...mb, track: 4, label: 'Confirmed' }];
  const matches = recommend(rows, query);
  assert.equal(matches.length, 2);
  assert.equal(matches.find(m => m.track === 4).label, 'Confirmed');
  assert.equal(matches.find(m => m.track === 3).label, undefined);
  assert.ok(matches.every(m => !m.artwork));
  for (const match of matches) {
    assert.deepEqual(match.options.label.at(-1), { source: 'iTunes', value: 'Unverified', ambiguous: true });
    assert.equal(match.options.artwork[0].ambiguous, true);
  }
});

test('uncertain release details and covers survive for manual selection only, even with highest priority', () => {
  const albums = [{ ...deezer, track: 3 }, { ...deezer, track: 4 }];
  const hint = { ...mb, musicbrainzRecordingId: 'recording', isrc };
  const uncertain = {
    ...hint, musicbrainzReleaseId: 'unconfirmed', releaseId: 'unconfirmed', barcode, date: '2010-06-18',
    artwork: 'archive.jpg', thumbnail: 'small.jpg', artworkSource: 'Cover Art Archive',
  };
  const preferences = { priorities: { metadata: ['MusicBrainz'], artwork: ['Cover Art Archive'] } };
  const matches = recommend([...albums, uncertain], query, preferences);
  const expected = recommend([...albums, { ...hint, album: '' }], query, preferences);
  assert.equal(matches.length, 2);
  for (const [index, match] of matches.entries()) {
    assert.deepEqual(match.scores, expected[index].scores);
    assert.equal(match.musicbrainzReleaseId, undefined);
    assert.equal(match.musicbrainzRecordingId, 'recording');
    assert.equal(match.releaseId, undefined);
    assert.equal(match.artwork, '');
    assert.equal(match.date, '');
    assert.equal(match.barcode, undefined);
    assert.equal(match.origins.barcode, undefined);
    assert.deepEqual(match.options.artwork, [
      { source: 'Cover Art Archive', value: 'archive.jpg', thumbnail: 'small.jpg', ambiguous: true },
    ]);
    assert.equal(match.options.barcode[0].ambiguous, true);
    assert.equal(match.options.date[0].ambiguous, true);
  }
});

test('a missing position is ambiguous even when many other fields are populated', () => {
  const a = { ...deezer, track: 4 };
  const b = { ...deezer, track: 3, trackCount: 13 };
  const c = { ...apple, releaseId: '001', isrc, barcode, date: '2010', trackCount: 13 };
  for (const rows of [[a, b, c], [a, c, b], [b, c, a], [b, a, c], [c, a, b], [c, b, a]]) {
    const matches = recommend(rows, query);
    assert.equal(matches.length, 2);
    assert.equal(matches.find(m => m.track === 4).trackCount, undefined);
    assert.equal(matches.find(m => m.track === 3).trackCount, 13);
  }
});

test('conflicting known identifiers, dates, lengths or positions prevent cross-edition borrowing', () => {
  const a = {
    ...deezer, releaseId: '123', isrc, barcode, duration: 201,
    date: '2010-04-21', track: 4, trackCount: 12, disc: 1, discCount: 2,
  };
  for (const change of [
    { isrc: 'DEUM70903335' }, { barcode: '234567890123' }, { duration: 225 },
    { date: '2010-06-18', barcode: '' }, { track: 3 }, { trackCount: 13 },
    { disc: 2 }, { discCount: 1 }, { album: 'Hits' }, { artist: 'Another band' },
  ]) assert.equal(compatibleEdition(a, { ...apple, ...change }), false, JSON.stringify(change));
  assert.equal(compatibleEdition(a, { ...a, releaseId: '456' }), false);
  assert.equal(compatibleEdition(a, { ...mb, releaseId: '456', date: '2010-04' }), true);
  assert.equal(compatibleEdition({ ...a, trackCount: undefined }, { ...apple, trackCount: 3 }), false);
  assert.equal(compatibleEdition({ ...a, album: 'New - EP' }, { ...apple, album: 'New - Single' }), false);
});

test('recording-only evidence supplies song facts without borrowing a date or album art', () => {
  const extra = {
    ...song, source: 'Soundcharts', album: '', isrc, date: '2009', artwork: 'wrong',
    composer: 'Composer', language: 'en', bpm: 135, genre: 'Pop',
  };
  const youtube = { ...song, source: 'YouTube', album: '', evidenceOnly: true };
  const [match] = recommend([deezer, extra, youtube], query);
  assert.equal(match.composer, 'Composer');
  assert.equal(match.genre, 'Pop');
  assert.equal(match.bpm, 135);
  assert.equal(match.isrc, isrc);
  assert.equal(match.date, '');
  assert.equal(match.artwork, '');
  assert.deepEqual(match.sources, ['Deezer', 'Soundcharts', 'YouTube']);
  assert.deepEqual(recommend([youtube], query), []);
});

test('normalized guest credits travel together, including when priorities change', () => {
  const a = { ...deezer, title: 'Hong Kong (feat. 王菲季候風)', album: 'Hong Kong', artist: 'The Weeknd' };
  const b = { ...mb, title: 'Hong Kong', album: 'Hong Kong', artist: 'The Weeknd feat. 王菲季候風' };
  for (const preferred of [a, b]) {
    const [match, other] = recommend([a, b], makeQuery('Hong Kong', 'The Weekend'),
      { priorities: { metadata: [preferred.source] } });
    assert.equal(other, undefined);
    assert.deepEqual([match.artist, match.title], [preferred.artist, preferred.title]);
  }
});

test('uses 40/40/20 within weighted categories and neutral agreement for one reporting catalog', () => {
  const all = {
    ...deezer, isrc, duration: 201, albumArtist: 'Band', label: 'Label', barcode,
    date: '2010', track: 4, trackCount: 12, disc: 1, discCount: 1, artwork: 'cover',
    genre: 'Pop', composer: 'Composer', copyright: 'Label', bpm: 100, language: 'en',
  };
  const [match] = recommend([all], query);
  assert.equal(match.score, 80);
  assert.deepEqual(match.scores, {
    reliability: 100, agreement: 50, completeness: 100,
    categories: { recording: 80, release: 80, position: 80, artwork: 80, extras: 80 },
  });
  const [withoutArt] = recommend([{ ...all, artwork: '' }], query);
  assert.equal(withoutArt.score, 72);
  assert.equal(withoutArt.scores.completeness, 90);
});

test('duration is a soft preference and partial titles never outrank exact titles', () => {
  const short = { ...deezer, duration: 201 };
  const long = { ...deezer, duration: 241 };
  const live = { ...deezer, title: song.title + ' (Live)', duration: 201, artwork: 'cover', genre: 'Pop' };
  const matches = recommend([long, live, short, { ...deezer, title: 'Other song' }], query, { duration: 203 });
  assert.deepEqual(matches.map(m => m.duration), [201, 241, 201]);
  assert.ok(matches[0].score > matches[1].score && matches[1].score > matches[2].score);
  assert.equal(matches[0].matchQuality, 'exact');
  assert.equal(matches[2].matchQuality, 'partial');
  assert.ok(matches[2].scores.uncappedScore > matches[2].score);
  assert.equal(recommend([short, long], query, { duration: 242 })[0].duration, 241);
});

test('exact artists precede spelling alternatives and results are limited to the best twelve editions', () => {
  const typo = { ...deezer, artist: 'Lovestond', artwork: 'cover' };
  const [exact, close] = recommend([typo, apple], query);
  assert.equal(exact.matchQuality, 'exact');
  assert.equal(close.matchQuality, 'close');
  assert.ok(exact.score > close.score);
  const many = Array.from({ length: 20 }, (_, id) => ({ ...deezer, releaseId: String(id + 1) }));
  const top = recommend([...many, { ...deezer, releaseId: '21', artwork: 'cover' }], query);
  assert.equal(top.length, 12);
  assert.equal(top[0].releaseId, '21');
});
