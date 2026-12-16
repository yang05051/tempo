import { textKey, closeArtist } from '../shared/songText.js';
import { normalizePriorities, sourceWeight } from '../shared/metadata.js';

function key(text) {
  return textKey(text) || text.trim();
}

const feature = /\s*[(\[]f(?:ea)?t\.?\s+([^)\]]+)[)\]]$/i;
const guest = /\s+(?:feat\.?|ft\.?|featuring)\s+/i;

export const leadArtist = artist => artist.split(guest, 1)[0];

export function makeQuery(title, artist) {
  const song = title.replace(feature, '').trim() || title;
  return {
    title: song, artist, term: artist ? song + ' ' + artist : song,
    song: key(song), performer: key(artist),
  };
}

// MusicBrainz often puts the featured credit in the artist field, while
// streaming services put the same credit in the song and single titles.
export function releaseKey({ artist, title, album = '' }) {
  const [lead, guests] = artist.split(guest, 2);
  const credit = title.match(feature)?.[1] || guests || '';
  const record = album.replace(/ - (Single|EP)$/i, '').replace(feature, '');
  return [lead, credit, title.replace(feature, ''), record].map(key).join('/');
}

export function relevance(title, artist, query) {
  const song = key(title.replace(feature, ''));
  if (!song.includes(query.song)) return 0;
  const exact = song === query.song;
  if (!query.performer) return exact ? 3 : 1;
  const lead = key(leadArtist(artist));
  if (lead === query.performer) return exact ? 4 : 2;
  if (exact && closeArtist(lead, query.performer)) return 3;
  const performer = key(artist);
  if (performer.includes(query.performer) || query.performer.includes(performer)) return exact ? 2 : 1;
  return 0;
}

export function rank(matches, query) {
  const ranked = [];
  for (const match of matches) {
    const quality = relevance(match.title, match.artist, query);
    if (!quality) continue;
    const score = quality * 4
      + (match.artwork ? 2 : 0)
      + (/remix/i.test(match.album) ? 0 : 1);
    ranked.push({ match, score });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, 12).map(r => r.match);
}

const categories = {
  recording: { weight: .45, fields: ['title', 'artist', 'isrc', 'duration'] },
  release: { weight: .25, fields: ['album', 'albumArtist', 'label', 'barcode'] },
  position: { weight: .15, fields: ['date', 'track', 'trackCount', 'disc', 'discCount'] },
  artwork: { weight: .10, fields: ['artwork'] },
  extras: { weight: .05, fields: ['genre', 'composer', 'copyright', 'bpm', 'language'] },
};

const positions = ['track', 'trackCount', 'disc', 'discCount'];
const dateOf = m => String(m.date || m.year || '');
const barcodeKey = value => String(value).replace(/[\s-]/g, '').padStart(14, '0');
const conflicts = (a, b) => Boolean(a && b && String(a) !== String(b));

function sameRecording(a, b) {
  if (a.isrc && b.isrc && key(String(a.isrc)) !== key(String(b.isrc))) return false;
  if (conflicts(a.musicbrainzRecordingId, b.musicbrainzRecordingId)) return false;
  // Catalog track lengths distinguish e.g. a radio edit from an album cut.
  // Video duration is only a soft signal and may include a spoken intro.
  return !a.duration || !b.duration || a.source === 'YouTube' || b.source === 'YouTube'
    || Math.abs(a.duration - b.duration) <= 10;
}

// Recording codes span releases. Compare all known edition identifiers,
// including same-catalog IDs, before borrowing even a single missing tag.
export function compatibleEdition(a, b) {
  if (releaseKey(a) !== releaseKey(b) || !sameRecording(a, b)) return false;
  const format = m => m.album?.match(/ - (Single|EP)$/i)?.[1].toLowerCase();
  if (conflicts(format(a), format(b))) return false;
  if (a.source === b.source && conflicts(a.releaseId, b.releaseId)) return false;
  if (conflicts(a.musicbrainzReleaseId, b.musicbrainzReleaseId)) return false;
  if (a.barcode && b.barcode && barcodeKey(a.barcode) !== barcodeKey(b.barcode)) return false;
  // Conflicting dates need positive evidence for a common edition before
  // entering a vote. A year alone is compatible with a date in that year.
  const confirmed = (a.barcode && b.barcode) || (a.musicbrainzReleaseId && b.musicbrainzReleaseId)
    || (a.source === b.source && a.releaseId && b.releaseId);
  if (!confirmed && !dateOf(a).startsWith(dateOf(b)) && !dateOf(b).startsWith(dateOf(a))) return false;
  if (positions.some(field => conflicts(a[field], b[field]))) return false;
  return !((a.trackCount && b.track > a.trackCount) || (b.trackCount && a.track > b.trackCount)
    || (a.discCount && b.disc > a.discCount) || (b.discCount && a.disc > b.discCount));
}

