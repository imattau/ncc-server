// NIP-84 highlights (kind 9802).
//
// `content` is the highlighted text; `context` may carry the surrounding
// paragraph. A highlight's source can be a Nostr event (`e`/`a`), a NIP-73
// identifier (`i`) or a URL (`r`). Only an http(s) `r` gives the result a
// navigable external link; otherwise it remains a readable quote in the
// index (the UI does not invent a destination).

import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_HIGHLIGHT = 9802;

export function discoverHighlights(pool, relays, onHighlight, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'highlights',
    { kinds: [KIND_HIGHLIGHT] },
    (event) => {
      if (typeof event.content === 'string' && event.content.trim()) onHighlight(event);
    },
    options,
  );
}

/** @param {object} event a kind:9802 event @returns {ResolvedHighlight|null} */
export function resolveHighlight(event) {
  const content = typeof event.content === 'string' ? event.content.trim() : '';
  if (!content) return null;

  const context = str(tag(event, 'context'));
  const sourceUrl = event.tags
    .filter((entry) => entry[0] === 'r' && httpUrl(entry[1]))
    .map((entry) => entry[1].trim())[0] ?? null;

  return {
    pubkey: event.pubkey,
    itemId: event.id,
    kind: 'highlight',
    title: null,
    description: context ?? clip(content, 280),
    body: content,
    thumbnailUrl: null,
    mediaUrl: null,
    mediaType: null,
    endpoint: sourceUrl,
    postedAt: postedAtOf(event),
    hashtags: null,
    metadata: context ? { context } : null,
  };
}

function clip(value, max) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function httpUrl(value) {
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
