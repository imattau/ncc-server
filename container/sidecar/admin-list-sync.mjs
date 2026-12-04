/**
 * Publish the NCC node admin list to Blossom's admin console.
 *
 * The sidecar owns the admin list and serves it on host loopback at
 * `/api/admins`. Blossom runs in a bridge container and cannot reach that
 * loopback listener, so the node-agent (which uses host networking) polls the
 * sidecar and writes a small JSON snapshot to a directory mounted read-only
 * into Blossom as `/run/ncc`.
 *
 * The write is atomic and skipped when the list is unchanged, so Blossom's
 * mtime-based reload only fires on a real change. A failed fetch leaves the
 * previous snapshot in place: a sidecar restart must not lock every admin out.
 */

import fs from 'node:fs';
import path from 'node:path';

const HEX_64_RE = /^[0-9a-f]{64}$/i;
const DEFAULT_TIMEOUT_MS = 5_000;
const MIN_INTERVAL_MS = 5_000;

/** Extract and normalize lowercase hex pubkeys from the sidecar response. */
export function normalizeAdminPubkeys(payload) {
  const entries = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.admins)
    ? payload.admins
    : [];
  const pubkeys = new Set();
  for (const entry of entries) {
    const value = typeof entry === 'string' ? entry : entry?.pubkey;
    if (typeof value !== 'string') continue;
    const normalized = value.trim().toLowerCase();
    if (HEX_64_RE.test(normalized)) pubkeys.add(normalized);
  }
  return [...pubkeys].sort();
}

/** Serialize the snapshot Blossom's `dashboard.adminsFile` expects. */
export function renderAdminList(pubkeys, updatedAt = new Date().toISOString()) {
  return `${JSON.stringify({ admins: pubkeys, updatedAt }, null, 2)}\n`;
}

/**
 * Write the snapshot atomically. Returns true when the file changed.
 * The file is world-readable because Blossom runs as an unprivileged user.
 */
export function writeAdminList(filePath, pubkeys) {
  const normalized = normalizeAdminPubkeys(pubkeys);
  try {
    const existing = normalizeAdminPubkeys(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    if (existing.length === normalized.length && existing.every((key, index) => key === normalized[index])) {
      return false;
    }
  } catch {
    // Missing or unreadable: fall through and write a fresh snapshot.
  }
  const content = renderAdminList(normalized);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o755 });
  const temporary = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o644 });
  fs.renameSync(temporary, filePath);
  return true;
}

async function fetchAdminList(url, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return normalizeAdminPubkeys(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch once and write the snapshot. Exported for tests. */
export async function syncAdminList({ url, filePath, fetchImpl = fetch, timeoutMs }) {
  const pubkeys = await fetchAdminList(url, fetchImpl, timeoutMs);
  return { pubkeys, changed: writeAdminList(filePath, pubkeys) };
}

/**
 * Start the polling loop. Returns `{ stop, tick }`.
 * `tick` never rejects; failures are logged once per distinct message.
 */
export function startAdminListSync({
  url,
  filePath,
  intervalMs = 30_000,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  let stopped = false;
  let timer = null;
  let lastError = '';
  const delay = Number.isFinite(intervalMs) ? Math.max(MIN_INTERVAL_MS, intervalMs) : 30_000;

  async function tick() {
    try {
      const result = await syncAdminList({ url, filePath, fetchImpl });
      if (result.changed) {
        logger.log(`[node-agent] admin list synced (${result.pubkeys.length} keys)`);
      }
      lastError = '';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) {
        logger.warn(`[node-agent] admin list sync failed: ${message}`);
        lastError = message;
      }
    } finally {
      if (!stopped) {
        timer = setTimeout(tick, delay);
        timer.unref?.();
      }
    }
  }

  timer = setTimeout(tick, 0);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    tick,
  };
}
