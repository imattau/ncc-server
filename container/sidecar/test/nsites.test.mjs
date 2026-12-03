import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createNsites, validateBuild } from '../nsites.mjs';
import { downloadNsiteBlob, findAuthorRelays, isPublicAddress, relaysFrom, resolveNsiteImport } from '../nsite-import.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const goodBlossom = 'https://blossom.acme.com';
const badBlossom = 'https://offline.acme.com';
const adminKey = 'a'.repeat(64);
const operatorKey = 'b'.repeat(64);
const relay = 'wss://relay.acme.com';

function file(path, content) {
  return { path, size: Buffer.byteLength(content), hash: digest(content) };
}

test('validates paths, entry point, file limits and build size', () => {
  const index = file('/index.html', 'hello');
  assert.deepEqual(validateBuild({ files: [index] }).files, [index]);
  for (const path of ['/../index.html', '/a//b', '/a\\b', '/a%2Fb', '/./a', '/a\n']) {
    assert.throws(() => validateBuild({ files: [index, file(path, '')] }), /path/);
  }
  assert.throws(() => validateBuild({ files: [index, index] }), /duplicate/);
  assert.throws(() => validateBuild({ files: [index, file('/index.html/other', '')] }), /directory/);
  assert.throws(() => validateBuild({ files: [file('/nested/index.html', '')] }), /root/);
  assert.throws(() => validateBuild({ files: [index, { ...file('/huge.png', ''), size: 30 * 1024 ** 2 }] }), /25 MiB/);
  assert.throws(() => validateBuild({
    files: [index, ...Array.from({ length: 5 }, (_, i) => ({ ...file('/' + i, ''), size: 25 * 1024 ** 2 }))],
  }), /100 MiB/);
});

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ncc-nsites-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = new Map([['app_config', { publication_relays: [relay] }]]);
  const blobs = new Map();
  const events = [];
  let accept = true;
  let domainError = null;
  const options = {
    root, getConfig: (key) => structuredClone(config.get(key)),
    setConfig: (key, value) => config.set(key, structuredClone(value)),
    getServices: () => [{ type: 'sidecar' }],
    operatorKey: () => operatorKey,
    nostr: {
      getPublicKey: (key) => key,
      npubEncode: (key) => 'npub-' + key,
      finalizeEvent: (event, key) => ({ ...event, pubkey: key, id: digest(JSON.stringify(event)) }),
    },
    applyDomains: async (_sites, commit) => {
      if (domainError) throw domainError;
      commit();
    },
    authorize: (request, reply) => {
      if (request.caller) return { pubkey: request.caller };
      reply.code(403).send({ error: 'Forbidden' });
      return null;
    },
    addLog: () => {},
    blossomServers: [goodBlossom, badBlossom],
    fetchImpl: async (url, init) => {
      if (url.startsWith(badBlossom)) throw new Error('offline');
      if (init.method === 'PUT') {
        const event = JSON.parse(Buffer.from(init.headers.Authorization.slice(6), 'base64url'));
        assert.equal(event.pubkey, operatorKey);
        assert.equal(event.kind, 24242);
        const hash = digest(init.body);
        assert.equal(init.headers['X-Sha-256'], hash);
        assert.ok(event.tags.some(([key, value]) => key === 'x' && value === hash));
        blobs.set(hash, init.body);
        return new Response(null, { status: 201 });
      }
      return new Response(blobs.get(url.split('/').at(-1)) ?? null, {
        status: blobs.has(url.split('/').at(-1)) ? 200 : 404,
      });
    },
    sendEvent: async (url, event) => {
      assert.equal(url, relay);
      events.push(event);
      return { ok: accept, message: accept ? 'accepted' : 'rejected' };
    },
  };

  function start() {
    const nsites = createNsites({
      ...options, ...overrides, nostr: { ...options.nostr, ...overrides.nostr },
    });
    const routes = new Map();
    nsites.register({
      addContentTypeParser() {},
      route({ method, url, handler }) { routes.set(`${method} ${url}`, handler); },
    });
    async function call(method, suffix, body, { id = 'site', caller = adminKey, tamper = false } = {}) {
      const handler = routes.get(`${method} /ncc-api/nsites${suffix}`);
      const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const payload = bytes && !tamper ? digest(bytes) : 'wrong';
      const event = { tags: [['payload', payload]] };
      const request = {
        body: bytes, caller, params: { id },
        headers: { authorization: 'Nostr ' + Buffer.from(JSON.stringify(event)).toString('base64') },
        log: { error: () => {} },
      };
      const reply = {
        statusCode: 200, code(value) { this.statusCode = value; return this; },
        send(value) { this.body = value; }, header() {},
      };
      const result = await handler(request, reply);
      return { status: reply.statusCode, body: result ?? reply.body };
    }
    async function idle() {
      for (let i = 0; i < 100; i++) {
        const { body } = await call('GET', '');
        if (!body.sites[0]?.publishing) return body.sites[0];
        await delay(10);
      }
      assert.fail('Publication did not settle');
    }
    return { ...nsites, call, idle };
  }
  return {
    start, events, config,
    setAccepted(value) { accept = value; },
    setDomainError(value) { domainError = value; },
  };
}

