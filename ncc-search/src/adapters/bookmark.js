// NIP-B0 web bookmarks (kind 39701).
//
// The `d` tag is the bookmarked URI (https:// is implied for the scheme-less
// form), so it is also the identity and the result's external link. A
// bookmark with a non-http(s) URI is skipped: the UI can only navigate to
// http(s), and indexing an unusable link would just be a dead result.

import { stripMarkdown } from './markdown.js';
import { extractHashtags } from './hashtags.js';
import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_BOOKMARK = 39701;

export function discoverBookmarks(pool, relays, onBookmark, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'bookmarks',
    { kinds: [KIND_BOOKMARK] },
    (event) => {
      if (normalizeBookmarkUrl(event.tags.find((tag) => tag[0] === 'd')?.[1])) onBookmark(event);
    },
    options,
  );
}

/** @param {object} event a kind:39701 event @returns {ResolvedBookmark|null} */
export function resolveBookmark(event) {
  const source = str(tag(event, 'd'));
  const url = normalizeBookmarkUrl(source);
  if (!url) return null;

  const host = (() => {
    try { return new URL(url).host; } catch { return null; }
  })();
  const body = stripMarkdown(event.content);

  return {
    pubkey: event.pubkey,
    itemId: source,
    kind: 'bookmark',
    title: str(tag(event, 'title')) ?? host ?? source,
    description: body || null,
    body,
    thumbnailUrl: null,
    mediaUrl: null,
    mediaType: null,
    endpoint: url,
    postedAt: postedAtOf(event),
    hashtags: extractHashtags(event),
    metadata: null,
  };
}

/**
 * NIP-B0 omits the scheme for https bookmarks. Only http(s) is accepted:
 * `javascript:`, `nostr:` and relative strings are not pages a browser
 * should navigate to from a search result.
 */
export function normalizeBookmarkUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
