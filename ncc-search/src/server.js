// Minimal HTTP API. Same framework (Fastify) as the ncc-sidecar admin UI, so
// this process fits the rest of the stack rather than introducing a second
// web framework. Intended to sit behind Caddy on a separate path/port, same
// pattern as every other service in this repo.

import Fastify from 'fastify';
import cors from '@fastify/cors';

import { parseClientRelays } from './clientRelays.js';

// The orders GET /search accepts for `?sort=`. Mirrors store.search's
// SORT_ORDERS keys; anything else is treated as relevance.
const SORT_VALUES = new Set(['relevance', 'newest', 'oldest', 'title', 'title-desc']);

// Row kinds are adapter names (`article`, `nsite-root`, `wiki`, ...), not
// event kinds. Only a conservative shape reaches SQL; the values are
// parameterized anyway, but a bounded vocabulary keeps a malformed filter
// from turning into a full-table "no matches" request.
const ROW_KIND_RE = /^[a-z][a-z0-9-]{0,40}$/;

function parseKindFilter(value) {
  if (!value) return undefined;
  const kinds = [...new Set(String(value).split(',').map((part) => part.trim()).filter(Boolean))]
    .filter((kind) => ROW_KIND_RE.test(kind))
    .slice(0, 30);
  return kinds.length ? kinds : undefined;
}

