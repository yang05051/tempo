// One key per chat lets another tab update a different conversation without
// overwriting this one. Never store MP3 bytes or document-scoped blob URLs.
const prefix = 'tempo.demo.chat.v1.';
const keys = () => Object.keys(localStorage).filter(key => key.startsWith(prefix));

export function load(id) {
  const chat = JSON.parse(localStorage.getItem(prefix + id));
  if (chat?.selected && chat.previousSelection?.coverUpload) {
    chat.selected.artwork = chat.selected.thumbnail = chat.previousSelection.coverUpload;
  }
  return chat;
}

export function list() {
  return keys().map(key => load(key.slice(prefix.length))).filter(Boolean);
}

export function save({ audioUrl, ...chat }) {
  // Keep only one copy of the browser-compressed cover, including after a
  // release rewind when it can be reused via "Review previous edits".
  if (chat.selected && chat.previousSelection?.coverUpload) {
    chat.selected = { ...chat.selected, artwork: undefined, thumbnail: undefined };
  }
  try {
    localStorage.setItem(prefix + chat.id, JSON.stringify(chat));
  } catch {
    throw new Error('Demo storage is full. Remove an older chat or try a smaller cover.');
  }
}

export function remove(id) {
  localStorage.removeItem(prefix + id);
}

export function clear() {
  for (const key of keys()) localStorage.removeItem(key);
}
