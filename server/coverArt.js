const archive = 'https://coverartarchive.org/release/';
const releaseIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const mirror = /^https:\/\/(?:archive\.org\/download|(?:ia|dn)\d+\.[a-z]{2}\.archive\.org\/\d+\/items)$/;

// The archive redirects to archive.org/download, then to a storage mirror.
// Require every hop to refer to the exact same release and file.
async function archiveResponse(url, path, signal) {
  const timeout = AbortSignal.timeout(6000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { signal: deadline, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    url = response.headers.get('location');
    if (!url?.endsWith(path) || !mirror.test(url.slice(0, -path.length))) return null;
  }
  return null;
}

async function readLimited(response, limit) {
  if (!response?.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response?.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJpeg(response) {
  const bytes = await readLimited(response, 4 * 1024 * 1024);
  return bytes?.[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
}

export async function archiveCover(releaseId, { signal } = {}) {
  signal?.throwIfAborted();
  if (typeof releaseId !== 'string' || !releaseIdPattern.test(releaseId)) return null;
  const url = archive + releaseId;
  try {
    const response = await archiveResponse(url, `/mbid-${releaseId}/index.json`, signal);
    const bytes = await readLimited(response, 512 * 1024);
    if (!bytes) return null;
    const { images } = JSON.parse(bytes.toString());
    const front = images.find(image => image?.front === true && image.approved !== false);
    if (!front || !/^\d{1,16}$/.test(String(front.id))) return null;
    // Build the known JPEG derivatives from the ID. The original can be a
    // very large PNG and external URLs in the listing should never be trusted.
    const base = `${url}/${front.id}`;
    const size = front.thumbnails?.[500] && !front.thumbnails[1200] ? 500 : 1200;
    return { thumbnail: base + '-250.jpg', artwork: `${base}-${size}.jpg` };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export async function fetchArchiveArtwork(url, { signal } = {}) {
  signal?.throwIfAborted();
  if (typeof url !== 'string' || !url.startsWith(archive)) return null;
  const [releaseId, filename, ...rest] = url.slice(archive.length).split('/');
  const match = /^(\d{1,16})-(500|1200)\.jpg$/.exec(filename);
  if (!releaseIdPattern.test(releaseId) || !match || rest.length) return null;
  const item = 'mbid-' + releaseId;
  const [, id, size] = match;
  const path = `/${item}/${item}-${id}_thumb${size}.jpg`;
  try {
    return await readJpeg(await archiveResponse(url, path, signal));
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
