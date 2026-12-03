/**
 * Allowlisted, validated service configuration schema and .env updater for
 * `node-agent` and `sidecar`.
 *
 * Never exposes secrets (NOSTR_SECRET_KEY, NODE_AGENT_TOKEN, etc.) and
 * enforces the exact input constraints expected by each container entrypoint.
 */

const SAFE_TEXT_RE = /^[A-Za-z0-9._ -]{1,64}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const RELAY_LIST_RE = /^wss?:\/\/[^\s,]+(\s*,\s*wss?:\/\/[^\s,]+)*$/i;
const ORIGIN_RE = /^(\*|https?:\/\/[A-Za-z0-9._:-]+)$/;

function validatePositiveIntString(value, field, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${field} must be an integer between ${min} and ${max}`);
  }
  return String(num);
}

function validateBoolString(value, field) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const norm = String(value).trim().toLowerCase();
  if (norm === 'true' || norm === 'false') return norm;
  throw new Error(`${field} must be a boolean`);
}

function validateSafeText(value, field) {
  const str = String(value ?? '').trim();
  if (!SAFE_TEXT_RE.test(str)) {
    throw new Error(`${field} may only contain letters, digits, spaces, dots, underscores, and dashes`);
  }
  return str;
}

function validateRelayList(value, field) {
  const list = Array.isArray(value)
    ? value.map((v) => String(v).trim()).filter(Boolean)
    : String(value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  if (!list.length || list.length > 20) {
    throw new Error(`${field} must contain between 1 and 20 ws:// or wss:// URLs`);
  }
  const joined = list.join(',');
  if (!RELAY_LIST_RE.test(joined)) {
    throw new Error(`${field} must contain only valid ws:// or wss:// relay URLs`);
  }
  return joined;
}

function validateHexPubkeyList(value, field) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  const list = raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  if (list.length > 100) {
    throw new Error(`${field} may contain at most 100 pubkeys`);
  }
  for (const pk of list) {
    if (!HEX_64_RE.test(pk)) {
      throw new Error(`${field} entries must be 64-character hex pubkeys (got '${pk}')`);
    }
  }
  return [...new Set(list)].join(',');
}

function formatCaddyMaxSize(bytesStr) {
  const bytes = Number(bytesStr);
  const mb = Math.max(1, Math.ceil(bytes / (1024 * 1024)));
  return `${mb}MB`;
}

/**
 * Per-service configuration schema.
 * - `file`: 'bundle' (.env) or 'ditto' (DITTO_ENV_FILE)
 * - `recreate`: Compose service names to recreate when changed
 * - `keys`: map of API field -> { envKey, validate, defaultValue }
 */
