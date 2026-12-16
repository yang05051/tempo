import { parseIdentifier } from '../shared/metadata.js';
import { extractLabeledIdentifiers } from './videoHints.js';

const listings = /^https:\/\/(?:www\.)?(?:soundcharts\.com|hitparade\.ch|musicbrainz\.org|discogs\.com)\//i;
const quote = value => '"' + value.replaceAll('"', ' ') + '"';

// Keep word boundaries so a short artist name cannot match part of another.
function words(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function identifiers(result, song, artist) {
  if (typeof result?.url !== 'string' || typeof result.title !== 'string') return [];
  const heading = ' ' + words(result.title.slice(0, 512)) + ' ';
  if (!heading.includes(' ' + artist + ' ')) return [];
  const snippets = [result.description, ...(Array.isArray(result.extra_snippets) ? result.extra_snippets.slice(0, 5) : [])]
    .filter(text => typeof text === 'string').map(text => text.slice(0, 1024));
  const track = heading.includes(' ' + song + ' ');
  // An album page may name the song only in its tracklist. Never borrow a
  // recording code or track link from a list of other songs.
  if (!track && !snippets.some(text => (' ' + words(text) + ' ').includes(' ' + song + ' '))) return [];
  const link = parseIdentifier(result.url);
  if (link?.trackId && track) return ['https://www.deezer.com/track/' + link.trackId];
  if (link?.albumId) return ['https://www.deezer.com/album/' + link.albumId];
  if (!listings.test(result.url)) return [];
  const codes = new Set([result.title.slice(0, 512), ...snippets].flatMap(extractLabeledIdentifiers));
  return [...codes].filter(code => track || parseIdentifier(code)?.upc);
}

// One opt-in search per miss. Only return lookup hints for verification by
// Deezer. Search results never supply tags, votes, or URLs to fetch.
export async function discoverWebIdentifiers(query, { signal, album } = {}) {
  signal?.throwIfAborted();
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const song = words(query.title);
  const artist = words(query.artist);
  if (!key || !song || !artist) return [];

  const term = quote(query.title) + ' ' + quote(query.artist);
  const release = album ? term + ' ' + quote(album) : term;
  let q = `${term} ISRC OR ${release} EAN OR ${term} site:deezer.com`;
  const tooLong = value => value.length > 600 || value.split(/\s+/).length > 75;
  if (tooLong(q)) q = term + ' ISRC';
  if (tooLong(q)) return [];
  const params = new URLSearchParams({
    q, country: 'ALL', result_filter: 'web', count: 10,
    extra_snippets: true, text_decorations: false, spellcheck: false,
  });
  const timeout = AbortSignal.timeout(2500);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch('https://api.search.brave.com/res/v1/web/search?' + params, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      signal: deadline, redirect: 'error',
    });
    if (!response.ok) return [];
    const results = (await response.json())?.web?.results;
    deadline.throwIfAborted();
    if (!Array.isArray(results)) return [];
    const hints = results.slice(0, 10).flatMap(result => identifiers(result, song, artist));
    return [...new Set(hints)].slice(0, 4);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
