import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolvePodcastEpisode } from '../src/adapters/podcast.js';
import { resolveSnippet } from '../src/adapters/snippet.js';
import { resolveHighlight } from '../src/adapters/highlight.js';
import { resolveGroup } from '../src/adapters/group.js';

const PUBKEY = 'a'.repeat(64);

function event(kind, tags, content = '', created_at = 1_700_000_000) {
  return { id: 'e'.repeat(64), pubkey: PUBKEY, kind, created_at, tags, content, sig: 'f'.repeat(128) };
}

test('NIP-F4 podcast episode: audio, image, show notes and metadata', () => {
  const row = resolvePodcastEpisode(event(54, [
    ['title', 'Episode 12'],
    ['description', 'A conversation'],
    ['image', 'https://example.com/cover.jpg'],
    ['audio', 'https://example.com/ep12.mp3', 'audio/mpeg'],
    ['episode', '12'],
  ], '**Show notes** here.'));
  assert.equal(row.kind, 'podcast-episode');
  assert.equal(row.itemId, event(54, []).id);
  assert.equal(row.title, 'Episode 12');
  assert.equal(row.mediaUrl, 'https://example.com/ep12.mp3');
  assert.match(row.body, /Show notes/);
  assert.deepEqual(row.metadata, { episode: '12' });
  assert.equal(resolvePodcastEpisode(event(54, [])), null);
});

test('NIP-C0 snippet: name, language and code body', () => {
  const row = resolveSnippet(event(1337, [
    ['name', 'quicksort.py'],
    ['description', 'Sorts a list'],
    ['l', 'python'],
    ['extension', 'py'],
  ], 'def quicksort(xs):\n    return xs'));
  assert.equal(row.kind, 'snippet');
  assert.equal(row.title, 'quicksort.py');
  assert.equal(row.metadata.language, 'python');
  assert.match(row.body, /def quicksort/);
});

test('NIP-84 highlight: context, source URL and body', () => {
  const row = resolveHighlight(event(9802, [
    ['context', 'The surrounding paragraph'],
    ['r', 'https://example.com/article'],
    ['p', PUBKEY, '', 'author'],
  ], 'The highlighted sentence.'));
  assert.equal(row.kind, 'highlight');
  assert.equal(row.description, 'The surrounding paragraph');
  assert.equal(row.endpoint, 'https://example.com/article');
  assert.equal(row.body, 'The highlighted sentence.');
  assert.equal(resolveHighlight(event(9802, [], '   ')), null);
});

test('NIP-29 group: relay-signed metadata and flags', () => {
  const row = resolveGroup(event(39000, [
    ['d', 'pizza'],
    ['name', 'Pizza Lovers'],
    ['about', 'A group for pizza'],
    ['picture', 'https://example.com/pizza.png'],
    ['private'],
    ['supported_kinds', '9', '11'],
  ]));
  assert.equal(row.kind, 'group');
  assert.equal(row.itemId, 'pizza');
  assert.equal(row.title, 'Pizza Lovers');
  assert.deepEqual(row.metadata, { private: true, supportedKinds: ['9', '11'] });
  assert.equal(resolveGroup(event(39000, [])), null);
});
