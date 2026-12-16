import { setTimeout as wait } from 'node:timers/promises';
import { makeQuery, leadArtist, compatibleEdition, relevance, recommend, rank } from './matching.js';
import { searchMusicBrainz } from './musicbrainz.js';
import { archiveCover, fetchArchiveArtwork, readJpeg } from './coverArt.js';
import { searchAdditional } from './additional.js';
import { discoverReleases } from './discovery.js';
import { normalizeIsrc, parseIdentifier, tagFields, validateTag } from '../shared/metadata.js';
import { textKey } from '../shared/songText.js';

const covers = 'https://cdn-images.dzcdn.net/images/cover/';

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Limit outgoing requests across all chats. A busy catalog can be skipped
// while the other still returns matches.
function catalog(base, limit, windowMs) {
  const requests = [];
  return async (path, signal) => {
    signal.throwIfAborted();
    const now = Date.now();
    while (requests[0] <= now - windowMs) requests.shift();
    if (requests.length >= limit) throw new Error('Catalog request limit reached');
    requests.push(now);
    const response = await fetch(base + path, { signal, redirect: 'error' });
    if (response.status === 404 && path.startsWith('/album/upc:')) {
      await response.body?.cancel();
      return {};
    }
    if (!response.ok) throw new Error(`Catalog returned ${response.status}`);
    const json = await response.json();
    if (json.error?.code === 800 && path.startsWith('/album/upc:')) return {};
    if (json.error) throw new Error('Catalog unavailable');
    return json;
  };
}

const getApple = catalog('https://itunes.apple.com', 20, 60_000);
const getDeezer = catalog('https://api.deezer.com', 45, 5_000);

// Several identifiers can lead to the same track and album. Share in-flight
// requests only within a single lookup phase and its cancellation deadline.
function deezerClient(signal) {
  const requests = new Map();
  return path => {
    if (!requests.has(path)) requests.set(path, getDeezer(path, signal));
    return requests.get(path);
  };
}

// Validate catalog values before comparing them. A placeholder date or an
// invalid track total must not split an edition, win a vote or boost coverage.
function validateRow(row) {
  for (const { key, type } of tagFields) {
    if (type === 'artwork' || row[key] == null) continue;
    const text = typeof row[key] === 'number' ? String(row[key]) : row[key];
    if (validateTag(key, text)) delete row[key];
    else if (type === 'number') row[key] = Number(text);
    else row[key] = key === 'isrc' ? normalizeIsrc(text) : text.trim();
  }
  row.year = row.date?.slice(0, 4);
  for (const key of ['track', 'disc']) {
    if (row[key] > row[key + 'Count']) delete row[key + 'Count'];
  }
  if (!Number.isFinite(row.duration) || row.duration <= 0) delete row.duration;
  return row.title && row.artist;
}

async function appleSearch(term, signal, country = 'US') {
  const query = new URLSearchParams({ term, media: 'music', entity: 'song', limit: 20, country });
  const { results } = await getApple('/search?' + query, signal);
  // Use the textual catalog fields only. Apple's promotional artwork and
  // audio previews are not for embedding in user downloads.
  return results.filter(s => typeof s?.trackName === 'string' && typeof s.artistName === 'string'
    && s.trackName.trim() && s.artistName.trim()).map(s => ({
    source: 'iTunes',
    releaseId: Number.isSafeInteger(s.collectionId) ? String(s.collectionId) : undefined,
    duration: Number.isFinite(s.trackTimeMillis) ? Math.round(s.trackTimeMillis / 1000) : undefined,
    title: s.trackName,
    artist: s.artistName,
    album: typeof s.collectionName === 'string' ? s.collectionName : '',
    albumArtist: s.collectionArtistName || s.artistName,
    genre: s.primaryGenreName || '',
    date: typeof s.releaseDate === 'string' ? s.releaseDate.slice(0, 10) : '',
    track: s.trackNumber,
    trackCount: s.trackCount,
    disc: s.discNumber,
    discCount: s.discCount,
    composer: s.composerName,
    copyright: s.copyright,
    artwork: '',
    thumbnail: '',
  }));
}

