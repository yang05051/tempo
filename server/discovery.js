import { parseIdentifier } from '../shared/metadata.js';
import { textKey } from '../shared/songText.js';
import { leadArtist, makeQuery, relevance } from './matching.js';
import { releaseBarcodes } from './musicbrainz.js';
import { discoverWebIdentifiers } from './webDiscovery.js';

const link = (kind, id) => 'https://www.deezer.com/' + kind + '/' + id;
const validId = id => Number.isSafeInteger(id) && id > 0;

// The recording search often favors better-known songs with the same title.
// Try a single exact artist instead, and cap how many tracklists we inspect.
async function artistIdentifiers(query, album, get) {
  const params = new URLSearchParams({ q: query.artist, limit: 5 });
  const { data } = await get('/search/artist?' + params);
  const artist = data.find(row => validId(row?.id) && typeof row.name === 'string'
    && textKey(row.name) === query.performer);
  if (!artist) return [];
  const path = '/artist/' + artist.id;
  const [top, releases] = await Promise.allSettled([
    get(path + '/top?limit=50'), get(path + '/albums?limit=25'),
  ]);
  const tracks = (top.value?.data || []).filter(row => validId(row?.id) && row.artist?.id === artist.id
    && typeof row.title === 'string' && relevance(row.title, artist.name, query) === 4);
  const albums = (releases.value?.data || []).filter(row => validId(row?.id) && typeof row.title === 'string');
  const preferred = albums.filter(row => [query.song, textKey(album)].includes(textKey(row.title)));
  const hints = tracks.slice(0, 2).map(row => link('track', row.id));
  const inspect = preferred.length ? preferred : tracks.length ? [] : albums;
  return [...hints, ...inspect.slice(0, 2).map(row => link('album', row.id))];
}

// A video can have a structured album even when the title search found no
// catalog records. Album and artist IDs are untrusted until a track matches.
async function albumIdentifiers(query, album, get) {
  if (!album) return [];
  const params = new URLSearchParams({ q: query.artist + ' ' + album, limit: 5 });
  const { data } = await get('/search/album?' + params);
  return data.filter(row => validId(row?.id) && typeof row.title === 'string' && textKey(row.title) === textKey(album)
    && (!row.artist?.name || textKey(row.artist.name) === query.performer))
    .slice(0, 2).map(row => link('album', row.id));
}

function identifierKey(value) {
  const parsed = parseIdentifier(value);
  if (!parsed) return;
  if (parsed.upc) return 'upc:' + parsed.upc.padStart(14, '0');
  if (parsed.isrc) return 'isrc:' + parsed.isrc;
  if (parsed.trackId) return 'track:' + parsed.trackId;
  return 'album:' + parsed.albumId;
}

export async function discoverReleases(original, {
  previousIdentifiers, videoHints = {}, videoDetails, signal, get, lookup, onDiscovery, musicBrainzAvailable,
}) {
  // Avoid broad searches for a title alone. A matching, credited video
  // can supply the missing artist, but can never replace a typed artist.
  const credit = [videoHints, videoDetails].find(item => item?.title && item.artist
    && makeQuery(item.title, item.artist).song === original.song);
  const query = makeQuery(original.title, leadArtist(original.artist || credit?.artist || ''));
  if (!query.performer || signal.aborted) return [];

  const seen = new Set();
  async function verify(identifiers, limit) {
    const pending = [];
    for (const value of identifiers) {
      const key = identifierKey(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      pending.push(value);
      if (pending.length === limit) break;
    }
    if (!pending.length || signal.aborted) return [];
    onDiscovery?.('retrying');
    const results = await Promise.allSettled(pending.map(value => lookup(value, query)));
    const tracks = new Map();
    for (const [index, { value }] of results.entries()) {
      if (!value || tracks.has(value.deezerTrackId)) continue;
      const parsed = parseIdentifier(pending[index]);
      value.discoveredBy = parsed.isrc ? 'ISRC' : parsed.upc ? 'barcode' : 'Deezer link';
      tracks.set(value.deezerTrackId, value);
    }
    return [...tracks.values()];
  }

  function videoMatches() {
    return (!videoHints.title || makeQuery(videoHints.title, '').song === query.song)
      && (!videoHints.artist || textKey(leadArtist(videoHints.artist)) === query.performer);
  }
  const videoIds = () => videoMatches() ? videoHints.identifiers || [] : [];
  // Confirm local hints first. A successful retry avoids additional searches
  // and sending the query to an optional web provider.
  const local = await verify([...previousIdentifiers, ...videoIds()], 6);
  if (local.length || signal.aborted) return local;

  onDiscovery?.('searching');
  const album = videoMatches() ? videoHints.album || '' : '';
  const [artistIds, albumIds, barcodes, webIds] = await Promise.allSettled([
    artistIdentifiers(query, album, get),
    albumIdentifiers(query, album, get),
    album && musicBrainzAvailable
      ? releaseBarcodes(query.artist, album, AbortSignal.any([signal, AbortSignal.timeout(2500)])) : [],
    discoverWebIdentifiers(query, { signal, album }),
  ]);
  // Conversion runs concurrently. Re-read any newly available video IDs.
  const hints = [barcodes, albumIds, webIds, artistIds].flatMap(result => result.value || []);
  return verify([...videoIds(), ...hints], 6);
}
