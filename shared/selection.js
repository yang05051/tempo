import { normalizeIsrc, tagFields, validateTag } from './metadata.js';

export class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function field(value, label, max = 150) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new RequestError(`Enter a valid ${label} (up to ${max} characters).`);
  }
  return value.trim();
}

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

// Browser selections refer only to entries in the saved lookup. In particular,
// a client can select a catalog cover but can't choose a URL for us to fetch.
function catalogValue(matches, key, { match, option }) {
  if (!Number.isInteger(match) || !Number.isInteger(option) || !matches[match]) return;
  const item = matches[match];
  if (item.options) return item.options[key]?.[option];
  // Older chats have a single, flat value per field.
  const value = item[key] || (key === 'date' && item.year);
  if (option === 0 && value) {
    return { value, source: key === 'artwork' ? item.artworkSource || 'Deezer' : item.source, thumbnail: item.thumbnail };
  }
}

function resolveValue(chat, key, choice, videoCover) {
  const tag = tagFields.find(f => f.key === key);
  if (!tag || !isObject(choice)) throw new RequestError('Invalid metadata choice.');
  const keys = Object.keys(choice);
  if (key === 'artwork' && keys.length === 1 && choice.video === true && videoCover) {
    return { value: videoCover, thumbnail: videoCover, source: 'YouTube' };
  }
  if (keys.length === 2 && keys.includes('match') && keys.includes('option')) {
    const selected = catalogValue(chat.matches, key, choice);
    if (!selected) throw new RequestError('Choose a value from the current results.');
    return selected;
  }
  if (keys.length !== 1 || typeof choice.value !== 'string' || choice.value.length > 1024
      || /[\u0000-\u001f]/.test(choice.value)) throw new RequestError('Invalid metadata choice.');
  const text = choice.value.trim();
  const error = validateTag(key, text);
  if (error) throw new RequestError(tag.label + ' — ' + error);
  let value = text;
  if (text && tag.type === 'number') value = Number(text);
  if (key === 'isrc') value = normalizeIsrc(text);
  return { value, source: 'Manual' };
}

export function resolveSelection(chat, { index, album, genre, year, overrides = {}, coverUpload },
  { decodeUpload, videoCover, uploadedCover }) {
  if (!isObject(overrides)) throw new RequestError('Invalid metadata choices.');
  const manual = index === -1;
  if (!manual && (!Number.isInteger(index) || !chat.matches[index])) {
    throw new RequestError('Choose a metadata match.');
  }
  const previousSelection = { index, overrides: {} };
  let selected;
  if (manual) {
    selected = { title: chat.details.title, artist: chat.details.artist, source: 'Manual' };
    // Accept forms still open in older clients.
    if (album) selected.album = field(album, 'album');
    if (genre) selected.genre = field(genre, 'genre');
    if (year) {
      if (!/^\d{4}$/.test(field(year, 'year', 4))) throw new RequestError('Enter a four-digit year.');
      selected.year = year;
    }
    for (const [key, value] of Object.entries({ album: selected.album, genre: selected.genre, date: selected.year })) {
      if (value) previousSelection.overrides[key] = { value };
    }
  } else {
    selected = { ...chat.matches[index] };
    delete selected.options;
  }
  if (!Object.keys(overrides).length && coverUpload === undefined) return { selected, previousSelection };
  selected.origins = { ...selected.origins };
  selected.source = manual ? 'Manual' : 'Customized';
  delete selected.score;
  delete selected.scores;
  for (const [key, choice] of Object.entries(overrides)) {
    const { value, source, thumbnail } = resolveValue(chat, key, choice, videoCover);
    if (value) {
      selected[key] = value;
      selected.origins[key] = source;
    } else {
      delete selected[key];
      delete selected.origins[key];
    }
    if (key === 'date') {
      if (value) selected.year = value.slice(0, 4);
      else delete selected.year;
    }
    if (key === 'artwork') {
      if (value) Object.assign(selected, { thumbnail, artworkSource: source });
      else {
        delete selected.thumbnail;
        delete selected.artworkSource;
      }
    }
    previousSelection.overrides[key] = choice;
  }
  for (const key of ['track', 'disc']) {
    const total = key + 'Count';
    if (!overrides[key] && !overrides[total]) continue;
    if (!selected[key]) {
      if (overrides[total] && selected[total]) throw new RequestError(`Enter the ${key} number with its total.`);
      delete selected[total];
      delete selected.origins[total];
    } else if (Number(selected[key]) > Number(selected[total])) {
      throw new RequestError(`The ${key} number exceeds the total.`);
    }
  }
  let upload;
  if (coverUpload !== undefined) {
    if (overrides.artwork) throw new RequestError('Choose only one cover.');
    if (coverUpload === true) {
      if (!chat.previousSelection?.coverUpload) throw new RequestError('Upload the cover again.');
    } else {
      upload = decodeUpload(coverUpload);
    }
    selected.artwork = selected.thumbnail = uploadedCover;
    selected.origins.artwork = selected.artworkSource = 'Upload';
    previousSelection.coverUpload = true;
  }
  return { selected, previousSelection, upload };
}