function usableSong(song, query) {
  return Number.isSafeInteger(song?.id) && Number.isSafeInteger(song.album?.id)
    && [song.title, song.artist?.name, song.album.title].every(s => typeof s === 'string' && s.trim())
    && (!query || relevance(song.title, song.artist.name, query));
}

function conflictingDetails(song, details) {
  return (details.album?.id && details.album.id !== song.album.id)
    || (details.id && details.id !== song.id)
    || (details.isrc && song.isrc && details.isrc !== song.isrc)
    || (details.artist?.id && song.artist.id && details.artist.id !== song.artist.id)
    || (details.title && textKey(details.title) !== textKey(song.title))
    || (details.artist?.name && textKey(details.artist.name) !== textKey(song.artist.name));
}

async function deezerMatch(song, get, trackDetails, albumDetails, automatic = false) {
  // Search results lack genre, date and track numbers. Preserve the match
  // and its cover even if either detail lookup is unavailable.
  const [release, details] = await Promise.all([
    albumDetails || get('/album/' + song.album.id).catch(() => ({})),
    trackDetails || get('/track/' + song.id).catch(() => ({})),
  ]);
  const album = release.id && release.id !== song.album.id ? {} : release;
  const conflict = conflictingDetails(song, details);
  if (automatic && conflict) return null;
  const track = conflict ? {} : details;
  const date = [album.release_date, track.release_date].find(value => value && !validateTag('date', value)) || '';
  const hash = song.album.md5_image || song.md5_image || album.md5_image;
  const cover = size => /^[a-f0-9]{32}$/.test(hash)
    ? `${covers}${hash}/${size}x${size}-000000-80-0-0.jpg` : '';
  return {
    source: 'Deezer', releaseId: String(song.album.id), deezerTrackId: String(song.id),
    duration: track.duration || song.duration,
    title: song.title,
    artist: song.artist.name,
    album: song.album.title,
    albumArtist: album.artist?.name || song.artist.name,
    genre: album.genres?.data?.[0]?.name || '',
    date,
    track: track.track_position,
    trackCount: album.nb_tracks,
    disc: track.disk_number,
    label: album.label,
    barcode: album.upc,
    composer: Array.isArray(track.contributors)
      ? track.contributors.filter(c => c?.role === 'Composer').map(c => c.name).join(', ') : '',
    isrc: track.isrc || song.isrc,
    bpm: track.bpm > 0 ? Math.round(track.bpm) : undefined,
    thumbnail: cover(250),
    artwork: cover(1000),
  };
}

async function deezerSearch(query, get) {
  // Deezer's structured artist filter can miss artists that free-text
  // search finds, while free-text search sometimes returns only covers.
  const artistFilter = query.artist ? `artist:"${query.artist.replaceAll('"', '')}" ` : '';
  const queries = [query.term, `${artistFilter}track:"${query.title.replaceAll('"', '')}"`];
  const songs = new Map();
  for (const q of queries) {
    const { data } = await get('/search?' + new URLSearchParams({ q, limit: 20 }));
    for (const song of data) {
      if (!usableSong(song, query)) continue;
      // Track IDs distinguish editions even if all display strings match.
      if (!songs.has(song.id)) songs.set(song.id, song);
      if (songs.size === 5) break;
    }
    if (songs.size) break;
  }
  return Promise.all(Array.from(songs.values(), song => deezerMatch(song, get)));
}

function strongMatch(match, query) {
  return relevance(match.title, match.artist, query) >= 3;
}

async function fromAlbum(album, query, get, automatic = false) {
  const tracks = Array.isArray(album.tracks?.data) ? album.tracks.data : [];
  const candidates = tracks.filter(track => !track?.album?.id || track.album.id === album.id).map(track => ({
    ...track, artist: track?.artist || (automatic ? undefined : album.artist), album,
  })).filter(song => usableSong(song, query));
  candidates.sort((a, b) => relevance(b.title, b.artist.name, query) - relevance(a.title, a.artist.name, query));
  if (!candidates.length || (automatic && relevance(candidates[0].title, candidates[0].artist.name, query) !== 4)) return null;
  return deezerMatch(candidates[0], get, null, album, automatic);
}

