// SPDX-License-Identifier: AGPL-3.0-only
// Broker process only. The protected operator supplies a dedicated client CA
// certificate for this public key. No credential is sourced from the connector.
import { generateKeyPairSync, X509Certificate, createPrivateKey } from 'node:crypto';
import { WebSocket } from 'ws';
import { z } from '@hono/zod-openapi';

export function provision(isolated: () => boolean, persist: (privateKey: Buffer) => void) {
  if (isolated() !== true) throw Error('isolation required');
  const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
  const key = Buffer.from(privateKey.export({type: 'pkcs8', format: 'pem'}));
  try { persist(key); } finally { key.fill(0); }
  return publicKey.export({type: 'spki', format: 'pem'});
}
type Endpoint = {receive(value: unknown): Promise<unknown>; stop(): void};
type Console = {connection: string; generation: string; nonce: string; fingerprint: string};
export function connectOperator(config: {
  url: string; ca: Buffer; cert: Buffer; key: Buffer; connection: string; generation: string;
  isolated(): boolean;
  console(value: Console): Endpoint;
}) {
  const cert = new X509Certificate(config.cert);
  if (config.isolated() !== true || !cert.checkPrivateKey(createPrivateKey(config.key)) ||
      !config.url.startsWith('wss://') || new URL(config.url).origin + '/broker' !== config.url)
    throw Error('protected channel required');
  const ws = new WebSocket(config.url, {
    key: config.key, cert: config.cert, ca: config.ca, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
    rejectUnauthorized: true, perMessageDeflate: false, maxPayload: 8192, handshakeTimeout: 3000
  });
  const {connection, generation} = config;
  let local: Endpoint | undefined;
  ws.on('open', () => ws.send(JSON.stringify({connection, generation, isolated: config.isolated()})));
  ws.on('error', () => ws.terminate());
  ws.on('close', () => local?.stop());
  ws.on('message', async (bytes, binary) => {
    try {
      if (binary || config.isolated() !== true) throw Error();
      const data = JSON.parse(bytes.toString());
      if (!local) {
        const {nonce} = z.strictObject({nonce: z.uuid()}).parse(data);
        local = config.console({connection, generation, nonce, fingerprint: cert.fingerprint256.replaceAll(':', '').toLowerCase()});
        return;
      }
      const {id, command} = z.strictObject({id: z.uuid(), command: z.unknown()}).parse(data);
      const value = await local.receive(command);
      ws.send(JSON.stringify({id, value}));
    } catch { ws.terminate(); }
  });
  return () => ws.terminate();
}
