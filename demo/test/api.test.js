import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import test from 'node:test';
import { songDetails } from '../../shared/songDetails.js';
import { examples, request, resetDemo } from '../api.js';

const DAY = 86_400_000;
const send = (chat, action, data) => request(chat ? '/' + chat.id : '', {
  method: 'POST', body: JSON.stringify({ action, ...data }),
});
const revert = (chat, checkpoint) => send(chat, 'revert', { checkpoint, revision: chat.revision });
const select = (chat, data) => send(chat, 'select', { index: 0, lookupId: chat.lookupId, ...data });

class Storage {
  getItem(key) { return this[key] ?? null; }
  setItem(key, value) { this[key] = value; }
  removeItem(key) { delete this[key]; }
}

function fixture(t) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new Storage() });
  t.after(resetDemo);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const fetch = t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, /^\/(audio|covers|thumbnails)\/[\w-]+\.(jpg|mp3)$/);
    return new Response(new Uint8Array(path.endsWith('mp3') ? [0xff, 0xfb, 1] : [0xff, 0xd8, 0xff]));
  });
  async function poll(ms = 0) {
    now += ms;
    return (await request(''))[0];
  }
  async function start() {
    await send(null, 'search', { query: examples[0].title });
    let chat = await poll(1000);
    const videoId = chat.videos[0].id;
    chat = await send(chat, 'choose', { videoId });
    await send(chat, 'convert', { videoId, bitrate: 192 });
    await send(chat, 'lookup', examples[0]);
    return poll(1000);
  }
  return { poll, start, fetch };
}