// Deezer may index only the UPC-A spelling of a zero-prefixed EAN-13.
// Keep the supplied spelling first. Never strip a non-padding digit.
async function albumByBarcode(upc, get) {
  const codes = [upc];
  if (upc.length === 12) codes.push('0' + upc);
  if (upc.length === 13 && upc.startsWith('0')) codes.push(upc.slice(1));
  if (upc.length === 14 && upc.startsWith('0')) {
    codes.push(upc.slice(1));
    if (upc.startsWith('00')) codes.push(upc.slice(2));
  }
  for (const code of codes) {
    const album = await get('/album/upc:' + code);
    if (sameBarcode(album.upc, upc)) return album;
  }
}

// The identifier is parsed locally. Never send a user-supplied URL to fetch.
async function byIdentifier(identifier, query, get, automatic = false) {
  const parsed = parseIdentifier(identifier);
  if (!parsed) throw new Error('Enter a valid ISRC, barcode or Deezer track or album link.');
  const { trackId, isrc, albumId, upc } = parsed;
  if (albumId || upc) {
    const album = albumId ? await get('/album/' + albumId) : await albumByBarcode(upc, get);
    if (!album || (albumId && String(album.id) !== albumId)) return null;
    return fromAlbum(album, query, get, automatic);
  }
  const track = await get('/track/' + (trackId || 'isrc:' + isrc));
  if (trackId ? String(track.id) !== trackId : track.isrc !== isrc) return null;
  if (!usableSong(track) || (automatic && relevance(track.title, track.artist.name, query) !== 4)) return null;
  return deezerMatch(track, get, track);
}

function sameBarcode(a, b) {
  return /^\d{8,14}$/.test(a) && String(a).padStart(14, '0') === String(b).padStart(14, '0');
}

// When a catalog names the album but direct track search misses, inspect a
// small number of Deezer tracklists, preferring exact barcodes when available.
async function albumSearch(matches, query, get) {
  const hints = new Map();
  for (const match of rank(matches, query)) {
    if (!match.album || !strongMatch(match, query)) continue;
    const album = match.album.replace(/ - (Single|EP)$/i, '');
    const barcode = parseIdentifier(match.barcode)?.upc;
    const key = barcode?.padStart(14, '0') || textKey(album) + '/' + textKey(match.artist);
    if (!hints.has(key)) hints.set(key, { album, artist: match.artist, barcode });
  }
  const best = [...hints.values()].sort((a, b) => Boolean(b.barcode) - Boolean(a.barcode)).slice(0, 2);
  const results = await Promise.allSettled(best.map(async hint => {
    const song = makeQuery(query.title, leadArtist(hint.artist));
    if (hint.barcode) {
      return byIdentifier(hint.barcode, song, get, true);
    }
    const params = new URLSearchParams({ q: hint.artist + ' ' + hint.album, limit: 5 });
    const { data } = await get('/search/album?' + params);
    const hit = data.find(row => Number.isSafeInteger(row?.id)
      && typeof row.title === 'string' && textKey(row.title) === textKey(hint.album));
    if (!hit) return null;
    const album = await get('/album/' + hit.id);
    if (album.id !== hit.id) return null;
    return fromAlbum(album, song, get, true);
  }));
  return results.flatMap(result => result.value || []);
}

// Try a small number of additional storefronts in order. Don't spend the
// entire iTunes quota on multiple copies of a release we already found.
async function regionalSearch(query, signal) {
  const configured = process.env.ITUNES_FALLBACK_COUNTRIES ?? 'HK,JP,GB';
  const countries = new Set(configured.toUpperCase().split(',').map(c => c.trim())
    .filter(c => /^[A-Z]{2}$/.test(c) && c !== 'US'));
  const found = [];
  let answered = false;
  for (const country of [...countries].slice(0, 3)) {
    if (signal.aborted) break;
    const items = await appleSearch(query.term, signal, country).catch(() => null);
    if (!items) continue;
    answered = true;
    found.push(...items);
    if (items.some(m => strongMatch(m, query))) break;
  }
  if (!answered) throw new Error('No additional storefront available');
  return found;
}

