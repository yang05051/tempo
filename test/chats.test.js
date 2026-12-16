import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Chats } from '../server/chats.js';

const query = 'Song by Artist';
const convert = { action: 'convert', videoId: 'abcdefghijk', bitrate: 320 };
const choose = { action: 'choose', videoId: convert.videoId };
const lookup = { action: 'lookup', title: 'Song', artist: 'Artist' };
const selection = chat => ({ action: 'select', lookupId: chat.lookupId, index: 1 });
const match = { title: 'Song', artist: 'Artist', album: 'Studio', artwork: 'https://example.org/cover' };
const revert = async (store, chat, checkpoint, revision = chat.revision) =>
  store.act(chat, { action: 'revert', checkpoint, revision });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tempo-chats-'));
  const services = {
    searchVideos: t.mock.fn(async () => [{ id: convert.videoId, title: query }]),
    searchMetadata: t.mock.fn(async () => [{ ...match, album: 'Live' }, match]),
    fetchArtwork: t.mock.fn(async () => Buffer.from('cover')),
    convertAudio: t.mock.fn(async ({ dir, onProgress }) => {
      onProgress('encoding', 100);
      const input = join(dir, 'audio.mp3');
      await writeFile(input, 'audio');
      return input;
    }),
    tagAudio: t.mock.fn(async ({ input, dir }) => {
      const output = join(dir, 'tagged.mp3');
      await writeFile(output, 'tags+' + await readFile(input, 'utf8'));
      return output;
    }),
    restoreAudio: t.mock.fn(async ({ dir }) => {
      const input = join(dir, 'audio.mp3');
      const tagged = await readFile(join(dir, 'tagged.mp3'), 'utf8');
      await writeFile(input, tagged.replace(/^tags\+/, ''));
      return input;
    }),
  };
  let store = new Chats(root, services);
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  async function restart() {
    await store.close();
    store = new Chats(root, services);
    return store;
  }
  return { store, services, restart, root };
}

async function readyChat(t) {
  const context = await fixture(t);
  const { store } = context;
  const chat = store.start('alice', query);
  await settle(store);
  store.act(chat, choose);
  assert.equal(chat.state, 'bitrate');
  store.act(chat, convert);
  store.act(chat, lookup);
  await settle(store);
  store.act(chat, selection(chat));
  await settle(store);
  assert.equal(chat.state, 'ready');
  return { ...context, chat, dir: join(context.root, chat.id) };
}

// Conversion can enqueue a tagging job as it finishes. Wait for both without sleeps.
async function settle(store, kind) {
  for (;;) {
    const jobs = [...store.jobs.values()].filter(job => !kind || job.kind === kind);
    if (!jobs.length) return;
    await Promise.all(jobs.map(job => job.done));
  }
}

test('enforces ownership, action order, and validated input at each step', async t => {
  const { store } = await fixture(t);
  assert.throws(() => store.start('alice', '  '), { status: 400 });
  assert.deepEqual(store.list('alice'), []);
  const chat = store.start('alice', query);
  const reject = (action, status) => assert.throws(() => store.act(chat, action), { status });
  assert.deepEqual(store.list('bob'), []);
  assert.throws(() => store.get('bob', chat.id), { status: 404 });
  reject(convert, 409);
  await settle(store);
  reject(lookup, 409);
  reject({ action: 'pin', pinned: 'false' }, 400);
  reject({ ...choose, videoId: 'notinresult' }, 400);
  reject({ ...convert, videoId: 'notinresult' }, 400);
  reject({ ...convert, bitrate: 321 }, 400);
  store.act(chat, choose);
  reject({ ...convert, videoId: 'notinresult' }, 409);
  store.act(chat, convert);
  reject(convert, 409);
  reject({ ...lookup, title: ' ' }, 400);
  store.act(chat, lookup);
  reject(lookup, 409);
  reject(selection(chat), 409);
  await settle(store);
  const previous = selection(chat);
  store.act(chat, lookup);
  await settle(store);
  reject(previous, 409);
  reject({ ...selection(chat), index: 2 }, 400);
  reject({ ...selection(chat), index: -1, year: '201x' }, 400);
  assert.throws(() => store.file(chat), { status: 404 });
});