function parseAuthorFilter(value) {
  const author = String(value ?? '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(author) ? author : null;
}

/**
 * @param {ReturnType<typeof import('./store.js').openStore>} store
 * @param {import('./adapters/nip50.js').Nip50Adapter} [nip50Adapter] optional
 *   -- omit to run index-only, e.g. in tests or with NIP-50 disabled.
 * @param {{ corsOrigin?: string | boolean, crawlMonitor?: { snapshot: () => object },
 *           relayLearning?: { snapshot: () => object },
 *           allowClientRelays?: boolean, maxClientRelays?: number,
 *           statusSource?: () => Promise<{ crawlers?: object, relayLearning?: object }|null> }} [options]
 *   `corsOrigin` defaults to `true` (reflect any request origin). This is a
 *   public, read-only, unauthenticated search API -- no cookies, no
 *   credentials -- so a permissive default is the same risk profile as a
 *   regular web search engine's API, not an open CORS misconfiguration on
 *   something that carries auth. Without CORS enabled at all, the `ui/`
 *   frontend (served from its own origin/port in dev, and often its own
 *   subdomain behind Caddy in production -- see ui/README.md) cannot call
 *   this endpoint from the browser; this was caught live while standing up
 *   the UI for the first time (`fetch` failing with no CORS headers set).
 *   `statusSource` is how the split deployment supplies crawl/relay health:
 *   those snapshots are in-memory state owned by the crawler process (see
 *   src/index.js and src/internal.js), so the API fetches them instead of
 *   reading them. `crawlMonitor`/`relayLearning` remain for embedded use and
 *   tests, where both halves live in one process.
 */
export function createServer(store, nip50Adapter = null, options = {}) {
  const app = Fastify({ logger: false });
  app.register(cors, { origin: options.corsOrigin ?? true });

  app.get('/health', async () => ({ ok: true }));

  app.get('/status', async () => {
    const remote = options.statusSource ? await options.statusSource() : null;
    const crawlers = remote?.crawlers ?? options.crawlMonitor?.snapshot?.() ?? {};
    const relayLearning = remote?.relayLearning ?? options.relayLearning?.snapshot?.() ?? { enabled: false };
    return {
      ok: true,
      checkedAt: Date.now(),
      index: store.getStatus?.() ?? null,
      crawlers,
      relayLearning,
      // Distinguish "no crawlers configured" from "crawler process not
      // reachable right now" -- the UI's "results may be incomplete" notice
      // keys off the per-source `incomplete` flag, which is unknown (not
      // false) while the crawler is restarting.
      crawlersUnavailable: Boolean(options.statusSource) && remote == null,
    };
  });

  app.get('/search', async (req, reply) => {
    const q = (req.query.q || '').trim();
    if (!q) return reply.code(400).send({ error: 'missing q' });
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    // An unknown/absent sort falls back to relevance rather than erroring: a
    // search that still returns the right rows in the default order is a
    // better answer to a stale client than a 400. See store.search's
    // SORT_ORDERS for what each value means.
    const sort = SORT_VALUES.has(String(req.query.sort)) ? String(req.query.sort) : 'relevance';
    const filters = {};
    const kinds = parseKindFilter(req.query.kind);
    if (kinds) filters.kinds = kinds;
    const author = parseAuthorFilter(req.query.author);
    if (author) filters.author = author;

    // Fetch one extra row to know whether another page exists, without a
    // separate COUNT(*) query -- then trim it back off before returning.
    const indexRows = store.search(q, limit + 1, offset, sort, filters);
    const hasMore = indexRows.length > limit;
    const indexResults = indexRows.slice(0, limit).map((r) => ({ ...r, source: 'index' }));
    // Counts drive the tab bar. Only page 1 needs them; later pages reuse
    // the same numbers and a second GROUP BY on every "Load more" would be
    // wasted work. The first page of an unfiltered search is exactly where
    // the numbers used to be wrong (they counted only loaded rows).
    const counts = offset === 0 && typeof store.countByKind === 'function'
      ? store.countByKind(q, filters.author ? { author: filters.author } : {})
      : undefined;
    const allowedHit = (hit) => (!filters.kinds || filters.kinds.includes(hit.kind))
      && (!filters.author || hit.pubkey === filters.author);

    // Live NIP-50 results supplement the verified index; they never
    // replace it, and are only shown for a pubkey/item not already in it --
    // the index result is the one that passed resolve/fetch/verify, so it
    // always wins when both exist. Only fetched on the first page: a live
    // relay search has no stable offset/cursor of its own, so paging it
    // would either repeat the same hits on every page or silently drop
    // some -- the index (which does support offset) carries pagination
    // from page 2 on. They are also only mixed in for relevance order: a
    // relay search has no ordering this backend can merge into "newest" or
    // "A-Z" without making the first page look like the sort was ignored.
    let liveHits = [];
    if (nip50Adapter && req.query.live !== 'false' && offset === 0 && sort === 'relevance') {
      const seen = new Set(indexResults.map((r) => `${r.pubkey}\u0000${r.itemId}`));
      const extraRelays = options.allowClientRelays === false
        ? []
        : parseClientRelays(req.query.relays, { max: options.maxClientRelays ?? 3 });
      const found = await nip50Adapter.search(q, { limit, extraRelays });
      // Dedupe against each other too, not just against the index: two
      // relays can each serve a different event id for the same
      // (pubkey, itemId) coordinate (e.g. after the author republished an
      // addressable record and relays disagree on which copy they have),
      // and querySync's own id-based dedup (nostr-tools) wouldn't catch
      // that since the ids genuinely differ. First one seen wins.
      for (const hit of found) {
        if (!allowedHit(hit)) continue;
        const key = `${hit.pubkey}\u0000${hit.itemId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        liveHits.push(hit);
      }
    }

    return {
      query: q,
      sort,
      results: [...indexResults, ...liveHits],
      hasMore,
      ...(counts ? { counts } : {}),
    };
  });

  // The profile preview's data: the profile row plus the author's per-kind
  // counts and most recent indexed items. Read-only, like every other route
  // here. Hex is required because the UI already holds the pubkey from a
  // result; accepting npub as well would be a convenience with no caller.
  app.get('/author/:pubkey', async (req, reply) => {
    const pubkey = String(req.params.pubkey ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pubkey)) {
      return reply.code(400).send({ error: 'expected a 64-character hex pubkey' });
    }
    const author = store.getAuthor(pubkey);
    if (!author) return reply.code(404).send({ error: 'not found' });
    return author;
  });

  // :itemId is an NCC-02 `d` tag, an nsite `d` tag, or `_root` for a root site.
  app.get('/services/:pubkey/:itemId', async (req, reply) => {
    const item = store.getService(req.params.pubkey, req.params.itemId);
    if (!item) return reply.code(404).send({ error: 'not found' });
    return item;
  });

  return app;
}
