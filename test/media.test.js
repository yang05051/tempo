import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { convertAudio, restoreAudio, searchVideos, tagAudio } from '../server/media.js';
import { catalogHints, extractLabeledIdentifiers } from '../server/videoHints.js';

const id = 'Abcdef-123_';
const ffmpeg = process.env.FFMPEG_PATH ||
  (existsSync('.tools/bin/ffmpeg') ? resolve('.tools/bin/ffmpeg') : 'ffmpeg');

// Keep every test offline. Use a local executable to check exactly what yt-dlp receives.
async function downloader(t, script) {
  const dir = await mkdtemp(join(tmpdir(), 'tempo media-'));
  const previous = process.env.YT_DLP_PATH;
  t.after(async () => {
    if (previous === undefined) delete process.env.YT_DLP_PATH;
    else process.env.YT_DLP_PATH = previous;
    await rm(dir, { force: true, recursive: true });
  });
  const stub = join(dir, 'yt-dlp.cjs');
  await writeFile(stub, `#!/usr/bin/env node
    const assert = require('node:assert/strict');
    const args = process.argv.slice(2);
    assert.ok(args.includes('--ignore-config'));
    assert.equal(args.at(-2), '--');
    ${script}
  `, { mode: 0o700 });
  process.env.YT_DLP_PATH = stub;
  return dir;
}

test('rejects invalid IDs, bitrates and queries before starting any tools', async () => {
  await assert.rejects(convertAudio({ id: 'https://example.org', bitrate: 192 }), /video ID/);
  await assert.rejects(convertAudio({ id: [id], bitrate: 320 }), /video ID/);
  for (const bitrate of ['128', 0, 127, 321, 400]) {
    await assert.rejects(convertAudio({ id, bitrate }), /bitrate/);
  }
  for (const query of ['', '   ', 'a'.repeat(321), 'bad\0query']) {
    await assert.rejects(searchVideos(query), /song title in 320 characters or fewer/);
  }
  const signal = AbortSignal.abort();
  await assert.rejects(searchVideos('Some song', { signal }), { name: 'AbortError' });
});

test('treats a search as one literal argument, filters duplicates and live videos and limits results', async t => {
  const query = 'A song by Someone & "Friends" --help';
  await downloader(t, `
    assert.equal(args.at(-1), ${JSON.stringify('ytsearch12:' + query)});
    const video = {id: '${id}', title: 'Song', uploader: 'Singer', duration: 125.4, view_count: 20};
    function emit(fields) { console.log(JSON.stringify({...video, ...fields})); }
    emit({id: 'invalid'});
    emit({id: 'abcdefghijk', live_status: 'is_live'});
    emit({id: 'lmnopqrstuv', duration: 1801});
    emit({});
    emit({title: 'Duplicate'});
    for (let i = 0; i < 10; i++) emit({id: '0123456789' + i});
  `);
  const results = await searchVideos(query);
  assert.equal(results.length, 8);
  assert.deepEqual(results[0], {
    id, title: 'Song', channel: 'Singer', duration: 125, views: 20,
    thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  });
  assert.equal(results[1].id, '01234567890');
});

test('video hints require matching code labels and reject untrusted links and invalid fields', () => {
  assert.deepEqual(extractLabeledIdentifiers(
    'ISRC: de-um7-09-03334, ISRC DEUM70903334, EAN-13: 0602527192406 UPC 602527192406',
  ), ['DEUM70903334', '0602527192406', '602527192406']);
  assert.equal(catalogHints({
    track: 'Title', album: 'bad\nvalue', artists: [null], isrc: '602527192406', barcode: 'DEUM70903334',
    description: [
      'Phone: 123456789012', 'DEUM70903334', 'ISRC 602527192406', 'UPC DEUM70903334',
      'ISRC DEUM709033345', 'Barcode 123456789', 'https://deezer.com.evil.org/track/123',
      'https://evil.org/track/123', 'https://deezer.com/artist/42', 'https://deezer.com/album/432/extra',
    ].join('\n'),
  }), undefined);
  assert.deepEqual(catalogHints({ track: 'Song', artists: ['Name'], album: ' Album ' }),
    { identifiers: [], title: 'Song', artist: 'Name', album: 'Album' });
  const description = Array.from({ length: 20 }, (_, i) => 'UPC ' + (10000000 + i)).join(' ');
  assert.equal(catalogHints({ description }).identifiers.length, 6);
});

