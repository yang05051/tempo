// Match the server's ID3v2.3 output. Frame lengths are big-endian, while the
// outer tag length uses only the low seven bits of each byte.
function frame(id, ...parts) {
  const payload = new Blob(parts);
  const header = new DataView(new ArrayBuffer(6)); // 4-byte size, 2 zero flags
  header.setUint32(0, payload.size);
  return new Blob([id, header, payload]);
}

function textFrame(id, value) {
  const text = String(value) + '\0';
  if (/^[\x00-\x7f]+$/.test(text)) return frame(id, '\0', text);
  // v2.3 has no UTF-8 encoding. Include a byte-order mark for UTF-16LE.
  const bytes = new DataView(new ArrayBuffer(text.length * 2));
  for (let i = 0; i < text.length; i++) bytes.setUint16(i * 2, text.charCodeAt(i), true);
  return frame(id, new Uint8Array([1, 0xff, 0xfe]), bytes);
}

function pictureFrame(artwork) {
  const bytes = new Uint8Array(artwork);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!jpeg && !png) throw new Error('Choose a JPEG or PNG cover.');
  // Latin-1 MIME type, front cover (3), empty description, then image bytes.
  return frame('APIC', '\0', jpeg ? 'image/jpeg' : 'image/png', '\0\x03\0', bytes);
}

function audioFrames(audio) {
  let bytes = new Uint8Array(audio);
  // Remove the encoder's ID3 tag before prepending the visitor's new one.
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = bytes.subarray(6, 10).reduce((n, b) => n * 128 + b, 0);
    bytes = bytes.subarray(10 + size);
  }
  // A missing Pages asset can return the app's HTML with a successful status.
  if (bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0) throw new Error('Could not open the sample MP3.');
  return bytes;
}

export function tagMp3(audio, metadata, artwork) {
  const position = (number, count) => number && count ? `${number}/${count}` : number;
  const date = String(metadata.date || metadata.year || '');
  const tags = {
    TIT2: metadata.title, TPE1: metadata.artist, TALB: metadata.album, TPE2: metadata.albumArtist,
    TYER: date.slice(0, 4), TDAT: date.length === 10 && date.slice(8) + date.slice(5, 7),
    TCON: metadata.genre, TRCK: position(metadata.track, metadata.trackCount),
    TPOS: position(metadata.disc, metadata.discCount), TCOM: metadata.composer,
    TPUB: metadata.label, TBPM: metadata.bpm, TSRC: metadata.isrc,
    TCOP: metadata.copyright, TLAN: metadata.language,
  };
  const frames = Object.entries(tags).filter(([, value]) => value).map(([id, value]) => textFrame(id, value));
  if (metadata.barcode) frames.push(textFrame('TXXX', 'barcode\0' + metadata.barcode));
  if (artwork) frames.push(pictureFrame(artwork));
  const size = frames.reduce((sum, part) => sum + part.size, 0);
  const length = new Uint8Array([size >>> 21, (size >>> 14) & 127, (size >>> 7) & 127, size & 127]);
  return new Blob(['ID3\x03\0\0', length, ...frames, audioFrames(audio)], { type: 'audio/mpeg' });
}

async function loadAsset(path) {
  const response = await fetch(path, { redirect: 'error' });
  if (!response.ok) throw new Error('Could not load the sample. Try again.');
  return response.arrayBuffer();
}

async function loadCover(url) {
  if (!url) return null;
  if (/^\/(covers|thumbnails)\/[\w-]+\.(jpg|jpeg|png)$/.test(url)) return loadAsset(url);
  if (/^data:image\/(jpeg|png);base64,/.test(url)) {
    return Uint8Array.from(atob(url.split(',')[1]), char => char.charCodeAt(0));
  }
  throw new Error('Choose a demo cover or upload an image.');
}

export async function tagAudio({ video, bitrate, selected }) {
  if (typeof video.songId !== 'string' || !/^[\w-]+$/.test(video.songId) || !Number.isInteger(bitrate)) {
    throw new Error('Choose a demo track.');
  }
  const [audio, artwork] = await Promise.all([
    loadAsset(`/audio/${video.songId}-${bitrate}.mp3`), loadCover(selected.artwork),
  ]);
  return tagMp3(audio, selected, artwork);
}
