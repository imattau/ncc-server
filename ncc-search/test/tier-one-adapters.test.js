import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveWiki, normalizeWikiId } from '../src/adapters/wiki.js';
import { resolveListing } from '../src/adapters/listing.js';
import { resolveRepo } from '../src/adapters/repo.js';
import { resolveBookmark, normalizeBookmarkUrl } from '../src/adapters/bookmark.js';

const PUBKEY = 'a'.repeat(64);

function event(kind, tags, content = '', created_at = 1_700_000_000) {
  return { id: 'e'.repeat(64), pubkey: PUBKEY, kind, created_at, tags, content, sig: 'f'.repeat(128) };
}

test('NIP-54 wiki: normalized d, title/summary, stripped body', () => {
  assert.equal(normalizeWikiId('  What\'s Up?  '), 'whats-up');
  assert.equal(normalizeWikiId('ウィキペディア'), 'ウィキペディア');
  const row = resolveWiki(event(30818, [
    ['d', 'Bitcoin'],
    ['title', 'Bitcoin'],
    ['summary', 'A cryptocurrency'],
    ['l', 'en'],
    ['t', 'money'],
  ], '# Heading\n\n**Bitcoin** is [money](https://example.com).'));
  assert.equal(row.itemId, 'bitcoin');
  assert.equal(row.kind, 'wiki');
  assert.equal(row.title, 'Bitcoin');
  assert.equal(row.description, 'A cryptocurrency');
  assert.match(row.body, /Bitcoin is money/);
  assert.deepEqual(row.hashtags, ['money']);
  assert.deepEqual(row.metadata, { language: 'en' });
});

test('NIP-54 wiki without a d tag is not resolvable', () => {
  assert.equal(resolveWiki(event(30818, [['title', 'No id']])), null);
});

test('NIP-99 listing: price, location, status and Markdown body', () => {
  const row = resolveListing(event(30402, [
    ['d', 'desk'],
    ['title', 'Standing desk'],
    ['summary', 'Barely used'],
    ['price', '250', 'USD'],
    ['location', 'Berlin'],
    ['location', 'Mitte'],
    ['status', 'active'],
    ['image', 'https://example.com/desk.jpg'],
    ['t', 'furniture'],
  ], 'Solid **oak** desk.'));
  assert.equal(row.itemId, 'desk');
  assert.equal(row.kind, 'listing');
  assert.equal(row.location, 'Berlin, Mitte');
  assert.match(row.body, /oak/);
  assert.deepEqual(row.metadata, {
    price: { amount: '250', currency: 'USD', frequency: null },
    status: 'active',
  });
  assert.equal(row.thumbnailUrl, 'https://example.com/desk.jpg');
});

test('NIP-99 listing with no d tag is skipped', () => {
  assert.equal(resolveListing(event(30402, [['title', 'No id']])), null);
});

test('NIP-34 repo: web link, clone metadata, gitworkshop fallback', () => {
  const row = resolveRepo(event(30617, [
    ['d', 'ncc-server'],
    ['name', 'NCC Server'],
    ['description', 'A server bundle'],
    ['web', 'https://git.example/ncc'],
    ['clone', 'https://git.example/ncc.git'],
    ['maintainers', 'b'.repeat(64)],
    ['t', 'nostr'],
  ]));
  assert.equal(row.itemId, 'ncc-server');
  assert.equal(row.kind, 'repo');
  assert.equal(row.endpoint, 'https://git.example/ncc');
  assert.deepEqual(row.metadata.clone, ['https://git.example/ncc.git']);
  assert.deepEqual(row.hashtags, ['nostr']);

  const fallback = resolveRepo(event(30617, [['d', 'no-web']]));
  assert.match(fallback.endpoint, /^https:\/\/gitworkshop\.dev\/naddr1/);
});

test('NIP-B0 bookmark: scheme-less d becomes an https link', () => {
  assert.equal(normalizeBookmarkUrl('example.com/post'), 'https://example.com/post');
  assert.equal(normalizeBookmarkUrl('javascript:alert(1)'), null);
  const row = resolveBookmark(event(39701, [
    ['d', 'example.com/post'],
    ['title', 'A post'],
    ['t', 'reading'],
  ], 'Worth reading.'));
  assert.equal(row.kind, 'bookmark');
  assert.equal(row.endpoint, 'https://example.com/post');
  assert.equal(row.title, 'A post');
  assert.match(row.body, /Worth reading/);

  const noTitle = resolveBookmark(event(39701, [['d', 'example.com']], ''));
  assert.equal(noTitle.title, 'example.com');
  assert.equal(resolveBookmark(event(39701, [['d', 'mailto:a@example.com']])), null);
});
