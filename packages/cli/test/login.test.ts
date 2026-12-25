// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: an assistant's sign-in on a computer, beside the owner's own.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { login, loginFile, logout, savedLogin } from '../src/login.js';

const OWNER = 'syn_' + 'o'.repeat(43), FIRST = 'syn_a_' + 'a'.repeat(43), SECOND = 'syn_a_' + 'b'.repeat(43);
let home: string, server: Server, url: string, asked: {method: string; path: string; bearer: string; body: Record<string, unknown>}[], answer: Record<string, unknown>, supported: boolean;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'synauta-login-'));
  vi.stubEnv('SYNAUTA_HOME', home); vi.stubEnv('SYNAUTA_URL', ''); vi.stubEnv('SYNAUTA_OWNER_TOKEN_FILE', '');
  asked = []; answer = {status: 'approved', token: FIRST}; supported = true;
  server = createServer((request, response) => {
    let text = ''; request.on('data', chunk => { text += String(chunk); });
    request.on('end', () => {
      const path = request.url!, body = text ? JSON.parse(text) as Record<string, unknown> : {};
      asked.push({method: request.method!, path, bearer: (request.headers.authorization ?? '').replace('Bearer ', ''), body});
      const [status, value] = path === '/v1/login-requests' ? supported || !body.scope ? [200, {id: '00000000-0000-4000-8000-000000000001', code: 'ABCD-1234', expiresAt: '2030-01-01T00:00:00.000Z'}] : [400, {error: 'invalid_request'}]
        : path === '/v1/login-requests/poll' ? [200, answer]
        : path === '/v1/work' && request.headers.authorization?.includes('syn_a_') ? [403, {error: 'assistant_not_allowed', message: 'An assistant may not do this. Only the owner can, in Synauta.'}] : [200, path === '/v1/work' ? [] : {}];
      response.writeHead(status as number, {'content-type': 'application/json'}).end(JSON.stringify(value));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await new Promise(resolve => server.close(resolve)); await rm(home, {recursive: true, force: true}); });

const quick = {interval: 1, print: () => {}};
async function signedInAsOwner() {
  await mkdir(join(home, 'share', 'cli'), {recursive: true});
  const text = JSON.stringify({server: url, token: OWNER, name: 'Laptop (CLI)'});
  await writeFile(loginFile(), text); return text;
}
const ends = () => asked.filter(a => a.method === 'DELETE').map(a => a.bearer);

it('keeps an assistant\'s sign-in beside the owner\'s and leaves that one untouched', async () => {
  const before = await signedInAsOwner(), said: string[] = [];
  await login(url, {...quick, print: line => said.push(line), assistant: {name: 'Hermes'}});
  expect(asked[0]!.body).toMatchObject({name: 'Hermes', scope: 'assistant', computer: expect.stringMatching(/./)});
  expect(await readFile(loginFile(), 'utf8')).toBe(before);
  expect(await savedLogin('assistant')).toEqual({server: url, token: FIRST, name: 'Hermes'});
  expect((await stat(loginFile('assistant'))).mode & 0o777).toBe(0o600);
  expect(said.join('\n')).toContain('Choose the rooms "Hermes" may use'); expect(said.join('\n')).toContain('code ABCD-1234');
  expect(said.join('\n')).toContain('Your own sign-in on this computer stays as it was');
  expect(ends()).toEqual([]);
});

it('asks before replacing an assistant, and ends the replaced one only once the new one is signed in', async () => {
  await login(url, {...quick, assistant: {name: 'Hermes'}});
  const kept = await readFile(loginFile('assistant'), 'utf8'), requests = asked.length;
  const confirm = vi.fn(async () => false);
  await expect(login(url, {...quick, assistant: {name: 'Other'}, confirm})).rejects.toThrow('Nothing was changed.');
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"Hermes" is already signed in'));
  // Without a terminal to ask in, it says how to go on.
  await expect(login(url, {...quick, assistant: {name: 'Other'}})).rejects.toThrow('--yes');
  expect(asked).toHaveLength(requests);
  answer = {status: 'rejected'};
  await expect(login(url, {...quick, assistant: {name: 'Other'}, confirm: async () => true})).rejects.toThrow('declined');
  expect(await readFile(loginFile('assistant'), 'utf8')).toBe(kept); expect(ends()).toEqual([]);
  answer = {status: 'approved', token: SECOND};
  await login(url, {...quick, assistant: {name: 'Other'}, confirm: async () => true});
  expect(await savedLogin('assistant')).toMatchObject({token: SECOND, name: 'Other'}); expect(ends()).toEqual([FIRST]);
});

it('says so when the server is too old, the link expired, or the access is not an assistant\'s, and saves nothing', async () => {
  supported = false;
  await expect(login(url, {...quick, assistant: {name: 'Hermes'}})).rejects.toThrow('needs Synauta 0.4.4');
  supported = true; answer = {status: 'expired'};
  await expect(login(url, {...quick, assistant: {name: 'Hermes'}})).rejects.toThrow('login --assistant again');
  answer = {status: 'approved', token: OWNER};
  await expect(login(url, {...quick, assistant: {name: 'Hermes'}})).rejects.toThrow('Nothing was saved');
  expect(await savedLogin('assistant')).toBeNull();
});

it('signs out the one that is meant', async () => {
  const said = vi.spyOn(console, 'info').mockImplementation(() => {});
  await login(url, {...quick, assistant: {name: 'Hermes'}});
  await logout();
  expect(said).toHaveBeenLastCalledWith(expect.stringContaining('logout --assistant')); expect(ends()).toEqual([]);
  await signedInAsOwner(); await logout('assistant');
  expect(ends()).toEqual([FIRST]); expect(await savedLogin('assistant')).toBeNull(); expect(await savedLogin()).toMatchObject({token: OWNER});
});

/** The built command, as a person or an assistant runs it. */
const run = (...args: string[]) => new Promise<{code: number; out: string; err: string}>(resolve => {
  execFile(process.execPath, [fileURLToPath(new URL('../dist/main.js', import.meta.url)), ...args], {env: {...process.env, SYNAUTA_HOME: home}}, (error, out, err) => resolve({code: error ? Number(error.code) : 0, out, err}));
});
it('uses the assistant\'s sign-in with --assistant and never the owner\'s instead', async () => {
  await signedInAsOwner();
  expect(await run('work', 'list', '--assistant')).toMatchObject({code: 4, err: expect.stringContaining('No assistant is signed in')});
  expect(asked).toEqual([]);
  // The address comes from the sign-in that is already here.
  expect(await run('login', '--assistant', '--name', 'Hermes')).toMatchObject({code: 0, out: expect.stringContaining('The assistant "Hermes" is signed in')});
  expect((await run('work', 'list')).code).toBe(0); expect(asked.at(-1)!.bearer).toBe(OWNER);
  expect(await run('work', 'list', '--assistant')).toMatchObject({code: 5, err: expect.stringContaining('An assistant may not do this. Only the owner can, in Synauta.')}); expect(asked.at(-1)!.bearer).toBe(FIRST);
  expect(await run('login', '--assistant', '--name', 'Other')).toMatchObject({code: 1, err: expect.stringContaining('--yes')});
  expect((await run('login', url, '--name', 'Hermes')).err).toContain('Use synauta login URL');
  await rm(loginFile()); await run('work', 'list'); expect(asked.at(-1)!.bearer).toBe(FIRST);
});
it('needs an address when nothing is signed in yet', async () => {
  expect(await run('login', '--assistant')).toMatchObject({code: 1, err: expect.stringContaining('Add the address')});
});
