import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { addAbortListener } from 'node:events';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';

const BLOCKED = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) {
  BLOCKED.addSubnet(address, bits, 'ipv4');
}
for (const [address, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) {
  BLOCKED.addSubnet(address, bits, 'ipv6');
}

const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');
const SHA256 = /^[a-f0-9]{64}$/i;
const SITE_ID = /^[a-z0-9-]{0,12}[a-z0-9]$/;
const REDIRECT = new Set([301, 302, 303, 307, 308]);

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address);
  return family === 6 && GLOBAL_V6.check(address, 'ipv6') && !BLOCKED.check(address, 'ipv6');
}

export function parseNsiteAddress(input, nip19Decode) {
  const match = typeof input === 'string' && input.length <= 160
    && /^(?:nsite:\/\/)?(npub1[0-9a-z]+)(?:\/([a-z0-9-]+))?\/?$/i.exec(input.trim());
  if (match) {
    const id = match[2] || null;
    try {
      const { type, data } = nip19Decode(match[1].toLowerCase());
      if (type === 'npub' && SHA256.test(data) && (!id || SITE_ID.test(id))) {
        return { address: `nsite://${match[1].toLowerCase()}${id ? '/' + id : ''}`, pubkey: data, id };
      }
    } catch {
      // Invalid NIP-19 checksum or encoding.
    }
  }
  throw Object.assign(new Error('Enter an nsite address such as nsite://npub…/site-id'), { statusCode: 400 });
}

function httpsUrl(value, base) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const url = URL.parse(value, base);
  return url?.protocol === 'https:' && !url.username && !url.password && !url.hash ? url : null;
}

async function lookupWithDeadline(hostname, signal) {
  signal.throwIfAborted();
  let listener;
  try {
    return await Promise.race([
      lookup(hostname, { all: true }),
      new Promise((_, reject) => {
        listener = addAbortListener(signal, () => reject(signal.reason));
      }),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function publicResponse(url, signal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (/(^|\.)(localhost|local|internal|onion)\.?$/i.test(hostname)) throw new Error('Blossom host is not public');
  const literalFamily = isIP(hostname);
  const addresses = literalFamily ? [{ address: hostname, family: literalFamily }]
    : await lookupWithDeadline(hostname, signal);
  signal.throwIfAborted();
  const publicAddresses = addresses.filter(({ address }) => isPublicAddress(address));
  if (!publicAddresses.length || publicAddresses.length !== addresses.length) {
    throw new Error('Blossom host must resolve to public addresses');
  }
  // Pin the connection to the validated answers. Preserve the hostname for TLS
  // and the HTTP Host header. Discard the socket instead of pooling by hostname.
  return new Promise((resolve, reject) => {
    const req = get(url, {
      signal,
      agent: false,
      lookup(_host, options, callback) {
        const { address, family } = publicAddresses[0];
        if (options.all) callback(null, publicAddresses);
        else callback(null, address, family);
      },
    }, resolve);
    req.once('error', reject);
  });
}

export async function downloadNsiteBlob(server, hash, limit, deadline) {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(15_000)]);
  let url = httpsUrl(server.replace(/\/+$/, '') + '/' + hash);
  for (let hop = 0; url && hop <= 3; hop++) {
    signal.throwIfAborted();
    const response = await publicResponse(url, signal);
    if (REDIRECT.has(response.statusCode)) {
      url = httpsUrl(response.headers.location, url);
      response.destroy();
      continue;
    }
    if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit) {
      response.destroy();
      throw new Error('Blossom returned an unavailable or oversized blob');
    }
    const parts = [];
    const digest = createHash('sha256');
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > limit) throw new Error('Blossom blob exceeds the import limit');
      digest.update(chunk);
      parts.push(chunk);
    }
    if (digest.digest('hex') !== hash) throw new Error('Blossom blob failed SHA-256 verification');
    return Buffer.concat(parts, size);
  }
  throw new Error('Invalid Blossom redirect');
}

