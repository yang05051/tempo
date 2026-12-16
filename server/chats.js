import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as media from './media.js';
import * as catalog from './metadata.js';
import { checkpoints, keepsAudio } from '../shared/checkpoints.js';
import { normalizePriorities, parseIdentifier } from '../shared/metadata.js';
import { videoDetails } from '../shared/songDetails.js';
import { textKey } from '../shared/songText.js';
import { RequestError, field, resolveSelection } from './selection.js';

export { RequestError };

const DAY = 86_400_000;
const rates = [96, 128, 160, 192, 224, 256, 320];

function requireState(valid) {
  if (!valid) throw new RequestError('This step has changed. Refresh the chat and try again.', 409);
}

// A customized selection can still carry IDs from the original result. Never
// attribute those to another recording or to an edited album edition.
function confirmedIdentifiers({ selected, previousSelection, matches, details }) {
  const original = matches?.[previousSelection?.index];
  const overrides = previousSelection?.overrides || {};
  const sameSong = !original || ['title', 'artist'].every(key =>
    textKey(original[key] || '') === textKey(selected[key]));
  const sameEdition = sameSong && (!original ||
    ['isrc', 'album', 'albumArtist', 'date', 'track', 'trackCount', 'disc', 'discCount', 'barcode']
      .every(key => selected[key] === original[key]));
  const hints = [];
  if (sameSong || overrides.isrc) hints.push(parseIdentifier(selected.isrc)?.isrc);
  if (sameEdition || overrides.barcode) hints.push(parseIdentifier(selected.barcode)?.upc);
  if (original && sameEdition) {
    // Older direct lookups retained the link only in the search details.
    // Rebuild it from the ID to discard any original tracking parameters.
    const direct = parseIdentifier(details?.identifier);
    const trackId = original.deezerTrackId || direct?.trackId;
    const albumId = original.deezerAlbumId || (original.source === 'Deezer' && original.releaseId) || direct?.albumId;
    for (const [kind, id] of [['track', trackId], ['album', albumId]]) {
      if (!id) continue;
      const link = `https://www.deezer.com/${kind}/${id}`;
      if (parseIdentifier(link)) hints.push(link);
    }
  }
  return hints.filter(Boolean);
}

// Keep the live object identity for an audio job that continues during a
// metadata rewind. Only carry forward data that belongs to the earlier step.
function reset(chat, fields) {
  const { id, created, pinned, revision, query } = chat;
  for (const key of Object.keys(chat)) delete chat[key];
  Object.assign(chat, {
    id, created, pinned, revision: revision + 1, query, videos: [], video: null,
    details: null, lookup: null, matches: [], selected: null, error: null, ...fields,
  });
}

