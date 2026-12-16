import { parseIdentifier } from '../shared/metadata.js';

// Free text often contains phone numbers, dates and other unrelated codes.
// Only accept identifiers with an explicit, matching label.
export function extractLabeledIdentifiers(text) {
  if (typeof text !== 'string') return [];
  const codes = new Set();
  const labeled = /\b(ISRC|Barcode|UPC|EAN(?:-13)?|GTIN(?:-1[234])?)\b[\s:：=#–-]*([a-z]{2}[- ]?[a-z\d]{3}[- ]?\d{2}[- ]?\d{5}|\d{8,14})\b/gi;
  for (const [, label, value] of text.matchAll(labeled)) {
    const parsed = parseIdentifier(value);
    const code = label.toUpperCase() === 'ISRC' ? parsed?.isrc : parsed?.upc;
    if (code) codes.add(code);
  }
  return [...codes];
}

function credit(value) {
  if (typeof value !== 'string' || value.length > 240 || /[\u0000-\u001f]/.test(value)) return '';
  return value.trim();
}

// Extract once and discard the description. These fields are lookup hints,
// never independent evidence of a recording or a specific release.
export function catalogHints(video) {
  if (!video || typeof video !== 'object') return;
  const identifiers = new Set();
  const isrc = parseIdentifier(video.isrc)?.isrc;
  if (isrc) identifiers.add(isrc);
  for (const value of [video.barcode, video.upc, video.ean]) {
    const code = parseIdentifier(value)?.upc;
    if (code) identifiers.add(code);
  }
  const description = typeof video.description === 'string' ? video.description.slice(0, 10000) : '';
  for (const code of extractLabeledIdentifiers(description)) identifiers.add(code);
  for (const [link] of description.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    const parsed = parseIdentifier(link.replace(/[.,;:!?)\]]+$/, ''));
    // Only retain the catalog ID. Drop locale, tracking parameters and fragments.
    if (parsed?.trackId) identifiers.add('https://www.deezer.com/track/' + parsed.trackId);
    if (parsed?.albumId) identifiers.add('https://www.deezer.com/album/' + parsed.albumId);
  }

  const album = credit(video.album);
  const title = credit(video.track);
  const artist = credit(video.artist) || (Array.isArray(video.artists) && credit(video.artists[0]));
  if (!identifiers.size && !album && !(title && artist)) return;
  return {
    identifiers: [...identifiers].slice(0, 6),
    ...(album && { album }),
    ...(title && { title }),
    ...(artist && { artist }),
  };
}
