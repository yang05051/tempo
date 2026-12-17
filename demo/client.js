import { Banner, Help, Reset } from './DemoBanner.jsx';

export { examples, request, sources } from './api.js';
export const videoUrl = null;
export const audioUrl = chat => chat.audioUrl;
export const coverUrl = chat => chat.previousSelection?.coverUpload;

export function downloadProps(chat) {
  const { artist, title } = chat.selected;
  const name = [artist, title].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]/g, '-');
  return { href: chat.audioUrl, download: Array.from(name).slice(0, 80).join('') + '.mp3' };
}

export const demo = {
  Banner, Help, Reset,
  welcome: 'Pick a sample track to create your own tagged MP3.',
  placeholder: 'Search the sample library…',
  footer: 'Search and conversion are simulated. Your edits stay in this browser.',
  searching: 'Searching the sample library…',
  noResults: 'That’s outside the demo library. Try one of these tracks.',
  videoPrompt: 'Which sample would you like to use?',
  bitrateNote: 'Conversion is simulated. Your download uses a sample encoded at the selected bitrate.',
  optionalSource: 'Self-hosted only',
  sourceNote: 'The demo ranks fictional releases using these preferences. No music services are contacted.',
  offline: 'Couldn’t load your local demo chats. Retrying…',
};
