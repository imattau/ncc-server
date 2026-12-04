// NIP-09 deletion requests, NIP-40 expiration and NIP-62 vanish.
//
// The index is an append/upsert store: without this crawler, a deleted or
// expired event stays searchable forever, and the crawler's own five-minute
// cursor overlap would happily re-insert it after a reconnect. Tombstones
// (store.js) are what make a deletion stick across re-delivery.
//
// Signature verification is deliberate here, unlike the passive content
// adapters: an unsigned or forged kind:5 must never be able to remove
// somebody else's row.

import { verifyEvent } from 'nostr-tools';

import { discoverFromRelays } from './relayDiscovery.js';
import { parseAddress } from './eventMeta.js';

export function applyDeletion(store, event) {
  if (typeof event.created_at !== 'number') return false;
  let changed = false;
  for (const tag of event.tags) {
    if (tag[0] === 'e' && tag[1]) {
      // Record the tombstone even when the row is not indexed yet: a
      // deletion can arrive before the event it targets, and the key is
      // scoped to this signer's pubkey so it cannot suppress another
      // author's event with the same id.
      store.addTombstone(`e:${tag[1]}`, 'event', event.pubkey, event.created_at);
      const row = store.getRowBySourceEventId(tag[1]);
      if (row && row.pubkey === event.pubkey) {
        changed = store.removeService(row.pubkey, row.itemId) > 0 || changed;
      }
    } else if (tag[0] === 'a' && tag[1]) {
      const address = parseAddress(tag[1]);
      if (!address || address.pubkey !== event.pubkey) continue;
      const row = store.getRowBySourceAddress(tag[1]);
      if (row) changed = store.removeService(row.pubkey, row.itemId) > 0 || changed;
      store.addTombstone(`a:${tag[1]}`, 'address', event.pubkey, event.created_at);
    }
  }
  return changed;
}

export function applyVanish(store, event) {
  if (typeof event.created_at !== 'number') return false;
  const removed = store.removeAllForPubkey(event.pubkey);
  store.addTombstone(`p:${event.pubkey}`, 'author', event.pubkey, event.created_at);
  if (removed > 0) {
    console.log(`[ncc-search] NIP-62 vanish: removed ${removed} row(s) for ${event.pubkey}`);
  }
  return removed > 0;
}

/**
 * @param {import('./config.js').config} config
 * @param {ReturnType<typeof import('./store.js').openStore>} store
 * @param {import('nostr-tools').SimplePool} pool shared with the other crawlers
 */
export function startLifecycleCrawler(config, store, pool) {
  function ingestEvent(event) {
    if (!event || !verifyEvent(event)) return false;
    if (event.kind === 5) return applyDeletion(store, event);
    if (event.kind === 62) return applyVanish(store, event);
    return false;
  }

  function sweepExpired() {
    const removed = store.deleteExpired();
    if (removed > 0) {
      console.log(`[ncc-search] NIP-40 expiration: removed ${removed} expired row(s)`);
    }
  }

  const subscription = discoverFromRelays(
    pool,
    config.relays,
    'lifecycle',
    { kinds: [5, 62] },
    ingestEvent,
    { store, monitor: config.crawlMonitor, relayRegistry: config.relayRegistry },
  );

  // Expiration is a tag, not a kind, so there is nothing to subscribe to:
  // new events are rejected in store.upsertContent, and already-stored rows
  // are swept on the same tick every other adapter uses.
  sweepExpired();
  const interval = setInterval(sweepExpired, config.tickIntervalMs);

  return {
    ingestEvent,
    sweepExpired,
    stop() {
      clearInterval(interval);
      subscription.close();
    },
  };
}