test('resumes chunks, verifies body binding, retries the signed event after restart and activates it', async (t) => {
  const state = await fixture(t);
  let app = state.start();
  const build = { title: 'Test site', domain: 'build.acme.com', files: [file('/index.html', 'hello'), file('/guide/index.html', 'docs')] };
  assert.equal((await app.call('PUT', '/:id/stage', build, { caller: null })).status, 403);
  assert.equal((await app.call('PUT', '/:id/stage', build, { tamper: true })).status, 401);

  const { body: { revision } } = await app.call('PUT', '/:id/stage', build);
  const chunk = (index, offset, text) => app.call('PUT', '/:id/chunk', {
    revision, index, offset, data: Buffer.from(text).toString('base64'),
  });
  assert.equal((await chunk(1, 3, 'lo')).status, 409);
  assert.equal((await chunk(1, 0, 'hel')).status, 200);
  app = state.start();
  assert.equal((await app.call('PUT', '/:id/stage', build)).body.revision, revision);
  assert.equal((await chunk(1, 0, 'hel')).status, 200);
  assert.equal((await chunk(1, 0, 'bad')).status, 409);
  assert.equal((await chunk(1, 0, 'hello')).status, 200);
  assert.equal((await chunk(0, 0, 'docs')).status, 200);

  state.setAccepted(false);
  await app.call('POST', '/:id/publish', { revision });
  const failed = await app.idle();
  assert.equal(failed.active, undefined);
  assert.equal(failed.domain, null);
  assert.equal(failed.pendingDomain, 'build.acme.com');
  assert.equal(failed.draft.blossom.filter(({ ok }) => ok).length, 1);
  assert.equal(failed.draft.status, 'retryable');
  assert.match(failed.draft.error, /acknowledged/);

  app = state.start();
  state.setAccepted(true);
  await app.call('POST', '/:id/publish', { revision });
  const live = await app.idle();
  assert.equal(live.domain, 'build.acme.com');
  const [first, retry] = state.events;
  assert.deepEqual(first, retry);
  assert.equal(retry.pubkey, operatorKey);
  assert.equal(retry.kind, 35128);
  assert.deepEqual(retry.tags.filter(([tag]) => tag === 'server'), [['server', goodBlossom]]);
  assert.ok(retry.tags.some(([tag, path, hash]) => tag === 'path' && path === '/index.html' && hash === digest('hello')));
  assert.equal(live.active.publishedBy, adminKey);
  assert.equal(live.active.eventId, retry.id);
  assert.match(live.active.address, /^nsite:\/\/npub-.*\/site$/);

  assert.equal((await app.call('PUT', '/:id/domain', { domain: 'SITE.Acme.com.' })).body.domain, 'site.acme.com');
  state.setDomainError(new Error('Caddy reload failed'));
  assert.equal((await app.call('PUT', '/:id/domain', { domain: 'other.acme.com' })).status, 500);
  assert.equal(app.sites()[0].domain, 'site.acme.com');
  state.setDomainError(null);
  await app.call('PUT', '/:id/domain', { domain: '' });
  assert.equal(app.sites().length, 0);
  assert.equal((await app.idle()).active.eventId, retry.id);

  const origin = app.startOrigin(0);
  if (!origin.listening) await once(origin, 'listening');
  t.after(() => { origin.closeAllConnections(); return new Promise((resolve) => origin.close(resolve)); });
  const request = (path, headers = { 'X-NCC-Nsite': 'site' }) => fetch(
    `http://127.0.0.1:${origin.address().port}${path}`, { headers },
  );
  assert.equal(await (await request('/')).text(), 'hello');
  assert.equal(await (await request('/guide')).text(), 'docs');
  assert.equal((await request('/missing.js')).status, 404);
  assert.equal((await request('/ncc-api/nsites')).status, 404);
  assert.equal((await request('/', {})).status, 404);
});

