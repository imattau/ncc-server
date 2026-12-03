/**
 * NIP-98 HTTP request signer & pinned-TLS fetch helper for ncc-mcp-bridge.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { finalizeEvent, getPublicKey, nip19 } from 'nostr-tools';
import { createPinnedHttpsAgent } from './ncc-resolver.mjs';

export const NIP98_KIND = 27235;

export function decodeAgentNsec(nsecOrHex) {
  const raw = String(nsecOrHex || '').trim();
  if (!raw) throw new Error('NCC_AGENT_NSEC is required');

  if (/^[0-9a-f]{64}$/i.test(raw)) {
    const bytes = Buffer.from(raw, 'hex');
    return { secretKey: new Uint8Array(bytes), pubkey: getPublicKey(bytes) };
  }

  const decoded = nip19.decode(raw);
  if (decoded.type !== 'nsec' || !(decoded.data instanceof Uint8Array)) {
    throw new Error('NCC_AGENT_NSEC must be a valid nsec1... or 64-char hex private key');
  }
  return { secretKey: decoded.data, pubkey: getPublicKey(decoded.data) };
}

export function buildNip98Header(url, method, secretKey) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const event = finalizeEvent({
    kind: NIP98_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', url],
      ['method', String(method || 'GET').toUpperCase()],
      ['nonce', nonce],
    ],
    content: '',
  }, secretKey);

  const encoded = Buffer.from(JSON.stringify(event), 'utf8').toString('base64');
  return `Nostr ${encoded}`;
}

export function requestPanelApi({ baseUrl, pin, secretKey, method = 'GET', path, body = undefined, timeoutMs = 20_000 }) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const fullUrl = `${cleanBase}/ncc-api${cleanPath}`;
  const parsed = new URL(fullUrl);
  const auth = buildNip98Header(fullUrl, method, secretKey);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');

  const headers = {
    Authorization: auth,
    Accept: 'application/json',
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
  };

  const isHttps = parsed.protocol === 'https:';
  const transport = isHttps ? https : http;
  const agent = isHttps && pin ? createPinnedHttpsAgent(pin) : undefined;

  return new Promise((resolve, reject) => {
    const req = transport.request(parsed, { method, headers, agent, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve(json);
        } else {
          const msg = json?.error || text || `HTTP ${res.statusCode}`;
          const err = new Error(`ncc-api ${method} ${cleanPath} failed (${res.statusCode}): ${msg}`);
          err.status = res.statusCode;
          reject(err);
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request to ${cleanPath} timed out`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
