import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore, KIND_ARTICLE } from '../src/store.js';
import { applyDeletion, applyVanish } from '../src/lifecycle.js';
import { contentMeta, parseAddress } from '../src/eventMeta.js';

const AUTHOR = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const EVENT_ID = 'e'.repeat(64);

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'ncc-search-lifecycle-test-'));
  const store = openStore(join(dir, 'test.db'));
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function seed(store, { pubkey = AUTHOR, itemId = 'post', eventId = EVENT_ID, createdAt = 1_000 } = {}) {
  return store.upsertContent(
    {
      pubkey,
      itemId,
      kind: KIND_ARTICLE,
      title: 'A post',
      description: null,
      body: 'Body text.',
    },
    null,
    [],
    {
      sourceEventId: eventId,
      sourceAddress: `30023:${pubkey}:${itemId}`,
      createdAt,
      expiresAt: null,
    },
  );
}

test('a valid NIP-09 e-tag deletion removes the row and blocks re-ingest', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(seed(store), true);
    assert.ok(store.getService(AUTHOR, 'post') ?? null);

    const changed = applyDeletion(store, {
      kind: 5,
      pubkey: AUTHOR,
      created_at: 2_000,
      tags: [['e', EVENT_ID]],
    });
    assert.equal(changed, true);
    assert.equal(store.getService(AUTHOR, 'post') ?? null, null);

    // The same event arriving again (cursor overlap, NIP-50, another relay)
    // must not resurrect the row.
    assert.equal(seed(store), false);
    assert.equal(store.getService(AUTHOR, 'post') ?? null, null);
  } finally {
    cleanup();
  }
});

test('a forged deletion from another pubkey cannot remove the row', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(seed(store), true);
    const changed = applyDeletion(store, {
      kind: 5,
      pubkey: OTHER,
      created_at: 2_000,
      tags: [['e', EVENT_ID]],
    });
    assert.equal(changed, false);
    assert.ok(store.getService(AUTHOR, 'post') ?? null);
  } finally {
    cleanup();
  }
});

test('an a-tag deletion removes an addressable row and blocks only older versions', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(seed(store), true);
    const changed = applyDeletion(store, {
      kind: 5,
      pubkey: AUTHOR,
      created_at: 2_000,
      tags: [['a', `30023:${AUTHOR}:post`]],
    });
    assert.equal(changed, true);
    assert.equal(store.getService(AUTHOR, 'post') ?? null, null);

    // A republish at the same or an earlier timestamp is the deleted version.
    assert.equal(seed(store, { eventId: 'f'.repeat(64), createdAt: 1_500 }), false);
    // A genuinely newer version is a new event and is allowed.
    assert.equal(seed(store, { eventId: '1'.repeat(64), createdAt: 2_500 }), true);
    assert.ok(store.getService(AUTHOR, 'post') ?? null);
  } finally {
    cleanup();
  }
});

test('a kind:5 with an a-tag for somebody else is ignored', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(seed(store), true);
    const changed = applyDeletion(store, {
      kind: 5,
      pubkey: OTHER,
      created_at: 2_000,
      tags: [['a', `30023:${AUTHOR}:post`]],
    });
    assert.equal(changed, false);
    assert.ok(store.getService(AUTHOR, 'post') ?? null);
  } finally {
    cleanup();
  }
});

test('NIP-40 expired events are not stored and stored rows are swept', () => {
  const { store, cleanup } = freshStore();
  try {
    const now = Math.floor(Date.now() / 1000);
    assert.equal(
      store.upsertContent(
        { pubkey: AUTHOR, itemId: 'expired', kind: KIND_ARTICLE, title: 'Expired', body: 'x' },
        null,
        [],
        { sourceEventId: '2'.repeat(64), createdAt: now - 10, expiresAt: now - 1 },
      ),
      false,
    );
    assert.equal(store.getService(AUTHOR, 'expired') ?? null, null);

    assert.equal(
      store.upsertContent(
        { pubkey: AUTHOR, itemId: 'future', kind: KIND_ARTICLE, title: 'Future', body: 'x' },
        null,
        [],
        { sourceEventId: '3'.repeat(64), createdAt: now, expiresAt: now + 60 },
      ),
      true,
    );
    assert.equal(store.deleteExpired(now + 61), 1);
    assert.equal(store.getService(AUTHOR, 'future') ?? null, null);
  } finally {
    cleanup();
  }
});

test('NIP-62 vanish removes every row and blocks re-ingest', () => {
  const { store, cleanup } = freshStore();
  try {
    assert.equal(seed(store), true);
    assert.equal(seed(store, { itemId: 'second', eventId: '4'.repeat(64) }), true);
    const changed = applyVanish(store, { kind: 62, pubkey: AUTHOR, created_at: 2_000, tags: [] });
    assert.equal(changed, true);
    assert.equal(store.getService(AUTHOR, 'post') ?? null, null);
    assert.equal(store.getService(AUTHOR, 'second') ?? null, null);
    assert.equal(seed(store, { eventId: '5'.repeat(64) }), false);
  } finally {
    cleanup();
  }
});

test('contentMeta derives the NIP-09 address and NIP-40 expiration', () => {
  assert.deepEqual(
    contentMeta({
      id: 'a'.repeat(64),
      pubkey: AUTHOR,
      kind: 30023,
      created_at: 123,
      tags: [['d', 'post'], ['expiration', '456']],
    }),
    {
      sourceEventId: 'a'.repeat(64),
      sourceAddress: `30023:${AUTHOR}:post`,
      createdAt: 123,
      expiresAt: 456,
    },
  );
  assert.deepEqual(parseAddress(`30023:${AUTHOR}:a:b`), {
    kind: 30023,
    pubkey: AUTHOR,
    d: 'a:b',
  });
  assert.equal(parseAddress('nonsense'), null);
});
