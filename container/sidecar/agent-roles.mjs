/**
 * Role-scoped authorization, cooldowns, and log sanitization for AI agents
 * authenticating to the NCC sidecar via NIP-98.
 *
 * Kept pure (no DB or Fastify imports) so it can be unit-tested directly
 * alongside node-agent.mjs and imported by the sidecar patches from /app/.
 */

export const VALID_ROLES = Object.freeze(['admin', 'agent:diagnose', 'agent:remediate', 'agent:configure']);

const ROLE_RANK = Object.freeze({
  'agent:diagnose': 1,
  'agent:remediate': 2,
  'agent:configure': 3,
  admin: 4,
});

export const DEFAULT_RESTART_COOLDOWN_MS = 5 * 60 * 1000;
export const AGENT_MAX_LOG_LINES = 200;
export const AGENT_MAX_LOG_BYTES = 32 * 1024;

const ANSI_PATTERN = /\x1b\[[0-9;]*[A-Za-z]/g;
const CONTROL_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const NSEC_PATTERN = /\bnsec1[023456789acdefghjklmnpqrstuvwxyz]{20,}\b/gi;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const ENV_SECRET_PATTERN = /\b(NODE_AGENT_TOKEN|NCC_AGENT_TOKEN|NCC_AGENT_NSEC|PRIVATE_KEY|SECRET_KEY|PASSWORD)\s*=\s*\S+/gi;

/**
 * Normalize a stored or requested role string. Returns null for unknown roles.
 */
export function normalizeRole(value, fallback = 'admin') {
  if (value === undefined || value === null || value === '') return fallback;
  const trimmed = String(value).trim();
  return VALID_ROLES.includes(trimmed) ? trimmed : null;
}

/**
 * Resolve a pubkey's role from the `admin_roles` config map.
 */
export function resolveRole(pubkey, rolesMap) {
  if (!pubkey || !rolesMap || typeof rolesMap !== 'object') return 'admin';
  return normalizeRole(rolesMap[String(pubkey).toLowerCase()], 'admin') || 'admin';
}

/**
 * Check whether callerRole satisfies requiredRole in the hierarchy:
 * admin > agent:remediate > agent:diagnose.
 */
export function hasRequiredRole(callerRole, requiredRole) {
  const callerRank = ROLE_RANK[normalizeRole(callerRole, null)] || 0;
  const requiredRank = ROLE_RANK[normalizeRole(requiredRole, null)] || ROLE_RANK.admin;
  return callerRank >= requiredRank;
}

/**
 * Capability flags for a resolved role string (returned by GET /ncc-api/whoami).
 */
export function capabilitiesForRole(role) {
  const normalized = normalizeRole(role, 'admin') || 'admin';
  return {
    role: normalized,
    capabilities: {
      diagnose: hasRequiredRole(normalized, 'agent:diagnose'),
      remediate: hasRequiredRole(normalized, 'agent:remediate'),
      configure: hasRequiredRole(normalized, 'agent:configure'),
      admin: hasRequiredRole(normalized, 'admin'),
    },
  };
}

/**
 * True only for full human admin keys (excludes agent:* keys).
 */
export function isHumanAdmin(entry, rolesMap) {
  if (!entry || !entry.pubkey) return false;
  if (entry.role !== undefined) return normalizeRole(entry.role, 'admin') === 'admin';
  return resolveRole(entry.pubkey, rolesMap) === 'admin';
}

/**
 * Map a `/ncc-api/*` HTTP method + URL path to the minimum required role.
 * Defaults to `'admin'` (fail-closed) for any unrecognized or Tier 2 route.
 */
export function requiredRoleForPanelRoute(method, rawUrl) {
  const verb = String(method || 'GET').toUpperCase();
  const path = String(rawUrl || '').split('?')[0].replace(/\/+$/, '') || '/';

  if (verb === 'GET') {
    if (
      path === '/ncc-api/services'
      || path === '/ncc-api/metrics'
      || path === '/ncc-api/records'
      || path === '/ncc-api/images'
      || path === '/ncc-api/images/prune'
      || path === '/ncc-api/images/progress'
      || path === '/ncc-api/upgrade'
      || path === '/ncc-api/upgrade/status'
      || path === '/ncc-api/settings'
      || path === '/ncc-api/catalogue'
      || path === '/ncc-api/catalogue/service'
      || path === '/ncc-api/whoami'
      || path === '/ncc-api/audit'
      || path === '/ncc-api/escalations'
      || /^\/ncc-api\/services\/[^/]+\/logs$/.test(path)
      || /^\/ncc-api\/services\/[^/]+\/telemetry$/.test(path)
      || /^\/ncc-api\/services\/[^/]+\/config$/.test(path)
      || /^\/ncc-api\/catalogue\/icon\/[^/]+$/.test(path)
    ) {
      return 'agent:diagnose';
    }
    return 'admin';
  }

  if (verb === 'PUT') {
    if (/^\/ncc-api\/services\/[^/]+\/config$/.test(path)) {
      return 'agent:configure';
    }
    return 'admin';
  }

  if (verb === 'POST') {
    if (path === '/ncc-api/escalations') {
      return 'agent:diagnose';
    }
    if (
      /^\/ncc-api\/services\/[^/]+\/restart$/.test(path)
      || /^\/ncc-api\/services\/[^/]+\/republish$/.test(path)
      || path === '/ncc-api/images/prune'
    ) {
      return 'agent:remediate';
    }
    return 'admin';
  }

  // PUT, DELETE, PATCH, etc. (admins, identity, visibility, domain, settings, trust)
  return 'admin';
}

/**
 * Per-service restart cooldown tracker for non-admin agent callers.
 */
export function createRestartCooldownTracker(cooldownMs = DEFAULT_RESTART_COOLDOWN_MS) {
  const lastRestartAt = new Map();

  const remainingSeconds = (serviceId, nowMs = Date.now()) => {
    const key = String(serviceId || '').trim();
    const prev = lastRestartAt.get(key);
    if (typeof prev !== 'number') return 0;
    const elapsed = nowMs - prev;
    if (elapsed >= cooldownMs) return 0;
    return Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
  };

  return {
    remainingSeconds,
    checkAndRecord(serviceId, nowMs = Date.now()) {
      const key = String(serviceId || '').trim();
      const rem = remainingSeconds(key, nowMs);
      if (rem > 0) {
        return { allowed: false, retryAfterSeconds: rem };
      }
      lastRestartAt.set(key, nowMs);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

/**
 * Redact secrets and control characters from a single log line.
 */
export function sanitizeLogText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(ANSI_PATTERN, '')
    .replace(CONTROL_PATTERN, '')
    .replace(NSEC_PATTERN, '[REDACTED_NSEC]')
    .replace(BEARER_PATTERN, '$1[REDACTED_TOKEN]')
    .replace(ENV_SECRET_PATTERN, '$1=[REDACTED]');
}

/**
 * Sanitize and bound `/ncc-api/services/:id/logs` payloads for agent callers.
 */
export function sanitizeLogsPayload(payload, maxLines = AGENT_MAX_LOG_LINES, maxBytes = AGENT_MAX_LOG_BYTES) {
  if (!payload || typeof payload !== 'object') return payload;

  const capArray = (items, formatter) => {
    if (!Array.isArray(items)) return items;
    const sliced = items.slice(-maxLines);
    const out = [];
    let bytes = 0;
    for (const item of sliced) {
      const formatted = formatter(item);
      const size = Buffer.byteLength(JSON.stringify(formatted), 'utf8');
      if (bytes + size > maxBytes && out.length > 0) break;
      bytes += size;
      out.push(formatted);
    }
    return out;
  };

  return {
    ...payload,
    sanitizedForAgent: true,
    nodeLogs: capArray(payload.nodeLogs, (entry) => (
      typeof entry === 'string'
        ? sanitizeLogText(entry)
        : { ...entry, message: sanitizeLogText(entry?.message || '') }
    )),
    containerLogs: capArray(payload.containerLogs, (entry) => (
      typeof entry === 'string'
        ? sanitizeLogText(entry)
        : { ...entry, line: sanitizeLogText(entry?.line ?? entry?.message ?? '') }
    )),
  };
}