export const SERVICE_CONFIG_SCHEMAS = Object.freeze({
  blossom: {
    file: 'bundle',
    recreate: ['blossom'],
    keys: {
      maxUploadBytes: {
        envKey: 'BLOSSOM_MAX_UPLOAD_BYTES',
        defaultValue: '104857600',
        validate: (v) => validatePositiveIntString(v, 'maxUploadBytes', 1024, 10 * 1024 * 1024 * 1024),
        sideEffects: (val) => ({
          bundleEnv: { BLOSSOM_BODY_MAX_SIZE: formatCaddyMaxSize(val) },
          recreateExtra: ['caddy'],
        }),
      },
      imageExpiration: {
        envKey: 'BLOSSOM_IMAGE_EXPIRATION',
        defaultValue: '1 month',
        validate: (v) => validateSafeText(v, 'imageExpiration'),
      },
      videoExpiration: {
        envKey: 'BLOSSOM_VIDEO_EXPIRATION',
        defaultValue: '1 week',
        validate: (v) => validateSafeText(v, 'videoExpiration'),
      },
      otherExpiration: {
        envKey: 'BLOSSOM_OTHER_EXPIRATION',
        defaultValue: '1 week',
        validate: (v) => validateSafeText(v, 'otherExpiration'),
      },
      landingTitle: {
        envKey: 'BLOSSOM_LANDING_TITLE',
        defaultValue: 'Blossom',
        validate: (v) => validateSafeText(v, 'landingTitle'),
      },
      allowedPubkeys: {
        envKey: 'BLOSSOM_ALLOWED_PUBKEYS',
        defaultValue: '',
        validate: (v) => validateHexPubkeyList(v, 'allowedPubkeys'),
      },
      mirrorEnabled: {
        envKey: 'BLOSSOM_MIRROR_ENABLED',
        defaultValue: 'true',
        validate: (v) => validateBoolString(v, 'mirrorEnabled'),
      },
      listEnabled: {
        envKey: 'BLOSSOM_LIST_ENABLED',
        defaultValue: 'false',
        validate: (v) => validateBoolString(v, 'listEnabled'),
      },
      mediaEnabled: {
        envKey: 'BLOSSOM_MEDIA_ENABLED',
        defaultValue: 'false',
        validate: (v) => validateBoolString(v, 'mediaEnabled'),
      },
      landingEnabled: {
        envKey: 'BLOSSOM_LANDING_ENABLED',
        defaultValue: 'true',
        validate: (v) => validateBoolString(v, 'landingEnabled'),
      },
      reportEnabled: {
        envKey: 'BLOSSOM_REPORT_ENABLED',
        defaultValue: 'true',
        validate: (v) => validateBoolString(v, 'reportEnabled'),
      },
      removeWhenNoOwners: {
        envKey: 'BLOSSOM_REMOVE_WHEN_NO_OWNERS',
        defaultValue: 'false',
        validate: (v) => validateBoolString(v, 'removeWhenNoOwners'),
      },
    },
  },
  search: {
    file: 'bundle',
    recreate: ['search', 'search-crawler', 'search-ui'],
    keys: {
      relays: {
        envKey: 'SEARCH_RELAYS',
        defaultValue: 'wss://relay.primal.net,wss://relay.damus.io',
        validate: (v) => validateRelayList(v, 'relays'),
        containerEnvKey: 'NCC_SEARCH_RELAYS',
      },
      learnRelays: {
        envKey: 'SEARCH_LEARN_RELAYS',
        defaultValue: 'true',
        validate: (v) => validateBoolString(v, 'learnRelays'),
        containerEnvKey: 'NCC_SEARCH_LEARN_RELAYS',
      },
      dbMaxBytes: {
        envKey: 'SEARCH_DB_MAX_BYTES',
        defaultValue: '',
        validate: (v) => (v === '' || v === null ? '' : validatePositiveIntString(v, 'dbMaxBytes', 10 * 1024 * 1024)),
        containerEnvKey: 'NCC_SEARCH_DB_MAX_BYTES',
      },
      allowClientRelays: {
        envKey: 'SEARCH_ALLOW_CLIENT_RELAYS',
        defaultValue: 'true',
        validate: (v) => validateBoolString(v, 'allowClientRelays'),
        containerEnvKey: 'NCC_SEARCH_ALLOW_CLIENT_RELAYS',
      },
      maxClientRelays: {
        envKey: 'SEARCH_MAX_CLIENT_RELAYS',
        defaultValue: '3',
        validate: (v) => validatePositiveIntString(v, 'maxClientRelays', 1, 10),
        containerEnvKey: 'NCC_SEARCH_MAX_CLIENT_RELAYS',
      },
      corsOrigin: {
        envKey: 'SEARCH_CORS_ORIGIN',
        defaultValue: '',
        validate: (v) => {
          const str = String(v ?? '').trim();
          if (str === '') return '';
          if (!ORIGIN_RE.test(str)) throw new Error('corsOrigin must be empty, *, or an http(s):// origin');
          return str;
        },
        containerEnvKey: 'NCC_SEARCH_CORS_ORIGIN',
      },
    },
  },
  relay: {
    file: 'ditto',
    recreate: ['relay'],
    keys: {
      relayName: {
        envKey: 'RELAY_NAME',
        defaultValue: '',
        validate: (v) => (v === '' ? '' : validateSafeText(v, 'relayName')),
      },
      relayDescription: {
        envKey: 'RELAY_DESCRIPTION',
        defaultValue: '',
        validate: (v) => {
          const str = String(v ?? '').trim();
          if (str.length > 240 || /[\r\n]/.test(str)) {
            throw new Error('relayDescription must be single-line and under 240 characters');
          }
          return str;
        },
      },
      relayContact: {
        envKey: 'RELAY_CONTACT',
        defaultValue: '',
        validate: (v) => {
          const str = String(v ?? '').trim();
          if (str.length > 120 || /[\r\n]/.test(str)) {
            throw new Error('relayContact must be single-line and under 120 characters');
          }
          return str;
        },
      },
    },
  },
});

