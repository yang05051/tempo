import { closeArtist, textKey } from './songText.js';

// Strip trailing video labels and feature credits for the catalog search.
// Keep version information such as "(Live)" and "(Remix)".
const suffix = /\s*[(\[](?:(?:official\s+)?(?:music video|lyrics? video|video|audio|lyrics?)|f(?:ea)?t\.?\s+[^)\]]+)[)\]]\s*$/i;

export function videoDetails({ title = '', channel = '' }) {
  const topic = channel.match(/^(.+?)\s+[-–—]\s+Topic$/i);
  const parts = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  // An uploader alone isn't a reliable artist credit. Require a matching
  // title prefix, or a YouTube Music topic channel for a bare song title.
  const artist = parts?.[1] ?? topic?.[1];
  const channelName = topic?.[1] ?? channel.replace(/VEVO$/i, '');
  if (!artist || !textKey(artist) || textKey(artist) !== textKey(channelName)) return null;
  let song = parts?.[2] ?? title;
  while (suffix.test(song)) song = song.replace(suffix, '');
  song = song.trim();
  if (!textKey(song) || song.length > 150 || artist.length > 150) return null;
  return { title: song, artist };
}

function queryDetails(query, suggestion) {
  const split = query.match(/^(.+)\s+(by|[-–—])\s+(.+)$/i);
  if (suggestion) {
    const input = textKey(query);
    const title = textKey(suggestion.title);
    const artist = textKey(suggestion.artist);
    // A title can itself contain "by", as in "Stand by Me".
    if (input === title) return suggestion;
    if (!split && input.includes(title)) {
      const rest = input.replace(title, '');
      if (rest === artist || closeArtist(rest, artist)) return suggestion;
    }
    if (split && split[2].toLowerCase() !== 'by' && textKey(split[1]) === artist) {
      return { title: split[3], artist: split[1] };
    }
  }
  return { title: split?.[1] ?? query, artist: split?.[3] ?? '' };
}

export function songDetails({ query, video, details }) {
  const suggestion = video ? videoDetails(video) : null;
  const initial = details ?? queryDetails(query, suggestion);
  const differs = suggestion && (initial.title !== suggestion.title || initial.artist !== suggestion.artist);
  return { initial, suggestion: differs ? suggestion : null };
}