test('unsupported queries return no recordings and each example has two usable results', async t => {
  const { poll, fetch } = fixture(t);
  let chat = await send(null, 'search', { query: 'not a demo song' });
  assert.equal(chat.state, 'searching');
  chat = await poll(1000);
  assert.equal(chat.state, 'results');
  assert.deepEqual(chat.videos, []);
  for (const { title, artist } of examples) {
    for (const query of [title.slice(0, 4), artist, title + ' by ' + artist]) {
      await send(chat, 'search', { query });
      chat = await poll(1000);
      assert.equal(chat.videos.length, 2);
      for (const video of chat.videos) {
        const { initial, suggestion } = songDetails({ query, video });
        assert.deepEqual(suggestion || initial, { title, artist });
      }
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('lookup and edits can finish before conversion, generating one local file across polls', async t => {
  const { start, poll, fetch } = fixture(t);
  const chat = await start();
  assert.equal(chat.state, 'converting');
  assert.ok(chat.percent > 0 && chat.percent < 100);
  assert.equal(chat.lookup, 'done');
  assert.equal(chat.matches.length, 3);
  assert.ok(chat.matches[0].score > chat.matches[1].score);
  const overrides = { title: { value: 'My song' }, genre: { match: 0, option: 1 }, artwork: { video: true } };
  const pending = await select(chat, { overrides });
  assert.equal(pending.state, 'converting');
  assert.equal(pending.selected.artwork, chat.video.thumbnail);
  assert.equal(pending.selected.genre, chat.matches[0].options.genre[1].value);
  assert.equal((await poll(3100)).state, 'tagging');
  const [ready, same] = await Promise.all([poll(800), poll()]);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.audioUrl, same.audioUrl);
  assert.equal((await poll()).audioUrl, ready.audioUrl);
  const blob = resolveObjectURL(ready.audioUrl);
  assert.equal(blob.type, 'audio/mpeg');
  assert.equal(ready.size, blob.size);
  assert.match(await blob.text(), /My song/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.ok(!JSON.stringify(localStorage).includes('blob:'));
  const rewound = await revert(ready, 'release');
  assert.equal(resolveObjectURL(ready.audioUrl), undefined);
  assert.deepEqual(rewound.previousSelection.overrides, overrides);
  await assert.rejects(select(chat), /step has changed/);
  await assert.rejects(revert(ready, 'bitrate'), /step has changed/);
  const earlier = await revert(rewound, 'details');
  assert.equal(earlier.state, 'converted');
  assert.ok(!earlier.lookup && !earlier.previousSelection);
  const bitrate = await revert(earlier, 'bitrate');
  assert.equal(bitrate.state, 'bitrate');
  const video = await revert(bitrate, 'video');
  assert.equal(video.state, 'results');
  assert.equal((await revert(video, 'search')).state, 'draft');
});

test('source priorities and sample identifiers affect recommendations', async t => {
  const { start, poll } = fixture(t);
  const chat = await start();
  const best = chat.matches[0];
  const priorities = { metadata: ['iTunes'], artwork: ['Cover Art Archive'] };
  await send(chat, 'lookup', { ...chat.details, priorities });
  const [changed] = (await poll(1000)).matches;
  assert.notEqual(changed.genre, best.genre);
  assert.notEqual(changed.artwork, best.artwork);
  assert.equal(changed.origins.genre, 'iTunes');
  for (const identifier of [best.barcode, 'https://www.deezer.com/album/' + best.deezerAlbumId]) {
    await send(chat, 'lookup', { ...chat.details, identifier });
    const filtered = await poll(1000);
    assert.deepEqual(filtered.matches.map(m => m.album), [best.album]);
  }
  await send(chat, 'lookup', { ...chat.details, identifier: '11111111' });
  assert.deepEqual((await poll(1000)).matches, []);
});

test('manual tags, local cover reuse, pinning, expiry and deletion survive storage round trips', async t => {
  const { start, poll } = fixture(t);
  await start();
  const chat = await poll(5000);
  const coverUpload = 'data:image/jpeg;base64,/9j/';
  const overrides = { album: { value: 'Local album' } };
  await select(chat, { index: -1, overrides, coverUpload });
  const ready = await poll(1000);
  assert.equal(ready.selected.album, 'Local album');
  assert.equal(ready.selected.thumbnail, coverUpload);
  assert.equal(JSON.stringify(localStorage).split(coverUpload).length, 2);
  const release = await revert(ready, 'release');
  assert.equal(release.previousSelection.coverUpload, coverUpload);
  await select(release, release.previousSelection);
  const resumed = await poll(1000);
  assert.equal(resumed.selected.artwork, coverUpload);
  await send(resumed, 'pin', { pinned: true });
  await poll(500);
  const other = await send(null, 'search', { query: 'Other' });
  assert.equal((await poll()).id, resumed.id);
  await request('/' + other.id, { method: 'DELETE' });
  assert.equal((await request('')).length, 1);
  assert.equal((await poll(DAY)).state, 'expired');
  assert.equal(resolveObjectURL(resumed.audioUrl), undefined);
  assert.ok(!JSON.stringify(localStorage).includes(coverUpload));
  assert.equal(await poll(14 * DAY), undefined);
});

test('asset failures can be retried, and reset releases downloads but preserves unrelated keys', async t => {
  const { start, poll, fetch } = fixture(t);
  localStorage.setItem('unrelated', 'keep');
  await select(await start());
  fetch.mock.mockImplementationOnce(async () => new Response('', { status: 404 }));
  const failed = await poll(5000);
  assert.equal(failed.state, 'converted');
  assert.ok(!failed.selected && failed.tagError);
  await select(failed, { overrides: { artwork: { value: '' } } });
  const ready = await poll(1000);
  assert.equal(ready.hasCover, false);
  assert.ok(resolveObjectURL(ready.audioUrl));
  resetDemo();
  assert.equal(resolveObjectURL(ready.audioUrl), undefined);
  assert.deepEqual(await request(''), []);
  assert.equal(localStorage.getItem('unrelated'), 'keep');
});

test('deleting a pending download prevents a late asset response from restoring it', async t => {
  const { start, poll, fetch } = fixture(t);
  const selected = await select(await start());
  const audio = Promise.withResolvers();
  fetch.mock.mockImplementationOnce(() => audio.promise);
  const create = t.mock.method(URL, 'createObjectURL');
  const pending = poll(5000);
  await request('/' + selected.id, { method: 'DELETE' });
  audio.resolve(new Response(new Uint8Array([0xff, 0xfb, 1])));
  assert.equal(await pending, undefined);
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(await request(''), []);
});
