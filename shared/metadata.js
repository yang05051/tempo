export const rates = [96, 128, 160, 192, 224, 256, 320];

const defaults = {
  metadata: ['Deezer', 'MusicBrainz', 'iTunes', 'Soundcharts', 'Last.fm', 'YouTube'],
  artwork: ['Deezer', 'Cover Art Archive'],
};

// Names are the only settings accepted from a client. Append missing sources
// so older saved orders keep working when another catalog is introduced.
export function normalizePriorities(input) {
  const priorities = {};
  for (const [group, names] of Object.entries(defaults)) {
    const order = Array.isArray(input?.[group]) ? input[group] : [];
    priorities[group] = [...new Set([...order.filter(name => names.includes(name)), ...names])];
  }
  return priorities;
}

export function sourceWeight(order, source) {
  const rank = order.indexOf(source);
  return rank === -1 ? 0 : 100 - 10 * rank;
}

export function normalizeIsrc(text) {
  return text.trim().toUpperCase().replace(/^ISRC[:\s]+/, '').replace(/[-\s]/g, '');
}

const isrcPattern = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
const barcodePattern = /^(?:\d{8}|\d{12,14})$/;

export function parseIdentifier(input) {
  if (typeof input !== 'string' || input.length > 512) return null;
  const value = input.trim();
  const isrc = normalizeIsrc(value);
  if (isrcPattern.test(isrc)) return { isrc };
  if (barcodePattern.test(value)) return { upc: value };
  const deezer = value.match(/^https:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}\/)?(track|album)\/([1-9]\d{0,15})\/?(?:[?#].*)?$/i);
  if (!deezer || !Number.isSafeInteger(Number(deezer[2]))) return null;
  return deezer[1].toLowerCase() === 'track' ? { trackId: deezer[2] } : { albumId: deezer[2] };
}

export const tagFields = [
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'album', label: 'Album' },
  { key: 'albumArtist', label: 'Album artist' },
  { key: 'date', label: 'Release date', placeholder: 'YYYY, YYYY-MM or YYYY-MM-DD' },
  { key: 'genre', label: 'Genre' },
  { key: 'track', label: 'Track number', type: 'number' },
  { key: 'trackCount', label: 'Total tracks', type: 'number' },
  { key: 'disc', label: 'Disc number', type: 'number' },
  { key: 'discCount', label: 'Total discs', type: 'number' },
  { key: 'composer', label: 'Composer' },
  { key: 'label', label: 'Label' },
  { key: 'bpm', label: 'BPM', type: 'number' },
  { key: 'isrc', label: 'ISRC' },
  { key: 'barcode', label: 'Barcode' },
  { key: 'copyright', label: 'Copyright' },
  { key: 'language', label: 'Language' },
  { key: 'artwork', label: 'Cover art', type: 'artwork' },
];

export function validateTag(key, text) {
  const field = tagFields.find(f => f.key === key);
  if (!field || typeof text !== 'string') return 'Invalid tag.';
  if (!text.trim()) return key === 'title' ? 'Enter a title.' : '';
  if (text.length > 1024 || /[\u0000-\u001f]/.test(text)) return 'Enter up to 1,024 characters without line breaks.';
  if (field.type === 'number' && (!/^\d{1,5}$/.test(text) || Number(text) < 1)) return 'Enter a whole number from 1 to 99,999.';
  if (key === 'date') {
    const full = text.length === 4 ? text + '-01-01' : text.length === 7 ? text + '-01' : text;
    const time = Date.parse(full);
    if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(text) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== full) {
      return 'Enter a valid year, year-month or date (YYYY-MM-DD).';
    }
  }
  if (key === 'isrc' && !isrcPattern.test(normalizeIsrc(text))) return 'Enter a 12-character ISRC.';
  if (key === 'barcode' && !barcodePattern.test(text)) return 'Enter an 8, 12, 13 or 14-digit barcode.';
  if (key === 'artwork') return 'Choose a cover or upload an image.';
  return '';
}
