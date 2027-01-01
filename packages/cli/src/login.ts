// SPDX-License-Identifier: AGPL-3.0-only
// `synauta login URL`: the CLI asks to sign in, and the owner approves it in a
// signed-in browser, from any computer (this one may be reached over SSH).
// The resulting token is kept in a private file; revoke it under Account → Access.
// `--assistant` (v0.4.4) asks for an assistant's narrower access instead. It is kept
// in a file of its own, so it never takes the place of the full sign-in beside it.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ACCESS_TOKEN_PATTERN, LoginPolled, LoginRequestCreated } from '@synauta/contracts';
import { commandName, computerName, userPaths } from '@synauta/runner';

export type SavedLogin = {server: string; token: string; name: string};
/** Whose access a sign-in has: the owner's, or an assistant's with the rooms and permissions the owner chose. */
export type LoginKind = 'owner' | 'assistant';
export const loginFile = (kind: LoginKind = 'owner') => join(userPaths().data, 'cli', kind === 'assistant' ? 'assistant.json' : 'login.json');
const isAssistantToken = (token: string) => /^syn_a_[A-Za-z0-9_-]{43}$/.test(token);
const loginCommand = (kind: LoginKind) => `${commandName()} login${kind === 'assistant' ? ' --assistant' : ''}`;

export function serverUrl(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) throw new Error('Use an HTTPS (or loopback) server address without credentials');
  return url.origin;
}

export async function savedLogin(kind: LoginKind = 'owner'): Promise<SavedLogin | null> {
  try {
    const value = JSON.parse(await readFile(loginFile(kind), 'utf8')) as SavedLogin;
    return typeof value.server === 'string' && ACCESS_TOKEN_PATTERN.test(value.token) && isAssistantToken(value.token) === (kind === 'assistant') ? {server: serverUrl(value.server), token: value.token, name: String(value.name ?? '')} : null;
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

/** Ends a token on its server. A token the server no longer accepts has ended too. */
async function endToken(saved: SavedLogin) {
  try {
    const response = await fetch(`${saved.server}/v1/access-tokens/current`, {method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(10000), headers: {authorization: 'Bearer ' + saved.token}});
    return response.ok || response.status === 401;
  } catch { return false; }
}

async function askInTerminal(question: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`${question.replace(/ Replace it\?$/, '')} Nothing was changed. To replace it, run the command again with --yes.`);
  const prompt = createInterface({input: process.stdin, output: process.stdout});
  try { return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim()); } finally { prompt.close(); }
}

export interface LoginOptions {
  wait?: number; interval?: number; print?: (line: string) => void;
  /** Asks for an assistant's access under this name. */
  assistant?: {name: string};
  /** Whether to replace the assistant that is signed in on this computer. */
  confirm?: (question: string) => Promise<boolean>;
}
export async function login(server: string, options: LoginOptions = {}) {
  const origin = serverUrl(server), print = options.print ?? console.info, kind: LoginKind = options.assistant ? 'assistant' : 'owner';
  const before = options.assistant ? await savedLogin('assistant') : null;
  if (before && !await (options.confirm ?? askInTerminal)(`The assistant "${before.name}" is already signed in to ${before.server} on this computer. Replace it?`)) throw new Error('Nothing was changed.');
  const secret = randomBytes(32).toString('hex'), secretHash = createHash('sha256').update(secret).digest('hex');
  const name = options.assistant ? options.assistant.name : `${computerName().slice(0, 60) || 'Computer'} (CLI)`;
  const request = LoginRequestCreated.parse(await post(`${origin}/v1/login-requests`, {name, secretHash, ...options.assistant ? {scope: 'assistant', computer: computerName()} : {}})
    .catch(error => { throw options.assistant && error instanceof Error && error.message.startsWith('invalid_request ') ? new Error('This server does not support access for assistants yet (it needs Synauta 0.4.4).') : error; }));
  print(options.assistant
    ? `Open this link in a browser where you are signed in to Synauta. Choose the rooms "${name}" may use, and select Allow:\n  ${origin}/#login=${request.id}\nCheck that the page shows code ${request.code}. The link works for ten minutes.`
    : `Open this link in a browser where you are signed in to Synauta, and select Allow:\n  ${origin}/#login=${request.id}\nCheck that the page shows code ${request.code}. The link works for ten minutes.`);
  const deadline = Date.now() + (options.wait ?? 11 * 60 * 1000), expired = `The sign-in link expired. Run ${loginCommand(kind)} again.`;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, options.interval ?? 2000));
    const state = LoginPolled.parse(await post(`${origin}/v1/login-requests/poll`, {id: request.id}, secret));
    if (state.status === 'approved' && state.token) {
      if (isAssistantToken(state.token) !== (kind === 'assistant')) throw new Error('The server answered with another kind of access than was asked for. Nothing was saved; revoke it under Account → Access.');
      const file = loginFile(kind);
      await mkdir(dirname(file), {recursive: true, mode: 0o700});
      await writeFile(file, JSON.stringify({server: origin, token: state.token, name}, null, 2) + '\n', {mode: 0o600});
      await chmod(file, 0o600);
      if (before && !await endToken(before)) print(`The earlier sign-in of "${before.name}" could not be ended on ${before.server}. Revoke it under Account → Access.`);
      if (kind === 'owner') print(`Signed in to ${origin}. Commands such as synauta work list now use this sign-in.\nTo end it: synauta logout, or revoke "${name}" under Account → Access.`);
      else print(`The assistant "${name}" is signed in to ${origin}. ${await savedLogin()
        ? `Your own sign-in on this computer stays as it was, and commands use it unless they have --assistant, for example: ${commandName()} work list --assistant`
        : `Commands such as ${commandName()} work list now use this sign-in.`}\nChange its rooms and permissions under Account → Access. To end it: ${commandName()} logout --assistant, or revoke it there.`);
      return {server: origin, name};
    }
    if (state.status === 'rejected') throw new Error('The sign-in was declined in the browser.');
    if (state.status === 'expired' || state.status === 'delivered') throw new Error(expired);
  }
  throw new Error(expired);
}

export async function logout(kind: LoginKind = 'owner') {
  const saved = await savedLogin(kind);
  if (!saved) {
    const other = kind === 'owner' && await savedLogin('assistant');
    console.info(kind === 'assistant' ? 'No assistant is signed in on this computer.'
      : other ? `You are not signed in on this computer. To end the sign-in of the assistant "${other.name}", run: ${commandName()} logout --assistant` : 'This computer is not signed in.');
    return;
  }
  // End the token on the server, then forget it here, even if the server is unreachable.
  const ended = await endToken(saved);
  await rm(loginFile(kind), {force: true});
  const who = kind === 'assistant' ? `The assistant "${saved.name}" is signed out` : 'Signed out';
  console.info(ended ? `${who} of ${saved.server}.` : `Removed the sign-in from this computer. The server could not be reached; revoke "${saved.name}" under Account → Access.`);
}
