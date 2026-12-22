// SPDX-License-Identifier: AGPL-3.0-only
import { WebSocket } from 'ws';
import type { Wire } from './endpoint.js';

// Forwarding only. No control channel, target lookup, grant or plaintext.
export function forward(url: string, ca: Buffer, ticket: string, wire: Wire) {
  if (new URL(url).origin !== url || !url.startsWith('wss://') || !/^[a-f0-9]{64}$/.test(ticket))
    throw Error('invalid route');
  const ws = new WebSocket(url+'/connector', {ca, minVersion:'TLSv1.3', perMessageDeflate:false,
    handshakeTimeout:1000, maxPayload:16384, autoPong:false});
  let paired = false;
  const close = () => ws.terminate();
  const deadline = setTimeout(close, 3000);
  ws.on('error', close);
  ws.on('ping', close);
  ws.on('pong', close);
  ws.on('close', () => {
    clearTimeout(deadline);
    wire.sink.destroy();
    wire.source.destroy();
  });
  ws.on('open', () => ws.send(Buffer.from(ticket,'hex')));
  wire.source.on('close', close);
  wire.sink.on('close', close);
  wire.source.on('error', close);
  wire.sink.on('error', close);
  wire.source.on('data', (data: Buffer) => {
    if (!paired || ws.readyState !== WebSocket.OPEN || data.length + ws.bufferedAmount > 524288) return close();
    for (let i=0; i<data.length; i+=16384) ws.send(data.subarray(i,i+16384));
  });
  ws.on('message', (bytes, binary) => {
    if (!binary || !Buffer.isBuffer(bytes) || ws.extensions) return close();
    if (!paired) {
      if (bytes.length) return close();
      clearTimeout(deadline);
      paired = true;
      return;
    }
    if (!bytes.length || bytes.length + wire.sink.writableLength > 524288) return close();
    wire.sink.write(bytes, err => {
      if (err || ws.readyState !== WebSocket.OPEN) return close();
      ws.send(Buffer.alloc(0));
    });
  });
  return close;
}
