import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  openStore,
  KIND_ARTICLE,
  KIND_PROFILE,
} from '../src/store.js';

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'ncc-search-author-test-'));
  const store = openStore(join(dir, 'test.db'));
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const AUTHOR = 'a'.repeat(64);

function seed(store) {
  store.upsertContent({
    pubkey: AUTHOR,
    itemId: '_profile',
    kind: KIND_PROFILE,
    title: 'Alice Example',
    description: 'Builds things on Nostr.',
    thumbnailUrl: 'https://example.com/alice.png',
    endpoint: 'https://example.com',
  }, 'alice@example.com');
  store.upsertContent({
    pubkey: AUTHOR,
    itemId: 'first-post',
    kind: KIND_ARTICLE,
    title: 'First post',
    description: 'An article about wallets.',
    body: 'Wallet security basics.',
    postedAt: 1_700_000_000,
  });
  store.upsertContent({
    pubkey: AUTHOR,
    itemId: 'second-post',
    kind: KIND_ARTICLE,
    title: 'Second post',
    description: 'A newer article.',
    body: 'Lightning payments.',
    postedAt: 1_700_100_000,
  });
}

test('search() joins the author profile onto every result', () => {
  const { store, cleanup } = freshStore();
  try {
    seed(store);
    const [row] = store.search('wallet');
    assert.equal(row.itemId, 'first-post');
    assert.deepEqual(row.author, {
      name: 'Alice Example',
      picture: 'https://example.com/alice.png',
      about: 'Builds things on Nostr.',
      nip05: 'alice@example.com',
    });
  } finally {
    cleanup();
  }
});

test('search() returns author=null when no profile row is indexed', () => {
  const { store, cleanup } = freshStore();
  try {
    store.upsertContent({
      pubkey: 'b'.repeat(64),
      itemId: 'no-profile',
      kind: KIND_ARTICLE,
      title: 'No profile',
      description: 'An article with no kind:0 row.',
      body: 'Body text.',
    });
    assert.equal(store.search('profile')[0]?.author, null);
  } finally {
    cleanup();
  }
});

test('getAuthor() returns the profile, per-kind counts and newest items first', () => {
  const { store, cleanup } = freshStore();
  try {
    seed(store);
    const author = store.getAuthor(AUTHOR);
    assert.equal(author.profile.name, 'Alice Example');
    assert.equal(author.profile.nip05, 'alice@example.com');
    assert.equal(author.profile.website, 'https://example.com');
    assert.deepEqual(author.counts, { profile: 1, article: 2 });
    assert.deepEqual(author.recent.map((row) => row.itemId), ['second-post', 'first-post']);
    assert.equal(author.recent[0].postedAt, 1_700_100_000 * 1000);
  } finally {
    cleanup();
  }
});

test('getAuthor() returns null for a pubkey with nothing indexed', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(store.getAuthor('c'.repeat(64)), null);
  } finally {
    cleanup();
  }
});
