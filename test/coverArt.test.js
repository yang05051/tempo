import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveCover, fetchArchiveArtwork } from '../server/coverArt.js';

const releaseId = 'e8e33175-b2e2-414c-8d89-962205a0d809';
const listing = 'https://coverartarchive.org/release/' + releaseId;
const artwork = listing + '/46594140941-1200.jpg';
const item = 'mbid-' + releaseId;
const indexPath = '/' + item + '/index.json';
const imagePath = '/' + item + '/' + item + '-46594140941_thumb1200.jpg';
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);

test('follows the archive and mirror redirects for the release and its front JPEG', async t => {
  const images = [
    { id: 1, front: false, approved: true },
    { id: 2, front: true, approved: false },
    { id: 46594140941, front: true, approved: true, image: 'https://example.org/image.png' },
  ];
  const stub = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (url === listing) return Response.redirect('https://archive.org/download' + indexPath, 307);
    if (url === artwork) return Response.redirect('https://archive.org/download' + imagePath, 307);
    if (url.startsWith('https://archive.org/download/')) {
      return Response.redirect(url.replace('archive.org/download', 'ia601806.us.archive.org/31/items'), 302);
    }
    if (url.endsWith(indexPath)) return Response.json({ images });
    if (url.endsWith(imagePath)) return new Response(jpeg);
    throw new Error('Unexpected request');
  });
  assert.deepEqual(await archiveCover(releaseId), { artwork, thumbnail: listing + '/46594140941-250.jpg' });
  assert.deepEqual(await fetchArchiveArtwork(artwork), jpeg);
  assert.equal(stub.mock.callCount(), 6);
});

test('rejects untrusted identifiers, image URLs and redirects before following them', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => new Response(jpeg));
  for (const value of [null, '', releaseId + '/front', releaseId + '?x']) {
    assert.equal(await archiveCover(value), null);
  }
  for (const value of [null, artwork.replace('.org', '.org.example.com'), artwork + '/foo', artwork + '?x']) {
    assert.equal(await fetchArchiveArtwork(value), null);
  }
  assert.equal(stub.mock.callCount(), 0);
  for (const url of ['https://example.org/download' + imagePath, 'http://archive.org/download' + imagePath,
    'https://archive.org/download' + indexPath, 'https://archive.org@localhost/download' + imagePath]) {
    const before = stub.mock.callCount();
    stub.mock.mockImplementation(async () => Response.redirect(url, 307));
    assert.equal(await fetchArchiveArtwork(artwork), null);
    assert.equal(stub.mock.callCount(), before + 1);
  }
});

test('artwork is optional on missing, malformed, oversized and offline responses', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  assert.equal(await archiveCover(releaseId), null);
  for (const images of [[], [{ front: false, id: 1 }], [{ front: true, id: '../other' }]]) {
    stub.mock.mockImplementation(async () => Response.json({ images }));
    assert.equal(await archiveCover(releaseId), null);
  }
  stub.mock.mockImplementation(async () => new Response('<html>'));
  assert.equal(await fetchArchiveArtwork(artwork), null);
  stub.mock.mockImplementation(async () => new Response(Buffer.concat([jpeg, Buffer.alloc(4 * 1024 * 1024)])));
  assert.equal(await fetchArchiveArtwork(artwork), null);
  stub.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.equal(await archiveCover(releaseId), null);
  assert.equal(await fetchArchiveArtwork(artwork), null);
  const signal = AbortSignal.abort();
  await assert.rejects(archiveCover(releaseId, { signal }), { name: 'AbortError' });
  await assert.rejects(fetchArchiveArtwork(artwork, { signal }), { name: 'AbortError' });
});
