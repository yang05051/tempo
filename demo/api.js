import { checkpoints } from '../shared/checkpoints.js';
import { parseIdentifier, rates } from '../shared/metadata.js';
import { field, resolveSelection } from '../shared/selection.js';
import { releases, searchVideos } from './data/releases.js';
import * as storage from './storage.js';
import { tagAudio } from './tagging.js';

export { examples } from './data/releases.js';

const DAY = 86_400_000;
const CONVERSION_MS = 4000;
const downloads = new Map();

export async function sources() {
  return ['Deezer', 'MusicBrainz', 'iTunes', 'YouTube', 'Cover Art Archive'];
}

function discard(id) {
  const entry = downloads.get(id);
  if (entry?.audioUrl) URL.revokeObjectURL(entry.audioUrl);
  downloads.delete(id);
}

export function resetDemo() {
  storage.clear();
  for (const id of downloads.keys()) discard(id);
}

function check(valid) {
  if (!valid) throw new Error('This step has changed. Refresh the chat and try again.');
}

// Construct each earlier checkpoint from only the choices that precede it.
function rewind(chat, checkpoint) {
  const { id, created, pinned, query, videos, video, bitrate, started, expires,
    details, matches, previousSelection } = chat;
  const draft = { id, created, pinned, query, videos: [], matches: [], state: 'draft' };
  if (checkpoint === 'search') return draft;
  const results = { ...draft, videos, state: 'results' };
  if (checkpoint === 'video') return results;
  const chosen = { ...results, video, state: 'bitrate' };
  if (checkpoint === 'bitrate') return chosen;
  const audio = { ...chosen, bitrate, started, expires, state: 'converting' };
  if (checkpoint === 'details') return audio;
  return { ...audio, details, matches, previousSelection, lookup: 'done', lookupId: crypto.randomUUID() };
}

// Derive progress from saved timestamps on each poll. A reload can resume a
// conversion and a lookup independently, without orphan timers or late writes.
function progress(chat, now) {
  if (chat.state === 'searching' && now >= chat.resultsAt) chat.state = 'results';
  if (chat.lookup === 'loading' && now >= chat.lookupAt) chat.lookup = 'done';
  if (chat.state === 'converting') {
    chat.percent = Math.min(100, Math.floor(100 * (now - chat.started) / CONVERSION_MS));
    chat.stage = chat.percent < 55 ? 'downloading' : 'encoding';
    if (chat.percent === 100) chat.state = 'converted';
  }
  if (chat.state === 'converted' && chat.selected) chat.state = 'tagging';
  if (chat.state === 'tagging' && now >= chat.readyAt) chat.state = 'ready';
  return chat;
}

function decodeUpload(value) {
  // The shared cover picker has already decoded and re-encoded the photo.
  if (typeof value !== 'string' || value.length > 1398100 || !/^data:image\/(jpeg|png);base64,/.test(value)) {
    throw new Error('Choose a JPEG or PNG cover.');
  }
  return value;
}

