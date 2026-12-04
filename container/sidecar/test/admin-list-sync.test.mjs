import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeAdminPubkeys,
  renderAdminList,
  startAdminListSync,
  syncAdminList,
  writeAdminList,
} from '../admin-list-sync.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ncc-admins-'));
}

test('normalizeAdminPubkeys accepts sidecar objects and strings, dedupes and validates', () => {
  assert.deepEqual(
    normalizeAdminPubkeys({
      admins: [
        { pubkey: A.toUpperCase(), npub: 'npub1ignored', status: 'active' },
        { pubkey: B },
        { pubkey: A },
        { npub: 'npub1withouthex' },
        { pubkey: 'not-a-key' },
        null,
      ],
    }),
    [A, B].sort(),
  );
  assert.deepEqual(normalizeAdminPubkeys([B, A, B]), [A, B].sort());
  assert.deepEqual(normalizeAdminPubkeys(null), []);
});

test('renderAdminList produces the shape Blossom reads', () => {
  const text = renderAdminList([A], '2026-01-02T03:04:05.000Z');
  assert.deepEqual(JSON.parse(text), {
    admins: [A],
    updatedAt: '2026-01-02T03:04:05.000Z',
  });
  assert.equal(text.endsWith('\n'), true);
});

test('writeAdminList is atomic, world-readable, and skipped when unchanged', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'nested', 'admins.json');
    assert.equal(writeAdminList(file, [A, B]), true);
    const first = fs.readFileSync(file, 'utf8');
    assert.deepEqual(JSON.parse(first).admins, [A, B]);
    assert.equal(fs.statSync(file).mode & 0o777, 0o644);

    assert.equal(writeAdminList(file, [B, A]), false);
    assert.equal(fs.readFileSync(file, 'utf8'), first);

    assert.equal(writeAdminList(file, [A]), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).admins, [A]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncAdminList fetches the sidecar payload and writes it', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'admins.json');
    const result = await syncAdminList({
      url: 'http://127.0.0.1:3000/api/admins',
      filePath: file,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ admins: [{ pubkey: A }, { pubkey: B }] }),
      }),
    });
    assert.equal(result.changed, true);
    assert.deepEqual(result.pubkeys, [A, B]);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).admins, [A, B]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed sync keeps the previous snapshot', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'admins.json');
    writeAdminList(file, [A]);
    await assert.rejects(
      syncAdminList({
        url: 'http://127.0.0.1:3000/api/admins',
        filePath: file,
        fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
      }),
      /HTTP 503/,
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).admins, [A]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startAdminListSync logs once and can be stopped', async () => {
  const dir = tempDir();
  const logs = [];
  const warnings = [];
  try {
    const file = path.join(dir, 'admins.json');
    let calls = 0;
    const sync = startAdminListSync({
      url: 'http://127.0.0.1:3000/api/admins',
      filePath: file,
      intervalMs: 60_000,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) throw new Error('sidecar starting');
        return { ok: true, json: async () => ({ admins: [{ pubkey: A }] }) };
      },
      logger: { log: (line) => logs.push(line), warn: (line) => warnings.push(line) },
    });
    await sync.tick();
    await sync.tick();
    sync.stop();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /sidecar starting/);
    assert.equal(logs.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).admins, [A]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