/**
 * Parse a .env file into a key -> value map (strips surrounding quotes).
 */
export function parseEnvText(text) {
  const map = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

function formatEnvValue(val) {
  const str = String(val);
  if (str === '' || /[\s#"'$]/.test(str)) {
    return `"${str.replace(/"/g, '\\"')}"`;
  }
  return str;
}

/**
 * Update only specified keys in a .env text while preserving comments and order.
 */
export function updateEnvText(text, updates) {
  const lines = String(text || '').split(/\r?\n/);
  const remaining = { ...updates };
  const out = lines.map((rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) return rawLine;
    const eq = rawLine.indexOf('=');
    if (eq <= 0) return rawLine;
    const key = rawLine.slice(0, eq).trim();
    if (!Object.prototype.hasOwnProperty.call(remaining, key)) return rawLine;
    const nextVal = formatEnvValue(remaining[key]);
    delete remaining[key];
    return `${key}=${nextVal}`;
  });

  for (const [key, val] of Object.entries(remaining)) {
    out.push(`${key}=${formatEnvValue(val)}`);
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * Extract only allowlisted non-secret config fields for a service.
 */
export function readAllowedServiceConfig(serviceId, envMap) {
  const schema = SERVICE_CONFIG_SCHEMAS[serviceId];
  if (!schema) return null;

  const settings = {};
  for (const [field, spec] of Object.entries(schema.keys)) {
    settings[field] = Object.prototype.hasOwnProperty.call(envMap, spec.envKey)
      ? envMap[spec.envKey]
      : spec.defaultValue;
  }
  return { serviceId, settings };
}

/**
 * Validate and plan updates for a service configuration patch.
 */
export function planServiceConfigUpdate(serviceId, patch) {
  const schema = SERVICE_CONFIG_SCHEMAS[serviceId];
  if (!schema) {
    throw new Error(`Configuration editing is not supported for service '${serviceId}'`);
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Request body must be a JSON object of settings');
  }

  const envUpdates = {};
  const containerEnvByService = {};
  const recreate = new Set(schema.recreate);
  const changedFields = [];

  for (const [field, rawValue] of Object.entries(patch)) {
    const spec = schema.keys[field];
    if (!spec) {
      throw new Error(`Setting '${field}' is not editable for service '${serviceId}'`);
    }
    const validated = spec.validate(rawValue);
    envUpdates[spec.envKey] = validated;
    changedFields.push(field);

    const targetEnvKey = spec.containerEnvKey || spec.envKey;
    for (const svc of schema.recreate) {
      containerEnvByService[svc] = { ...(containerEnvByService[svc] || {}), [targetEnvKey]: validated };
    }

    if (typeof spec.sideEffects === 'function') {
      const fx = spec.sideEffects(validated);
      if (fx?.bundleEnv) {
        Object.assign(envUpdates, fx.bundleEnv);
        for (const extraSvc of fx.recreateExtra || []) {
          recreate.add(extraSvc);
          containerEnvByService[extraSvc] = {
            ...(containerEnvByService[extraSvc] || {}),
            ...fx.bundleEnv,
          };
        }
      }
    }
  }

  if (!changedFields.length) {
    throw new Error('Provide at least one setting to update');
  }

  return {
    file: schema.file,
    envUpdates,
    recreateServices: [...recreate],
    containerEnvByService,
    changedFields,
  };
}
