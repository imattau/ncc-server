// NIP-C0 code snippets (kind 1337).
//
// A regular event, so the event id is the identity. `content` is the code
// itself; `name`/`description`/`l`/`extension` are the searchable metadata.
// The code is stored as body text for FTS and snippets, not rendered as
// HTML anywhere.

import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_SNIPPET = 1337;

export function discoverSnippets(pool, relays, onSnippet, options = {}) {
  return discoverFromRelays(pool, relays, 'snippets', { kinds: [KIND_SNIPPET] }, onSnippet, options);
}

/** @param {object} event a kind:1337 event @returns {ResolvedSnippet|null} */
export function resolveSnippet(event) {
  const name = str(tag(event, 'name'));
  const description = str(tag(event, 'description'));
  const code = typeof event.content === 'string' ? event.content : '';
  if (!name && !description && !code.trim()) return null;

  const language = str(tag(event, 'l')) ?? str(tag(event, 'extension'));
  return {
    pubkey: event.pubkey,
    itemId: event.id,
    kind: 'snippet',
    title: name ?? description ?? 'Code snippet',
    description,
    body: clip(code, 32_000),
    thumbnailUrl: null,
    mediaUrl: null,
    mediaType: null,
    // A snippet is a relay event, not a page; the UI can show it in a dialog.
    endpoint: null,
    postedAt: postedAtOf(event),
    hashtags: null,
    metadata: {
      ...(language ? { language } : {}),
      ...(str(tag(event, 'extension')) ? { extension: str(tag(event, 'extension')) } : {}),
      ...(str(tag(event, 'license')) ? { license: str(tag(event, 'license')) } : {}),
    },
  };
}

function clip(value, max) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
