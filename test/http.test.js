import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chats } from '../server/chats.js';
import { createApp } from '../server/http.js';
import { configuredSources } from '../server/additional.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tempo-http-'));
  const store = new Chats(root, {
    searchVideos: async () => [{ id: 'abcdefghijk', title: 'Demo' }],
    convertAudio: async () => {},
    searchMetadata: async () => [],
    async tagAudio({ dir }) {
      const file = join(dir, 'tagged.mp3');
      await writeFile(file, 'ID3sample');
      return file;
    },
  });
  const server = createApp(store, root);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await store.close();
    await rm(root, { force: true, recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/chats';
  const response = await fetch(url);
  assert.deepEqual(await response.json(), []);
  const header = response.headers.get('set-cookie');
  assert.match(header, /HttpOnly; SameSite=Strict/);
  const cookie = header.split(';')[0];
  function get(path, headers = {}) {
    return fetch(url + path, { headers: { cookie, ...headers } });
  }
  function post(path, data) {
    return fetch(url + path, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
  }
  return { url, store, get, post, cookie };
}

test('HTTP requests are bounded, same-origin and scoped to one browser session', async t => {
  const { url, get, post, cookie } = await fixture(t);
  const sources = await fetch(new URL('/api/sources', url));
  assert.deepEqual(await sources.json(), configuredSources());
  assert.equal((await post('', { query: 'x'.repeat(9000) })).status, 413);
  assert.equal((await get('', { origin: 'https://example.org' })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', body: 'hello' })).status, 415);
  const created = await post('', { query: 'Song by Artist' });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const path = '/' + id;
  assert.equal((await get(path)).status, 200);
  assert.equal((await post(path, { action: 'pin', pinned: true, padding: 'x'.repeat(9000) })).status, 413);
  assert.equal((await fetch(url + path)).status, 404);
  assert.equal((await get(path + '/download')).status, 404);
  assert.equal((await fetch(url + path, { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(url + path, { method: 'DELETE', headers: { cookie } })).status, 200);
  assert.equal((await get(path)).status, 404);
});

test('custom covers have bounded uploads, a session-only preview and deletion with the chat', async t => {
  const { url, get, post, cookie, store } = await fixture(t);
  const { id } = await (await post('', { query: 'Song' })).json();
  const path = '/' + id;
  const preview = path + '/cover';
  assert.equal((await get(preview)).status, 404);
  const wait = () => Promise.all([...store.jobs.values()].map(job => job.done));
  await post(path, { action: 'convert', videoId: 'abcdefghijk', bitrate: 192 });
  await wait();
  const { lookupId } = await (await post(path, { action: 'lookup', title: 'Song' })).json();
  await wait();
  const select = coverUpload => post(path, { action: 'select', index: -1, lookupId, coverUpload });
  const oversized = 'data:image/png;base64,' + Buffer.alloc(1024 * 1024 + 1).toString('base64');
  assert.equal((await select(oversized)).status, 413);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const answer = await select('data:image/png;base64,' + png);
  assert.equal(answer.status, 200);
  assert.ok(!(await answer.text()).includes(png));
  await wait();
  assert.equal((await fetch(url + preview)).status, 404);
  const own = await get(preview);
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await own.arrayBuffer()), Buffer.from(png, 'base64'));
  await fetch(url + path, { method: 'DELETE', headers: { cookie } });
  assert.equal((await get(preview)).status, 404);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM uploads').get().n, 0);
});

test('can seek, download with international filenames, and delete finished audio', async t => {
  const { url, store, get, post, cookie } = await fixture(t);
  const { id } = await (await post('', { query: 'Song by Artist' })).json();
  const path = '/' + id;
  let lookupId;
  for (const data of [
    { action: 'convert', videoId: 'abcdefghijk', bitrate: 192 },
    { action: 'lookup', title: 'Café / Demo', artist: '音' },
    { action: 'select', index: -1 },
  ]) {
    const result = await post(path, { ...data, lookupId });
    assert.equal(result.status, 200);
    lookupId = (await result.json()).lookupId;
    await Promise.all([...store.jobs.values()].map(job => job.done));
  }
  const partial = await get(path + '/audio', { range: 'bytes=3-8' });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 3-8/9');
  assert.equal(await partial.text(), 'sample');
  assert.equal((await get(path + '/audio', { range: 'bytes=11-' })).status, 416);
  const download = await get(path + '/download');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'audio/mpeg');
  assert.ok(download.headers.get('content-disposition').endsWith(encodeURIComponent('音 - Café _ Demo.mp3')));
  assert.equal(await download.text(), 'ID3sample');
  assert.equal((await fetch(url + path + '/download')).status, 404);
  await fetch(url + path, { method: 'DELETE', headers: { cookie } });
  assert.equal((await get(path + '/audio')).status, 404);
});