function recordingOnly(row) {
  const { source, title, artist, isrc, duration, musicbrainzRecordingId, composer, language, bpm, genre } = row;
  return { source, title, artist, isrc, duration, musicbrainzRecordingId, composer, language, bpm, genre };
}

function groupEditions(rows) {
  const groups = [];
  const deferred = [];
  const buckets = new Map();
  for (const row of rows) {
    if (!row.album) {
      deferred.push({ row, candidates: groups });
      continue;
    }
    const id = releaseKey(row);
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push(row);
  }
  for (const bucket of buckets.values()) {
    // A row with no track number may be compatible with both 3/13 and
    // 4/12. Establish the less ambiguous editions first, then require
    // pairwise compatibility, so no sparse row can bridge two editions.
    const fits = new Map(bucket.map(row => [row, new Set(bucket.filter(other => compatibleEdition(row, other)))]));
    bucket.sort((a, b) => fits.get(a).size - fits.get(b).size
      || String(a.releaseId || '').localeCompare(String(b.releaseId || '')) || dateOf(a).localeCompare(dateOf(b)));
    const editions = [];
    for (const row of bucket) {
      const eligible = editions.filter(group => group.members.every(other => fits.get(row).has(other)));
      if (!eligible.length) editions.push({ members: [row], ambiguous: [] });
      else if (eligible.length === 1) eligible[0].members.push(row);
      else deferred.push({ row, candidates: eligible });
    }
    groups.push(...editions);
  }
  for (const { row, candidates } of deferred) {
    const recording = recordingOnly(row);
    const eligible = candidates.filter(group => group.members.every(other => {
      if (row.album && other.album) return compatibleEdition(row, other);
      return releaseKey(recordingOnly(other)) === releaseKey(recording) && sameRecording(row, other);
    }));
    if (eligible.length) {
      for (const group of eligible) {
        group.members.push(recording);
        if (row.album) group.ambiguous.push(row);
      }
    } else if (!row.album && !row.evidenceOnly && row.source !== 'YouTube') {
      groups.push({ members: [row], ambiguous: [] });
    }
  }
  return groups;
}

function valueKey(field, value, options) {
  if (field === 'barcode') return barcodeKey(value);
  if (field === 'artwork') return value;
  // These values were already verified as compatible by the group check.
  // A title and artist must choose the same provider to place a guest once.
  if (['title', 'artist', 'album'].includes(field)) return field;
  if (field === 'date') {
    const fuller = options.filter(o => o.value.startsWith(value));
    const longest = fuller.reduce((best, o) => o.value.length > best.length ? o.value : best, value);
    return fuller.every(o => longest.startsWith(o.value)) ? longest : value;
  }
  return key(String(value));
}

function addOption(options, row, field, ambiguous = false) {
  const value = field === 'date' ? dateOf(row) : row[field];
  if (!value || !['string', 'number'].includes(typeof value) || !String(value).trim()) return;
  const source = field === 'artwork' ? row.artworkSource || row.source : row.source;
  if (options.some(o => o.source === source && o.value === value)) return;
  const option = { source, value };
  if (field === 'artwork') option.thumbnail = row.thumbnail || value;
  if (ambiguous) option.ambiguous = true;
  options.push(option);
}

function vote(rows, field, order) {
  const options = [];
  for (const row of rows) addOption(options, row, field);
  if (!options.length) return null;

  // A catalog's storefronts share one vote, even when they disagree.
  const variantKey = option => valueKey(field, option.value, options);
  const choices = new Map();
  for (const option of options) {
    if (!choices.has(option.source)) choices.set(option.source, new Set());
    choices.get(option.source).add(variantKey(option));
  }
  const tally = new Map();
  let total = 0;
  for (const [source, variants] of choices) {
    const weight = sourceWeight(order, source);
    total += weight;
    for (const variant of variants) tally.set(variant, (tally.get(variant) || 0) + weight / variants.size);
  }
  const support = option => tally.get(variantKey(option));
  options.sort((a, b) => support(b) - support(a)
    || (field === 'date' && variantKey(a) === variantKey(b) ? b.value.length - a.value.length : 0)
    || sourceWeight(order, b.source) - sourceWeight(order, a.source));
  const winner = options[0];
  const reliability = sourceWeight(order, winner.source);
  const agreement = choices.size > 1 && total ? 100 * support(winner) / total : 50;
  return { options, winner, reliability, agreement };
}

