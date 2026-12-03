import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { connect } from 'node:tls';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizePublicDomain } from './caddy-sites.mjs';
import { downloadNsiteBlob, findAuthorRelays, findNsiteManifest, parseNsiteAddress, resolveNsiteImport } from './nsite-import.mjs';

const MiB = 1024 * 1024;
const MAX_CHUNK = 512 * 1024;
const MAX_SITES = 64;
const SITE_ID = /^[a-z0-9-]{0,12}[a-z0-9]$/;
const HEX = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9-]{36}$/;
const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon',
  wasm: 'application/wasm', woff: 'font/woff', woff2: 'font/woff2',
  mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
};

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validPath(path) {
  return typeof path === 'string' && path.length <= 512 && path.startsWith('/')
    && !/[\\%?#\x00-\x1f\x7f]/u.test(path)
    && path.slice(1).split('/').every((part) => part && part !== '.' && part !== '..');
}

export function validateBuild(body) {
  if (!Array.isArray(body?.files) || !body.files.length || body.files.length > 500) {
    fail('Choose a build containing 1–500 files');
  }
  const paths = new Set();
  let total = 0;
  const files = body.files.map((entry) => {
    const { path, size, hash } = entry ?? {};
    if (!validPath(path) || paths.has(path)) fail('Invalid or duplicate file path');
    if (!Number.isSafeInteger(size) || size < 0 || size > 25 * MiB || !HEX.test(hash)) {
      fail('Each file needs a SHA-256 hash and must be at most 25 MiB');
    }
    paths.add(path);
    total += size;
    return { path, size, hash };
  }).sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  if (!paths.has('/index.html')) fail('The build needs a root index.html');
  if (total > 100 * MiB) fail('The build exceeds 100 MiB');
  for (const { path } of files) {
    const parts = path.split('/');
    while (parts.length > 2) {
      parts.pop();
      if (paths.has(parts.join('/'))) fail('A file cannot also be a directory');
    }
  }
  const metadata = {};
  for (const field of ['title', 'description', 'source']) {
    const value = body[field] ?? '';
    if (typeof value !== 'string' || value.length > 1000) fail(`Invalid ${field}`);
    if (value.trim()) metadata[field] = value.trim();
  }
  if (metadata.source) {
    const source = URL.parse(metadata.source);
    if (!source || !['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
      fail('Use an HTTP or HTTPS source URL');
    }
  }
  return { files, metadata };
}

function requirePayload(request) {
  let tags;
  try {
    const header = request.headers.authorization;
    tags = JSON.parse(Buffer.from(header.slice(6), 'base64').toString()).tags;
  } catch {
    fail('Missing NIP-98 payload hash', 401);
  }
  const hashes = tags.filter((tag) => Array.isArray(tag) && tag[0] === 'payload');
  if (hashes.length !== 1 || hashes[0][1] !== digest(request.body)) {
    fail('NIP-98 payload hash does not match the request', 401);
  }
  try {
    const body = JSON.parse(request.body.toString());
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Invalid JSON request');
    return body;
  } catch {
    fail('Invalid JSON request');
  }
}

function destinations(values, protocol) {
  return [...new Set(values.flatMap((value) => {
    try {
      const url = new URL(value);
      if (!protocol.includes(url.protocol) || url.username || url.password || url.hash || url.search) return [];
      return [url.href.replace(/\/$/, '')];
    } catch {
      return [];
    }
  }))].slice(0, 20);
}

function sourceRelayValues(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values)) fail('Source relays must be a list');
  const candidates = values.map((value) => typeof value === 'string' ? value.trim() : '').filter(Boolean);
  const relays = destinations(candidates, ['wss:', 'ws:']);
  if (relays.length !== new Set(candidates).size) fail('Enter valid ws:// or wss:// source relay URLs');
  if (relays.length > 20) fail('Use at most 20 source relays');
  return relays;
}

const LINEAGE = /^(?:15128|35128):[a-f0-9]{64}:[a-z0-9-]{0,13}$/i;

