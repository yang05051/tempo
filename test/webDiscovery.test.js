import test from 'node:test';
import assert from 'node:assert/strict';
import { makeQuery } from '../server/matching.js';
import { discoverWebIdentifiers } from '../server/webDiscovery.js';

const query = makeQuery('Bye Bye Bye', 'Lovestoned');
const title = 'Bye Bye Bye de Lovestoned — Estadísticas y charts';
const listing = { title, url: 'https://soundcharts.com/es/song/123' };
const code = 'DEUM70903334';

test.beforeEach(t => {
  const original = process.env;
  process.env = { ...original, BRAVE_SEARCH_API_KEY: 'test-key' };
  t.after(() => { process.env = original; });
});

test('web discovery requires credentials, a bounded title and an artist', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  assert.deepEqual(await discoverWebIdentifiers(makeQuery('Bye Bye Bye', '')), []);
  assert.deepEqual(await discoverWebIdentifiers(makeQuery('song '.repeat(80), 'Artist')), []);
  await assert.rejects(discoverWebIdentifiers(query, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  delete process.env.BRAVE_SEARCH_API_KEY;
  assert.deepEqual(await discoverWebIdentifiers(query), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test('one web search yields only distinct normalized identifiers and canonical Deezer URLs', async t => {
  const results = [
    { ...listing, description: 'ISRC de-um7-09-03334', extra_snippets: ['ISRC: ' + code] },
    { url: 'https://hitparade.ch/album/123', title: 'Lovestoned - Rising Love',
      description: 'EAN 0602527192406', extra_snippets: ['3. Bye Bye Bye', 'ISRC: USABC1234567'] },
    { title, url: 'https://deezer.com/de/track/4232339?campaign=remove' },
    { title, url: 'https://www.deezer.com/track/4232339' },
    { title: 'Rising Love - Lovestoned', description: 'Bye Bye Bye', url: 'https://www.deezer.com/album/394013' },
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ web: { results } }));
  assert.deepEqual(await discoverWebIdentifiers(query, { album: 'Rising Love' }), [
    code, '0602527192406', 'https://www.deezer.com/track/4232339', 'https://www.deezer.com/album/394013',
  ]);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  const { origin, pathname, searchParams } = new URL(url);
  assert.equal(origin + pathname, 'https://api.search.brave.com/res/v1/web/search');
  assert.match(searchParams.get('q'), /"Bye Bye Bye" "Lovestoned" "Rising Love"/);
  assert.equal(url.includes('test-key'), false);
  assert.equal(options.headers['X-Subscription-Token'], 'test-key');
  assert.equal(options.redirect, 'error');
});

test('rejects ambiguous snippets, unrelated artists, unlabeled codes and untrusted hosts', async t => {
  const hit = { ...listing, description: 'ISRC: ' + code };
  const results = [
    null,
    { ...hit, title: 'Bye Bye Bye - LovestonedExtra' },
    { ...hit, title: 'Bye Bye Bye - Another Artist', description: 'Lovestoned ISRC: ' + code },
    { ...hit, title: 'Other track - Lovestoned', description: 'See also Bye Bye Bye ISRC: ' + code },
    { ...hit, url: 'https://www.soundcharts.com.other.example/song/12' },
    { ...hit, url: 'https://www.deezer.com@other.example/track/12' },
    { ...hit, url: 'https://www.deezer.com/track/12/extra' },
    { ...listing, description: '0602527192406 ' + code },
    { ...hit, title: 'Rising Love - Lovestoned', description: 'EAN 0602527192406' },
    { ...hit, title: {}, extra_snippets: 123 },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ web: { results } }));
  assert.deepEqual(await discoverWebIdentifiers(query), []);
});

test('limits follow-up identifiers and treats provider failures as a miss while respecting cancellation', async t => {
  const controller = new AbortController();
  const results = Array.from({ length: 15 }, (_, i) => ({ title, url: 'https://www.deezer.com/track/' + (i + 1) }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ web: { results } }));
  assert.equal((await discoverWebIdentifiers(query)).length, 4);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 429 }));
  assert.deepEqual(await discoverWebIdentifiers(query), []);
  fetch.mock.mockImplementation(async () => Response.json({ web: { results: {} } }));
  assert.deepEqual(await discoverWebIdentifiers(query), []);
  fetch.mock.mockImplementation(async () => { throw new Error('Offline'); });
  assert.deepEqual(await discoverWebIdentifiers(query), []);
  fetch.mock.mockImplementation(async () => {
    controller.abort();
    return Response.json({ web: { results } });
  });
  await assert.rejects(discoverWebIdentifiers(query, { signal: controller.signal }), { name: 'AbortError' });
});
