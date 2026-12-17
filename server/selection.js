import { RequestError, resolveSelection as resolveTags } from '../shared/selection.js';

export { RequestError, field } from '../shared/selection.js';

// Derive URLs from trusted IDs rather than accepting URLs from a browser.
export function resolveSelection(chat, data) {
  const videoId = chat.video?.id;
  return resolveTags(chat, data, {
    decodeUpload,
    videoCover: /^[\w-]{11}$/.test(videoId) && 'https://i.ytimg.com/vi/' + videoId + '/mqdefault.jpg',
    uploadedCover: '/api/chats/' + chat.id + '/cover',
  });
}

export const MAX_COVER_BYTES = 1024 * 1024;
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const validSize = (w, h) => w > 0 && h > 0 && w <= 4096 && h <= 4096;

function validJpeg(bytes) {
  if (bytes.readUInt16BE() !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  // Walk the marker segments to the frame header before accepting an upload.
  for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1];
    const length = bytes.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length >= bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return length >= 8 && validSize(bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5));
    }
    i += 2 + length;
  }
  return false;
}

function decodeUpload(value) {
  const header = typeof value === 'string' && value.match(/^data:image\/(png|jpeg);base64,/);
  if (!header) throw new RequestError('Upload a PNG or JPEG cover.');
  const encoded = value.slice(header[0].length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_COVER_BYTES) throw new RequestError('Cover exceeds 1 MiB.', 413);
  if (bytes.length >= 45 && bytes.toString('base64') === encoded) {
    if (header[1] === 'jpeg' && validJpeg(bytes)) return bytes;
    if (header[1] === 'png' && bytes.subarray(0, 16).equals(pngHeader) && bytes.subarray(-12).equals(pngEnd)
      && validSize(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return bytes;
  }
  throw new RequestError('Choose a valid PNG or JPEG cover up to 4096 × 4096 pixels.');
}