async function resolveRecordings(recordings, primary, query, get) {
  const known = new Set(primary.map(m => m.isrc));
  const candidates = new Map();
  for (const row of recordings) {
    if (!strongMatch(row, query)) continue;
    for (const code of row.isrcs || [row.isrc]) {
      if (code && !known.has(code) && !candidates.has(code)) candidates.set(code, { ...row, isrc: code });
    }
  }
  const results = await Promise.allSettled(rank(candidates.values(), query).slice(0, 3).map(async row => {
    // Permit the catalog's corrected spelling, but never an unrelated artist
    // or a different version returned for the same code.
    const song = makeQuery(query.title, leadArtist(row.artist));
    const found = await byIdentifier(row.isrc, song, get, true);
    if (row.duration && found?.duration && Math.abs(row.duration - found.duration) > 10) return null;
    return found;
  }));
  return results.flatMap(r => r.value || []);
}

export async function searchMetadata(title, artist = '', {
  signal, priorities, duration, identifier, videoDetails, previousIsrc,
  previousIdentifiers = [], videoHints, videoReady, onDiscovery,
} = {}) {
  signal?.throwIfAborted();
  const deadline = withTimeout(signal, 14_000);
  let query = makeQuery(title, artist.trim());
  let anchor;
  if (identifier) {
    anchor = await byIdentifier(identifier, query, deezerClient(withTimeout(deadline, 4500)));
    signal?.throwIfAborted();
    if (!anchor) return [];
    query = makeQuery(anchor.title, anchor.artist);
  }

  // Query each independent catalog even on a strong initial hit so the editor
  // can offer alternative values. Regional storefronts share one iTunes vote.
  const first = withTimeout(deadline, 4500);
  const primaryRequests = Promise.allSettled([
    anchor ? [anchor] : deezerSearch(query, deezerClient(first)),
    appleSearch(query.term, first),
  ]);
  const [mb, extra, regional] = await Promise.allSettled([
    searchMusicBrainz(query.title, query.artist, { signal: deadline }),
    searchAdditional(query, { signal: first }),
    primaryRequests.then(results => {
      if (results.some(r => r.value?.some(m => strongMatch(m, query)))) return null;
      return regionalSearch(query, withTimeout(deadline, 4000));
    }),
  ]);
  const results = await primaryRequests;
  signal?.throwIfAborted();
  const primary = results.flatMap(r => r.value || []);
  const recordings = [...(mb.value || []), ...(extra.value || [])];
  const get = deezerClient(deadline);
  const resolved = anchor ? [] : await resolveRecordings(recordings, primary, query, get);
  const rows = [...resolved, ...primary, ...(regional.value || []), ...recordings];
  if (!anchor && !rows.some(m => m.source === 'Deezer' && strongMatch(m, query))) {
    rows.push(...await albumSearch(rows.filter(m => m.source !== 'Deezer'), query, get));
  }
  const valid = rows.filter(validateRow);
  // Only explicit IDs pin a release. An automatic retry can yield multiple
  // editions, and its input hints must never count as catalog votes.
  if (!anchor && !valid.some(row => row.album && strongMatch(row, query))) {
    // The downloader emits full credits at the start of the transfer. Give
    // it a short head start on a miss, without waiting for the audio itself.
    if (videoReady && !previousIsrc && !previousIdentifiers.length && !videoHints?.identifiers?.length) {
      await Promise.race([videoReady, wait(1500, null, { signal: deadline, ref: false })]).catch(() => {});
      signal?.throwIfAborted();
    }
    const retry = withTimeout(deadline, 6000);
    const getRetry = deezerClient(retry);
    const recovered = await discoverReleases(query, {
      previousIdentifiers: [previousIsrc, ...previousIdentifiers], videoHints, videoDetails,
      onDiscovery, signal: retry, get: path => getDeezer(path, withTimeout(retry, 1800)),
      musicBrainzAvailable: mb.status === 'fulfilled',
      lookup: (value, song) => byIdentifier(value, song, getRetry, true),
    });
    valid.push(...recovered.filter(validateRow));
  }
  signal?.throwIfAborted();
  if (!valid.length && [...results, mb, regional].every(r => r.status === 'rejected')) {
    throw new Error('The music catalogs are unavailable. Try again shortly.');
  }
  if (videoDetails?.title && videoDetails.artist) {
    const video = { source: 'YouTube', evidenceOnly: true, title: videoDetails.title, artist: videoDetails.artist, album: '' };
    if (validateRow(video)) valid.push(video);
  }

  // Pin explicit lookups to the requested edition. An album discovered by an
  // ISRC may instead be a compilation, so it still goes through grouping.
  if (anchor && !valid.includes(anchor)) return [];
  const candidates = anchor ? valid.filter(row => row === anchor || !row.album || compatibleEdition(anchor, row)) : valid;
  function recommendations() {
    const ranked = recommend(candidates, query, { priorities, duration });
    if (!anchor) return ranked;
    const anchored = ranked.find(match => match.options.album?.some(option => option.source === 'Deezer' && !option.ambiguous));
    return anchored ? [anchored] : recommend([anchor], query, { priorities, duration });
  }
  const matches = recommendations();
  const releaseIds = [...new Set(matches.map(m => m.musicbrainzReleaseId).filter(Boolean))].slice(0, 3);
  if (!releaseIds.length) return matches;
  await Promise.allSettled(releaseIds.map(async releaseId => {
    const cover = await archiveCover(releaseId, { signal: deadline });
    if (!cover) return;
    for (const row of candidates) {
      if (row.musicbrainzReleaseId === releaseId) Object.assign(row, cover, { artworkSource: 'Cover Art Archive' });
    }
  }));
  signal?.throwIfAborted();
  return recommendations();
}

