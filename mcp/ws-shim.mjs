import BaseWebSocket from 'ws';

// Node 22+'s built-in undici WebSocket recurses on ws.onerror -> ws.close() in nostr-tools,
// and ws emits an EventEmitter 'error' when nostr-tools calls close() during CONNECTING.
// Must run before nostr-tools evaluates its top-level WebSocket binding.
class SafeWebSocket extends BaseWebSocket {
  constructor(...args) {
    super(...args);
    this.on('error', () => {});
  }
}

globalThis.WebSocket = SafeWebSocket;