test('flat search retains canonical identifiers and discards descriptions and tracking parameters', async t => {
  const description = 'ISRC: DEUM70903334\n(https://www.deezer.com/de/track/4232339?utm_source=x) ' +
    'https://deezer.com/track/4232339 https://deezer.com/album/394013#fragment';
  await downloader(t, `
    console.log(JSON.stringify({ id: '${id}', title: 'Song', duration: 201, description: ${JSON.stringify(description)} }));
  `);
  const [video] = await searchVideos('Song');
  assert.deepEqual(video.catalogHints, {
    identifiers: ['DEUM70903334', 'https://www.deezer.com/track/4232339', 'https://www.deezer.com/album/394013'],
  });
  assert.equal(video.description, undefined);
});

test('full extraction supplies music credits before download progress, ignoring malformed metadata', async t => {
  const info = {
    track: 'Bye Bye Bye', artist: 'Lovestoned', album: 'Rising Love', isrc: 'DE-UM7-09-03334',
    upc: '602527338408', description: 'ISRC DEUM70903334\n50.0 500000000 3600',
  };
  const dir = await downloader(t, `
    assert.ok(args.includes('--no-simulate'));
    assert.match(args[args.indexOf('--print') + 1], /^video:metadata .*description/);
    console.log('metadata malformed');
    console.log('metadata ' + JSON.stringify(${JSON.stringify(info)}));
    console.log('35.0 2500 201');
  `);
  const hints = [];
  const controller = new AbortController();
  await assert.rejects(convertAudio({
    id, dir, bitrate: 192, signal: controller.signal, onMetadata(data) { hints.push(data); },
    onProgress(stage, percent) { if (percent === 35) controller.abort(); },
  }), { name: 'AbortError' });
  assert.deepEqual(hints, [{
    identifiers: ['DEUM70903334', '602527338408'], title: 'Bye Bye Bye', artist: 'Lovestoned', album: 'Rising Love',
  }]);
});