test('accepts an omitted or blank artist in both catalog and manual workflows', async t => {
  const { store, services } = await fixture(t);
  const chat = store.start('alice', 'Song');
  await settle(store);
  store.act(chat, convert);
  for (const details of [{ title: 'Song' }, { title: 'Song', artist: '  ' }]) {
    store.act(chat, { action: 'lookup', ...details });
    await settle(store);
    assert.deepEqual(services.searchMetadata.mock.calls.at(-1).arguments.slice(0, 2), ['Song', '']);
  }
  store.act(chat, { ...selection(chat), index: -1 });
  await settle(store);
  assert.equal(chat.state, 'ready');
  assert.equal(chat.selected.title, 'Song');
  assert.ok(!chat.selected.artist);
});

test('lookup forwards priorities and video context with a validated identifier', async t => {
  const { store, services } = await fixture(t);
  services.searchVideos.mock.mockImplementationOnce(async () => [
    { id: convert.videoId, title: 'Artist - Song (Official Video)', channel: 'Artist', duration: 183 },
  ]);
  const chat = store.start('alice', query);
  await settle(store);
  store.act(chat, convert);
  for (const identifier of [42, 'https://example.com/track/123', 'unrecognized']) {
    assert.throws(() => store.act(chat, { ...lookup, identifier }), { status: 400 });
  }
  const priorities = { metadata: ['iTunes', 'iTunes', 'unrecognized'], artwork: ['Cover Art Archive'] };
  store.act(chat, { ...lookup, priorities, identifier: ' DEUM70903334 ' });
  await settle(store);
  const options = services.searchMetadata.mock.calls[0].arguments[2];
  assert.deepEqual(options.videoDetails, { title: 'Song', artist: 'Artist' });
  assert.equal(options.duration, 183);
  assert.equal(options.identifier, 'DEUM70903334');
  assert.equal(chat.details.identifier, options.identifier);
  assert.deepEqual(options.priorities.artwork, ['Cover Art Archive', 'Deezer']);
  assert.equal(options.priorities.metadata[0], 'iTunes');
  assert.ok(!options.priorities.metadata.includes('unrecognized'));
});

test('uploaded artwork and edits survive failed tagging, a release rewind and restart without leaking into chat JSON', async t => {
  const { store, services, restart } = await fixture(t);
  t.mock.method(console, 'error', () => {});
  const chat = store.start('alice', query);
  await settle(store);
  store.act(chat, convert);
  store.act(chat, lookup);
  await settle(store);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const overrides = { album: { match: 0, option: 0 }, label: { value: 'My Label' } };
  const old = { ...selection(chat), overrides, coverUpload: 'data:image/png;base64,' + png };
  services.tagAudio.mock.mockImplementationOnce(async () => { throw new Error('Try again'); });
  store.act(chat, old);
  await settle(store);
  assert.equal(chat.tagError, 'Try again');
  assert.deepEqual(chat.previousSelection, { index: 1, overrides, coverUpload: true });
  assert.ok(!JSON.stringify(store.list('alice')).includes(png));
  assert.ok(!store.db.prepare('SELECT data FROM chats').get().data.includes(png));
  store.act(chat, { ...selection(chat), ...chat.previousSelection });
  await settle(store);
  assert.equal(chat.selected.album, 'Live');
  assert.equal(chat.selected.label, 'My Label');
  assert.equal(chat.selected.artwork, '/api/chats/' + chat.id + '/cover');
  assert.equal(chat.hasCover, true);
  await revert(store, chat, 'release');
  const restored = await restart();
  const resumed = restored.get('alice', chat.id);
  assert.throws(() => restored.act(resumed, old), { status: 409 });
  restored.act(resumed, { ...selection(resumed), ...resumed.previousSelection });
  await settle(restored);
  assert.equal(services.fetchArtwork.mock.callCount(), 0);
  assert.equal(services.convertAudio.mock.callCount(), 1);
  assert.equal(services.tagAudio.mock.callCount(), 3);
  for (const { arguments: [job] } of services.tagAudio.mock.calls) {
    assert.deepEqual(job.artwork, Buffer.from(png, 'base64'));
  }
  await revert(restored, resumed, 'details');
  assert.ok(!resumed.previousSelection);
  assert.throws(() => restored.cover(resumed), { status: 404 });
  assert.equal(restored.db.prepare('SELECT COUNT(*) AS n FROM uploads').get().n, 0);
});

