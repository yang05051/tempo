import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { rates } from '../../shared/metadata.js';
import songs from '../data/songs.json' with { type: 'json' };
import { tagAudio, tagMp3 } from '../tagging.js';

const audio = Buffer.from('fffb9064aabbccdd', 'hex');
const jpeg = Buffer.from('ffd8ffe000104a464946000102ffd9', 'hex');

async function readTag(blob, source = audio) {
  assert.equal(blob.type, 'audio/mpeg');
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.subarray(0, 6).toString(), 'ID3\x03\0\0');
  const length = bytes.subarray(6, 10);
  assert.ok(length.every(n => n < 128));
  const end = 10 + length.reduce((sum, n) => sum * 128 + n, 0);
  assert.deepEqual(bytes.subarray(end), source);
  const frames = {};
  for (let i = 10; i < end;) {
    const id = bytes.toString('ascii', i, i + 4);
    const size = bytes.readUInt32BE(i + 4);
    assert.ok(size > 0 && i + 10 + size <= end);
    const body = bytes.subarray(i + 10, i + 10 + size);
    if (id === 'APIC') frames[id] = body;
    else if (body[0] === 1) frames[id] = body.toString('utf16le', 3, size - 2);
    else frames[id] = body.toString('latin1', 1, size - 1);
    i += 10 + size;
  }
  return frames;
}

test('writes editable ID3v2.3 tags and replaces previous tags without changing the MP3 frames', async () => {
  const blob = tagMp3(audio, {
    title: '音 · Café 🎵', artist: 'Artist', album: 'Demo', albumArtist: 'Various',
    date: '2026-01-24', genre: 'Ambient', track: 1, trackCount: 7, disc: 1, discCount: 2,
    composer: 'Guest', label: 'Label', bpm: 110, isrc: 'US1234567890', barcode: '001234567890',
    copyright: '© Tempo', language: 'eng',
  }, jpeg);
  assert.deepEqual(await readTag(blob), {
    TIT2: '音 · Café 🎵', TPE1: 'Artist', TALB: 'Demo', TPE2: 'Various',
    TYER: '2026', TDAT: '2401', TCON: 'Ambient', TRCK: '1/7', TPOS: '1/2',
    TCOM: 'Guest', TPUB: 'Label', TBPM: '110', TSRC: 'US1234567890',
    TCOP: '© Tempo', TLAN: 'eng', TXXX: 'barcode\0' + '001234567890',
    APIC: Buffer.concat([Buffer.from('\0image/jpeg\0\x03\0'), jpeg]),
  });
  const edited = tagMp3(await blob.arrayBuffer(), { title: 'Edited', artist: '', year: 2025 });
  assert.deepEqual(await readTag(edited), { TIT2: 'Edited', TYER: '2025' });
});

test('loads the requested bitrate, embeds local artwork or uploads and rejects remote covers', async t => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const media = new Map([['/audio/test-192.mp3', audio], ['/covers/test.png', png]]);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    return new Response(media.get(path) || '<html>');
  });
  const make = artwork => tagAudio({ video: { songId: 'test' }, bitrate: 192, selected: { artwork } });
  const local = await readTag(await make('/covers/test.png'));
  assert.deepEqual(local.APIC, Buffer.concat([Buffer.from('\0image/png\0\x03\0'), png]));
  const uploaded = await readTag(await make('data:image/jpeg;base64,' + jpeg.toString('base64')));
  assert.ok(uploaded.APIC.subarray(-jpeg.length).equals(jpeg));
  await assert.rejects(make('https://example.org/test.jpg'), /demo cover/);
  assert.ok(requests.every(path => media.has(path)));
  media.clear();
  await assert.rejects(make(null), /sample MP3/);
});

test('tags all bundled bitrates and cover variants without changing the audio', async t => {
  const asset = path => readFile(new URL('../assets' + path, import.meta.url));
  t.mock.method(globalThis, 'fetch', async path => new Response(await asset(path)));
  for (const song of songs) {
    const covers = [`/covers/${song.id}.jpg`, `/covers/${song.id}-single.jpg`, `/thumbnails/${song.id}.jpg`];
    for (const [i, bitrate] of rates.entries()) {
      const artwork = covers[i % covers.length];
      const sample = await asset(`/audio/${song.id}-${bitrate}.mp3`);
      // CBR samples include a small amount of encoder delay and frame padding.
      assert.ok(Math.abs(sample.length * 8 / (bitrate * 1000) - song.duration) < 0.1);
      const blob = await tagAudio({ video: { songId: song.id }, bitrate, selected: { ...song, artwork } });
      const frames = await readTag(blob, sample);
      assert.equal(frames.TIT2, song.title);
      assert.ok(frames.APIC.includes(await asset(artwork)));
    }
  }
});