function replaceable(events, pubkey, kind, id, verifyEvent) {
  return events.filter((event) => {
    if (event?.pubkey !== pubkey || event.kind !== kind || !Array.isArray(event.tags)
      || !Number.isSafeInteger(event.created_at) || event.created_at < 0 || !SHA256.test(event.id)
      || !event.tags.every((tag) => Array.isArray(tag) && tag.every((value) => typeof value === 'string'))) return false;
    const identifiers = event.tags.filter((tag) => Array.isArray(tag) && tag[0] === 'd');
    if (id ? identifiers.length !== 1 || identifiers[0][1] !== id : identifiers.length !== 0) return false;
    try {
      return Buffer.byteLength(JSON.stringify(event)) <= 64 * 1024 && verifyEvent(event);
    } catch {
      return false;
    }
  }).sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
}

function serversFrom(tags) {
  return [...new Set(tags.flatMap(([type, value]) => {
    if (type !== 'server') return [];
    const url = httpsUrl(value);
    return url && !url.search ? [url.href.replace(/\/+$/, '')] : [];
  }))].slice(0, 8);
}

function relayUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!['wss:', 'ws:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function relaysFrom(tags) {
  return [...new Set(tags.flatMap(([type, value, marker]) => {
    if (type !== 'r' || marker === 'read') return [];
    const url = relayUrl(value);
    return url ? [url] : [];
  }))].slice(0, 20);
}

export async function findAuthorRelays(source, relays, { queryEvents, verifyEvent }) {
  const { pubkey } = source;
  const list = replaceable(
    await queryEvents(relays, { kinds: [10002], authors: [pubkey], limit: 5 }),
    pubkey, 10002, null, verifyEvent,
  );
  return list ? relaysFrom(list.tags) : [];
}

const LINEAGE = /^(?:15128|35128):[a-f0-9]{64}:[a-z0-9-]{0,13}$/;

function lineageFrom(manifest) {
  const { pubkey, kind, tags } = manifest;
  const d = tags.find(([name]) => name === 'd')?.[1] ?? '';
  const parent = `${kind}:${pubkey}:${d}`;
  const origin = tags.find(([name]) => name === 'A')?.[1];
  return { parent, origin: LINEAGE.test(origin) ? origin : parent };
}

export async function findNsiteManifest(source, relays, { queryEvents, verifyEvent }, eventId) {
  const { id, pubkey } = source;
  const kind = id ? 35128 : 15128;
  const filter = { kinds: [kind], authors: [pubkey], limit: 5, ...(id ? { '#d': [id] } : {}) };
  if (eventId) filter.ids = [eventId];
  const events = await queryEvents(relays, filter);
  return replaceable(eventId ? events.filter((event) => event?.id === eventId) : events, pubkey, kind, id, verifyEvent);
}

export async function resolveNsiteImport(source, relays, dependencies, manifest) {
  const { pubkey } = source;
  const { queryEvents, verifyEvent } = dependencies;
  manifest ??= await findNsiteManifest(source, relays, dependencies);
  if (!manifest) throw Object.assign(new Error('No valid nsite manifest found on the configured publication relays'), { statusCode: 404 });

  let servers = serversFrom(manifest.tags);
  if (!servers.length) {
    const list = replaceable(await queryEvents(relays, { kinds: [10063], authors: [pubkey], limit: 5 }), pubkey, 10063, null, verifyEvent);
    if (list) servers = serversFrom(list.tags);
  }
  if (!servers.length) throw Object.assign(new Error('The source has no HTTPS Blossom servers'), { statusCode: 422 });

  const metadata = Object.fromEntries(manifest.tags
    .filter(([name, value]) => ['title', 'description'].includes(name) && typeof value === 'string')
    .map(([name, value]) => [name, value.slice(0, 1000)]));
  const files = manifest.tags.filter(([name]) => name === 'path').map(([, path, hash]) => ({
    path, hash: typeof hash === 'string' ? hash.toLowerCase() : hash, size: 0,
  }));
  return {
    files, metadata, servers, eventId: manifest.id, createdAt: manifest.created_at,
    ...lineageFrom(manifest),
  };
}