test('automatic artwork follows the original release and explicit covers disable fallback', async t => {
  const { store, services } = await fixture(t);
  const options = { artwork: [{ source: 'Cover Art Archive', value: 'archived', thumbnail: 'thumb' }] };
  services.searchMetadata.mock.mockImplementationOnce(async () => [match, { ...match, options }]);
  const chat = store.start('alice', query);
  await settle(store);
  store.act(chat, convert);
  store.act(chat, lookup);
  await settle(store);
  store.act(chat, { ...selection(chat), overrides: { album: { value: 'Personal edition' } } });
  await settle(store);
  const [base, automatic] = services.fetchArtwork.mock.calls[0].arguments;
  assert.equal(base.album, 'Studio');
  assert.equal(base.options, options);
  assert.equal(automatic.explicit, false);
  await revert(store, chat, 'release');
  store.act(chat, { ...selection(chat), overrides: { artwork: { match: 1, option: 0 } } });
  await settle(store);
  const [art, chosen] = services.fetchArtwork.mock.calls[1].arguments;
  assert.equal(art.artwork, 'archived');
  assert.equal(chosen.explicit, true);
  await revert(store, chat, 'release');
  store.act(chat, { ...selection(chat), overrides: { artwork: { value: '' } } });
  await settle(store);
  assert.equal(chat.hasCover, false);
  assert.equal(services.fetchArtwork.mock.callCount(), 2);
});

test('pins sort ahead of newer chats, survive restart, and respect retention', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { store, restart } = await fixture(t);
  const older = store.start('alice', query);
  await settle(store);
  store.act(older, { action: 'pin', pinned: true });
  now += 1000;
  const newer = store.start('alice', 'Another song');
  await settle(store);
  assert.ok(older.updated < newer.updated);
  assert.equal(store.list('alice')[0], older);
  const restored = await restart();
  const pinned = restored.list('alice')[0];
  assert.equal(pinned.id, older.id);
  assert.equal(pinned.pinned, true);
  restored.act(pinned, { action: 'pin', pinned: false });
  assert.equal(pinned.pinned, false);
  restored.act(pinned, { action: 'pin', pinned: true });
  now += 15 * 86_400_000;
  restored.sweep();
  assert.deepEqual(restored.list('alice'), []);
});

for (const [checkpoint, state] of [['search', 'draft'], ['video', 'results'], ['bitrate', 'bitrate']]) {
  test(`returning to ${checkpoint} removes generated files and rejects stale checkpoints`, async t => {
    const { store, chat, dir, restart } = await readyChat(t);
    const revision = chat.revision;
    await writeFile(join(dir, 'orphan.part'), 'old');
    assert.equal(await revert(store, chat, checkpoint), chat);
    assert.equal(chat.state, state);
    assert.notEqual(chat.revision, revision);
    assert.ok(!chat.selected && !chat.lookup && !chat.details);
    assert.equal(chat.matches.length, 0);
    await assert.rejects(readdir(dir), { code: 'ENOENT' });
    await assert.rejects(revert(store, chat, 'release'), { status: 409 });
    await assert.rejects(revert(store, chat, 'search', revision), { status: 409 });
    const restored = await restart();
    const resumed = restored.get('alice', chat.id);
    assert.equal(resumed.state, state);
    if (state === 'draft') restored.act(resumed, { action: 'search', query: 'Another song' });
    if (state === 'results') restored.act(resumed, choose);
    if (state === 'bitrate') restored.act(resumed, { ...convert, bitrate: 128 });
    await settle(restored);
    assert.equal(resumed.state, { draft: 'results', results: 'bitrate', bitrate: 'converted' }[state]);
  });
}

