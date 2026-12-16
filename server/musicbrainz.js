import { setTimeout as wait } from 'node:timers/promises';
import { textKey } from '../shared/songText.js';
import { parseIdentifier } from '../shared/metadata.js';

const endpoint = 'https://musicbrainz.org/ws/2/recording/';
const userAgent = 'Tempo/1.0.0 (https://github.com/yang05051/youtube-music-downloader)';
const mbid = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
let nextRequest = 0;

const quote = value => '"' + value.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, '\\$&') + '"';

function recordingQuery(title, artist) {
  // Escape Lucene literals separately from URL encoding. Only introduce
  // fuzzy syntax on longer words, keeping the exact artist phrase first.
  const query = 'recording:' + quote(title);
  if (!artist) return query;
  const exact = 'artist:' + quote(artist);
  const words = artist.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (words.length > 6 || !words.some(w => w.length >= 5)) return query + ' AND ' + exact;
  const fuzzy = words.map(w => w.length >= 5 ? w + '~1' : w).join(' AND ');
  return query + ' AND (' + exact + '^3 OR artist:(' + fuzzy + '))';
}

async function request(url, signal) {
  // Share the one-request-per-second allowance across chats and retries.
  while (nextRequest > Date.now()) await wait(nextRequest - Date.now(), undefined, { signal });
  signal.throwIfAborted();
  nextRequest = Date.now() + 1000;
  return fetch(url, { headers: { 'User-Agent': userAgent }, signal, redirect: 'error' });
}

function credits(items) {
  if (!Array.isArray(items)) return '';
  return items.map(item => {
    const name = item?.name || item?.artist?.name;
    const join = typeof item?.joinphrase === 'string' ? item.joinphrase : '';
    return typeof name === 'string' ? name + join : '';
  }).join('').trim();
}

function releasePriority(release) {
  const group = release['release-group'];
  const original = ['Album', 'Single', 'EP'].includes(group?.['primary-type'])
    && !group['secondary-types']?.length;
  return (release.status === 'Official' ? 4 : 0) + (original ? 2 : 0) + (release.date ? 1 : 0);
}

function position(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function matches(recording) {
  const artist = credits(recording?.['artist-credit']);
  if (!artist || !mbid(recording.id) || typeof recording.title !== 'string' ||
      !recording.title.trim() || recording.video) return [];
  const codes = Array.isArray(recording.isrcs) ? recording.isrcs : [];
  const isrcs = [...new Set(codes.filter(code => typeof code === 'string' && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code)))].slice(0, 3);
  const isrc = isrcs.length === 1 ? isrcs[0] : undefined;
  // Regional editions can have the same name and recording ID. Keep their
  // release IDs and positions separate without making extra detail requests.
  const releases = Array.isArray(recording.releases) ? recording.releases.filter(r =>
    mbid(r?.id) && typeof r.title === 'string' && r.title.trim()) : [];
  releases.sort((a, b) => releasePriority(b) - releasePriority(a));
  if (!releases.length && isrcs.length) releases.push({ title: '', date: recording['first-release-date'] });
  const editions = new Map();
  for (const release of releases) {
    if (editions.has(release.id)) continue;
    const medium = release.media?.[0];
    const milliseconds = position(recording.length) || position(medium?.track?.[0]?.length);
    const label = release['label-info']?.[0]?.label?.name;
    const date = typeof release.date === 'string' && /^\d{4}(-\d{2}){0,2}$/.test(release.date) ? release.date : '';
    editions.set(release.id, {
      source: 'MusicBrainz', releaseId: release.id,
      musicbrainzRecordingId: recording.id, musicbrainzReleaseId: release.id,
      title: recording.title, artist, album: release.title, albumArtist: credits(release['artist-credit']) || artist,
      date, year: date.slice(0, 4), isrc,
      ...(isrcs.length > 1 && { isrcs }),
      ...(milliseconds && { duration: Math.round(milliseconds / 1000) }),
      ...(typeof release.barcode === 'string' && /^\d{8,14}$/.test(release.barcode) && { barcode: release.barcode }),
      ...(typeof label === 'string' && label.trim() && { label: label.trim() }),
      track: position(medium?.track?.[0]?.number),
      trackCount: position(medium?.['track-count'] ?? release['track-count']),
      disc: position(medium?.position),
      artwork: '', thumbnail: '',
    });
    if (editions.size === 8) break;
  }
  return [...editions.values()];
}

export async function searchMusicBrainz(title, artist = '', { signal } = {}) {
  const timeout = AbortSignal.timeout(6000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  deadline.throwIfAborted();
  const params = new URLSearchParams({ query: recordingQuery(title, artist.trim()), fmt: 'json', limit: 10 });
  const url = endpoint + '?' + params;
  let response = await request(url, deadline);
  if (response.status === 503) {
    // A short server-requested pause can fit within this lookup. For a
    // longer pause let the other catalogs answer without holding up the UI.
    const seconds = Number(response.headers.get('retry-after'));
    await response.body?.cancel();
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 3) {
      nextRequest = Math.max(nextRequest, Date.now() + seconds * 1000);
      response = await request(url, deadline);
    }
  }
  if (!response.ok) throw new Error('MusicBrainz returned ' + response.status);
  const { recordings } = await response.json();
  deadline.throwIfAborted();
  if (!Array.isArray(recordings)) throw new Error('Invalid MusicBrainz response');
  return recordings.slice(0, 10).flatMap(matches);
}

// Recording and release searches use separate indexes. An album named in
// the video can have a barcode even when its recording is not indexed.
export async function releaseBarcodes(artist, album, signal) {
  const params = new URLSearchParams({
    query: 'release:' + quote(album) + ' AND artist:' + quote(artist), fmt: 'json', limit: 5,
  });
  const response = await request('https://musicbrainz.org/ws/2/release/?' + params, signal);
  if (!response.ok) return [];
  const { releases } = await response.json();
  if (!Array.isArray(releases)) return [];
  const codes = releases.slice(0, 5).filter(row => typeof row?.title === 'string'
    && textKey(row.title) === textKey(album) && textKey(credits(row['artist-credit'])) === textKey(artist))
    .map(row => parseIdentifier(row.barcode)?.upc).filter(Boolean);
  return [...new Set(codes)].slice(0, 2);
}
