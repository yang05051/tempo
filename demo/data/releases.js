import songs from './songs.json' with { type: 'json' };
import { makeQuery, recommend } from '../../server/matching.js';
import { parseIdentifier } from '../../shared/metadata.js';
import { videoDetails } from '../../shared/songDetails.js';
import { textKey } from '../../shared/songText.js';

const cover = id => '/covers/' + id + '.jpg';
export const examples = songs.map(({ id, title, artist }) => ({ title, artist, cover: cover(id) }));

export function searchVideos(query) {
  const term = textKey(query.replace(/\bby\b/gi, ''));
  if (!term) return [];
  return songs.filter(({ title, artist }) =>
    textKey(title + artist).includes(term) || textKey(artist + title).includes(term)
  ).flatMap(({ id, title, artist, duration }) => [
    {
      id, songId: id, duration, title: artist + ' – ' + title + ' (Official Video)',
      channel: artist, thumbnail: '/thumbnails/' + id + '.jpg', views: 328000,
    },
    {
      id: 'audio-' + id, songId: id, duration, title,
      channel: artist + ' - Topic', thumbnail: cover(id), views: 72000,
    },
  ]);
}

// Fictional provider records. Score them with Tempo's actual matcher, including
// votes for conflicting genres and artwork when the user reorders sources.
function catalog({ id, title, artist, duration, year, genre, album, bpm }, index) {
  const recording = { title, artist, duration, isrc: 'XDTMP' + year.slice(-2) + '0000' + (index + 1) };
  const artwork = cover(id);
  const alternate = cover(id + '-single');
  const base = {
    ...recording, album, albumArtist: artist, label: 'Tempo Records', date: year + '-05-16',
    track: 3 + index, trackCount: 11, disc: 1, discCount: 1, barcode: '2000000000' + index + '1',
  };
  const single = {
    ...recording, album: title + ' - Single', albumArtist: artist, date: year + '-03-07',
    track: 1, trackCount: 1, barcode: '2000000000' + index + '2',
  };
  return [
    { ...base, source: 'Deezer', artwork, genre, bpm, releaseId: '900' + index + '1', deezerTrackId: '800' + index + '1' },
    { ...base, source: 'MusicBrainz', artwork: alternate, artworkSource: 'Cover Art Archive', composer: artist, language: 'zxx' },
    { ...base, source: 'iTunes', genre: ['Electronic', 'New Age', 'Hip-Hop'][index] },
    { ...single, source: 'Deezer', artwork: alternate, genre, releaseId: '900' + index + '2', deezerTrackId: '800' + index + '2' },
    { ...single, source: 'iTunes', genre },
    { ...recording, source: 'MusicBrainz', album: album + ' (Deluxe)', albumArtist: artist,
      date: year + '-11-14', track: 3 + index, trackCount: 16, genre, artwork, artworkSource: 'Cover Art Archive' },
  ];
}

const rows = songs.flatMap(catalog);

export function releases({ title, artist, identifier }, priorities, video) {
  let candidates = rows;
  if (identifier) {
    const { isrc, upc, albumId, trackId } = parseIdentifier(identifier);
    candidates = rows.filter(row => isrc ? row.isrc === isrc : upc ? row.barcode === upc
      : albumId ? row.releaseId === albumId : row.deezerTrackId === trackId);
  }
  const evidence = videoDetails(video);
  if (evidence) candidates = [...candidates, { source: 'YouTube', evidenceOnly: true, ...evidence }];
  return recommend(candidates, makeQuery(title, artist), { priorities, duration: video.duration });
}