function act(chat, data, now) {
  switch (data.action) {
    case 'pin':
      return { ...chat, pinned: data.pinned };
    case 'revert':
      check(data.revision === chat.revision && checkpoints(chat).includes(data.checkpoint));
      return rewind(chat, data.checkpoint);
    case 'search': {
      check(['draft', 'results', 'expired'].includes(chat.state));
      const query = field(data.query, 'song title', 300);
      return { ...rewind(chat, 'search'), query, videos: searchVideos(query), state: 'searching', resultsAt: now + 500 };
    }
    case 'choose': {
      const video = chat.videos.find(item => item.id === data.videoId);
      check(['results', 'expired'].includes(chat.state) && video);
      return { ...chat, video, state: 'bitrate' };
    }
    case 'convert':
      check(chat.state === 'bitrate' && chat.video.id === data.videoId);
      check(rates.includes(data.bitrate));
      return { ...chat, bitrate: data.bitrate, state: 'converting', started: now, expires: now + DAY };
    case 'lookup': {
      check(['converting', 'converted'].includes(chat.state) && !chat.selected && chat.lookup !== 'loading');
      const details = { title: field(data.title, 'title'), artist: data.artist?.trim() || '' };
      if (data.identifier) {
        if (!parseIdentifier(data.identifier)) throw new Error('Enter an ISRC, barcode or Deezer track or album URL.');
        details.identifier = data.identifier;
      }
      return {
        ...chat, details, lookup: 'loading', lookupAt: now + 600, lookupId: crypto.randomUUID(),
        matches: releases(details, data.priorities, chat.video), tagError: null, previousSelection: null,
      };
    }
    case 'select': {
      check(['converting', 'converted'].includes(chat.state) && !chat.selected &&
        chat.lookup === 'done' && data.lookupId === chat.lookupId);
      const uploadedCover = data.coverUpload === true ? chat.previousSelection?.coverUpload : data.coverUpload;
      const { selected, previousSelection } = resolveSelection(chat, data, {
        decodeUpload, uploadedCover, videoCover: chat.video.thumbnail,
      });
      if (previousSelection.coverUpload) previousSelection.coverUpload = uploadedCover;
      const readyAt = Math.max(now, chat.started + CONVERSION_MS) + 500;
      return { ...chat, selected, previousSelection, tagError: null, readyAt, expires: readyAt + DAY };
    }
    default:
      throw new Error('Unknown chat action.');
  }
}

// Cache an in-flight job as well as its URL. A deleted or rewound chat can
// never regain a download when a slow asset request finishes.
async function attachDownload(chat) {
  if (chat.state !== 'ready') return chat;
  let entry = downloads.get(chat.id);
  if (entry?.revision !== chat.revision) {
    discard(chat.id);
    entry = { revision: chat.revision };
    downloads.set(chat.id, entry);
    entry.job = tagAudio(chat).then(blob => {
      if (downloads.get(chat.id) !== entry) return;
      entry.audioUrl = URL.createObjectURL(blob);
      entry.size = blob.size;
    });
  }
  try {
    await entry.job;
    if (downloads.get(chat.id) !== entry) return null;
    return { ...chat, audioUrl: entry.audioUrl, size: entry.size, hasCover: Boolean(chat.selected.artwork) };
  } catch (error) {
    const current = storage.load(chat.id);
    if (downloads.get(chat.id) === entry && current?.revision === chat.revision) {
      discard(chat.id);
      Object.assign(current, { state: 'converted', selected: null, tagError: error.message });
      storage.save(current);
    }
    return current;
  }
}

function conversations(now) {
  const chats = [];
  for (let chat of storage.list()) {
    if (chat.updated < now - 14 * DAY) {
      storage.remove(chat.id);
      continue;
    }
    if (chat.expires <= now) {
      chat = { ...rewind(chat, 'video'), updated: chat.updated, revision: chat.revision + 1, state: 'expired' };
      storage.save(chat);
    }
    chats.push(progress(chat, now));
  }
  for (const [id, entry] of downloads) {
    if (!chats.some(chat => chat.id === id && chat.revision === entry.revision)) discard(id);
  }
  return chats.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
}

export async function request(path, { method = 'GET', body } = {}) {
  const now = Date.now();
  const chats = conversations(now);
  if (method === 'GET') return (await Promise.all(chats.map(attachDownload))).filter(Boolean);
  const id = path.slice(1);
  if (method === 'DELETE') {
    storage.remove(id);
    discard(id);
    return;
  }
  const data = JSON.parse(body);
  if (!id && chats.length >= 50) throw new Error('Delete an older chat to continue.');
  const chat = id ? chats.find(item => item.id === id) : {
    id: crypto.randomUUID(), created: now, pinned: false, revision: 0, state: 'draft',
  };
  check(chat && (id || data.action === 'search'));
  const next = act(chat, data, now);
  next.revision = data.action === 'pin' ? chat.revision : chat.revision + 1;
  next.updated = now;
  storage.save(next);
  if (next.revision !== chat.revision) discard(chat.id);
  return attachDownload(progress(next, now));
}
