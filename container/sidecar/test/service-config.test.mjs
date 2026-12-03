import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseEnvText,
  planServiceConfigUpdate,
  readAllowedServiceConfig,
  updateEnvText,
} from '../service-config.mjs';

test('parseEnvText and updateEnvText preserve comments and never leak secrets', () => {
  const raw = [
    '# comment',
    'NOSTR_SECRET_KEY=nsec1supersecret',
    'BLOSSOM_MAX_UPLOAD_BYTES=104857600',
    'BLOSSOM_IMAGE_EXPIRATION="1 month"',
  ].join('\n');

  const parsed = parseEnvText(raw);
  assert.equal(parsed.BLOSSOM_IMAGE_EXPIRATION, '1 month');

  const view = readAllowedServiceConfig('blossom', parsed);
  assert.equal(view.settings.maxUploadBytes, '104857600');
  assert.equal(view.settings.imageExpiration, '1 month');
  assert.equal(JSON.stringify(view).includes('nsec1supersecret'), false);

  const updated = updateEnvText(raw, {
    BLOSSOM_MAX_UPLOAD_BYTES: '52428800',
    BLOSSOM_LANDING_TITLE: 'My Blossom',
  });
  assert.equal(updated.includes('# comment'), true);
  assert.equal(updated.includes('NOSTR_SECRET_KEY=nsec1supersecret'), true);
  assert.equal(updated.includes('BLOSSOM_MAX_UPLOAD_BYTES=52428800'), true);
  assert.equal(updated.includes('BLOSSOM_LANDING_TITLE="My Blossom"'), true);
});

test('planServiceConfigUpdate syncs Blossom upload cap with Caddy and rejects unknown/bad keys', () => {
  const plan = planServiceConfigUpdate('blossom', {
    maxUploadBytes: 209715200,
    imageExpiration: '2 weeks',
  });

  assert.equal(plan.file, 'bundle');
  assert.equal(plan.envUpdates.BLOSSOM_MAX_UPLOAD_BYTES, '209715200');
  assert.equal(plan.envUpdates.BLOSSOM_BODY_MAX_SIZE, '200MB');
  assert.deepEqual(plan.recreateServices, ['blossom', 'caddy']);
  assert.equal(plan.containerEnvByService.caddy.BLOSSOM_BODY_MAX_SIZE, '200MB');

  assert.throws(() => planServiceConfigUpdate('blossom', { NOSTR_SECRET_KEY: 'abc' }), /not editable/);
  assert.throws(() => planServiceConfigUpdate('blossom', { maxUploadBytes: -5 }), /integer/);
  assert.throws(() => planServiceConfigUpdate('blossom', { imageExpiration: '1 week; rm -rf /' }), /only contain/);
  assert.throws(() => planServiceConfigUpdate('blossom', { allowedPubkeys: 'npub1nothex' }), /64-character hex/);
  assert.throws(() => planServiceConfigUpdate('search', { relays: 'http://not-ws.example' }), /ws:\/\/ or wss:\/\//);

  const allowPlan = planServiceConfigUpdate('blossom', {
    allowedPubkeys: `${'A'.repeat(64)}, ${'b'.repeat(64)}`,
    mirrorEnabled: false,
    removeWhenNoOwners: true,
  });
  assert.equal(allowPlan.envUpdates.BLOSSOM_ALLOWED_PUBKEYS, `${'a'.repeat(64)},${'b'.repeat(64)}`);
  assert.equal(allowPlan.envUpdates.BLOSSOM_MIRROR_ENABLED, 'false');
  assert.equal(allowPlan.envUpdates.BLOSSOM_REMOVE_WHEN_NO_OWNERS, 'true');
});