function combined({ reliability, agreement, completeness }) {
  return .4 * reliability + .4 * agreement + .2 * completeness;
}

function scoreEdition({ members: rows, ambiguous }, priorities, duration) {
  const result = { album: '', date: '', artwork: '', thumbnail: '', options: {}, origins: {} };
  const scores = { reliability: 0, agreement: 0, completeness: 0, categories: {} };
  for (const [name, { weight, fields }] of Object.entries(categories)) {
    const order = name === 'artwork' ? priorities.artwork : priorities.metadata;
    let reliability = 0;
    let agreement = 0;
    let count = 0;
    for (const field of fields) {
      const choice = vote(rows, field, order);
      if (field !== 'duration') {
        // Make ambiguous edition fields available for manual selection only.
        const options = choice?.options ?? [];
        for (const row of ambiguous) addOption(options, row, field, true);
        if (options.length) result.options[field] = options;
      }
      if (!choice) continue;
      const { winner } = choice;
      result[field] = winner.value;
      if (field !== 'duration') result.origins[field] = winner.source;
      if (field === 'artwork') {
        result.artworkSource = winner.source;
        result.thumbnail = winner.thumbnail;
      }
      count++;
      reliability += choice.reliability;
      agreement += choice.agreement;
    }
    // A missing source never votes against an available value. Within a
    // category missing fields only reduce completeness, and no data scores 0.
    const metrics = {
      reliability: count ? reliability / count : 0,
      agreement: count ? agreement / count : 0,
      completeness: 100 * count / fields.length,
    };
    if (name === 'recording' && duration && result.duration) {
      const difference = Math.abs(result.duration - duration);
      const fit = Math.max(0, 1 - Math.max(0, difference - 3) / 30);
      metrics.agreement = (metrics.agreement + 100 * fit) / 2;
    }
    scores.categories[name] = Math.round(combined(metrics));
    for (const metric of Object.keys(metrics)) scores[metric] += weight * metrics[metric];
  }
  result.year = result.date.slice(0, 4);
  result.source = result.origins.album || result.origins.title;
  result.releaseId = rows.find(row => row.source === result.origins.album)?.releaseId;
  // Store only unambiguous IDs from this edition for a later retry. They
  // remain lookup keys even if another source supplies the album name.
  const deezer = rows.filter(row => row.source === 'Deezer' && row.releaseId);
  if (deezer.length) {
    result.deezerAlbumId = deezer[0].releaseId;
    if (deezer[0].discoveredBy) result.discoveredBy = deezer[0].discoveredBy;
    const tracks = new Set(deezer.map(row => row.deezerTrackId).filter(Boolean));
    if (tracks.size === 1) result.deezerTrackId = [...tracks][0];
  }
  result.musicbrainzReleaseId = rows.find(row => row.musicbrainzReleaseId)?.musicbrainzReleaseId;
  result.musicbrainzRecordingId = rows.find(row => row.musicbrainzRecordingId)?.musicbrainzRecordingId;
  result.score = Math.round(combined(scores));
  result.scores = { ...scores, reliability: Math.round(scores.reliability),
    agreement: Math.round(scores.agreement), completeness: Math.round(scores.completeness) };
  return result;
}

// Choose one coherent recommendation per edition. Independent field votes
// avoid enumerating the Cartesian product of all tag values.
export function recommend(matches, query, { priorities, duration } = {}) {
  const order = normalizePriorities(priorities);
  const rows = matches.filter(m => relevance(m.title, m.artist, query));
  const sources = [...new Set(rows.map(row => row.source))];
  const ranked = groupEditions(rows).map(group => {
    const match = scoreEdition(group, order, duration);
    match.sources = sources.filter(source => group.members.some(row => row.source === source));
    const quality = relevance(match.title, match.artist, query);
    match.matchQuality = quality === (query.performer ? 4 : 3) ? 'exact' : quality === 3 ? 'close' : 'partial';
    return { match, quality };
  });
  ranked.sort((a, b) => b.quality - a.quality || b.match.score - a.match.score);
  // A fully tagged cover or partial title must not outrank an exact match.
  let ceiling = 100;
  for (let i = 1; i < ranked.length; i++) {
    const { match, quality } = ranked[i];
    if (quality < ranked[i - 1].quality) ceiling = Math.max(0, ranked[i - 1].match.score - 1);
    if (match.score > ceiling) {
      match.scores.uncappedScore = match.score;
      match.score = ceiling;
    }
  }
  return ranked.slice(0, 12).map(r => r.match);
}
