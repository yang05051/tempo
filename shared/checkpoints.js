// Each checkpoint is the prompt immediately before one of the user's choices.
// Use the same rules in the menu, by each message and on the server.
export function checkpoints(chat) {
  if (chat.state === 'draft') return [];
  const points = ['search'];
  if (chat.video) {
    points.push('video');
    if (chat.state !== 'bitrate') points.push('bitrate');
  }
  if (['converting', 'converted', 'tagging', 'ready'].includes(chat.state)) {
    if (chat.lookup) points.push('details');
    if (chat.selected) points.push('release');
  }
  return points;
}

export function keepsAudio(checkpoint) {
  return checkpoint === 'details' || checkpoint === 'release';
}