for (const checkpoint of ['release', 'details']) {
  test(`editing ${checkpoint} restores audio and allows retagging after restart`, async t => {
    const { store, services, chat, dir, restart } = await readyChat(t);
    await writeFile(join(dir, 'cover.jpg'), 'old');
    const matches = structuredClone(chat.matches);
    const previous = selection(chat);
    await revert(store, chat, checkpoint);
    assert.equal(chat.state, 'converted');
    assert.ok(!chat.selected);
    assert.deepEqual(chat.matches, checkpoint === 'release' ? matches : []);
    if (checkpoint === 'details') assert.ok(!chat.lookup && !chat.details);
    assert.throws(() => store.file(chat), { status: 404 });
    assert.deepEqual(await readdir(dir), ['audio.mp3']);
    assert.equal(services.restoreAudio.mock.callCount(), 1);

    const restored = await restart();
    const resumed = restored.get('alice', chat.id);
    if (checkpoint === 'details') {
      restored.act(resumed, { ...lookup, title: 'Another song' });
      await settle(restored);
    }
    assert.throws(() => restored.act(resumed, previous), { status: 409 });
    restored.act(resumed, { ...selection(resumed), index: 0 });
    await settle(restored);
    assert.equal(resumed.selected.album, 'Live');
    assert.equal(await readFile(restored.file(resumed), 'utf8'), 'tags+audio');
    assert.deepEqual(await readdir(dir), ['tagged.mp3']);
    assert.equal(services.convertAudio.mock.callCount(), 1);
    assert.equal(services.searchMetadata.mock.callCount(), checkpoint === 'release' ? 1 : 2);
    assert.equal(services.tagAudio.mock.callCount(), 2);
  });
}

for (const first of ['audio', 'lookup']) {
  test(`tags exactly once when ${first} finishes first`, async t => {
    const { store, services, root } = await fixture(t);
    const chat = store.start('alice', query);
    await settle(store);
    const gate = Promise.withResolvers();
    const slow = first === 'audio' ? 'searchMetadata' : 'convertAudio';
    const original = services[slow];
    services[slow] = async (...args) => { await gate.promise; return original(...args); };
    store.act(chat, convert);
    store.act(chat, lookup);
    try {
      await settle(store, first);
      if (first === 'lookup') {
        store.act(chat, selection(chat));
        assert.equal(chat.state, 'converting');
      } else {
        assert.equal(chat.state, 'converted');
        assert.equal(chat.lookup, 'loading');
      }
      assert.equal(services.tagAudio.mock.callCount(), 0);
    } finally {
      gate.resolve();
    }
    await settle(store);
    if (first === 'audio') store.act(chat, selection(chat));
    await settle(store);
    assert.equal(chat.state, 'ready');
    assert.equal(chat.hasCover, true);
    assert.equal(services.tagAudio.mock.callCount(), 1);
    const [{ metadata, artwork }] = services.tagAudio.mock.calls[0].arguments;
    assert.deepEqual(metadata, match);
    assert.deepEqual(artwork, Buffer.from('cover'));
    assert.equal(await readFile(store.file(chat), 'utf8'), 'tags+audio');
    assert.deepEqual(await readdir(join(root, chat.id)), ['tagged.mp3']);
    assert.throws(() => store.act(chat, selection(chat)), { status: 409 });
  });
}