function lineageTags(imported, decode) {
  if (!imported?.address) return [];
  let parent = imported.parent;
  if (!LINEAGE.test(parent)) {
    const source = parseNsiteAddress(imported.address, decode);
    parent = `${source.id ? 35128 : 15128}:${source.pubkey}:${source.id ?? ''}`;
  }
  const origin = LINEAGE.test(imported.origin) ? imported.origin : parent;
  return [['a', parent], ['A', origin]];
}

function mediaType(path) {
  const extension = path.split('.').at(-1).toLowerCase();
  return Object.hasOwn(TYPES, extension) ? TYPES[extension] : 'application/octet-stream';
}

async function verifyBlob(fetchBlob, url, file) {
  let response;
  let target = url;
  for (let redirects = 0; redirects <= 3; redirects++) {
    response = await fetchBlob(target, { redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    const location = response.headers.get('location');
    const next = location && URL.parse(location, target);
    if (!next || next.origin !== new URL(url).origin || next.username || next.password || redirects === 3) {
      return false;
    }
    target = next.href;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return false;
  }
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > file.size) return false;
    hash.update(chunk);
  }
  return size === file.size && hash.digest('hex') === file.hash;
}

async function uploadBuild(server, files, readBytes, key, finalizeEvent, fetchImpl) {
  const deadline = AbortSignal.timeout(15 * 60 * 1000);
  const fetchBlob = (url, options) => fetchImpl(url, {
    redirect: 'error',
    ...options,
    signal: AbortSignal.any([deadline, AbortSignal.timeout(20_000)]),
  });
  for (const file of new Map(files.map((entry) => [entry.hash, entry])).values()) {
    const url = `${server}/${file.hash}`;
    if (await verifyBlob(fetchBlob, url, file)) continue;
    const now = Math.floor(Date.now() / 1000);
    const auth = finalizeEvent({
      kind: 24242, created_at: now, content: 'Upload an nsite file',
      tags: [['t', 'upload'], ['x', file.hash], ['expiration', String(now + 600)]],
    }, key);
    const response = await fetchBlob(`${server}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: `Nostr ${Buffer.from(JSON.stringify(auth)).toString('base64url')}`,
        'Content-Type': mediaType(file.path),
        'X-Sha-256': file.hash,
      },
      body: await readBytes(file),
    });
    await response.body?.cancel();
    if (!await verifyBlob(fetchBlob, url, file)) {
      const detail = response.headers.get('x-reason')?.trim().slice(0, 160);
      throw new Error(`Upload could not be verified (HTTP ${response.status})${detail ? ': ' + detail : ''}`);
    }
  }
}

function publishEvent(relay, event) {
  return new Promise((resolve) => {
    const socket = new WebSocket(relay);
    let settled = false;
    const done = (ok, message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve({ ok, message });
    };
    const timer = setTimeout(() => done(false, 'Timed out'), 10_000);
    socket.onopen = () => socket.send(JSON.stringify(['EVENT', event]));
    socket.onerror = () => done(false, 'Connection failed');
    socket.onclose = () => done(false, 'Connection closed');
    socket.onmessage = ({ data }) => {
      try {
        const [type, id, accepted, message] = JSON.parse(data);
        if (type === 'OK' && id === event.id) {
          done(accepted === true, String(message || (accepted ? 'Accepted' : 'Rejected')).slice(0, 300));
        }
      } catch {
        // Ignore unrelated relay traffic.
      }
    };
  });
}

export async function domainStatus(domain, publicIp) {
  try {
    const addresses = await Promise.race([
      lookup(domain, { all: true }),
      new Promise((_, reject) => setTimeout(reject, 3000).unref()),
    ]);
    if (!addresses.length || addresses.some(({ address }) => address !== publicIp)) return 'awaiting-dns';
  } catch {
    return 'awaiting-dns';
  }
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: 443, servername: domain });
    const done = (status) => {
      socket.destroy();
      resolve(status);
    };
    socket.setTimeout(3000, () => done('awaiting-certificate'));
    socket.once('error', () => done('awaiting-certificate'));
    socket.once('secureConnect', () => done('ready'));
  });
}

export function createNsites({
  root, getConfig, setConfig, getServices, operatorKey, applyDomains, authorize, addLog,
  blossomServers, publicIp, nostr, queryEvents, downloadBlob = downloadNsiteBlob,
  fetchImpl = fetch, sendEvent = publishEvent,
}) {
  const { finalizeEvent, getPublicKey, npubEncode } = nostr;
  const jobs = new Set();
  const updates = new Map();
  const manifestDependencies = { queryEvents, verifyEvent: nostr.verifyEvent };
  let importsInFlight = 0;
  const locks = new Set();
  const records = () => getConfig('nsites') || {};
  const save = (id, record) => setConfig('nsites', { ...records(), [id]: record });
  const revisionPath = (id, revision) => join(root, id, revision);
  const filePath = (id, draft, index) => join(revisionPath(id, draft.revision), String(index));
  const get = (id) => {
    if (!SITE_ID.test(id)) fail('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit');
    const record = Object.hasOwn(records(), id) ? records()[id] : null;
    if (!record) fail('Nsite not found', 404);
    return record;
  };

  function view(id, record) {
    const { active, draft, local, domain } = record;
    const check = updates.get(id);
    return {
      update: active && check?.revision === active.revision ? check.result : null,
      id,
      domain: domain || null,
      publishing: jobs.has(id),
      pendingDomain: draft?.domain ?? record.pendingDomain,
      domainError: record.domainError,
      local: local && {
        revision: local.revision, title: local.title, eventId: local.eventId,
        createdAt: local.createdAt, activatedAt: local.activatedAt,
      },
      active: active && {
        revision: active.revision, title: active.title, address: active.address, eventId: active.eventId,
        createdAt: active.createdAt, publishedBy: active.publishedBy, metadata: active.metadata,
        blossom: active.blossom, relays: active.relays, importedFrom: active.importedFrom,
      },
      draft: draft && {
        revision: draft.revision, error: draft.error, eventId: draft.event?.id,
        metadata: draft.metadata,
        blossom: draft.blossom, relays: draft.relays, importedFrom: draft.importedFrom,
        status: jobs.has(id) ? 'publishing' : draft.started ? 'retryable' : 'staging',
      },
    };
  }

  async function locked(id, action) {
    if (locks.has(id)) fail('An update is already in progress for this nsite', 409);
    locks.add(id);
    try {
      return await action();
    } finally {
      locks.delete(id);
    }
  }

  function removeRevision(id, revision) {
    if (!revision) return;
    const record = records()[id];
    if (!record) return;
    if ([record.active?.revision, record.draft?.revision, record.local?.revision].includes(revision)) return;
    return rm(revisionPath(id, revision), { recursive: true, force: true }).catch(() => {});
  }

  function sites(domains = null) {
    return Object.entries(domains ?? Object.fromEntries(
      Object.entries(records()).filter(([, record]) => record.domain).map(([id, record]) => [id, record.domain]),
    )).map(([id, domain]) => ({ serviceId: `nsite-${id}`, domain, target: { kind: 'nsite', id } }));
  }

  function configuredPublicationRelays() {
    const sidecar = getServices().find(({ type }) => type === 'sidecar');
    const configured = getConfig('app_config')?.publication_relays;
    return destinations(configured?.length ? configured : sidecar?.config?.publication_relays || [], ['wss:', 'ws:']);
  }

  function publicationRelays() {
    const relays = configuredPublicationRelays();
    if (!relays.length) fail('Configure at least one publication relay');
    return relays;
  }

  async function resolveImportRelays(imported, { discover = true } = {}) {
    const known = destinations([
      ...configuredPublicationRelays(),
      ...(Array.isArray(imported?.relays) ? imported.relays : []),
    ], ['wss:', 'ws:']);
    if (!known.length) fail('Configure at least one source relay');
    if (!discover) return known;
    try {
      const source = parseNsiteAddress(imported.address, nostr.decode);
      const discovered = await findAuthorRelays(source, known, manifestDependencies);
      return destinations([...known, ...discovered], ['wss:', 'ws:']);
    } catch {
      // NIP-65 discovery is best effort; the stored source relays still work.
      return known;
    }
  }

  async function inspectUpdate(active, relays) {
    const imported = active.importedFrom;
    if (imported.address === active.address) fail('Source and destination are the same nsite', 409);
    const source = parseNsiteAddress(imported.address, nostr.decode);
    const manifest = await findNsiteManifest(source, relays, manifestDependencies);
    if (!manifest) fail('Source manifest unavailable on the configured source relays', 404);
    if (manifest.id === imported.eventId) return null;

    let baseline = imported.createdAt;
    if (baseline === undefined) {
      // Copies made before source timestamps were stored can recover the
      // original event if a relay still retains it. Otherwise the local
      // publish time bounds what can be confidently classified as newer.
      const original = await findNsiteManifest(source, relays, manifestDependencies, imported.eventId);
      if (!original && manifest.created_at <= active.createdAt) {
        fail('Could not establish whether this source revision is newer', 409);
      }
      baseline = original?.created_at ?? active.createdAt;
    }
    const newer = manifest.created_at > baseline
      || (manifest.created_at === baseline && manifest.id < imported.eventId);
    return newer ? manifest : null;
  }

  async function checkUpdate(id) {
    const { active } = get(id);
    if (!active?.importedFrom) fail('This nsite has no imported source', 409);
    const checkedAt = Date.now();
    let result;
    try {
      const relays = await resolveImportRelays(active.importedFrom);
      const current = get(id);
      if (current.active?.revision === active.revision
        && JSON.stringify(current.active.importedFrom?.relays ?? []) !== JSON.stringify(relays)) {
        save(id, {
          ...current,
          active: { ...current.active, importedFrom: { ...current.active.importedFrom, relays } },
        });
      }
      const manifest = await inspectUpdate(active, relays);
      result = manifest
        ? { status: 'available', eventId: manifest.id, createdAt: manifest.created_at, checkedAt }
        : { status: 'current', checkedAt };
    } catch (error) {
      result = { status: 'unavailable', checkedAt, message: error.statusCode ? error.message : 'Source update check failed' };
    }
    if (get(id).active?.revision === active.revision && (updates.get(id)?.result.checkedAt ?? 0) <= checkedAt) {
      updates.set(id, { revision: active.revision, result });
    }
    return result;
  }

  function startUpdateChecks() {
    let stopped = false;
    let timer;
    async function scan() {
      try {
        for (const [id, { active }] of Object.entries(records())) {
          if (stopped) break;
          if (active?.importedFrom) await checkUpdate(id);
        }
      } catch (error) {
        console.error('Nsite update check failed', error);
      } finally {
        if (!stopped) timer = setTimeout(scan, 60 * 60 * 1000).unref();
      }
    }
    timer = setTimeout(scan, 10_000).unref();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  function parseDomain(value, optional = false) {
    if (optional && (value === undefined || value === '')) return undefined;
    if (value === '') return null;
    const domain = normalizePublicDomain(value);
    if (!domain) fail('Enter a public DNS name without a scheme or path');
    return domain;
  }

  async function assignDomain(id, domain, actor) {
    const domains = Object.fromEntries(sites().map((site) => [site.target.id, site.domain]));
    if (domain) domains[id] = domain;
    else delete domains[id];
    await applyDomains(sites(domains), () => {
      const record = get(id);
      const draft = record.draft && { ...record.draft, domain: undefined };
      save(id, { ...record, domain, draft, pendingDomain: undefined, domainError: undefined });
    });
    addLog('info', 'Nsite domain changed', { id, domain, actor });
  }

  function stageTarget(id) {
    if (!SITE_ID.test(id)) fail('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit');
    if (jobs.has(id)) fail('Publication is in progress', 409);
    const all = records();
    if (Object.hasOwn(all, id)) return all[id];
    if (Object.keys(all).length >= MAX_SITES) fail('The server already has 64 nsites');
    return {};
  }

  async function stageRevision(id, actor, prepare, { replace = false } = {}) {
    const old = stageTarget(id).draft;
    if (old?.event && !replace) {
      fail('Retry the pending signed publication or choose to replace the pending build', 409);
    }
    const revision = randomUUID();
    const directory = revisionPath(id, revision);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      const build = await prepare(directory);
      save(id, { ...stageTarget(id), draft: { ...build, revision, stagedBy: actor } });
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    if (old) await removeRevision(id, old.revision);
    return { revision, signed: false };
  }

  async function stageImport(id, sourceAddress, actor, selectedManifest, domain, options = {}) {
    const source = parseNsiteAddress(sourceAddress, nostr.decode);
    if (source.id === id && source.pubkey === getPublicKey(operatorKey())) {
      fail('Source and destination are the same nsite', 409);
    }
    const configured = publicationRelays();
    const supplied = sourceRelayValues(options.relays);
    const relays = options.resolvedRelays?.length
      ? destinations([...configured, ...options.resolvedRelays, ...supplied], ['wss:', 'ws:'])
      : await resolveImportRelays({ address: source.address, relays: supplied });
    if (importsInFlight >= 2) fail('Two nsite imports are already in progress. Try again shortly.', 429);
    importsInFlight++;
    try {
      return await stageRevision(id, actor, async (directory) => {
        const manifest = await resolveNsiteImport(source, relays, manifestDependencies, selectedManifest);
        const build = validateBuild({ ...manifest.metadata, files: manifest.files });
        const deadline = AbortSignal.timeout(100_000);
        let total = 0;
        for (const [index, file] of build.files.entries()) {
          let verified;
          for (const server of manifest.servers) {
            if (deadline.aborted) fail('Nsite import timed out', 504);
            try {
              const limit = Math.min(25 * MiB, 100 * MiB - total);
              const bytes = await downloadBlob(server, file.hash, limit, deadline);
              if (bytes.length <= limit && digest(bytes) === file.hash) {
                verified = bytes;
                break;
              }
            } catch {
              // Try another advertised Blossom mirror.
            }
          }
          if (deadline.aborted) fail('Nsite import timed out', 504);
          if (!verified) fail(`Could not download or verify ${file.path} within the import limits`, 422);
          file.size = verified.length;
          total += file.size;
          await writeFile(join(directory, String(index)), verified);
        }
        const importedFrom = {
          address: source.address, eventId: manifest.eventId, createdAt: manifest.createdAt,
          relays, parent: manifest.parent, origin: manifest.origin,
        };
        return { ...build, importedFrom, domain };
      }, { replace: options.replace === true });
    } finally {
      importsInFlight--;
    }
  }

  async function verifyRevisionFiles(id, draft) {
    for (const [index, file] of draft.files.entries()) {
      const bytes = await readFile(filePath(id, draft, index)).catch((error) => {
        if (error.code === 'ENOENT' && file.size === 0) return Buffer.alloc(0);
        throw error;
      });
      if (bytes.length !== file.size || digest(bytes) !== file.hash) {
        fail(`Upload is incomplete or corrupted: ${file.path}`, 409);
      }
      if (file.size === 0) await writeFile(filePath(id, draft, index), bytes);
    }
  }

  async function publish(id, draft, actor) {
    const record = get(id);
    let active;
    const persistDraft = () => save(id, { ...get(id), draft });
    try {
      const key = operatorKey();
      const pubkey = getPublicKey(key);
      const relays = publicationRelays();
      const readBytes = (file) => readFile(filePath(id, draft, draft.files.indexOf(file)));
      if (!draft.event) {
        const servers = destinations(blossomServers, ['https:']);
        if (!servers.length) fail('Configure at least one HTTPS Blossom server');
        const lineage = draft.importedFrom ? lineageTags(draft.importedFrom, nostr.decode) : [];
        const tags = [
          ['d', id], ...Object.entries(draft.metadata), ...lineage,
          ...draft.files.map(({ path, hash }) => ['path', path, hash]),
        ];
        const created_at = Math.max(Math.floor(Date.now() / 1000), (record.active?.createdAt || 0) + 1);
        const wire = (urls) => finalizeEvent({
          kind: 35128, content: '', created_at,
          tags: [...tags, ...urls.map((server) => ['server', server])],
        }, key);
        if (Buffer.byteLength(JSON.stringify(['EVENT', wire(servers)])) > 64 * 1024) {
          fail('The manifest exceeds 64 KiB');
        }
        for (const file of draft.files) {
          const bytes = await readBytes(file).catch((error) => {
            if (error.code === 'ENOENT' && file.size === 0) return Buffer.alloc(0);
            throw error;
          });
          if (bytes.length !== file.size || digest(bytes) !== file.hash) fail(`Upload is incomplete or corrupted: ${file.path}`);
          if (file.size === 0) await writeFile(filePath(id, draft, draft.files.indexOf(file)), bytes);
        }
        draft.blossom = await Promise.all(servers.map(async (server) => {
          try {
            await uploadBuild(server, draft.files, readBytes, key, finalizeEvent, fetchImpl);
            return { server, ok: true, message: 'Complete build verified' };
          } catch (error) {
            return { server, ok: false, message: String(error.message).slice(0, 300) };
          }
        }));
        const verified = draft.blossom.filter(({ ok }) => ok).map(({ server }) => server);
        if (!verified.length) fail('No Blossom server could serve the complete build');
        draft.event = wire(verified);
        persistDraft();
      }
      if (draft.event.pubkey !== pubkey) fail('The operator identity changed. Stage a new revision.');
      draft.relays = await Promise.all(relays.map(async (relay) => {
        try {
          return { relay, ...await sendEvent(relay, draft.event) };
        } catch (error) {
          return { relay, ok: false, message: String(error.message).slice(0, 300) };
        }
      }));
      if (!draft.relays.some(({ ok }) => ok)) fail('No publication relay acknowledged the manifest');
      active = {
        revision: draft.revision, files: draft.files, title: draft.metadata.title,
        metadata: draft.metadata,
        address: `nsite://${npubEncode(pubkey)}/${id}`,
        eventId: draft.event.id, createdAt: draft.event.created_at, publishedBy: actor,
        blossom: draft.blossom, relays: draft.relays, importedFrom: draft.importedFrom,
      };
      save(id, {
        ...get(id), active, draft: null, local: undefined, pendingDomain: draft.domain ?? get(id).pendingDomain,
      });
    } catch (error) {
      draft.error = String(error.message).slice(0, 500);
      persistDraft();
      return;
    }
    const pendingDomain = get(id).pendingDomain;
    if (pendingDomain) {
      try {
        await assignDomain(id, pendingDomain, actor);
      } catch (error) {
        save(id, { ...get(id), domainError: String(error.message).slice(0, 500) });
      }
    }
    await removeRevision(id, record.active?.revision);
    await removeRevision(id, record.local?.revision);
    addLog('info', 'Nsite published', { id, eventId: active.eventId, actor });
  }

  function startPublish(id, revision, actor) {
    const record = get(id);
    const { draft } = record;
    if (!draft || draft.revision !== revision || jobs.has(id)) fail('Publication revision is unavailable', 409);
    delete draft.error;
    draft.started = true;
    save(id, { ...record, draft });
    jobs.add(id);
    void publish(id, draft, actor).catch((error) => {
      console.error('Could not persist nsite publication status', id, error);
    }).finally(() => jobs.delete(id));
    return { accepted: true };
  }

  function register(server) {
    server.addContentTypeParser('application/vnd.ncc.nsite+json', { parseAs: 'buffer', bodyLimit: MiB }, (_request, body, done) => done(null, body));
    const route = (method, path, action) => server.route({
      method, url: `/ncc-api/nsites${path}`,
      handler: async (request, reply) => {
        const caller = authorize(request, reply);
        if (!caller) return;
        reply.header('Cache-Control', 'no-store');
        try {
          if (method !== 'GET' && !Buffer.isBuffer(request.body)) fail('Use the nsite request content type', 415);
          return await action(request.params, method === 'GET' ? null : requirePayload(request), caller.pubkey);
        } catch (error) {
          if (!error.statusCode) request.log.error(error);
          return reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : 'Nsite operation failed' });
        }
      },
    });
    route('GET', '', () => ({
      publicIp, sites: Object.entries(records()).map(([id, record]) => view(id, record)),
    }));
    route('GET', '/:id/domain', async ({ id }) => {
      const { domain } = get(id);
      return { status: domain ? await domainStatus(domain, publicIp) : null };
    });
    route('PUT', '/:id/stage', ({ id }, body, actor) => locked(id, async () => {
      const record = stageTarget(id);
      const old = record.draft;
      if (old?.event && body.replace !== true) {
        fail('Retry the pending signed publication or choose to replace the pending build', 409);
      }
      const build = validateBuild(body);
      const domain = parseDomain(body.domain, true);
      const keepSource = body.keepSource !== false;
      const importedFrom = keepSource ? record.active?.importedFrom ?? old?.importedFrom : undefined;
      if (old && JSON.stringify(build) === JSON.stringify({ files: old.files, metadata: old.metadata })) {
        const next = { ...old, ...(domain === undefined ? {} : { domain }) };
        if (keepSource && !next.importedFrom && importedFrom) next.importedFrom = importedFrom;
        if (!keepSource) delete next.importedFrom;
        if (JSON.stringify(next) !== JSON.stringify(old)) {
          save(id, { ...get(id), draft: next });
        }
        return { revision: old.revision, signed: Boolean(old.event) };
      }
      return stageRevision(id, actor, () => ({ ...build, domain, importedFrom }), { replace: body.replace === true });
    }));
    route('POST', '/:id/import', ({ id }, body, actor) => locked(id, () => stageImport(
      id, body.address, actor, undefined, parseDomain(body.domain, true),
      { relays: body.relays, replace: body.replace === true },
    )));
    route('PUT', '/:id/chunk', ({ id }, body) => locked(id, async () => {
      const { draft } = get(id);
      if (!draft || draft.revision !== body.revision || jobs.has(id) || draft.event) fail('Upload revision is unavailable', 409);
      const { index, offset, data } = body;
      const file = Number.isInteger(index) && draft.files[index];
      if (!file || !Number.isSafeInteger(offset) || offset < 0
        || typeof data !== 'string' || data.length > Math.ceil(MAX_CHUNK / 3) * 4) fail('Invalid chunk');
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || bytes.length > MAX_CHUNK || bytes.toString('base64') !== data
        || offset + bytes.length > file.size) fail('Invalid chunk size or encoding');
      const handle = await open(filePath(id, draft, index), 'a+');
      try {
        const { size } = await handle.stat();
        if (offset > size) fail('Chunk offset does not match the uploaded size', 409);
        const overlap = Math.min(size - offset, bytes.length);
        if (overlap) {
          const existing = Buffer.alloc(overlap);
          const { bytesRead } = await handle.read(existing, 0, overlap, offset);
          if (bytesRead !== overlap || !existing.equals(bytes.subarray(0, overlap))) {
            fail('Chunk does not match the previously uploaded bytes', 409);
          }
        }
        if (overlap < bytes.length) await handle.writeFile(bytes.subarray(overlap));
      } finally {
        await handle.close();
      }
      return { uploaded: offset + bytes.length };
    }));
    route('POST', '/:id/publish', ({ id }, body, actor) => locked(id, () => startPublish(id, body.revision, actor)));
    route('PUT', '/:id/source-relays', ({ id }, body, actor) => locked(id, async () => {
      const record = get(id);
      const activeImport = record.active?.importedFrom;
      const draftImport = record.draft?.importedFrom;
      if (!activeImport && !draftImport) fail('This nsite has no imported source', 409);
      if (jobs.has(id)) fail('Wait for publication to finish before changing the source relays', 409);
      const relays = sourceRelayValues(body.relays);
      if (!relays.length) fail('Enter at least one source relay');
      save(id, activeImport
        ? { ...record, active: { ...record.active, importedFrom: { ...activeImport, relays } } }
        : { ...record, draft: { ...record.draft, importedFrom: { ...draftImport, relays } } });
      updates.delete(id);
      addLog('info', 'Nsite source relays changed', { id, relays, actor });
      return { relays };
    }));
    route('POST', '/:id/check-update', ({ id }) => checkUpdate(id));
    route('POST', '/:id/upgrade', ({ id }, body, actor) => locked(id, async () => {
      const { active, draft } = stageTarget(id);
      if (!active?.importedFrom) fail('This nsite has no imported source', 409);
      if (draft) fail('Resolve the pending nsite deployment before upgrading', 409);
      if (typeof body.eventId !== 'string' || !HEX.test(body.eventId)) fail('Choose a valid source revision');
      const relays = await resolveImportRelays(active.importedFrom);
      const manifest = await inspectUpdate(active, relays);
      if (manifest?.id !== body.eventId) fail('The available source revision changed. Check for updates again.', 409);
      const { revision } = await stageImport(
        id, active.importedFrom.address, actor, manifest, undefined, { resolvedRelays: relays },
      );
      return startPublish(id, revision, actor);
    }));
    route('POST', '/:id/activate', ({ id }, body, actor) => locked(id, async () => {
      const record = get(id);
      if (jobs.has(id)) fail('Wait for publication to finish before activating the build', 409);
      const { draft } = record;
      if (!draft || draft.revision !== body.revision) fail('Activation revision is unavailable', 409);
      await verifyRevisionFiles(id, draft);
      const local = {
        revision: draft.revision, files: draft.files, title: draft.metadata.title,
        metadata: draft.metadata, eventId: draft.event?.id, createdAt: draft.event?.created_at,
        activatedAt: Date.now(), importedFrom: draft.importedFrom,
      };
      save(id, { ...get(id), local });
      await removeRevision(id, record.local?.revision);
      addLog('info', 'Nsite build activated locally', { id, revision: draft.revision, actor });
      return view(id, get(id));
    }));
    route('DELETE', '/:id/draft', ({ id }, _body, actor) => locked(id, async () => {
      const record = get(id);
      if (jobs.has(id)) fail('Wait for publication to finish before discarding the build', 409);
      if (!record.draft) fail('No pending build to discard', 404);
      save(id, { ...record, draft: null, pendingDomain: record.pendingDomain });
      await removeRevision(id, record.draft.revision);
      addLog('info', 'Nsite pending build discarded', { id, revision: record.draft.revision, actor });
      return view(id, get(id));
    }));
    route('PUT', '/:id/domain', ({ id }, body, actor) => locked(id, async () => {
      const record = get(id);
      if (jobs.has(id)) fail('Wait for publication to finish before changing the domain', 409);
      const domain = parseDomain(body.domain);
      if (!record.active && !record.local) {
        if (!record.draft) fail('Stage a build before assigning a domain', 409);
        save(id, { ...record, draft: { ...record.draft, domain: domain ?? undefined } });
        return { domain: null, pendingDomain: domain };
      }
      await assignDomain(id, domain, actor);
      return { domain };
    }));
  }

  function startOrigin(port = 3018) {
    const origin = createServer(async (request, response) => {
      try {
        if (!['GET', 'HEAD'].includes(request.method)) {
          response.writeHead(405, { Allow: 'GET, HEAD' }).end();
          return;
        }
        const id = request.headers['x-ncc-nsite'];
        const record = get(typeof id === 'string' ? id : '');
        const build = record.local ?? record.active;
        if (!build || !REVISION.test(build.revision)) fail('Not found', 404);
        const path = decodeURIComponent(request.url.split('?')[0]);
        const name = path.endsWith('/') ? `${path}index.html` : path;
        if (!validPath(name)) fail('Not found', 404);
        const index = build.files.findIndex((file) => file.path === name);
        if (index < 0 && build.files.some((file) => file.path === `${name}/index.html`)) {
          response.writeHead(308, { Location: `${request.url.split('?')[0]}/` }).end();
          return;
        }
        if (index < 0) fail('Not found', 404);
        const file = build.files[index];
        const pathOnDisk = filePath(id, build, index);
        const handle = await open(pathOnDisk, 'r');
        response.writeHead(200, {
          'Content-Type': mediaType(name), 'Content-Length': file.size,
          'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
        });
        if (request.method === 'HEAD') {
          await handle.close();
          response.end();
        } else {
          const stream = handle.createReadStream();
          response.on('close', () => stream.destroy());
          stream.on('error', () => response.destroy());
          stream.pipe(response);
        }
      } catch {
        if (!response.headersSent) response.writeHead(404).end();
        else response.destroy();
      }
    });
    origin.on('error', (error) => addLog('error', 'Nsite static origin failed', { error: error.message }));
    return origin.listen(port, '127.0.0.1');
  }

  return { register, sites, startOrigin, startUpdateChecks };
}
