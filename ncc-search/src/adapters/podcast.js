// NIP-F4 podcast episodes (kind 54).
//
// Episodes are authored by the podcast's own key and carry title, image,
// description, audio URL(s) and Markdown show notes inline. The show-level
// metadata is kind:10154; it is not indexed as a second row here, because one
// result per episode is what a listener searches for (the same stance the
// npack adapter takes on release vs artifact).

import { stripMarkdown } from './markdown.js';
import { extractHashtags } from './hashtags.js';
import { discoverFromRelays } from '../relayDiscovery.js';
import { postedAtOf } from '../postedAt.js';

export const KIND_PODCAST_EPISODE = 54;

export function discoverPodcastEpisodes(pool, relays, onEpisode, options = {}) {
  return discoverFromRelays(pool, relays, 'podcasts', { kinds: [KIND_PODCAST_EPISODE] }, onEpisode, options);
}

/** @param {object} event a kind:54 event @returns {ResolvedPodcastEpisode|null} */
export function resolvePodcastEpisode(event) {
  const title = str(tag(event, 'title'));
  const description = str(tag(event, 'description'));
  if (!title && !description) return null;

  const audio = event.tags.find((entry) => entry[0] === 'audio' && httpUrl(entry[1]));
  return {
    pubkey: event.pubkey,
    // kind:54 is a regular event, so its id is the stable identity.
    itemId: event.id,
    kind: 'podcast-episode',
    title,
    description,
    body: clip(stripMarkdown(event.content), 32_000),
    thumbnailUrl: str(tag(event, 'image')),
    mediaUrl: audio?.[1] ?? null,
    mediaType: audio?.[2] ?? 'audio/mpeg',
    endpoint: null,
    postedAt: postedAtOf(event),
    hashtags: extractHashtags(event),
    metadata: {
      ...(str(tag(event, 'episode')) ? { episode: str(tag(event, 'episode')) } : {}),
      ...(str(tag(event, 'season')) ? { season: str(tag(event, 'season')) } : {}),
    },
  };
}

function clip(value, max) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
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
