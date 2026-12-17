// The static build supplies its own client at build time.
export const demo = null;

export async function request(path, options = {}) {
  const result = await fetch('/api/chats' + path, options);
  const data = await result.json();
  if (!result.ok) throw new Error(data.error);
  return data;
}

export async function sources(signal) {
  const result = await fetch('/api/sources', { signal });
  return result.json();
}

export const audioUrl = chat => '/api/chats/' + chat.id + '/audio';
export const coverUrl = chat => '/api/chats/' + chat.id + '/cover';
export const downloadProps = chat => ({ href: '/api/chats/' + chat.id + '/download' });
export const videoUrl = item => 'https://www.youtube.com/watch?v=' + item.id;

export const examples = [
  ['Midnight City', 'M83', 'c82449a6fb6a40d947b79a2328ae0eb6'],
  ['Blinding Lights', 'The Weeknd', 'fd00ebd6d30d7253f813dba3bb1c66a9'],
  ['Get Lucky', 'Daft Punk', '311bba0fc112d15f72c8b5a65f0456c1'],
].map(([title, artist, hash]) => ({
  title, artist, cover: 'https://cdn-images.dzcdn.net/images/cover/' + hash + '/250x250-000000-80-0-0.jpg',
}));
