import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, verifyEvent } from 'nostr-tools';

import { extractLocatorDetails, parseTargetUri } from '../ncc-resolver.mjs';
import { buildNip98Header, decodeAgentNsec, NIP98_KIND } from '../nip98-client.mjs';

test('parseTargetUri parses ncc:// and direct http/https URLs', () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const npub = nip19.npubEncode(pk);

  assert.deepEqual(parseTargetUri(`ncc://${npub}/admin/`), {
    mode: 'ncc',
    pubkey: pk,
    service: 'admin',
  });
  assert.deepEqual(parseTargetUri(`ncc://${npub}`), {
    mode: 'ncc',
    pubkey: pk,
    service: 'admin',
  });
  assert.deepEqual(parseTargetUri('https://203.0.113.10:8448/'), {
    mode: 'direct',
    baseUrl: 'https://203.0.113.10:8448',
    service: 'admin',
    pubkey: null,
  });
  assert.throws(() => parseTargetUri('ftp://bad.example'), /Unsupported NCC_TARGET/);
});

test('extractLocatorDetails extracts endpoints, TLS pin, and decrypts private locators', () => {
  const nodeSk = generateSecretKey();
  const nodePk = getPublicKey(nodeSk);
  const agentSk = generateSecretKey();
  const agentPk = getPublicKey(agentSk);

  const pin = 'a'.repeat(64);
  const publicLocator = finalizeEvent({
    kind: 30058,
    created_at: 1_700_000_000,
    tags: [['d', 'admin-locator'], ['k', pin]],
    content: JSON.stringify({
      endpoints: ['https://203.0.113.10:8448', 'http://example.onion'],
    }),
  }, nodeSk);

  const pubDetails = extractLocatorDetails(publicLocator, null, null);
  assert.equal(pubDetails.baseUrl, 'https://203.0.113.10:8448');
  assert.equal(pubDetails.onionEndpoint, 'http://example.onion');
  assert.equal(pubDetails.pin, pin);

  // Private NIP-44 encrypted locator
  const convKey = nip44.v2.utils.getConversationKey(nodeSk, agentPk);
  const encrypted = nip44.v2.encrypt(JSON.stringify({
    endpoints: ['https://198.51.100.2:8448'],
    k: pin,
  }), convKey);

  const privateLocator = finalizeEvent({
    kind: 30058,
    created_at: 1_700_000_001,
    tags: [['d', 'admin-locator']],
    content: encrypted,
  }, nodeSk);

  // Without agent key, baseUrl is null
  assert.equal(extractLocatorDetails(privateLocator, null, null).baseUrl, null);
  // With agent key, decrypts cleanly
  const privDetails = extractLocatorDetails(privateLocator, null, agentSk);
  assert.equal(privDetails.baseUrl, 'https://198.51.100.2:8448');
  assert.equal(privDetails.pin, pin);
});

test('decodeAgentNsec and buildNip98Header produce valid kind 27235 NIP-98 headers', () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const nsec = nip19.nsecEncode(sk);

  const decoded = decodeAgentNsec(nsec);
  assert.equal(decoded.pubkey, pk);

  const header = buildNip98Header('https://203.0.113.10:8448/ncc-api/services', 'GET', decoded.secretKey);
  assert.equal(header.startsWith('Nostr '), true);
  const event = JSON.parse(Buffer.from(header.slice('Nostr '.length), 'base64').toString('utf8'));
  assert.equal(event.kind, NIP98_KIND);
  assert.equal(verifyEvent(event), true);
  assert.equal(event.pubkey, pk);
  assert.deepEqual(event.tags.find((t) => t[0] === 'u'), ['u', 'https://203.0.113.10:8448/ncc-api/services']);
  assert.deepEqual(event.tags.find((t) => t[0] === 'method'), ['method', 'GET']);
  assert.ok(event.tags.find((t) => t[0] === 'nonce')?.[1]);
});
