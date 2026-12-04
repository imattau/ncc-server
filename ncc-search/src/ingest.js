// Routing for raw relay events that arrive outside a crawl subscription's
// own delivery -- today that means NIP-50 live-search hits.
//
// NIP-50 hits are handed to the same ingest entry point each adapter's
// ambient subscription uses, so they still go through the full
// resolve/fetch/verify pipeline (NCC's `k` pin, nsite's sha256 check) before
// being trusted; nothing here writes a row directly.
//
// Shared because the API and the crawler are separate processes (see
// README.md "Two processes"): the API does the live relay query -- it is a
// read-only operation -- and posts whatever it finds to the crawler's
// POST /internal/ingest, which routes it here. Same function both sides, so
// there is no second, drifting copy of the kind-to-adapter mapping.

import { SERVICE_RECORD_KIND } from './discovery.js';
import { KIND_ROOT_SITE, KIND_NAMED_SITE } from './adapters/nsite.js';
import { KIND_ARTICLE_EVENT } from './adapters/article.js';
import { MEDIA_KINDS } from './adapters/media.js';
import { CALENDAR_KINDS } from './adapters/calendar.js';
import { LIVE_STREAM_KINDS } from './adapters/live.js';
import { APP_KINDS } from './adapters/app.js';
import { COMMUNITY_KINDS } from './adapters/community.js';
import { KIND_WIKI } from './adapters/wiki.js';
import { KIND_LISTING } from './adapters/listing.js';
import { KIND_REPO } from './adapters/repo.js';
import { KIND_BOOKMARK } from './adapters/bookmark.js';
import { KIND_PODCAST_EPISODE } from './adapters/podcast.js';
import { KIND_SNIPPET } from './adapters/snippet.js';
import { KIND_HIGHLIGHT } from './adapters/highlight.js';
import { KIND_GROUP } from './adapters/group.js';

/**
 * @param {{ nccCrawler?: { ingestEvent(event: object): void }|null,
 *           nsiteCrawler?: { ingestEvent(event: object): void }|null,
 *           contentCrawler?: { ingestArticle(event: object): void, ingestMedia(event: object): void, ingestEvent(event: object): void, ingestLiveStream(event: object): void, ingestApp(event: object): void, ingestCommunity(event: object): void }|null }} crawlers
 *   Omit any to leave that kind unrouted (the crawler for it is disabled).
 * @param {object} event a raw Nostr event (kind/pubkey/tags/content)
 * @returns {boolean} true if an adapter accepted the event
 */
export function routeEventToCrawlers(crawlers, event) {
  if (!event || typeof event.kind !== 'number') return false;
  if (event.kind === SERVICE_RECORD_KIND) {
    if (!crawlers.nccCrawler) return false;
    crawlers.nccCrawler.ingestEvent(event);
    return true;
  }
  if (event.kind === KIND_ROOT_SITE || event.kind === KIND_NAMED_SITE) {
    if (!crawlers.nsiteCrawler) return false;
    crawlers.nsiteCrawler.ingestEvent(event);
    return true;
  }
  if (event.kind === KIND_ARTICLE_EVENT) {
    if (!crawlers.contentCrawler) return false;
    crawlers.contentCrawler.ingestArticle(event);
    return true;
  }
  if (MEDIA_KINDS.includes(event.kind)) {
    if (!crawlers.contentCrawler?.ingestMedia) return false;
    crawlers.contentCrawler.ingestMedia(event);
    return true;
  }
  if (CALENDAR_KINDS.includes(event.kind)) {
    if (!crawlers.contentCrawler?.ingestEvent) return false;
    crawlers.contentCrawler.ingestEvent(event);
    return true;
  }
  if (LIVE_STREAM_KINDS.includes(event.kind)) {
    if (!crawlers.contentCrawler?.ingestLiveStream) return false;
    crawlers.contentCrawler.ingestLiveStream(event);
    return true;
  }
  if (APP_KINDS.includes(event.kind)) {
    if (!crawlers.contentCrawler?.ingestApp) return false;
    crawlers.contentCrawler.ingestApp(event);
    return true;
  }
  if (COMMUNITY_KINDS.includes(event.kind)) {
    if (!crawlers.contentCrawler?.ingestCommunity) return false;
    crawlers.contentCrawler.ingestCommunity(event);
    return true;
  }
  if (event.kind === KIND_WIKI) {
    if (!crawlers.contentCrawler?.ingestWiki) return false;
    crawlers.contentCrawler.ingestWiki(event);
    return true;
  }
  if (event.kind === KIND_LISTING) {
    if (!crawlers.contentCrawler?.ingestListing) return false;
    crawlers.contentCrawler.ingestListing(event);
    return true;
  }
  if (event.kind === KIND_REPO) {
    if (!crawlers.contentCrawler?.ingestRepo) return false;
    crawlers.contentCrawler.ingestRepo(event);
    return true;
  }
  if (event.kind === KIND_BOOKMARK) {
    if (!crawlers.contentCrawler?.ingestBookmark) return false;
    crawlers.contentCrawler.ingestBookmark(event);
    return true;
  }
  if (event.kind === KIND_PODCAST_EPISODE) {
    if (!crawlers.contentCrawler?.ingestPodcastEpisode) return false;
    crawlers.contentCrawler.ingestPodcastEpisode(event);
    return true;
  }
  if (event.kind === KIND_SNIPPET) {
    if (!crawlers.contentCrawler?.ingestSnippet) return false;
    crawlers.contentCrawler.ingestSnippet(event);
    return true;
  }
  if (event.kind === KIND_HIGHLIGHT) {
    if (!crawlers.contentCrawler?.ingestHighlight) return false;
    crawlers.contentCrawler.ingestHighlight(event);
    return true;
  }
  if (event.kind === KIND_GROUP) {
    if (!crawlers.contentCrawler?.ingestGroup) return false;
    crawlers.contentCrawler.ingestGroup(event);
    return true;
  }
  return false;
}
