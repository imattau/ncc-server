// NIP-29 relay-based groups (kind 39000).
//
// Group metadata is generated and signed by the relay's own keypair, with
// the group id in `d`. It is addressable, so identity is (relay pubkey, d),
// and the same group id can exist on two relays as different communities --
// the store's primary key already keeps those apart.
//
// Discovery only sees groups on relays the node subscribes to; a general
// relay normally carries none. That is a genuine coverage limit, not a
// resolution failure, and the result has no global web link: the coordinate
// is the relay that hosts it.

import { discoverFromRelays } from '../relayDiscovery.js';

export const KIND_GROUP = 39000;

export function discoverGroups(pool, relays, onGroup, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'groups',
    { kinds: [KIND_GROUP] },
    (event) => {
      if (event.tags.find((tag) => tag[0] === 'd')?.[1]) onGroup(event);
    },
    options,
  );
}

/** @param {object} event a kind:39000 event @returns {ResolvedGroup|null} */
export function resolveGroup(event) {
  const itemId = str(tag(event, 'd'));
  if (!itemId) return null;

  const supportedKinds = event.tags
    .filter((entry) => entry[0] === 'supported_kinds')
    .flatMap((entry) => entry.slice(1).filter((value) => typeof value === 'string' && value.trim()));

  return {
    pubkey: event.pubkey,
    itemId,
    kind: 'group',
    title: str(tag(event, 'name')) ?? itemId,
    description: str(tag(event, 'about')),
    body: null,
    thumbnailUrl: str(tag(event, 'picture')),
    mediaUrl: null,
    mediaType: null,
    endpoint: null,
    postedAt: null, // relay-generated metadata has no author posting date
    hashtags: null,
    metadata: {
      ...(hasTag(event, 'private') ? { private: true } : {}),
      ...(hasTag(event, 'closed') ? { closed: true } : {}),
      ...(supportedKinds.length ? { supportedKinds } : {}),
    },
  };
}

function hasTag(event, name) {
  return event.tags.some((tag) => tag[0] === name);
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
