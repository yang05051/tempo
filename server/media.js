import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { catalogHints } from './videoHints.js';

const VIDEO_ID = /^[a-zA-Z0-9_-]{11}$/;
const MAX_SECONDS = 30 * 60;
const MAX_BYTES = 100 * 1024 * 1024;
const BITRATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const YOUTUBE = [
  '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-warnings',
  '--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`,
  '--socket-timeout', '15', '--retries', '2', '--extractor-retries', '2',
];
const FFMPEG = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];

function binary(name) {
  const local = resolve(import.meta.dirname, '../.tools/bin', name);
  const configured = name === 'yt-dlp' ? process.env.YT_DLP_PATH : process.env.FFMPEG_PATH;
  return configured || (existsSync(local) ? local : name);
}

// Wait for the process to close on cancellation, so cleanup never races a writer.
function run(name, args, { signal, timeout, message, onLine }) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(binary(name), args, {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: grouped,
    });
    let failure;
    let bytes = 0;
    let diagnostics = '';

    function stop(error) {
      if (failure) return;
      failure = error;
      if (!child.pid) return;
      // yt-dlp can have a nested JS runtime or FFmpeg process.
      if (grouped) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else {
        child.kill('SIGKILL');
      }
    }
    const cancel = () => stop(signal.reason);
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop(new Error(`${name} timed out. Please try again.`)), timeout);

    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) stop(new Error(`${name} returned too much output.`));
        if (stream === child.stderr) diagnostics = (diagnostics + chunk).slice(-2048);
      });
    }
    if (onLine) {
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
        if (!failure) {
          try { onLine(line); } catch (error) { stop(error); }
        }
      });
    }
    child.once('error', cause => {
      failure ??= new Error(`Could not start ${name}. Check the server installation.`, { cause });
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Error(message, { cause: new Error(diagnostics.trim()) }));
      resolve();
    });
  });
}

export async function searchVideos(query, { signal } = {}) {
  if (typeof query !== 'string' || !query.trim() || query.length > 320 || query.includes('\0')) {
    throw new Error('Enter a song title in 320 characters or fewer.');
  }
  const results = new Map();
  await run('yt-dlp', [
    ...YOUTUBE, '--flat-playlist', '--dump-json', '--', `ytsearch12:${query.trim()}`,
  ], {
    signal, timeout: 30_000, message: 'YouTube search failed. Please try again.',
    onLine(line) {
      if (!line || results.size === 8) return;
      let video;
      try { video = JSON.parse(line); } catch { throw new Error('Invalid response from YouTube search.'); }
      const { id, title, duration, live_status, view_count } = video;
      if (typeof id !== 'string' || !VIDEO_ID.test(id) || results.has(id) || !title) return;
      if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SECONDS) return;
      if (video.is_live || live_status === 'is_live' || live_status === 'is_upcoming') return;
      const hints = catalogHints(video);
      results.set(id, {
        id, title: String(title).slice(0, 240),
        channel: String(video.channel || video.uploader || 'YouTube').slice(0, 160),
        duration: Math.round(duration),
        thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
        ...(Number.isFinite(view_count) && { views: view_count }),
        ...(hints && { catalogHints: hints }),
      });
    },
  });
  return [...results.values()];
}

async function download(id, dir, signal, onProgress, onMetadata) {
  const limitError = 'Choose a non-live video up to 30 minutes and 100 MB.';
  let duration = 0;
  onProgress('downloading', 0);
  await run('yt-dlp', [
    ...YOUTUBE, '--no-playlist', '--format', 'bestaudio/best',
    '--match-filters', `!is_live & duration > 0 & duration <= ${MAX_SECONDS}`,
    '--max-filesize', String(MAX_BYTES), '--abort-on-unavailable-fragments', '--fragment-retries', '2',
    '--fixup', 'never', '--paths', dir, '--output', 'source',
    // The full extraction has music credits often absent from flat results.
    // JSON escapes newlines so the hint cannot masquerade as a progress line.
    '--no-simulate', '--print', 'video:metadata %(.{track,artist,artists,album,isrc,barcode,upc,ean,description})j',
    '--quiet', '--progress', '--newline', '--progress-delta', '0.2', '--color', 'never',
    '--progress-template', 'download:%(progress._percent)s %(progress.downloaded_bytes)s %(info.duration)s',
    '--', `https://www.youtube.com/watch?v=${id}`,
  ], {
    signal, timeout: 300_000, message: 'YouTube could not provide this audio. Try another result.',
    onLine(line) {
      if (line.startsWith('metadata ')) {
        let data;
        try { data = JSON.parse(line.slice('metadata '.length)); } catch { return; }
        onMetadata?.(catalogHints(data) || { identifiers: [] });
        return;
      }
      const [percent, bytes, seconds] = line.trim().split(/\s+/).map(Number);
      if (bytes > MAX_BYTES || seconds > MAX_SECONDS) throw new Error(limitError);
      if (seconds > 0) duration = seconds;
      if (Number.isFinite(percent)) onProgress('downloading', Math.max(0, Math.min(99, Math.floor(percent))));
    },
  });
  // yt-dlp can return success even if filters or the size limit skipped the video.
  const source = join(dir, 'source');
  const file = await stat(source).catch(() => null);
  if (!file?.size || file.size > MAX_BYTES) throw new Error(limitError);
  onProgress('downloading', 100);
  return { source, duration };
}