test('recovers from provider failures and retries manual tagging without another download', async t => {
  const { store, services } = await fixture(t);
  t.mock.method(console, 'error', () => {});
  for (const name of ['searchVideos', 'convertAudio', 'searchMetadata', 'tagAudio']) {
    services[name].mock.mockImplementationOnce(async () => { throw new Error(name); });
  }
  const chat = store.start('alice', query);
  await settle(store);
  assert.equal(chat.state, 'searchError');
  store.act(chat, { action: 'search', query });
  await settle(store);
  store.act(chat, convert);
  await settle(store);
  assert.equal(chat.state, 'failed');
  store.act(chat, convert);
  store.act(chat, lookup);
  await settle(store);
  assert.equal(chat.lookup, 'error');
  const manual = { album: 'Demo', year: '2025', genre: 'House' };
  const choice = { ...selection(chat), index: -1, ...manual };
  store.act(chat, choice);
  await settle(store);
  assert.equal(chat.state, 'converted');
  assert.equal(chat.tagError, 'tagAudio');
  store.act(chat, choice);
  await settle(store);
  assert.equal(chat.state, 'ready');
  assert.deepEqual(chat.selected, { title: 'Song', artist: 'Artist', source: 'Manual', ...manual });
  assert.equal(chat.hasCover, false);
  assert.equal(services.convertAudio.mock.callCount(), 2);
});

for (const action of ['delete', 'revert']) {
  test(`${action} waits for cancelled jobs and discards late writes`, { timeout: 5000 }, async t => {
    const { store, services, root, restart } = await fixture(t);
    const chat = store.start('alice', query);
    await settle(store);
    const signals = [];
    const started = Promise.withResolvers();
    async function pending(signal) {
      signals.push(signal);
      if (signals.length === 2) started.resolve();
      signal.throwIfAborted();
      await once(signal, 'abort');
    }
    services.convertAudio = async ({ signal, dir, onProgress }) => {
      await pending(signal);
      onProgress('encoding', 99);
      await writeFile(join(dir, 'audio.mp3'), 'late');
    };
    services.searchMetadata = async (_title, _artist, { signal }) => {
      await pending(signal);
      return [match];
    };
    store.act(chat, convert);
    store.act(chat, lookup);
    await started.promise;
    if (action === 'delete') await store.remove(chat);
    else await revert(store, chat, 'video');
    assert.ok(signals.every(signal => signal.aborted));
    assert.ok(!(await readdir(root)).includes(chat.id));
    const restored = await restart();
    if (action === 'delete') assert.deepEqual(restored.list('alice'), []);
    else {
      const result = restored.get('alice', chat.id);
      assert.equal(result.state, 'results');
      assert.ok(!result.stage && !result.lookup);
      assert.deepEqual(result.matches, []);
    }
  });
}

test('editing details cancels lookup and lets the current encode finish', { timeout: 5000 }, async t => {
  const { store, services } = await fixture(t);
  const chat = store.start('alice', query);
  await settle(store);
  const gate = Promise.withResolvers();
  const encode = services.convertAudio;
  services.convertAudio = async options => {
    await gate.promise;
    options.signal.throwIfAborted();
    return encode(options);
  };
  const started = Promise.withResolvers();
  services.searchMetadata.mock.mockImplementationOnce(async (_title, _artist, { signal }) => {
    started.resolve();
    await once(signal, 'abort');
    return [match];
  });
  store.act(chat, convert);
  store.act(chat, lookup);
  await started.promise;
  try {
    await revert(store, chat, 'details');
    assert.equal(chat.state, 'converting');
    assert.ok(!chat.lookup && !chat.details);
    assert.deepEqual(chat.matches, []);
    store.act(chat, { ...lookup, title: 'Revised title' });
  } finally {
    gate.resolve();
  }
  await settle(store);
  assert.equal(chat.state, 'converted');
  assert.equal(chat.details.title, 'Revised title');
  assert.equal(chat.matches.length, 2);
  assert.equal(encode.mock.callCount(), 1);
});

