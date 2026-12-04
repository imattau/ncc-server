// NIP-54 wiki articles (kind 30818).
//
// Addressable entries about a subject, identified by a normalized `d` tag.
// Several people may write about the same subject; the store already keys on
// (pubkey, item_id), so each author's version is its own row, exactly like
// NIP-23 articles. `content` is Djot, not Markdown; stripMarkdown is an
// approximation that removes the common syntax rather than a full Djot
// renderer, and it is only used for FTS/snippets -- the UI never renders it.

import { stripMarkdown } from './markdown.js';
import { extractHashtags } from './hashtags.js';
import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_WIKI = 30818;

/** NIP-54's `d` normalization: lowercase, whitespace to `-`, punctuation removed. */
export function normalizeWikiId(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    // Preserve Unicode letters/numbers; drop symbols and punctuation.
    .replace(/[^\p{L}\p{N}\s-]+/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function discoverWikis(pool, relays, onWiki, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'wikis',
    { kinds: [KIND_WIKI] },
    (event) => {
      if (event.tags.find((tag) => tag[0] === 'd')?.[1]) onWiki(event);
    },
    options,
  );
}

/** @param {object} event a kind:30818 event @returns {ResolvedWiki|null} */
export function resolveWiki(event) {
  const sourceId = event.tags.find((tag) => tag[0] === 'd')?.[1];
  const itemId = normalizeWikiId(sourceId);
  if (!itemId) return null;

  const title = str(tag(event, 'title')) ?? itemId;
  const summary = str(tag(event, 'summary'));
  const language = str(tag(event, 'l'));

  return {
    pubkey: event.pubkey,
    itemId,
    kind: 'wiki',
    title,
    description: summary,
    body: stripMarkdown(event.content),
    thumbnailUrl: null,
    mediaUrl: null,
    mediaType: null,
    // A wiki entry's home is a relay coordinate (naddr), not a URL; the UI
    // builds the njump link, same as it does for articles.
    endpoint: null,
    postedAt: postedAtOf(event),
    hashtags: extractHashtags(event),
    metadata: language ? { language } : null,
  };
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