export async function convertAudio({ id, bitrate, dir, signal, onProgress = () => {}, onMetadata }) {
  if (typeof id !== 'string' || !VIDEO_ID.test(id)) throw new Error('Invalid YouTube video ID.');
  if (!BITRATES.includes(bitrate)) throw new Error('Choose a supported MP3 bitrate up to 320 kbps.');
  signal?.throwIfAborted();
  const scratch = await mkdtemp(resolve(dir, 'download-'));
  const output = resolve(dir, 'audio.mp3');
  try {
    const { source, duration } = await download(id, scratch, signal, onProgress, onMetadata);
    onProgress('encoding', 0);
    await run('ffmpeg', [
      ...FFMPEG, '-progress', 'pipe:1', '-nostats', '-protocol_whitelist', 'file', '-i', source,
      '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-t', String(MAX_SECONDS),
      '-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-ar', '44100', '-ac', '2', output,
    ], {
      signal, timeout: 180_000, message: 'Could not convert this audio to MP3. Try another result.',
      onLine(line) {
        const elapsed = /^out_time_us=(\d+)$/.exec(line);
        if (elapsed && duration) onProgress('encoding', Math.min(99, Math.floor(elapsed[1] / 10000 / duration)));
      },
    });
    onProgress('encoding', 100);
    return output;
  } catch (error) {
    await rm(output, { force: true });
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// Reuse the original MP3 frames for edits, leaving the current download intact.
export async function restoreAudio({ dir, signal }) {
  signal?.throwIfAborted();
  const temporary = resolve(dir, `.restore-${randomUUID()}.mp3`);
  const output = resolve(dir, 'audio.mp3');
  try {
    await run('ffmpeg', [
      ...FFMPEG, '-protocol_whitelist', 'file', '-i', resolve(dir, 'tagged.mp3'),
      '-map', '0:a:0', '-map_metadata', '-1', '-map_metadata:s:a', '-1', '-map_chapters', '-1',
      '-c:a', 'copy', '-id3v2_version', '0', '-write_id3v1', '0', temporary,
    ], { signal, timeout: 30_000, message: 'Could not restore the MP3 for editing. Please try again.' });
    signal?.throwIfAborted();
    await rename(temporary, output);
    return output;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function tagArguments(metadata) {
  const position = (index, count) => index && count ? `${index}/${count}` : index;
  const tags = {
    title: metadata.title, artist: metadata.artist, album: metadata.album,
    album_artist: metadata.albumArtist, genre: metadata.genre, date: metadata.date || metadata.year,
    track: position(metadata.track, metadata.trackCount), disc: position(metadata.disc, metadata.discCount),
    composer: metadata.composer, copyright: metadata.copyright, TSRC: metadata.isrc,
    publisher: metadata.label, TBPM: metadata.bpm, language: metadata.language, barcode: metadata.barcode,
  };
  return Object.entries(tags).flatMap(([key, value]) => {
    const text = String(value ?? '').replaceAll('\0', '').trim().slice(0, 1024);
    return text ? ['-metadata', `${key}=${text}`] : [];
  });
}

export async function tagAudio({ input, dir, metadata, artwork, signal }) {
  signal?.throwIfAborted();
  const output = resolve(dir, 'tagged.mp3');
  const args = [...FFMPEG, '-protocol_whitelist', 'file', '-i', resolve(input)];
  let cover;
  try {
    if (artwork?.length) {
      cover = resolve(dir, artwork[0] === 0x89 ? 'cover.png' : 'cover.jpg');
      await writeFile(cover, artwork, { signal });
      args.push('-protocol_whitelist', 'file', '-f', 'image2', '-pattern_type', 'none', '-i', cover);
    }
    args.push('-map', '0:a:0', '-map_metadata', '-1');
    if (cover) {
      args.push('-map', '1:v:0', '-disposition:v:0', 'attached_pic',
        '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
    }
    args.push('-c', 'copy', '-id3v2_version', '3', ...tagArguments(metadata), output);
    await run('ffmpeg', args, {
      signal, timeout: 30_000, message: 'Could not save the MP3 tags. Try another match.',
    });
    return output;
  } catch (error) {
    await rm(output, { force: true });
    throw error;
  } finally {
    if (cover) await rm(cover, { force: true });
  }
}
