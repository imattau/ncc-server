/**
 * Resolve `ncc://<npub>/<service>` (or direct http/https URLs) to an
 * HTTP/HTTPS base URL + optional SHA-256 TLS certificate pin.
 */
import './ws-shim.mjs';
import crypto from 'node:crypto';
import https from 'node:https';
import { SimplePool, nip19, nip44, verifyEvent } from 'nostr-tools';

export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
];

const HEX_64 = /^[0-9a-f]{64}$/i;

export function parseTargetUri(target) {
  const raw = String(target || '').trim();
  if (!raw) throw new Error('NCC_TARGET is required (e.g. ncc://<npub>/admin/ or https://<ip>:8448)');

  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return {
      mode: 'direct',
      baseUrl: raw.replace(/\/+$/, ''),
      service: 'admin',
      pubkey: null,
    };
  }

  if (!raw.startsWith('ncc://')) {
    throw new Error(`Unsupported NCC_TARGET scheme: ${raw}`);
  }

  const rest = raw.slice('ncc://'.length);
  const [authority, ...pathParts] = rest.split('/').filter((part, idx) => idx === 0 || part.length > 0);
  if (!authority) throw new Error('Missing npub or hex pubkey in ncc:// URI');

  let pubkey;
  if (HEX_64.test(authority)) {
    pubkey = authority.toLowerCase();
  } else {
    const decoded = nip19.decode(authority.toLowerCase());
    if (decoded.type !== 'npub' || typeof decoded.data !== 'string') {
      throw new Error(`Invalid npub in ncc:// URI: ${authority}`);
    }
    pubkey = decoded.data.toLowerCase();
  }

  const service = (pathParts[0] || 'admin').replace(/[^a-z0-9_-]/gi, '') || 'admin';
  return { mode: 'ncc', pubkey, service };
}

function tagValue(event, name) {
  if (!Array.isArray(event?.tags)) return null;
  const match = event.tags.find((entry) => Array.isArray(entry) && entry[0] === name);
  return typeof match?.[1] === 'string' ? match[1] : null;
}

function normalizeFingerprint(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^sha256:/i, '');
  if (!trimmed) return null;
  const hex = trimmed.replace(/[:\s-]/g, '').toLowerCase();
  if (HEX_64.test(hex)) return hex;
  if (/^[A-Za-z0-9_-]{43}=?$/.test(trimmed) || /^[A-Za-z0-9+/]{43}=?$/.test(trimmed)) {
    const buf = Buffer.from(trimmed.replace(/=+$/, ''), 'base64url');
    if (buf.length === 32) return buf.toString('hex').toLowerCase();
  }
  return null;
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function extractLocatorDetails(locatorEvent, anchorEvent, secretKeyBytes = null) {
  let content = locatorEvent?.content || '';
  if (content && !content.trim().startsWith('{') && secretKeyBytes) {
    try {
      const convKey = nip44.v2.utils.getConversationKey(secretKeyBytes, locatorEvent.pubkey);
      content = nip44.v2.decrypt(content, convKey);
    } catch {
      // Not decryptable with this key
    }
  }

  const parsed = parseJsonSafe(content) || {};
  const endpoints = [];
  if (Array.isArray(parsed.endpoints)) {
    for (const entry of parsed.endpoints) {
      const url = typeof entry === 'string' ? entry : entry?.url;
      if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
        endpoints.push({
          url: url.replace(/\/+$/, ''),
          k: typeof entry === 'object' && entry
            ? (entry.k || entry.tlsFingerprint || entry.fingerprint || entry.raw?.k || entry.raw?.tlsFingerprint)
            : null,
        });
      }
    }
  }
  if (typeof parsed.url === 'string') endpoints.push({ url: parsed.url.replace(/\/+$/, ''), k: null });
  if (typeof parsed.endpoint === 'string') endpoints.push({ url: parsed.endpoint.replace(/\/+$/, ''), k: null });

  const httpsEntry = endpoints.find((u) => u.url.startsWith('https://') && !u.url.includes('.onion'));
  const onionEntry = endpoints.find((u) => u.url.includes('.onion'));
  const httpEntry = endpoints.find((u) => u.url.startsWith('http://') && !u.url.includes('.onion'));

  const pin = normalizeFingerprint(
    httpsEntry?.k
    || parsed.k
    || parsed.fingerprint
    || parsed.certFingerprint
    || tagValue(anchorEvent, 'k')
    || tagValue(locatorEvent, 'k'),
  );

  return {
    baseUrl: httpsEntry?.url || httpEntry?.url || onionEntry?.url || null,
    httpsEndpoint: httpsEntry?.url || null,
    onionEndpoint: onionEntry?.url || null,
    pin,
  };
}

export async function resolveNccTarget(target, { relays = DEFAULT_RELAYS, secretKeyBytes = null, tlsPin = null } = {}) {
  const parsed = parseTargetUri(target);
  if (parsed.mode === 'direct') {
    return {
      baseUrl: parsed.baseUrl,
      pin: normalizeFingerprint(tlsPin),
      service: parsed.service,
      onionEndpoint: null,
    };
  }

  const pool = new SimplePool();
  const dCandidates = [...new Set([`${parsed.service}-locator`, parsed.service, 'addr'])];
  try {
    const events = await Promise.race([
      pool.querySync(relays, {
        kinds: [30058, 30059],
        authors: [parsed.pubkey],
        '#d': dCandidates,
        limit: 20,
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Nostr relay query timed out')), 15_000)),
    ]);

    const verified = (events || [])
      .filter((ev) => verifyEvent(ev))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    const pickByDTag = (kind, preferredDTags) => {
      for (const dTag of preferredDTags) {
        const match = verified.find((ev) => ev.kind === kind && tagValue(ev, 'd') === dTag);
        if (match) return match;
      }
      return verified.find((ev) => ev.kind === kind) || null;
    };

    const locator = pickByDTag(30058, [`${parsed.service}-locator`, parsed.service, 'addr']);
    const anchor = pickByDTag(30059, [parsed.service, 'addr']);
    if (!locator) {
      throw new Error(`No verified kind 30058 locator found for ${parsed.service} on relays`);
    }

    const details = extractLocatorDetails(locator, anchor, secretKeyBytes);
    if (!details.baseUrl) {
      throw new Error(`Locator for ${parsed.service} did not contain a usable endpoint (or is private)`);
    }

    return {
      baseUrl: details.baseUrl,
      pin: normalizeFingerprint(tlsPin) || details.pin,
      service: parsed.service,
      onionEndpoint: details.onionEndpoint,
    };
  } finally {
    pool.close(relays);
  }
}

/**
 * Create an HTTPS agent that pins the leaf certificate SHA-256 fingerprint
 * published in the signed Nostr record.
 */
export function createPinnedHttpsAgent(expectedSha256) {
  const pin = normalizeFingerprint(expectedSha256);
  if (!pin) return undefined;

  return new https.Agent({
    rejectUnauthorized: false,
    checkServerIdentity: (_host, cert) => {
      if (!cert || !cert.raw) {
        return new Error('Server did not present a TLS certificate');
      }
      const actual = crypto.createHash('sha256').update(cert.raw).digest('hex').toLowerCase();
      if (actual !== pin) {
        return new Error(`TLS certificate pin mismatch: expected ${pin}, got ${actual}`);
      }
      return undefined;
    },
  });
}
