// Event-level metadata shared by the lifecycle crawler, the adapters and the
// store. Kept dependency-free so `relayDiscovery.js` can import the expiry
// check without pulling in the crawler or nostr-tools.

/**
 * NIP-40 `expiration` tag, unix seconds, or null when absent/malformed.
 * @param {{ tags?: string[][] }} event
 * @returns {number|null}
 */
export function expirationOf(event) {
  const raw = event?.tags?.find?.((tag) => tag[0] === 'expiration')?.[1];
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * @param {{ tags?: string[][] }} event
 * @param {number} [now] unix seconds
 */
export function isExpiredEvent(event, now = Math.floor(Date.now() / 1000)) {
  const expiresAt = expirationOf(event);
  return expiresAt !== null && expiresAt <= now;
}

/**
 * NIP-01 identity rules that NIP-09 deletion needs: addressable events
 * (30000-39999) replace by `d`, replaceable events (0, 3, 10000-19999)
 * replace by kind+pubkey alone.
 */
export function sourceAddressOf(event) {
  const pubkey = event?.pubkey;
  const kind = event?.kind;
  if (typeof pubkey !== 'string' || typeof kind !== 'number') return null;
  if (kind >= 30000 && kind < 40000) {
    const d = event.tags?.find?.((tag) => tag[0] === 'd')?.[1] ?? '';
    return `${kind}:${pubkey}:${d}`;
  }
  if (kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000)) {
    return `${kind}:${pubkey}:`;
  }
  return null;
}

/**
 * The fields `store.upsertContent` needs to honor NIP-09/NIP-40 later.
 * @param {{ id?: string, pubkey?: string, kind?: number, created_at?: number, tags?: string[][] }} event
 */
export function contentMeta(event) {
  return {
    sourceEventId: typeof event?.id === 'string' ? event.id : null,
    sourceAddress: sourceAddressOf(event),
    createdAt: Number.isFinite(event?.created_at) ? event.created_at : null,
    expiresAt: expirationOf(event),
  };
}

/**
 * Parse an NIP-09 `a` tag value (`kind:pubkey:d`). The d part may itself
 * contain colons, so only the first two separators are structural.
 * @param {string} value
 * @returns {{ kind: number, pubkey: string, d: string }|null}
 */
export function parseAddress(value) {
  if (typeof value !== 'string') return null;
  const first = value.indexOf(':');
  const second = value.indexOf(':', first + 1);
  if (first <= 0 || second <= first) return null;
  const kind = Number(value.slice(0, first));
  const pubkey = value.slice(first + 1, second);
  const d = value.slice(second + 1);
  if (!Number.isInteger(kind) || !/^[0-9a-f]{64}$/.test(pubkey)) return null;
  return { kind, pubkey, d };
}
