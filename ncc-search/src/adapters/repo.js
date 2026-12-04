// NIP-34 git repository announcements (kind 30617).
//
// Only the announcement is a search result. Patches (1617), pull requests
// (1618) and issues (1621) are repo-scoped activity; indexing each one would
// flood the index with fragmented titles and is intentionally left out. The
// useful discovery surface is "which repositories exist, what are they, and
// where do I clone/browse them".
//
// `web` is the browsable page; when absent, gitworkshop.dev renders the same
// announcement from its naddr, which is the standard NIP-34 viewer.

import { extractHashtags } from './hashtags.js';
import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';
import { nip19 } from 'nostr-tools';

export const KIND_REPO = 30617;

export function discoverRepos(pool, relays, onRepo, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'repos',
    { kinds: [KIND_REPO] },
    (event) => {
      if (event.tags.find((tag) => tag[0] === 'd')?.[1]) onRepo(event);
    },
    options,
  );
}

/** @param {object} event a kind:30617 event @returns {ResolvedRepo|null} */
export function resolveRepo(event) {
  const itemId = str(tag(event, 'd'));
  if (!itemId) return null;

  const web = event.tags.find((entry) => entry[0] === 'web' && httpUrl(entry[1]))?.[1] ?? null;
  const clone = event.tags
    .filter((entry) => entry[0] === 'clone' && str(entry[1]))
    .map((entry) => entry[1].trim());
  const relays = event.tags
    .filter((entry) => entry[0] === 'relays' && str(entry[1]))
    .map((entry) => entry[1].trim());
  const maintainers = event.tags
    .filter((entry) => entry[0] === 'maintainers' && str(entry[1]))
    .map((entry) => entry[1].trim());

  return {
    pubkey: event.pubkey,
    itemId,
    kind: 'repo',
    title: str(tag(event, 'name')) ?? itemId,
    description: str(tag(event, 'description')),
    body: null,
    thumbnailUrl: null,
    mediaUrl: null,
    mediaType: null,
    endpoint: web ?? gitworkshopHref(event.pubkey, itemId),
    postedAt: postedAtOf(event),
    hashtags: extractHashtags(event),
    metadata: {
      ...(clone.length ? { clone } : {}),
      ...(relays.length ? { relays } : {}),
      ...(maintainers.length ? { maintainers } : {}),
    },
  };
}

function gitworkshopHref(pubkey, itemId) {
  try {
    const naddr = nip19.naddrEncode({ kind: KIND_REPO, pubkey, identifier: itemId });
    return `https://gitworkshop.dev/${naddr}`;
  } catch {
    return null;
  }
}

function httpUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
