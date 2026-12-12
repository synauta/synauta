// SPDX-License-Identifier: AGPL-3.0-only
// `synauta login URL`: the CLI asks to sign in, and the owner approves it in a
// signed-in browser, from any computer (this one may be reached over SSH).
// The resulting token is kept in a private file; revoke it under Account → Access.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ACCESS_TOKEN_PATTERN, LoginPolled, LoginRequestCreated } from '@synauta/contracts';
import { computerName, userPaths } from '@synauta/runner';

export type SavedLogin = {server: string; token: string; name: string};
export const loginFile = () => join(userPaths().data, 'cli', 'login.json');

export function serverUrl(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) throw new Error('Use an HTTPS (or loopback) server address without credentials');
  return url.origin;
}

export async function savedLogin(): Promise<SavedLogin | null> {
  try {
    const value = JSON.parse(await readFile(loginFile(), 'utf8')) as SavedLogin;
    return typeof value.server === 'string' && ACCESS_TOKEN_PATTERN.test(value.token) ? {server: serverUrl(value.server), token: value.token, name: String(value.name ?? '')} : null;
  } catch { return null; }
}

async function post(url: string, body: object, bearer?: string) {
  let response: Response;
  try { response = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: {'content-type': 'application/json', ...bearer ? {authorization: 'Bearer ' + bearer} : {}}, body: JSON.stringify(body)}); }
  catch { throw new Error('Could not reach the Synauta server. Check the address and your connection.'); }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' && /^[a-z_]+$/.test(payload.error) ? payload.error : 'request_failed';
    throw new Error(response.status === 404 ? 'This server does not support signing in from the CLI yet (it needs Synauta 0.4).' : `${code} (HTTP ${response.status})`);
  }
  return payload;
}

export async function login(server: string, options: {wait?: number; interval?: number; print?: (line: string) => void} = {}) {
  const origin = serverUrl(server), print = options.print ?? console.info;
  const secret = randomBytes(32).toString('hex'), secretHash = createHash('sha256').update(secret).digest('hex');
  const name = `${computerName().slice(0, 60) || 'Computer'} (CLI)`;
  const request = LoginRequestCreated.parse(await post(`${origin}/v1/login-requests`, {name, secretHash}));
  print(`Open this link in a browser where you are signed in to Synauta, and select Allow:\n  ${origin}/#login=${request.id}\nCheck that the page shows code ${request.code}. The link works for ten minutes.`);
  const deadline = Date.now() + (options.wait ?? 11 * 60 * 1000);
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, options.interval ?? 2000));
    const state = LoginPolled.parse(await post(`${origin}/v1/login-requests/poll`, {id: request.id}, secret));
    if (state.status === 'approved' && state.token) {
      const file = loginFile();
      await mkdir(dirname(file), {recursive: true, mode: 0o700});
      await writeFile(file, JSON.stringify({server: origin, token: state.token, name}, null, 2) + '\n', {mode: 0o600});
      await chmod(file, 0o600);
      print(`Signed in to ${origin}. Commands such as synauta work list now use this sign-in.\nTo end it: synauta logout, or revoke "${name}" under Account → Access.`);
      return {server: origin, name};
    }
    if (state.status === 'rejected') throw new Error('The sign-in was declined in the browser.');
    if (state.status === 'expired' || state.status === 'delivered') throw new Error('The sign-in link expired. Run synauta login again.');
  }
  throw new Error('The sign-in link expired. Run synauta login again.');
}

export async function logout() {
  const saved = await savedLogin();
  if (!saved) { console.info('This computer is not signed in.'); return; }
  // End the token on the server, then forget it here, even if the server is unreachable.
  let revoked = false;
  try { revoked = (await fetch(`${saved.server}/v1/access-tokens/current`, {method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(10000), headers: {authorization: 'Bearer ' + saved.token}})).ok; } catch { /* reported below */ }
  await rm(loginFile(), {force: true});
  console.info(revoked ? `Signed out of ${saved.server}.` : `Removed the sign-in from this computer. The server could not be reached; revoke "${saved.name}" under Account → Access.`);
}