test('editing a release while tagging discards partial files and blocks stale selections', { timeout: 5000 }, async t => {
  const { store, services, root, restart } = await fixture(t);
  const chat = store.start('alice', query);
  await settle(store);
  store.act(chat, convert);
  store.act(chat, lookup);
  await settle(store);
  const started = Promise.withResolvers();
  services.tagAudio.mock.mockImplementationOnce(async ({ signal, dir }) => {
    started.resolve();
    await once(signal, 'abort');
    const output = join(dir, 'tagged.mp3');
    await writeFile(output, 'late');
    return output;
  });
  const previous = selection(chat);
  store.act(chat, previous);
  await started.promise;
  const editing = revert(store, chat, 'release');
  await assert.rejects(revert(store, chat, 'details'), { status: 409 });
  await editing;
  assert.equal(services.restoreAudio.mock.callCount(), 0);
  assert.deepEqual(await readdir(join(root, chat.id)), ['audio.mp3']);
  const restored = await restart();
  const resumed = restored.get('alice', chat.id);
  assert.equal(resumed.state, 'converted');
  assert.throws(() => restored.act(resumed, previous), { status: 409 });
  restored.act(resumed, selection(resumed));
  await settle(restored);
  assert.equal(resumed.state, 'ready');
});

test('restores downloads, retries interrupted searches and cleans up expired files', async t => {
  const { store, services, chat, root, restart } = await readyChat(t);
  store.act(chat, { action: 'pin', pinned: true });
  services.searchVideos.mock.mockImplementationOnce(async (_query, { signal }) => signal.throwIfAborted());
  const interrupted = store.start('alice', query);
  const restored = await restart();
  const ready = restored.get('alice', chat.id);
  assert.equal(await readFile(restored.file(ready), 'utf8'), 'tags+audio');
  const retry = restored.get('alice', interrupted.id);
  assert.equal(retry.state, 'searchError');
  restored.act(retry, { action: 'search', query });
  await settle(restored);
  assert.equal(retry.state, 'results');
  ready.expires = Date.now() - 1;
  assert.throws(() => restored.file(ready), { status: 404 });
  const cleanup = t.mock.method(restored, 'clearFiles');
  restored.sweep();
  assert.equal(ready.state, 'expired');
  await cleanup.mock.calls[0].result;
  assert.ok(!(await readdir(root)).includes(ready.id));
});

test('a confirmed ISRC can aid the same browser only until the original chat is deleted', async t => {
  const { store, services, chat } = await readyChat(t);
  chat.selected.isrc = 'DEUM70903334';
  const next = store.start('alice', query);
  const unrelated = store.start('bob', query);
  await settle(store);
  store.act(next, convert);
  store.act(unrelated, convert);
  async function hint(current, details = lookup) {
    store.act(current, details);
    await settle(store);
    return services.searchMetadata.mock.calls.at(-1).arguments[2].previousIsrc;
  }
  assert.equal(await hint(next), chat.selected.isrc);
  assert.equal(await hint(unrelated), undefined);
  assert.equal(await hint(next, { ...lookup, artist: '' }), undefined);
  assert.equal(await hint(next, { ...lookup, title: 'Song (Live)' }), undefined);
  await store.remove(chat);
  assert.equal(await hint(next), undefined);
});

test('reuses confirmed edition identifiers only for the same song and browser, until expiration', async t => {
  const { store, services, restart } = await fixture(t);
  const edition = {
    ...match, source: 'Deezer', isrc: 'DEUM70903334', barcode: '602527192406',
    deezerTrackId: '4232339', deezerAlbumId: '394013',
  };
  services.searchMetadata.mock.mockImplementation(async () => [edition]);
  const prior = store.start('alice', query);
  await settle(store);
  store.act(prior, convert);
  store.act(prior, lookup);
  await settle(store);
  store.act(prior, { ...selection(prior), index: 0, overrides: { genre: { value: 'Pop' } } });
  await settle(store);
  const restored = await restart();
  const next = restored.start('alice', query);
  const unrelated = restored.start('bob', query);
  await settle(restored);
  restored.act(next, convert);
  restored.act(unrelated, convert);
  async function hints(current, details = lookup) {
    restored.act(current, details);
    await settle(restored);
    return services.searchMetadata.mock.calls.at(-1).arguments[2].previousIdentifiers;
  }
  assert.deepEqual(await hints(next, { ...lookup, title: 'Song!', artist: 'ARTIST' }), [
    edition.isrc, edition.barcode, 'https://www.deezer.com/track/4232339', 'https://www.deezer.com/album/394013',
  ]);
  assert.deepEqual(await hints(next, { ...lookup, identifier: 'DEUM70903334' }), []);
  assert.deepEqual(await hints(next, { ...lookup, title: 'Song (Live)' }), []);
  assert.deepEqual(await hints(unrelated), []);
  restored.get('alice', prior.id).expires = Date.now() - 1;
  assert.deepEqual(await hints(next), []);
});

