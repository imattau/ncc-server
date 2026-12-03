import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/**
 * NIP-98 HTTP auth for the node admin API.
 *
 * The sidecar will not act on an unsigned request from the public listener, so
 * every admin call carries a kind 27235 event signed by the connected key. The
 * event is bound to the exact request URL and method, and optionally to the
 * request body. The sidecar enforces a short validity window and rejects replay.
 */

export const NIP98_KIND = 27235;

export interface PanelSigner {
  signEvent(event: {
    kind: number;
    created_at: number;
    tags: string[][];
    content: string;
  }): Promise<unknown>;
}

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * NIP-98 tags do not include a nonce, and two attempts in the same second
 * would otherwise produce a byte-identical event. The sidecar treats a
 * repeated event id as a replay, so add one to keep retries distinct.
 */
function nonce(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type Nip98Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Build the `Authorization` header for one admin API request. */
export async function nip98Authorization(
  signer: PanelSigner,
  url: string,
  method: Nip98Method,
  payload?: string,
): Promise<string> {
  const tags = [['u', url], ['method', method], ['nonce', nonce()]];
  if (payload !== undefined) {
    tags.push(['payload', bytesToHex(sha256(new TextEncoder().encode(payload)))]);
  }
  const event = await signer.signEvent({
    kind: NIP98_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: '',
  });

  return `Nostr ${base64Utf8(JSON.stringify(event))}`;
}
