// NIP-99 classified listings (kind 30402).
//
// Same shape as a NIP-23 article: addressable `d`, Markdown content, and a
// title/summary. The structured fields (price, location, status) are exposed
// so the result row can show what is being sold without opening anything.
// kind 30403 is the draft/inactive counterpart and is deliberately not
// indexed, mirroring how NIP-23's 30024 drafts are handled.

import { stripMarkdown } from './markdown.js';
import { extractHashtags } from './hashtags.js';
import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_LISTING = 30402;

export function discoverListings(pool, relays, onListing, options = {}) {
  return discoverFromRelays(
    pool,
    relays,
    'listings',
    { kinds: [KIND_LISTING] },
    (event) => {
      if (event.tags.find((tag) => tag[0] === 'd')?.[1]) onListing(event);
    },
    options,
  );
}

/** @param {object} event a kind:30402 event @returns {ResolvedListing|null} */
export function resolveListing(event) {
  const itemId = str(tag(event, 'd'));
  if (!itemId) return null;

  const title = str(tag(event, 'title'));
  const summary = str(tag(event, 'summary'));
  const location = event.tags
    .filter((entry) => entry[0] === 'location' && str(entry[1]))
    .map((entry) => entry[1].trim())
    .join(', ') || null;
  const status = str(tag(event, 'status'))?.toLowerCase() ?? null;

  const priceTag = event.tags.find((entry) => entry[0] === 'price' && entry[1]);
  const price = priceTag
    ? {
        amount: priceTag[1] ?? null,
        currency: priceTag[2] ?? null,
        frequency: priceTag[3] ?? null,
      }
    : null;

  return {
    pubkey: event.pubkey,
    itemId,
    kind: 'listing',
    title,
    description: summary,
    body: stripMarkdown(event.content),
    thumbnailUrl: str(tag(event, 'image')),
    mediaUrl: null,
    mediaType: null,
    // NIP-99 defines no canonical web URL for a listing. The row links to
    // its author's profile instead (the UI can open the profile preview).
    endpoint: null,
    postedAt: postedAtOf(event),
    hashtags: extractHashtags(event),
    location,
    metadata: {
      ...(price ? { price } : {}),
      ...(status ? { status } : {}),
    },
  };
}

function tag(event, name) {
  return event.tags.find((entry) => entry[0] === name)?.[1] ?? null;
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