test('a direct link is reusable without its query string, but cannot follow an edited recording', async t => {
  const { store, services } = await fixture(t);
  const original = { ...match, source: 'Deezer', isrc: 'DEUM70903334', barcode: '602527192406' };
  services.searchMetadata.mock.mockImplementation(async () => [original]);
  const prior = store.start('alice', query);
  const next = store.start('alice', query);
  await settle(store);
  store.act(prior, convert);
  store.act(next, convert);
  store.act(prior, { ...lookup, identifier: 'https://deezer.com/en/track/4232339?ref=example' });
  await settle(store);
  async function hints(overrides, details = lookup) {
    store.act(prior, { ...selection(prior), index: 0, overrides });
    await settle(store);
    store.act(next, details);
    await settle(store);
    return services.searchMetadata.mock.calls.at(-1).arguments[2].previousIdentifiers;
  }
  assert.deepEqual(await hints({}), [original.isrc, original.barcode, 'https://www.deezer.com/track/4232339']);
  await revert(store, prior, 'release');
  assert.deepEqual(await hints({ album: { value: 'Different edition' } }), [original.isrc]);
  await revert(store, prior, 'release');
  assert.deepEqual(await hints({ title: { value: 'Another song' } }, { ...lookup, title: 'Another song' }), []);
  await revert(store, prior, 'release');
  assert.deepEqual(await hints({ barcode: { value: '602527338408' } }), [original.isrc, '602527338408']);
});

test('late video identifiers reach an in-flight lookup and discovery progress ends with the lookup', async t => {
  const { store, services } = await fixture(t);
  const first = 'DEUM70903334';
  const second = '602527192406';
  services.searchVideos.mock.mockImplementationOnce(async () => [
    { id: convert.videoId, title: query, catalogHints: { identifiers: [first] } },
  ]);
  const chat = store.start('alice', query);
  await settle(store);
  const searching = Promise.withResolvers();
  const retrying = Promise.withResolvers();
  const finish = Promise.withResolvers();
  services.searchMetadata.mock.mockImplementationOnce(async (_title, _artist, options) => {
    options.onDiscovery('searching');
    searching.resolve(options.videoHints);
    await retrying.promise;
    options.onDiscovery('retrying');
    await finish.promise;
    return [match];
  });
  const encode = services.convertAudio;
  services.convertAudio = async options => {
    await searching.promise;
    options.onMetadata({ album: 'Studio', identifiers: [second, first] });
    return encode(options);
  };
  store.act(chat, convert);
  store.act(chat, lookup);
  try {
    const hints = await searching.promise;
    await settle(store, 'audio');
    assert.equal(chat.discovery, 'searching');
    assert.deepEqual(hints, { album: 'Studio', identifiers: [second, first] });
    retrying.resolve();
    await retrying.promise;
    assert.equal(chat.discovery, 'retrying');
  } finally {
    retrying.resolve();
    finish.resolve();
  }
  await settle(store);
  assert.equal(chat.discovery, null);
  assert.equal(chat.lookup, 'done');
  store.act(chat, { ...lookup, identifier: first });
  await settle(store);
  assert.equal(services.searchMetadata.mock.calls.at(-1).arguments[2].videoHints, undefined);
});
