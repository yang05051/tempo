import assert from 'node:assert/strict';
import test from 'node:test';
import { songDetails } from '../shared/songDetails.js';

const query = 'Hong Kong The Weekend';
const video = {
  title: 'The Weeknd - Hong Kong (feat. 王菲季候風) (Official Music Video)',
  channel: 'The Weeknd',
};
const song = { title: 'Hong Kong', artist: 'The Weeknd' };

test('prefills the selected artist and song for a free-text YouTube query', () => {
  assert.deepEqual(songDetails({ query, video }), { initial: song, suggestion: null });
  for (const query of ['Hong Kong', 'The Weeknd Hong Kong', 'The Weeknd – Hong Kong', 'Hong Kong — The Weeknd', 'Hong Kong by The Weeknd']) {
    assert.deepEqual(songDetails({ query, video }), { initial: song, suggestion: null });
  }
});

test('offers a correction without overwriting explicit input or an edited search', () => {
  const initial = { title: 'Hong Kong', artist: 'The Weekend' };
  assert.deepEqual(songDetails({ query: 'Hong Kong by The Weekend', video }), { initial, suggestion: song });
  for (const details of [initial, { title: 'Hong Kong', artist: '' }, { title: 'Different title', artist: 'A' }]) {
    assert.deepEqual(songDetails({ query, video, details }), { initial: details, suggestion: song });
  }
});

test('keeps meaningful versions and recognizes topic and VEVO channel names', () => {
  const title = 'Stand by Me (Live)';
  for (const video of [
    { title, channel: 'Ben E. King - Topic' },
    { title: 'Ben E. King — Stand by Me (Live) [Official Audio]', channel: 'BenEKingVEVO' },
  ]) {
    assert.deepEqual(songDetails({ query: title, video }).initial, { title, artist: 'Ben E. King' });
  }
});

test('preserves version requests if the selected video only names the original', () => {
  for (const title of ['Hong Kong (Live)', 'Hong Kong Acoustic', 'Hong Kong (Club Remix)']) {
    assert.deepEqual(songDetails({ query: title, video }), { initial: { title, artist: '' }, suggestion: song });
  }
});

test('does not infer an artist from an unrelated uploader or an ambiguous video', () => {
  for (const video of [
    null,
    { title: 'The Weeknd - Hong Kong', channel: 'Best Hits' },
    { title: 'Hong Kong (Official Video)', channel: 'The Weeknd' },
    { title: 'Hong Kong ' + 'x'.repeat(150), channel: 'The Weeknd - Topic' },
  ]) {
    assert.deepEqual(songDetails({ query: 'Hong Kong', video }), {
      initial: { title: 'Hong Kong', artist: '' }, suggestion: null,
    });
  }
  assert.deepEqual(songDetails({ query: 'Song by Artist' }).initial, { title: 'Song', artist: 'Artist' });
});