function deezerCover(url) {
  return url.startsWith(covers) && /^[a-f0-9]{32}\/1000x1000-000000-80-0-0\.jpg$/.test(url.slice(covers.length));
}

async function fetchCover(url, signal, allowVideo = false) {
  if (typeof url !== 'string') return null;
  const video = allowVideo && /^https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/mqdefault\.jpg$/.test(url);
  if (!video && !deezerCover(url)) return fetchArchiveArtwork(url, { signal });
  try {
    const res = await fetch(url, { signal: withTimeout(signal, 6000), redirect: 'error' });
    const image = await readJpeg(res);
    if (image) return image;
  } catch {
    signal?.throwIfAborted();
  }
  return null;
}

export async function fetchArtwork(match, { signal, explicit = false } = {}) {
  signal?.throwIfAborted();
  if (typeof match.artwork !== 'string' || !match.artwork) return null;
  const image = await fetchCover(match.artwork, signal, explicit && match.artworkSource === 'YouTube');
  if (image || explicit) return image;
  // Automatic picks may fall back to another vetted cover of this edition.
  // An explicit choice is never silently substituted.
  const alternate = match.options?.artwork?.find(option => !option.ambiguous && option.value !== match.artwork);
  if (alternate) return fetchCover(alternate.value, signal);
  if (!deezerCover(match.artwork)) return null;
  const deadline = withTimeout(signal, 6500);
  try {
    let releaseId = match.musicbrainzReleaseId;
    // A second search for one edition in isolation loses the context that
    // made an archive release ambiguous in the original lookup.
    if (!releaseId && match.options?.album?.some(o => o.ambiguous && o.source === 'MusicBrainz')) return null;
    if (!releaseId && match.isrc && match.title && match.artist && match.album) {
      const query = makeQuery(match.title, match.artist);
      const recordings = await searchMusicBrainz(query.title, query.artist, { signal: deadline });
      const editions = recordings.filter(r => r.isrc === match.isrc && compatibleEdition(match, r));
      if (editions.length === 1) releaseId = editions[0].musicbrainzReleaseId;
    }
    if (!releaseId) return null;
    const cover = await archiveCover(releaseId, { signal: deadline });
    return cover && await fetchArchiveArtwork(cover.artwork, { signal: deadline });
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