test('rejects oversized output and hides diagnostics in user-facing errors', async t => {
  await downloader(t, `
    if (args.at(-1).endsWith('large')) process.stdout.write('x'.repeat(1024 * 1024 + 1));
    else { console.error('/private/path'); process.exitCode = 1; }
  `);
  await assert.rejects(searchVideos('large'), /too much output/);
  await assert.rejects(searchVideos('failure'), error => {
    assert.match(error.message, /search failed/);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});

test('cancelling a download stops the child process and clears the scratch directory', { timeout: 5000 }, async t => {
  const dir = await downloader(t, `
    console.log('35.0 2500 120');
    setInterval(() => {}, 1000);
  `);
  const controller = new AbortController();
  await assert.rejects(convertAudio({
    id, dir, bitrate: 192, signal: controller.signal,
    onProgress(stage, percent) { if (percent === 35) controller.abort(); },
  }), { name: 'AbortError' });
  assert.deepEqual(await readdir(dir), ['yt-dlp.cjs']);
});

test('failed or cancelled edits remove partials and preserve both MP3s', { timeout: 5000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tempo edit-'));
  const previous = process.env.FFMPEG_PATH;
  t.after(async () => {
    if (previous === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previous;
    await rm(dir, { force: true, recursive: true });
  });
  const stub = join(dir, 'ffmpeg.cjs');
  process.env.FFMPEG_PATH = stub;
  const audio = join(dir, 'audio.mp3');
  const tagged = join(dir, 'tagged.mp3');
  await writeFile(audio, 'original');
  await writeFile(tagged, 'tagged');
  const partial = `#!/usr/bin/env node
    require('node:fs').writeFileSync(process.argv.at(-1), 'partial');
  `;
  await writeFile(stub, partial + 'process.exit(1);', { mode: 0o700 });
  const files = await readdir(dir);
  await assert.rejects(restoreAudio({ dir }), /restore the MP3/);
  assert.deepEqual(await readdir(dir), files);

  await writeFile(stub, partial + 'setInterval(() => {}, 1000);');
  const controller = new AbortController();
  const cancelled = assert.rejects(restoreAudio({ dir, signal: controller.signal }), { name: 'AbortError' });
  try {
    await t.waitFor(async () => assert.equal((await readdir(dir)).length, files.length + 1));
  } finally {
    controller.abort();
    await cancelled;
  }
  assert.deepEqual(await readdir(dir), files);
  assert.equal(await readFile(audio, 'utf8'), 'original');
  assert.equal(await readFile(tagged, 'utf8'), 'tagged');
});

test('encodes a 320 kbps MP3 and writes and removes tags and artwork without re-encoding', async t => {
  if (spawnSync(ffmpeg, ['-version']).error?.code === 'ENOENT') {
    return t.skip('Install FFmpeg to exercise encoding and tagging.');
  }
  const dir = await downloader(t, `
    assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=${id}');
    const output = require('node:path').join(args[args.indexOf('--paths') + 1], args[args.indexOf('--output') + 1]);
    require('node:fs').copyFileSync(require('node:path').join(__dirname, 'sample.wav'), output);
    console.log('58.9 1000 1');
  `);
  function media(...args) {
    return execFileSync(ffmpeg, ['-loglevel', 'error', ...args]);
  }
  media('-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', join(dir, 'sample.wav'));
  const artwork = media('-f', 'lavfi', '-i', 'color=c=blue:size=32x32', '-frames:v', '1',
    '-f', 'image2pipe', '-c:v', 'mjpeg', '-');
  const progress = [];
  const input = await convertAudio({
    id, dir, bitrate: 320, onProgress(stage, percent) { progress.push([stage, percent]); },
  });
  assert.deepEqual(progress.slice(0, 4), [
    ['downloading', 0], ['downloading', 58], ['downloading', 100], ['encoding', 0],
  ]);
  assert.deepEqual(progress.at(-1), ['encoding', 100]);
  const original = await readFile(input);
  assert.ok(original.length > 39500 && original.length < 44000);
  const metadata = {
    title: 'Song', artist: 'Artist', album: 'Album', albumArtist: 'Various',
    date: '2025-04-21', genre: 'Jazz', track: 1, trackCount: 7, isrc: 'US1234567890',
  };
  const output = await tagAudio({ input, dir, metadata, artwork });
  const tagged = await readFile(output);
  assert.equal(tagged.subarray(0, 4).toString(), 'ID3\x03');
  for (const tag of ['TIT2', 'TPE1', 'TPE2', 'TALB', 'TYER', 'TCON', 'TRCK', 'TSRC', 'APIC',
    'Song', 'Artist', 'Album', 'Various', '2025', 'Jazz', '1/7', 'US1234567890', artwork]) {
    assert.ok(tagged.includes(tag));
  }
  const audio = file => media('-i', file, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-');
  const hash = audio(input);
  assert.deepEqual(audio(output), hash);
  await rm(input);
  assert.equal(await restoreAudio({ dir }), input);
  assert.deepEqual(audio(input), hash);
  assert.deepEqual(await readFile(output), tagged);
  const restored = await readFile(input);
  assert.notEqual(restored.subarray(0, 3).toString(), 'ID3');
  assert.notEqual(restored.subarray(-128, -125).toString(), 'TAG');
  for (const tag of ['Song', 'Artist', 'Album', 'US1234567890', 'APIC', artwork]) {
    assert.ok(!restored.includes(tag));
  }
  const plain = await tagAudio({ input, dir, metadata: { title: 'New song', year: '2026' }, artwork: null });
  const withoutCover = await readFile(plain);
  assert.ok(withoutCover.includes('2026'));
  assert.ok(!withoutCover.includes('APIC'));
});
