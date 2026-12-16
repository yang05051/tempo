import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { RequestError } from './chats.js';
import { MAX_COVER_BYTES } from './selection.js';
import { configuredSources } from './additional.js';

async function body(req, chatAction = false) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError('Send JSON.', 415);
  }
  const maxFields = 64 * 1024;
  const max = chatAction ? maxFields + 4 * Math.ceil(MAX_COVER_BYTES / 3) : 8192;
  if (Number(req.headers['content-length']) > max) throw new RequestError('Request too large.', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new RequestError('Request too large.', 413);
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* invalid JSON */ }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError('Invalid request.');
  const upload = typeof value.coverUpload === 'string' ? value.coverUpload.length : 0;
  if (value.action === 'select' ? size - upload > maxFields : size > 8192) throw new RequestError('Request too large.', 413);
  return value;
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function session(req, res) {
  let token = req.headers.cookie?.match(/(?:^|; *)tempo=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) {
    token = randomBytes(32).toString('hex');
    res.setHeader('Set-Cookie', `tempo=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
  }
  return createHash('sha256').update(token).digest('hex');
}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.mp3': 'audio/mpeg',
};

async function serveFile(req, res, file, download) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new RequestError('File not found.', 404);
  res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
  if (download) {
    const name = [download.artist, download.title].filter(Boolean).join(' - ').normalize()
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120).toWellFormed() + '.mp3';
    const encoded = encodeURIComponent(name).replaceAll("'", '%27');
    res.setHeader('Content-Disposition', `attachment; filename="tempo.mp3"; filename*=UTF-8''${encoded}`);
  }
  res.setHeader('Accept-Ranges', 'bytes');
  const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1;
  if (start > end || start >= info.size) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + info.size });
    return res.end();
  }
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
  res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file, { start, end }), res);
}

export function createApp(chats, dist) {
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob: https://i.ytimg.com https://cdn-images.dzcdn.net https://coverartarchive.org https://archive.org https://*.archive.org; " +
      "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader('Cache-Control', 'no-store');
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      const reading = ['GET', 'HEAD'].includes(req.method);
      if (reading && (path === '/' || /^\/(?:assets\/)?[\w.-]+\.(?:html|js|woff2|css|svg|webp)$/.test(path))) {
        res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache');
        return await serveFile(req, res, join(dist, path === '/' ? 'index.html' : path));
      }
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)) {
        throw new RequestError('Only same-origin requests are allowed.', 403);
      }
      if (reading && path === '/api/sources') return json(res, configuredSources());
      const owner = session(req, res);
      if (path === '/api/chats') {
        if (reading) return json(res, chats.list(owner));
        if (req.method === 'POST') return json(res, chats.start(owner, (await body(req)).query), 201);
      }
      const match = /^\/api\/chats\/([0-9a-f-]{36})(?:\/(download|audio|cover))?$/.exec(path);
      if (match) {
        const chat = chats.get(owner, match[1]);
        if (reading && match[2] === 'cover') {
          const bytes = chats.cover(chat);
          res.writeHead(200, { 'Content-Type': bytes[0] === 0x89 ? 'image/png' : 'image/jpeg', 'Content-Length': bytes.length });
          return res.end(req.method === 'HEAD' ? undefined : bytes);
        }
        if (reading && match[2]) {
          return await serveFile(req, res, chats.file(chat), match[2] === 'download' && chat.selected);
        }
        if (!match[2]) {
          if (reading) return json(res, chat);
          if (req.method === 'DELETE') {
            await chats.remove(chat);
            return json(res, { deleted: true });
          }
          if (req.method === 'POST') {
            const data = await body(req, true);
            return json(res, await chats.act(chats.get(owner, match[1]), data));
          }
        }
      }
      throw new RequestError('Not found.', 404);
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error instanceof RequestError) return json(res, { error: error.message }, error.status);
      console.error(error);
      json(res, { error: 'Something went wrong. Please try again.' }, 500);
    }
  });
}
