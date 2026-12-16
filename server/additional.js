import { relevance } from './matching.js';
import { normalizeIsrc, validateTag } from '../shared/metadata.js';

export function configuredSources() {
  const env = process.env;
  const sources = [];
  if (env.SOUNDCHARTS_CLIENT_ID && env.SOUNDCHARTS_CLIENT_SECRET) sources.push('Soundcharts');
  if (env.LASTFM_API_KEY) sources.push('Last.fm');
  return sources;
}

async function request(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error' });
  if (!response.ok) throw new Error('Metadata provider unavailable');
  return response.json();
}

const text = value => typeof value === 'string' ? value.trim().slice(0, 1024) : '';

async function lastfm(query, signal) {
  if (!query.artist) return [];
  const params = new URLSearchParams({
    method: 'track.getInfo', track: query.title, artist: query.artist,
    api_key: process.env.LASTFM_API_KEY, format: 'json', autocorrect: '1',
  });
  const { track } = await request('https://ws.audioscrobbler.com/2.0/?' + params, { signal });
  const title = text(track?.name);
  const artist = text(track?.artist?.name);
  if (!title || !artist || !relevance(title, artist, query)) return [];
  const number = Number(track.album?.['@attr']?.position);
  const duration = Math.round(Number(track.duration) / 1000);
  return [{
    source: 'Last.fm', title, artist, album: text(track.album?.title),
    albumArtist: text(track.album?.artist),
    track: Number.isSafeInteger(number) && number > 0 ? number : undefined,
    duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
  }];
}

// Keep the access token in process memory only. Search results often lack
// recording codes, so request details for just the best matching song.
let token;
async function authorization(signal) {
  if (token?.until > Date.now()) return token.value;
  const { SOUNDCHARTS_CLIENT_ID: client, SOUNDCHARTS_CLIENT_SECRET: secret, SOUNDCHARTS_TEAM_ID: team } = process.env;
  const body = new URLSearchParams({ grant_type: 'client_credentials' });
  if (team) body.set('team_id', team);
  const result = await request('https://account.soundcharts.com/oauth/token', {
    method: 'POST', signal, body,
    headers: { Authorization: 'Basic ' + Buffer.from(client + ':' + secret).toString('base64') },
  });
  if (!text(result.access_token)) throw new Error('Soundcharts unavailable');
  token = { value: 'Bearer ' + result.access_token, until: Date.now() + (Number(result.expires_in) - 60) * 1000 };
  return token.value;
}

function songInfo(item) {
  const artist = text(item?.mainArtists?.[0]?.name) || text(item?.artists?.[0]?.name) || text(item?.creditName);
  return { title: text(item?.name), artist };
}

async function soundcharts(query, signal) {
  if (!query.term || /^\.{1,2}$/.test(query.term)) return [];
  const headers = { Authorization: await authorization(signal) };
  const get = path => request('https://customer.api.soundcharts.com/api/' + path, { signal, headers });
  const { items } = await get('v2/song/search/' + encodeURIComponent(query.term) + '?limit=10');
  let best;
  let quality = 0;
  for (const item of items) {
    const { title, artist } = songInfo(item);
    if (!artist || !title || !/^[a-f\d-]{36}$/i.test(item.uuid)) continue;
    const score = relevance(title, artist, query);
    if (score > quality) {
      best = item;
      quality = score;
    }
  }
  if (!best) return [];
  const { object } = await get('v2.55/song/' + best.uuid);
  const { title, artist } = songInfo(object);
  if (!title || !artist || !relevance(title, artist, query) || object.uuid !== best.uuid) return [];
  const codes = (object.isrcs ?? []).map(row => normalizeIsrc(text(row?.value ?? row)));
  const isrcs = [...new Set(codes.filter(code => code && !validateTag('isrc', code)))].slice(0, 3);
  const isrc = isrcs.length === 1 ? isrcs[0] : undefined;
  const duration = Number(object.duration);
  // Song-level release dates and labels may refer to an entirely different
  // album. Use only recording data until a concrete edition is identified.
  return [{
    source: 'Soundcharts', title, artist, album: '', isrc,
    ...(isrcs.length > 1 && { isrcs }),
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration > 10000 ? duration / 1000 : duration) : undefined,
    genre: text(object.genres?.[0]?.root), language: text(object.languageCode),
    composer: Array.isArray(object.composers) ? object.composers.map(text).filter(Boolean).join(', ') : '',
    bpm: object.audio?.tempo > 0 ? Math.round(object.audio.tempo) : undefined,
  }];
}

export async function searchAdditional(query, { signal } = {}) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(4500);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const results = await Promise.allSettled(configuredSources().map(source =>
    source === 'Last.fm' ? lastfm(query, deadline) : soundcharts(query, deadline)));
  signal?.throwIfAborted();
  return results.flatMap(result => result.value || []);
}
