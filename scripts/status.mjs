// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile } from 'node:fs/promises';

const token = (await readFile('.local/secrets/owner-token', 'utf8')).trim();
const base = process.env.SYNAUTA_URL ?? 'http://127.0.0.1:18790';
const target = new URL('/v1/status', base);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) {
  throw new Error('This local helper only sends credentials to loopback hosts');
}
const response = await fetch(target, {headers: {authorization: `Bearer ${token}`}, redirect: 'error', signal: AbortSignal.timeout(5000)});
if (!response.ok) throw new Error(`Status request failed (${response.status})`);
console.info(await response.json());