// Persist the conversation at each transition. Progress and abort handles are
// deliberately ephemeral. The metadata lookup and conversion can run together.
export class Chats {
  constructor(root, services = { ...media, ...catalog }) {
    this.root = root;
    this.services = services;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(root, 'tempo.sqlite'));
    this.db.exec(`CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS by_owner ON chats(owner,updated);
    CREATE TABLE IF NOT EXISTS uploads (
      chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, image BLOB NOT NULL
    );`);
    this.jobs = new Map();
    this.cleanups = new Map();
    this.reverting = new Set();
    this.chats = new Map();
    this.restore();
    this.sweep();
    this.timer = setInterval(() => this.sweep(), 60_000).unref();
  }

  restore() {
    for (const row of this.db.prepare('SELECT * FROM chats').all()) {
      const chat = JSON.parse(row.data);
      chat.revision ??= 0;
      chat.pinned ??= false;
      this.chats.set(chat.id, { owner: row.owner, chat });
      let changed = false;
      if (['searching', 'converting', 'tagging'].includes(chat.state)) {
        chat.state = chat.state === 'searching' ? 'searchError' : 'failed';
        chat.error = 'The server restarted. Try again to continue.';
        changed = true;
        this.clearFiles(chat.id);
      }
      if (chat.lookup === 'loading') {
        chat.lookup = 'error';
        chat.discovery = null;
        chat.lookupError = 'The search was interrupted. Try again.';
        changed = true;
      }
      if (changed) this.save(chat, false);
    }
  }

  save(chat, touch = true) {
    const entry = this.chats.get(chat.id);
    if (!entry) return;
    if (touch) chat.updated = Date.now();
    // A failed or expired conversion discards the retained image. Don't
    // offer to reuse it when a user tries converting the video again.
    if (chat.previousSelection?.coverUpload && ['failed', 'expired'].includes(chat.state)) {
      delete chat.previousSelection.coverUpload;
    }
    this.db.prepare(`INSERT INTO chats VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      updated = excluded.updated, data = excluded.data`)
      .run(chat.id, entry.owner, chat.updated, JSON.stringify(chat));
    if (!chat.previousSelection?.coverUpload) this.db.prepare('DELETE FROM uploads WHERE chat=?').run(chat.id);
  }

  list(owner) {
    return [...this.chats.values()].filter(item => item.owner === owner)
      .map(item => item.chat).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
  }

  get(owner, id) {
    const entry = this.chats.get(id);
    if (!entry || entry.owner !== owner) throw new RequestError('Chat not found.', 404);
    return entry.chat;
  }

  start(owner, query) {
    if (this.list(owner).length >= 50 || this.chats.size >= 500) {
      throw new RequestError('Chat storage is full. Delete an older chat to continue.', 429);
    }
    const chat = { id: randomUUID(), created: Date.now(), pinned: false, revision: 0 };
    this.chats.set(chat.id, { owner, chat });
    try {
      this.search(chat, query);
      return chat;
    } catch (error) {
      this.chats.delete(chat.id);
      throw error;
    }
  }

  // Keep each job bound to its own controller. A deleted chat must never
  // reappear when an outstanding provider request resolves.
  run(chat, kind, task, fail) {
    const key = chat.id + '/' + kind;
    const controller = new AbortController();
    const { signal } = controller;
    const done = Promise.resolve().then(() => task(signal)).catch(error => {
      if (!signal.aborted) {
        console.error(kind, error.message);
        fail(error.code ? 'Server storage error. Please try again.' : error.message);
      }
    }).finally(() => {
      this.jobs.delete(key);
      if (!signal.aborted) this.save(chat);
    });
    this.jobs.set(key, { controller, done, kind });
  }

  checkCapacity(kind) {
    const limit = kind === 'audio' ? 3 : 6;
    if ([...this.jobs.values()].filter(job => job.kind === kind).length >= limit) {
      throw new RequestError('The server is busy. Try again in a moment.', 429);
    }
    if (kind === 'audio' && [...this.chats.values()].filter(
      ({ chat }) => ['converting', 'converted', 'tagging', 'ready'].includes(chat.state)
    ).length >= 30) {
      throw new RequestError('Audio storage is full. Delete a download or try again later.', 429);
    }
  }

  search(chat, query) {
    this.checkCapacity('search');
    reset(chat, { query: field(query, 'song title', 300), state: 'searching' });
    this.save(chat);
    this.run(chat, 'search', async signal => {
      const videos = await this.services.searchVideos(chat.query, { signal });
      signal.throwIfAborted();
      chat.videos = videos;
      chat.state = 'results';
    }, error => Object.assign(chat, { state: 'searchError', error }));
  }

  act(chat, data) {
    requireState(!this.reverting.has(chat.id));
    switch (data.action) {
      case 'pin':
        if (typeof data.pinned !== 'boolean') throw new RequestError('Invalid pin value.');
        chat.pinned = data.pinned;
        this.save(chat);
        break;
      case 'revert':
        return this.revert(chat, data);
      case 'search':
        requireState(['draft', 'results', 'searchError', 'failed', 'expired'].includes(chat.state) && chat.lookup !== 'loading');
        this.search(chat, data.query);
        break;
      case 'choose': {
        requireState(['results', 'failed', 'expired'].includes(chat.state) && chat.lookup !== 'loading');
        const video = chat.videos.find(v => v.id === data.videoId);
        if (!video) throw new RequestError('Choose a video from the results.');
        reset(chat, { state: 'bitrate', videos: chat.videos, video });
        this.save(chat);
        break;
      }
      case 'convert':
        requireState(['results', 'bitrate', 'failed', 'expired'].includes(chat.state));
        if (chat.state === 'bitrate') requireState(chat.video.id === data.videoId);
        this.convert(chat, data);
        break;
      case 'lookup':
        requireState(['converting', 'converted'].includes(chat.state) && !chat.selected && chat.lookup !== 'loading');
        this.lookup(chat, data);
        break;
      case 'select':
        requireState(['converting', 'converted'].includes(chat.state) && !chat.selected && chat.lookupId === data.lookupId
          && ['done', 'error'].includes(chat.lookup));
        this.select(chat, data);
        break;
      default:
        throw new RequestError('Unknown chat action.');
    }
    return chat;
  }

  async stopJobs(chat, keepAudio = false) {
    const pending = [];
    for (const [key, job] of this.jobs) {
      if (!key.startsWith(chat.id + '/') || (keepAudio && job.kind === 'audio')) continue;
      job.controller.abort();
      pending.push(job.done);
    }
    await Promise.allSettled(pending);
  }

  async revert(chat, { checkpoint, revision }) {
    requireState(revision === chat.revision && checkpoints(chat).includes(checkpoint));
    const keepAudio = keepsAudio(checkpoint);
    const dir = join(this.root, chat.id);
    this.reverting.add(chat.id);
    try {
      // Stop writers first, including jobs that have not yet returned from a
      // provider. The lock also prevents a finishing encode from starting tags.
      await this.stopJobs(chat, keepAudio);
      await this.cleanups.get(chat.id);
      if (!keepAudio) {
        await rm(dir, { recursive: true, force: true });
        if (checkpoint === 'search') reset(chat, { state: 'draft' });
        if (checkpoint === 'video') reset(chat, { state: 'results', videos: chat.videos });
        if (checkpoint === 'bitrate') reset(chat, { state: 'bitrate', videos: chat.videos, video: chat.video });
      } else {
        // A completed download only has a tagged file. Strip its tags without
        // re-encoding before removing that file and any temporary artwork.
        if (chat.state === 'ready') await this.services.restoreAudio({ dir });
        if (['ready', 'converted', 'tagging'].includes(chat.state)) {
          for (const file of await readdir(dir)) {
            if (file !== 'audio.mp3') await rm(join(dir, file), { recursive: true, force: true });
          }
        }
        const { videos, video, bitrate, expires, stage, percent, details, lookup, lookupError, matches, previousSelection } = chat;
        const state = ['ready', 'tagging'].includes(chat.state) ? 'converted' : chat.state;
        reset(chat, {
          videos, video, bitrate, expires, stage, percent, state, error: chat.error,
          ...(checkpoint === 'release' && { details, lookup, lookupError, matches, previousSelection, lookupId: randomUUID() }),
        });
      }
      this.save(chat);
      return chat;
    } catch (error) {
      console.error('Checkpoint restore failed', error);
      throw new RequestError('Could not restore this checkpoint. Please try again.', 500);
    } finally {
      this.reverting.delete(chat.id);
    }
  }

  convert(chat, { videoId, bitrate }) {
    const video = chat.videos.find(v => v.id === videoId);
    if (!video || !rates.includes(bitrate)) throw new RequestError('Choose a video and a supported bitrate.');
    this.checkCapacity('audio');
    const dir = join(this.root, chat.id);
    // The initial catalog search can start before yt-dlp has read the full
    // video. Update this shared object so the retry sees any later hints.
    const hints = video.catalogHints ??= { identifiers: [] };
    const metadata = Promise.withResolvers();
    Object.assign(chat, {
      revision: chat.revision + 1,
      video, bitrate, state: 'converting', stage: 'downloading', percent: 0,
      error: null, selected: null, tagError: null, expires: Date.now() + DAY,
    });
    this.save(chat);
    this.run(chat, 'audio', async signal => {
      await this.cleanups.get(chat.id);
      signal.throwIfAborted();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await this.services.convertAudio({
        id: video.id, dir, bitrate, signal,
        onMetadata: details => {
          if (signal.aborted) return;
          const identifiers = [...new Set([...(details.identifiers || []), ...(hints.identifiers || [])])].slice(0, 6);
          Object.assign(hints, details, { identifiers });
          metadata.resolve();
        },
        onProgress: (stage, percent) => Object.assign(chat, { stage, percent }),
      });
      signal.throwIfAborted();
      chat.state = 'converted';
      this.maybeTag(chat);
    }, error => Object.assign(chat, { state: 'failed', error }));
    const job = this.jobs.get(chat.id + '/audio');
    job.metadataReady = Promise.race([metadata.promise, job.done]);
  }

  // Only reuse identifiers from completed downloads in this browser.
  previousIdentifiers(chat, details) {
    const artist = textKey(details.artist);
    const song = textKey(details.title);
    if (details.identifier || !artist || !song) return [];
    const owner = this.chats.get(chat.id).owner;
    const hints = new Set();
    for (const prior of this.list(owner)) {
      const tags = prior.selected;
      if (prior.state !== 'ready' || prior.expires <= Date.now() || !tags?.artist || !tags.title) continue;
      if (textKey(tags.artist) !== artist || textKey(tags.title) !== song) continue;
      for (const hint of confirmedIdentifiers(prior)) hints.add(hint);
    }
    return [...hints];
  }

  lookup(chat, { title, artist, identifier, priorities }) {
    this.checkCapacity('lookup');
    const details = {
      title: field(title, 'title'),
      artist: artist == null || (typeof artist === 'string' && !artist.trim()) ? '' : field(artist, 'artist'),
    };
    if (identifier != null && (typeof identifier !== 'string' || identifier.trim())) {
      details.identifier = field(identifier, 'catalog identifier', 512);
      if (!parseIdentifier(details.identifier)) throw new RequestError('Enter an ISRC, barcode or Deezer track or album URL.');
    }
    const preferences = normalizePriorities(priorities);
    Object.assign(chat, {
      revision: chat.revision + 1, details, lookupId: randomUUID(), lookup: 'loading', discovery: null,
      matches: [], lookupError: null, tagError: null, previousSelection: null,
    });
    this.save(chat);
    this.run(chat, 'lookup', async signal => {
      const previousIdentifiers = this.previousIdentifiers(chat, details);
      const matches = await this.services.searchMetadata(details.title, details.artist, {
        signal, priorities: preferences, identifier: details.identifier, previousIdentifiers,
        previousIsrc: previousIdentifiers.find(value => parseIdentifier(value)?.isrc),
        duration: chat.video.duration, videoDetails: videoDetails(chat.video),
        videoHints: details.identifier ? undefined : chat.video.catalogHints,
        videoReady: this.jobs.get(chat.id + '/audio')?.metadataReady,
        onDiscovery: stage => { if (!signal.aborted) chat.discovery = stage; },
      });
      signal.throwIfAborted();
      Object.assign(chat, { matches, lookup: 'done', discovery: null });
    }, lookupError => Object.assign(chat, { lookup: 'error', lookupError, discovery: null }));
  }

  select(chat, data) {
    const { selected, previousSelection, upload } = resolveSelection(chat, data);
    // Keep large uploads out of JSON snapshots. This also lets a selection
    // arrive while the media directory is still being prepared for encoding.
    if (upload) this.db.prepare('INSERT OR REPLACE INTO uploads VALUES (?,?)').run(chat.id, upload);
    else if (previousSelection.coverUpload) this.cover(chat);
    chat.selected = selected;
    chat.previousSelection = previousSelection;
    chat.revision++;
    chat.tagError = null;
    this.maybeTag(chat);
    this.save(chat);
  }

  maybeTag(chat) {
    if (this.reverting.has(chat.id) || chat.state !== 'converted' || !chat.selected) return;
    chat.state = 'tagging';
    const dir = join(this.root, chat.id);
    this.run(chat, 'tag', async signal => {
      const metadata = chat.selected;
      const choice = chat.previousSelection;
      let artwork = null;
      if (choice.coverUpload) {
        artwork = this.cover(chat);
      } else if (metadata.artwork) {
        const explicit = Boolean(choice.overrides.artwork);
        // Resolve fallback art against the original edition even after tag edits.
        artwork = await this.services.fetchArtwork(explicit ? metadata : chat.matches[choice.index], { signal, explicit });
      }
      const input = join(dir, 'audio.mp3');
      const output = await this.services.tagAudio({ input, dir, metadata, artwork, signal });
      const { size } = await stat(output);
      signal.throwIfAborted();
      Object.assign(chat, { state: 'ready', size, hasCover: Boolean(artwork), expires: Date.now() + DAY });
      await rm(input, { force: true }).catch(console.error);
    }, tagError => Object.assign(chat, { state: 'converted', selected: null, tagError }));
  }

  cover(chat) {
    const bytes = chat.previousSelection?.coverUpload && this.db.prepare('SELECT image FROM uploads WHERE chat=?').get(chat.id)?.image;
    if (!bytes || chat.expires <= Date.now()) throw new RequestError('Cover unavailable.', 404);
    return Buffer.from(bytes);
  }

  file(chat) {
    if (this.reverting.has(chat.id) || chat.state !== 'ready' || chat.expires <= Date.now()) throw new RequestError('MP3 unavailable.', 404);
    return join(this.root, chat.id, 'tagged.mp3');
  }

  clearFiles(id) {
    if (this.cleanups.has(id)) return this.cleanups.get(id);
    const cleanup = rm(join(this.root, id), { recursive: true, force: true })
      .catch(console.error).finally(() => this.cleanups.delete(id));
    this.cleanups.set(id, cleanup);
    return cleanup;
  }

  async remove(chat) {
    requireState(!this.reverting.has(chat.id));
    this.chats.delete(chat.id);
    this.db.prepare('DELETE FROM chats WHERE id=?').run(chat.id);
    await this.stopJobs(chat);
    await this.clearFiles(chat.id);
  }

  sweep() {
    const now = Date.now();
    for (const { chat } of this.chats.values()) {
      if (this.reverting.has(chat.id)) continue;
      if (chat.updated < now - 14 * DAY) {
        void this.remove(chat);
      } else if (['ready', 'converted'].includes(chat.state) && chat.expires <= now) {
        chat.state = 'expired';
        this.save(chat, false);
        this.clearFiles(chat.id);
      }
    }
  }

  async close() {
    clearInterval(this.timer);
    const pending = [...this.jobs.values()];
    for (const job of pending) job.controller.abort();
    await Promise.allSettled(pending.map(job => job.done));
    await Promise.allSettled(this.cleanups.values());
    this.db.close();
  }
}