test('import fetches only from public HTTPS network addresses', async () => {
  for (const address of ['127.0.0.1', '169.254.169.254', '10.23.2.3', '100.64.0.1', '192.168.1.1',
    '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '2001:db8::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('1.1.1.1'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  for (const address of ['https://127.0.0.1', 'https://localhost', 'https://[::ffff:127.0.0.1]']) {
    await assert.rejects(downloadNsiteBlob(address, digest('file'), 5, AbortSignal.timeout(100)), /public/);
  }
});

const author = 'c'.repeat(64);
const sourceNpub = 'npub1' + 'q'.repeat(58);
const sourceBlossom = 'https://source.acme.com';
const originalSite = `nsite://${sourceNpub}/source`;
const manifestEvent = (fields = {}) => ({
  id: digest('manifest'), pubkey: author, kind: 35128, created_at: 2,
  tags: [['d', 'source'], ['path', '/index.html', digest('copied')], ['server', sourceBlossom]],
  ...fields,
});

test('import resolves the newest valid root manifest and falls back to the author’s Blossom list', async () => {
  const root = manifestEvent({ kind: 15128, tags: [['path', '/index.html', digest('copied')]] });
  const filters = [];
  const result = await resolveNsiteImport({ pubkey: author, id: null }, [relay], {
    verifyEvent: (event) => !event.invalid,
    queryEvents: async (_relays, filter) => {
      filters.push(filter);
      return filter.kinds[0] === 15128
        ? [
          { ...root, created_at: 3, invalid: true },
          { ...root, created_at: 4, pubkey: operatorKey },
          { ...root, created_at: 5, tags: [...root.tags, ['d', 'source']] },
          root,
          { ...root, created_at: 1, id: digest('older') },
        ]
        : [manifestEvent({ kind: 10063, tags: [['server', sourceBlossom]] })];
    },
  });
  assert.deepEqual(filters.map(({ kinds }) => kinds[0]), [15128, 10063]);
  assert.equal(result.eventId, root.id);
  assert.deepEqual(result.servers, [sourceBlossom]);
});

test('reads write relays from NIP-65 and ignores read-only entries', async () => {
  const list = {
    id: digest('relay list'), pubkey: author, kind: 10002, created_at: 4,
    tags: [
      ['r', 'wss://one.acme.com/'],
      ['r', 'wss://read.acme.com/', 'read'],
      ['r', 'wss://write.acme.com/', 'write'],
      ['r', 'https://not-a-relay.acme.com'],
    ],
  };
  assert.deepEqual(relaysFrom(list.tags), ['wss://one.acme.com', 'wss://write.acme.com']);
  const found = await findAuthorRelays({ pubkey: author }, [relay], {
    queryEvents: async (relays, filter) => {
      assert.deepEqual(relays, [relay]);
      assert.deepEqual(filter, { kinds: [10002], authors: [author], limit: 5 });
      return [list];
    },
    verifyEvent: () => true,
  });
  assert.deepEqual(found, ['wss://one.acme.com', 'wss://write.acme.com']);
});

test('copies a verified site, preserves the prior draft after failure and republishes on request', async (t) => {
  let corrupt = false;
  const sourceMirror = 'https://mirror.acme.com';
  const event = manifestEvent({ tags: [
    ...manifestEvent().tags, ['title', 'Original site'], ['server', sourceMirror],
  ] });
  const state = await fixture(t, {
    nostr: {
      decode(value) {
        assert.equal(value, sourceNpub);
        return { type: 'npub', data: author };
      },
      verifyEvent: (value) => value.id === event.id,
    },
    queryEvents: async (relays, filter) => {
      assert.deepEqual(relays, [relay]);
      if (filter.kinds[0] === 10002) return [];
      assert.deepEqual(filter, { kinds: [35128], authors: [author], limit: 5, '#d': ['source'] });
      return [event];
    },
    downloadBlob: async (server, hash) => {
      assert.equal(hash, digest('copied'));
      return Buffer.from(server === sourceBlossom || corrupt ? 'wrong' : 'copied');
    },
  });
  const app = state.start();
  const importSite = (options) => app.call('POST', '/:id/import', { address: originalSite, domain: 'import.acme.com' }, options);
  assert.equal((await importSite({ tamper: true })).status, 401);
  assert.equal((await app.call('POST', '/:id/import', { address: 'https://acme.com' })).status, 400);
  const imported = await importSite();
  assert.equal(imported.status, 200);
  const staged = await app.idle();
  assert.equal(staged.draft.importedFrom.address, originalSite);
  assert.equal(staged.draft.importedFrom.eventId, event.id);
  assert.equal(state.events.length, 0);
  assert.equal(staged.active, undefined);
  assert.equal(staged.pendingDomain, 'import.acme.com');
  assert.deepEqual(app.sites(), []);
  assert.equal((await app.call('PUT', '/:id/domain', { domain: 'Later.ACME.com' })).body.pendingDomain, 'later.acme.com');

  corrupt = true;
  assert.equal((await importSite()).status, 422);
  assert.equal((await app.idle()).draft.revision, imported.body.revision);
  state.setDomainError(new Error('Caddy reload failed'));
  await app.call('POST', '/:id/publish', { revision: imported.body.revision });
  const published = await app.idle();
  assert.equal(published.domain, null);
  assert.equal(published.pendingDomain, 'later.acme.com');
  assert.match(published.domainError, /reload failed/);
  state.setDomainError(null);
  assert.equal((await app.call('PUT', '/:id/domain', { domain: 'later.acme.com' })).body.domain, 'later.acme.com');
  assert.equal((await app.idle()).pendingDomain, undefined);
  assert.equal((await app.idle()).domainError, undefined);
  assert.deepEqual(published.active.importedFrom, staged.draft.importedFrom);
  assert.equal(published.active.title, 'Original site');
  assert.equal(state.events[0].tags.find(([type]) => type === 'source'), undefined);
  assert.deepEqual(state.events[0].tags.find(([type]) => type === 'a'), ['a', `35128:${author}:source`]);
  assert.deepEqual(state.events[0].tags.find(([type]) => type === 'A'), ['A', `35128:${author}:source`]);
  assert.deepEqual(state.events[0].tags.find(([type]) => type === 'path'), ['path', '/index.html', digest('copied')]);
  assert.equal(state.events[0].pubkey, operatorKey);
});

test('checks the signed source periodically and upgrades only the selected newer revision', async (t) => {
  let current = manifestEvent();
  let accepted = true;
  const first = current;
  const newer = manifestEvent({
    id: digest('updated manifest'), created_at: 3,
    tags: [['d', 'source'], ['path', '/index.html', digest('updated')], ['server', sourceBlossom]],
  });
  const state = await fixture(t, {
    nostr: {
      decode: () => ({ type: 'npub', data: author }),
      verifyEvent: (event) => !event.invalid,
    },
    queryEvents: async (_relays, filter) => filter.ids ? [first] : [current],
    downloadBlob: async (_server, hash) => Buffer.from(hash === digest('updated') ? 'updated' : 'copied'),
    sendEvent: async () => ({ ok: accepted, message: accepted ? 'accepted' : 'rejected' }),
  });
  const app = state.start();
  const importResult = await app.call('POST', '/:id/import', { address: originalSite });
  assert.equal(importResult.status, 200);
  await app.call('POST', '/:id/publish', { revision: importResult.body.revision });
  const installed = await app.idle();
  assert.equal(installed.active.importedFrom.createdAt, 2);
  assert.equal((await app.call('POST', '/:id/check-update', {})).body.status, 'current');

  current = { ...newer, invalid: true };
  assert.equal((await app.call('POST', '/:id/check-update', {})).body.status, 'unavailable');
  current = { ...newer, created_at: 1 };
  assert.equal((await app.call('POST', '/:id/check-update', {})).body.status, 'current');
  current = newer;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = app.startUpdateChecks();
  t.mock.timers.tick(10_000);
  await new Promise((resolve) => setImmediate(resolve));
  stop();
  t.mock.timers.reset();
  const available = await app.idle();
  assert.equal(available.update.status, 'available');
  assert.equal(available.update.eventId, newer.id);
  assert.equal(available.active.eventId, installed.active.eventId);
  assert.equal((await app.call('POST', '/:id/upgrade', { eventId: first.id })).status, 409);

  accepted = false;
  assert.equal((await app.call('POST', '/:id/upgrade', { eventId: newer.id })).status, 200);
  const failed = await app.idle();
  assert.equal(failed.active.eventId, installed.active.eventId);
  assert.equal(failed.draft.importedFrom.eventId, newer.id);
  assert.equal((await app.call('POST', '/:id/upgrade', { eventId: newer.id })).status, 409);

  accepted = true;
  await app.call('POST', '/:id/publish', { revision: failed.draft.revision });
  const updated = await app.idle();
  assert.equal(updated.active.importedFrom.eventId, newer.id);
  assert.equal(updated.active.address, installed.active.address);
  assert.equal(updated.update, null);
});

test('checks legacy imports without assuming every different relay event is newer', async (t) => {
  const original = manifestEvent();
  let originalRetained = true;
  let newer = manifestEvent({ id: digest('newer legacy source'), created_at: 3 });
  const state = await fixture(t, {
    nostr: {
      decode: () => ({ type: 'npub', data: author }),
      verifyEvent: () => true,
    },
    queryEvents: async (_relays, filter) => filter.ids ? (originalRetained ? [original] : []) : [newer],
  });
  state.config.set('nsites', {
    site: {
      active: {
        revision: 'legacy',
        createdAt: 5,
        importedFrom: { address: originalSite, eventId: original.id },
      },
    },
  });
  const app = state.start();
  const check = async () => (await app.call('POST', '/:id/check-update', {})).body.status;
  assert.equal(await check(), 'available');
  originalRetained = false;
  assert.equal(await check(), 'unavailable');
  newer = { ...newer, created_at: 6 };
  assert.equal(await check(), 'available');
});

test('checks stored and NIP-65 source relays, then persists the relay set', async (t) => {
  const discovered = 'wss://writer.acme.com';
  const newer = manifestEvent({ id: digest('relay update'), created_at: 9 });
  const list = {
    id: digest('relay list'), pubkey: author, kind: 10002, created_at: 1,
    tags: [['r', discovered]],
  };
  const state = await fixture(t, {
    nostr: {
      decode: () => ({ type: 'npub', data: author }),
      verifyEvent: () => true,
    },
    queryEvents: async (relays, filter) => {
      if (filter.kinds[0] === 10002) return [list];
      if (filter.ids) return [];
      return relays.includes(discovered) ? [newer] : [];
    },
  });
  state.config.set('nsites', {
    site: {
      active: {
        revision: 'installed', createdAt: 1, address: 'nsite://destination/site',
        importedFrom: { address: originalSite, eventId: manifestEvent().id, createdAt: 2 },
      },
    },
  });
  const app = state.start();
  assert.equal((await app.call('POST', '/:id/check-update', {})).body.status, 'available');
  const installed = (await app.call('GET', '')).body.sites[0];
  assert.deepEqual(installed.active.importedFrom.relays, [relay, discovered]);
  assert.equal((await app.call('PUT', '/:id/source-relays', { relays: [discovered] })).status, 200);
  assert.deepEqual((await app.call('GET', '')).body.sites[0].active.importedFrom.relays, [discovered]);
});

test('activates a local build without relays, serves it, and lets a replacement draft replace the signed one', async (t) => {
  const event = manifestEvent();
  const state = await fixture(t, {
    nostr: {
      decode: () => ({ type: 'npub', data: author }),
      verifyEvent: (value) => value.id === event.id,
    },
    queryEvents: async (_relays, filter) => filter.kinds[0] === 10002 ? [] : [event],
    downloadBlob: async () => Buffer.from('copied'),
    sendEvent: async () => ({ ok: false, message: 'relay offline' }),
  });
  const app = state.start();
  const imported = await app.call('POST', '/:id/import', { address: originalSite });
  assert.equal(imported.status, 200);
  assert.equal((await app.idle()).local, undefined);

  const activated = await app.call('POST', '/:id/activate', { revision: imported.body.revision });
  assert.equal(activated.status, 200);
  const local = (await app.call('GET', '')).body.sites[0];
  assert.equal(local.local.revision, imported.body.revision);
  assert.equal(local.active, undefined);

  const origin = app.startOrigin(0);
  await once(origin, 'listening');
  const response = await fetch(`http://127.0.0.1:${origin.address().port}/`, {
    headers: { 'x-ncc-nsite': 'site' },
  });
  assert.equal(await response.text(), 'copied');
  origin.closeAllConnections?.();
  await new Promise((resolve) => origin.close(resolve));

  await app.call('POST', '/:id/publish', { revision: imported.body.revision });
  const failed = await app.idle();
  assert.equal(failed.active, undefined);
  assert.equal(failed.draft.status, 'retryable');
  assert.equal(failed.local.revision, imported.body.revision);

  const replacement = { title: 'Replacement', files: [file('/index.html', 'replacement')] };
  assert.equal((await app.call('PUT', '/:id/stage', replacement)).status, 409);
  const staged = await app.call('PUT', '/:id/stage', { ...replacement, replace: true });
  assert.equal(staged.status, 200);
  const replacing = (await app.call('GET', '')).body.sites[0];
  assert.equal(replacing.local.revision, imported.body.revision);
  assert.notEqual(replacing.draft.revision, imported.body.revision);

  assert.equal((await app.call('DELETE', '/:id/draft', {})).status, 200);
  const discarded = (await app.call('GET', '')).body.sites[0];
  assert.equal(discarded.draft, null);
  assert.equal(discarded.local.revision, imported.body.revision);
});

test('preserves the origin lineage from a source that is itself a copy', async (t) => {
  const origin = `35128:${'d'.repeat(64)}:blog`;
  const event = manifestEvent({
    tags: [
      ...manifestEvent().tags,
      ['a', `35128:${'e'.repeat(64)}:parent`],
      ['A', origin],
    ],
  });
  const state = await fixture(t, {
    nostr: {
      decode: () => ({ type: 'npub', data: author }),
      verifyEvent: (value) => value.id === event.id,
    },
    queryEvents: async (_relays, filter) => filter.kinds[0] === 10002 ? [] : [event],
    downloadBlob: async () => Buffer.from('copied'),
  });
  const app = state.start();
  const imported = await app.call('POST', '/:id/import', { address: originalSite });
  await app.call('POST', '/:id/publish', { revision: imported.body.revision });
  await app.idle();
  const tags = state.events[0].tags;
  assert.deepEqual(tags.find(([type]) => type === 'a'), ['a', `35128:${author}:source`]);
  assert.deepEqual(tags.find(([type]) => type === 'A'), ['A', origin]);
});
