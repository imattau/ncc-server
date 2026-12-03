import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRestartCooldownTracker,
  hasRequiredRole,
  isHumanAdmin,
  normalizeRole,
  requiredRoleForPanelRoute,
  resolveRole,
  sanitizeLogsPayload,
  sanitizeLogText,
} from '../agent-roles.mjs';

test('normalizeRole and resolveRole handle defaults and invalid values', () => {
  assert.equal(normalizeRole(undefined), 'admin');
  assert.equal(normalizeRole(''), 'admin');
  assert.equal(normalizeRole('agent:diagnose'), 'agent:diagnose');
  assert.equal(normalizeRole('agent:remediate'), 'agent:remediate');
  assert.equal(normalizeRole('superuser'), null);

  const map = { aaaa: 'agent:diagnose', bbbb: 'agent:remediate' };
  assert.equal(resolveRole('AAAA', map), 'agent:diagnose');
  assert.equal(resolveRole('cccc', map), 'admin');
  assert.equal(isHumanAdmin({ pubkey: 'aaaa' }, map), false);
  assert.equal(isHumanAdmin({ pubkey: 'cccc' }, map), true);
});

test('hasRequiredRole enforces hierarchy admin > agent:remediate > agent:diagnose', () => {
  assert.equal(hasRequiredRole('admin', 'agent:diagnose'), true);
  assert.equal(hasRequiredRole('admin', 'agent:remediate'), true);
  assert.equal(hasRequiredRole('admin', 'admin'), true);

  assert.equal(hasRequiredRole('agent:remediate', 'agent:diagnose'), true);
  assert.equal(hasRequiredRole('agent:remediate', 'agent:remediate'), true);
  assert.equal(hasRequiredRole('agent:remediate', 'admin'), false);

  assert.equal(hasRequiredRole('agent:diagnose', 'agent:diagnose'), true);
  assert.equal(hasRequiredRole('agent:diagnose', 'agent:remediate'), false);
  assert.equal(hasRequiredRole('agent:diagnose', 'agent:configure'), false);
  assert.equal(hasRequiredRole('agent:diagnose', 'admin'), false);

  assert.equal(hasRequiredRole('agent:configure', 'agent:remediate'), true);
  assert.equal(hasRequiredRole('agent:configure', 'agent:configure'), true);
  assert.equal(hasRequiredRole('agent:configure', 'admin'), false);
});

test('requiredRoleForPanelRoute maps Tier 0, Tier 1, and Tier 2 routes safely', () => {
  // Tier 0
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/services'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/services/relay/logs?limit=50'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/services/relay/telemetry'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/services/blossom/config'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/metrics'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/records'), 'agent:diagnose');
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/images'), 'agent:diagnose');

  // Tier 1 / Configure
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/services/ditto-web/restart'), 'agent:remediate');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/services/relay/republish'), 'agent:remediate');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/images/prune'), 'agent:remediate');
  assert.equal(requiredRoleForPanelRoute('PUT', '/ncc-api/services/blossom/config'), 'agent:configure');

  // Tier 2 (must remain admin-only)
  assert.equal(requiredRoleForPanelRoute('GET', '/ncc-api/admins'), 'admin');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/admins'), 'admin');
  assert.equal(requiredRoleForPanelRoute('DELETE', '/ncc-api/admins/abcd'), 'admin');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/services/relay/identity'), 'admin');
  assert.equal(requiredRoleForPanelRoute('PUT', '/ncc-api/services/relay/visibility'), 'admin');
  assert.equal(requiredRoleForPanelRoute('PUT', '/ncc-api/services/relay/domain'), 'admin');
  assert.equal(requiredRoleForPanelRoute('PUT', '/ncc-api/settings/relays'), 'admin');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/upgrade'), 'admin');
  assert.equal(requiredRoleForPanelRoute('POST', '/ncc-api/images/update'), 'admin');
});

test('createRestartCooldownTracker enforces per-service cooldown', () => {
  const tracker = createRestartCooldownTracker(300_000);
  assert.deepEqual(tracker.checkAndRecord('relay', 1_000_000), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(tracker.checkAndRecord('relay', 1_060_000), { allowed: false, retryAfterSeconds: 240 });
  assert.deepEqual(tracker.checkAndRecord('blossom', 1_060_000), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(tracker.checkAndRecord('relay', 1_300_000), { allowed: true, retryAfterSeconds: 0 });
});

test('sanitizeLogText and sanitizeLogsPayload redact secrets and strip ANSI', () => {
  const dirty = '\x1b[31merror\x1b[0m key=nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq auth=Bearer supersecrettoken NODE_AGENT_TOKEN=abc12345';
  const clean = sanitizeLogText(dirty);
  assert.equal(clean.includes('\x1b['), false);
  assert.equal(clean.includes('nsec1'), false);
  assert.equal(clean.includes('supersecrettoken'), false);
  assert.equal(clean.includes('abc12345'), false);
  assert.equal(clean.includes('[REDACTED_NSEC]'), true);
  assert.equal(clean.includes('[REDACTED_TOKEN]'), true);
  assert.equal(clean.includes('NODE_AGENT_TOKEN=[REDACTED]'), true);

  const payload = sanitizeLogsPayload({
    nodeLogs: Array.from({ length: 10 }, (_, i) => ({ message: `line ${i}` })),
    containerLogs: ['Bearer secret123456'],
  }, 3, 1024);
  assert.equal(payload.sanitizedForAgent, true);
  assert.equal(payload.nodeLogs.length, 3);
  assert.equal(payload.nodeLogs[0].message, 'line 7');
  assert.equal(payload.containerLogs[0], 'Bearer [REDACTED_TOKEN]');
});
