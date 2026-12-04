import 'dotenv/config';

function listEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  relays: listEnv('NCC_SEARCH_RELAYS', [
    'wss://relay.primal.net',
    'wss://relay.damus.io',
  ]),
  // A crawler is flagged `incomplete` (the UI's "results may be incomplete"
  // banner) only when no relay is connected or it has not synced within this
  // many ms. A single dead relay among several is diagnostic only.
  crawlStaleMs: Number(process.env.NCC_SEARCH_CRAWL_STALE_MS || 6 * 60 * 60_000),
  dbPath: process.env.NCC_SEARCH_DB_PATH || './data/ncc-search.db',
  // A disk-space ceiling for the index (store.js's `pruneToFit`), in bytes.
  // 0/unset (the default) means unbounded, unchanged from before this
  // existed -- the operator opts in by setting a byte count, e.g.
  // `500000000` for ~500MB. Enforced on a timer in index.js by evicting the
  // least-recently-resolved rows (LRU) first.
  dbMaxBytes: Number(process.env.NCC_SEARCH_DB_MAX_BYTES || 0),
  httpHost: process.env.NCC_SEARCH_HTTP_HOST || '127.0.0.1',
  httpPort: Number(process.env.NCC_SEARCH_HTTP_PORT || 7780),
  // The crawler process's private listener (src/internal.js): the API reads
  // crawl health from it and forwards NIP-50 discoveries to it. Never
  // published -- see compose.yaml, which gives the crawler container no
  // `ports:` at all.
  internalHost: process.env.NCC_SEARCH_INTERNAL_HOST || '127.0.0.1',
  internalPort: Number(process.env.NCC_SEARCH_INTERNAL_PORT || 7781),
  // Where the API process (src/api.js) finds that listener. Unset means the
  // two entrypoints are running on the same host (systemd split, dev); the
  // compose stack overrides it with the crawler service name.
  crawlerUrl: process.env.NCC_SEARCH_CRAWLER_URL || `http://127.0.0.1:${Number(process.env.NCC_SEARCH_INTERNAL_PORT || 7781)}`,
  torSocks: process.env.NCC_SEARCH_TOR_SOCKS || 'socks5h://127.0.0.1:9050',
  trustedCAPubkeys: listEnv('NCC_SEARCH_TRUSTED_CA_PUBKEYS', []),
  tickIntervalMs: Number(process.env.NCC_SEARCH_TICK_MS || 15000),
  fetchTimeoutMs: Number(process.env.NCC_SEARCH_FETCH_TIMEOUT_MS || 10000),
  fetchMaxBytes: Number(process.env.NCC_SEARCH_FETCH_MAX_BYTES || 1_000_000),
  enableNsite: process.env.NCC_SEARCH_ENABLE_NSITE !== 'false',
  // Also discover NIP-23 articles and NIP-68/71 pictures/videos. Unlike
  // nsite/NCC-02, these need no fetch/verify step at all (the indexable
  // content is already inline in the event), so there's no reachability or
  // integrity check to disable independently -- one flag covers all three.
  enableContent: process.env.NCC_SEARCH_ENABLE_CONTENT !== 'false',
  // Also discover NIP-52 calendar events (kinds 31922/31923). No fetch/verify
  // step; the event carries the title, summary, date and location.
  enableEvents: process.env.NCC_SEARCH_ENABLE_EVENTS !== 'false',
  // Also discover NIP-53 live streaming events (kind 30311). Addressable and
  // updated while live, so the ambient subscription keeps the row current.
  enableLive: process.env.NCC_SEARCH_ENABLE_LIVE !== 'false',
  // Also discover kind:0 Nostr profiles, surfaced in ui/'s dedicated
  // "Profiles" grid tab. No fetch/verify step either (see
  // adapters/profile.js); only the NIP-05 enrichment pass costs anything
  // extra, same as nsite/article/media already pay.
  enableProfiles: process.env.NCC_SEARCH_ENABLE_PROFILES !== 'false',
  // Also discover npack (github.com/imattau/npack) package releases
  // (kind:9900 + their kind:1063 NIP-94 artifact metadata). See
  // adapters/npack.js.
  enableNpack: process.env.NCC_SEARCH_ENABLE_NPACK !== 'false',
  // Also discover NIP-72 community definitions (kind:34550). A community has
  // no web endpoint of its own, so this kind is indexed as a relay-native
  // listing. See adapters/community.js.
  enableCommunities: process.env.NCC_SEARCH_ENABLE_COMMUNITIES !== 'false',
  // Also discover NIP-82 (draft "Zapstore spec") software applications
  // (kind:32267). Apps are normally carried by a store's catalog relay rather
  // than a general-purpose one, so appRelays is added to the configured
  // relays for this subscription only. See adapters/app.js.
  enableApps: process.env.NCC_SEARCH_ENABLE_APPS !== 'false',
  appRelays: listEnv('NCC_SEARCH_APP_RELAYS', ['wss://relay.zapstore.dev']),
  // NIP-54 wiki articles, NIP-99 classified listings, NIP-34 repository
  // announcements and NIP-B0 bookmarks. All are relay-native (no fetch step)
  // and low-volume relative to articles/media, so they share the content
  // crawler with individual kill switches for operators who do not want a
  // marketplace or link directory in their index.
  enableWiki: process.env.NCC_SEARCH_ENABLE_WIKI !== 'false',
  enableListings: process.env.NCC_SEARCH_ENABLE_LISTINGS !== 'false',
  enableRepos: process.env.NCC_SEARCH_ENABLE_REPOS !== 'false',
  enableBookmarks: process.env.NCC_SEARCH_ENABLE_BOOKMARKS !== 'false',
  // Tier-2 relay-native kinds: NIP-F4 episodes (54), NIP-C0 snippets (1337),
  // NIP-84 highlights (9802) and NIP-29 group metadata (39000).
  enablePodcasts: process.env.NCC_SEARCH_ENABLE_PODCASTS !== 'false',
  enableSnippets: process.env.NCC_SEARCH_ENABLE_SNIPPETS !== 'false',
  enableHighlights: process.env.NCC_SEARCH_ENABLE_HIGHLIGHTS !== 'false',
  enableGroups: process.env.NCC_SEARCH_ENABLE_GROUPS !== 'false',
  // Learn additional crawl relays from NIP-65 lists published by authors
  // already present in the index. Configured relays remain the bootstrap set.
  learnRelays: process.env.NCC_SEARCH_LEARN_RELAYS !== 'false',
  // Live-query configured relays that advertise NIP-50 at search time, in
  // addition to serving from the local index. On by default like nsite:
  // if none of the configured relays support it (the common case today),
  // this costs one cached NIP-11 probe per relay and nothing per search.
  enableNip50: process.env.NCC_SEARCH_ENABLE_NIP50 !== 'false',
  // Let an /search request supply its own public relays for the live NIP-50
  // fan-out (the UI's "use my NIP-65 relay list" setting). Those relays are
  // validated, capped, used read-only for live hits, and never ingested into
  // the index. Disable to keep the API talking only to NCC_SEARCH_RELAYS.
  allowClientRelays: process.env.NCC_SEARCH_ALLOW_CLIENT_RELAYS !== 'false',
  maxClientRelays: Number(process.env.NCC_SEARCH_MAX_CLIENT_RELAYS || 3),
  // Passed straight to @fastify/cors's `origin` option. `true` (default)
  // reflects whatever Origin the browser sends -- fine for this
  // unauthenticated, read-only search API (see server.js). Set to a
  // specific origin string (or comma-separated list) to restrict it once
  // ui/ has a fixed deployed origin.
  corsOrigin: process.env.NCC_SEARCH_CORS_ORIGIN
    ? listEnv('NCC_SEARCH_CORS_ORIGIN', [])
    : true,
};
