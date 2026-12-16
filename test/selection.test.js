import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { resolveSelection } from '../server/selection.js';
import { tagAudio } from '../server/media.js';

const chat = {
  id: 'chat', details: { title: 'Song', artist: 'Artist', identifier: 'DEUM70903334' },
  matches: [{
    title: 'Song', artist: 'Artist', album: 'Studio', genre: 'Dance', year: '2010', date: '2010-04-21',
    track: 4, trackCount: 12, artwork: 'first.jpg', thumbnail: 'first-small.jpg', artworkSource: 'Deezer',
    source: 'Deezer', score: 94, origins: { title: 'Deezer', genre: 'Deezer', artwork: 'Deezer' },
    options: {
      genre: [{ source: 'Deezer', value: 'Dance' }, { source: 'iTunes', value: 'Pop' }],
      artwork: [{ source: 'Cover Art Archive', value: 'other.jpg', thumbnail: 'other-small.jpg' }],
    },
  }, {
    title: 'Song', artist: 'Artist', album: 'Studio', options: {
      track: [{ source: 'MusicBrainz', value: 3 }], trackCount: [{ source: 'Deezer', value: 13 }],
    },
  }],
};

test('mixed choices resolve by lookup index without changing the recommendation', () => {
  const original = structuredClone(chat);
  const overrides = {
    track: { match: 1, option: 0 }, trackCount: { match: 1, option: 0 },
    genre: { match: 0, option: 1 }, artwork: { match: 0, option: 0 },
    artist: { value: '' }, date: { value: '2012-02-29' }, isrc: { value: 'de-um7-09-03334' },
    barcode: { value: '001234567890' }, bpm: { value: '121' },
  };
  const { selected, previousSelection } = resolveSelection(chat, { index: 0, overrides });
  assert.deepEqual(previousSelection, { index: 0, overrides });
  assert.equal(selected.title, 'Song');
  assert.ok(!selected.artist && !selected.options && !selected.score);
  assert.equal(selected.genre, 'Pop');
  assert.equal(selected.track, 3);
  assert.equal(selected.trackCount, 13);
  assert.equal(selected.artwork, 'other.jpg');
  assert.equal(selected.thumbnail, 'other-small.jpg');
  assert.equal(selected.artworkSource, 'Cover Art Archive');
  assert.equal(selected.year, '2012');
  assert.equal(selected.isrc, 'DEUM70903334');
  assert.equal(selected.barcode, '001234567890');
  assert.equal(selected.bpm, 121);
  assert.equal(selected.origins.title, 'Deezer');
  assert.equal(selected.origins.track, 'MusicBrainz');
  assert.equal(selected.origins.date, 'Manual');
  assert.equal(selected.origins.genre, 'iTunes');
  assert.deepEqual(chat, original);
});

test('clearing a date, position or cover also clears the related fields', () => {
  const blank = { value: '' };
  const { selected } = resolveSelection(chat, { index: 0, overrides: { date: blank, artwork: blank, track: blank } });
  for (const key of ['date', 'year', 'track', 'trackCount', 'artwork', 'thumbnail', 'artworkSource']) {
    assert.ok(!(key in selected));
  }
  const manual = resolveSelection(chat, { index: -1, overrides: { title: { value: 'New' }, genre: { match: 0, option: 1 } } });
  assert.deepEqual(manual.selected, {
    title: 'New', artist: 'Artist', source: 'Manual', genre: 'Pop', origins: { title: 'Manual', genre: 'iTunes' },
  });
});

test('rejects malformed tags, unknown fields, remote artwork and invalid source references', () => {
  for (const overrides of [
    [], null, { title: { value: ' ' } }, { date: { value: '2023-02-29' } },
    { genre: { value: 2 } }, { track: { value: '13' } }, { discCount: { value: '1' } },
    { artist: { value: 'B\0C' } }, { album: { value: 'a'.repeat(1025) } },
    { barcode: { value: '123.456' } }, { isrc: { value: 'no' } }, { score: { value: '100' } },
    { artwork: { value: 'https://example.org/anything.jpg' } }, { thumbnail: { value: 'x' } },
    { genre: { match: 2, option: 0 } }, { genre: { match: 0, option: 2 } },
    { title: { match: 0, option: 0 } }, { genre: { match: 0, option: 0, value: 'Pop' } },
    JSON.parse('{"__proto__":{"value":"x"}}'),
  ]) {
    assert.throws(() => resolveSelection(chat, { index: 0, overrides }), { status: 400 });
  }
  for (const coverUpload of [true, {}, '', 'data:image/jpeg;base64,SGVsbG8=', 'https://example.org']) {
    assert.throws(() => resolveSelection(chat, { index: 0, coverUpload }), { status: 400 });
  }
});

test('mixed source values, manual edits and an uploaded JPEG reach the MP3 without changing the audio', async t => {
  const ffmpeg = process.env.FFMPEG_PATH || (existsSync('.tools/bin/ffmpeg') ? resolve('.tools/bin/ffmpeg') : 'ffmpeg');
  if (spawnSync(ffmpeg, ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg unavailable');
  const dir = await mkdtemp(join(tmpdir(), 'tempo-selected-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'audio.mp3');
  const media = (...args) => execFileSync(ffmpeg, ['-loglevel', 'error', ...args]);
  media('-f', 'lavfi', '-i', 'sine=frequency=555:duration=1', input);
  const cover = media('-f', 'lavfi', '-i', 'color=c=green:size=32x32', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-');
  const { selected, upload } = resolveSelection(chat, {
    index: 0, coverUpload: 'data:image/jpeg;base64,' + cover.toString('base64'),
    overrides: { genre: { match: 0, option: 1 }, composer: { value: 'Guest Writer' }, date: { value: '2012' } },
  });
  const output = await tagAudio({ input, dir, metadata: selected, artwork: upload });
  const bytes = await readFile(output);
  for (const tag of ['Song', 'Studio', 'Pop', 'Guest Writer', '2012', '4/12', cover]) assert.ok(bytes.includes(tag));
  assert.ok(!bytes.includes('Dance'));
  const hash = file => media('-i', file, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-');
  assert.deepEqual(hash(output), hash(input));
});

test('a video thumbnail choice can only refer to the video selected for this chat', () => {
  const request = { index: -1, overrides: { artwork: { video: true } } };
  const videoChat = { ...chat, video: { id: 'abcde-01234', thumbnail: 'unrelated' } };
  const { selected } = resolveSelection(videoChat, request);
  assert.equal(selected.artworkSource, 'YouTube');
  assert.equal(selected.thumbnail, 'https://i.ytimg.com/vi/abcde-01234/mqdefault.jpg');
  assert.throws(() => resolveSelection(chat, request), { status: 400 });
  request.overrides.artwork.url = 'https://other.example/image';
  assert.throws(() => resolveSelection(videoChat, request), { status: 400 });
});
