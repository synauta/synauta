// SPDX-License-Identifier: AGPL-3.0-only
import type * as Fs from 'node:fs';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {identityStore, claimGuest, localPolicy, operatorDiscard, optedIn} from '../broker/src/policy.js';

const instance = '10000000-0000-4000-8000-000000000001';
const connection = '10000000-0000-4000-8000-000000000002';
const agent = {instanceId: instance, command: 'agent', cwd: '/workspace', liveBrowser: true};
const config = {connectionFile: 'connection.json', agents: [agent]};
const valid = JSON.stringify(config);
const record = {
  instance, connection, uid: 1234, pid: process.pid, boot: '10000000-0000-4000-8000-000000000003',
  readPipe: 'pipe:[10]', writePipe: 'pipe:[11]', dedicatedGuest: true, privateRuntime: true,
  protectedSoftware: true, protectedEnrollment: true, privateProfile: true, noOtherAutomation: true,
  noDisplayAccess: true, ephemeralCleanStart: true
};
let claimed: boolean;
let keyMode = 0o400, storeMode = 0o700;
const accessed = vi.hoisted(() => ({open: vi.fn(), write: vi.fn()}));
let acp: string, mode: number, directory: number, evidence: string;
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof Fs>(),
  mkdirSync: () => {
    if (claimed) throw Error('exists');
    claimed = true;
  },
  lstatSync: (path: string) => path.endsWith('/synauta-broker') && path.startsWith('/var/') ?
    {uid: 1234, mode: storeMode, isDirectory: () => true} : path.endsWith('/state') ? {uid: 1234, mode: 0o700, isDirectory: () => true} : ({uid: 0, mode: directory, isDirectory: () => true}),
  openSync: (path: string, flags: number, mode?: number) => {
    if (path.endsWith('/identity')) { accessed.open(flags, mode); return 12; }
    return path.endsWith('acp.json') ? 10 : 11;
  },
  writeFileSync: accessed.write,
  fsyncSync: () => {},
  closeSync: () => {},
  fstatSync: (fd: number) => fd === 12 ? {uid: 1234, mode: keyMode, nlink: 1, size: 4, isFile: () => true} : ({
    uid: fd === 10 ? 1234 : 0, mode: fd === 10 ? mode : 0o444, isFile: () => true, nlink: 1, size: 500
  }),
  readFileSync: (fd: number | string) => {
    if (fd === 12) return Buffer.from('test');
    if (fd === '/proc/uptime') return '60.00 0.00';
    if (fd === 10 && acp === 'unreadable') throw Error();
    return fd === 10 ? Buffer.from(acp) : fd === 11 ? Buffer.from(evidence) : record.boot;
  },
  readlinkSync: (path: string) => path.endsWith('3') ? record.readPipe : record.writePipe
}));
function issue(changes = {}) {
  evidence = JSON.stringify({...record, expires: 62000, ...changes});
}
beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
  vi.spyOn(process, 'getuid').mockReturnValue(1234);
  vi.spyOn(process, 'geteuid').mockReturnValue(1234);
  claimed = false;
  acp = valid;
  mode = 0o400;
  directory = 0o755;
  issue();
});
afterEach(() => { vi.restoreAllMocks(); });
it('requires one exact instance, a strict file and literal true', () => {
  expect(optedIn(valid, instance)).toBe(true);
  expect(optedIn(valid.replace('"liveBrowser":true', '"liveBrowser":false,"liveBrowser":true'), instance)).toBe(false);
  expect(optedIn(valid, connection)).toBe(false);
  expect(optedIn(JSON.stringify({...config, agents: [agent, agent]}), instance)).toBe(false);
  for (const liveBrowser of [undefined, false, null, 'true', 1, {}]) {
    expect(optedIn(JSON.stringify({...config, agents: [{...agent, liveBrowser}]}), instance)).toBe(false);
  }
});
it('reopens both files, refusing changed permissions, bad content and read failure', () => {
  const {permitted} = localPolicy();
  expect(permitted()).toBe(true);
  for (acp of ['unreadable', '{', '{}', valid.replace('true', 'false')]) expect(permitted()).toBe(false);
  acp = valid;
  for (mode of [0o600, 0o420, 0o402, 0o444]) expect(permitted()).toBe(false);
  mode = 0o400;
  directory = 0o775;
  expect(permitted()).toBe(false);
});
it('fails closed on missing isolation, shared access, stale or substituted proof', () => {
  const {permitted} = localPolicy();
  for (const [key, value] of Object.entries(record)) {
    issue({[key]: typeof value === 'boolean' ? false : undefined});
    expect(permitted()).toBe(false);
  }
  for (const change of [{pid: process.pid + 1}, {uid: 0}, {connection: instance},
    {readPipe: 'pipe:[500]'}, {expires: 59999}]) {
    issue(change);
    expect(permitted()).toBe(false);
  }
});

it('uses one non-reusable guest claim regardless of connection or restart', () => {
  claimGuest();
  expect(() => claimGuest()).toThrow();
});

it('requires an exact protected operator discard decision', () => {
  evidence = JSON.stringify({discard: instance});
  expect(operatorDiscard(connection)).toBe(false);
  expect(operatorDiscard(instance)).toBe(true);
  directory = 0o777;
  expect(operatorDiscard(instance)).toBe(false);
});

it('stores a broker identity only under current isolation, without overwrite or link following', async () => {
  const {constants} = await import('node:fs');
  const store = identityStore();
  const key = Buffer.from('test');
  store.persist(key);
  expect(accessed.open).toHaveBeenCalledWith(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
  expect(accessed.write).toHaveBeenCalledWith(12, key);
  expect(store.load()).toEqual(key);
  keyMode = 0o440;
  expect(store.load).toThrow();
  keyMode = 0o400;
  storeMode = 0o755;
  expect(store.load).toThrow();
  storeMode = 0o700;
  issue({protectedEnrollment: false});
  expect(store.load).toThrow();
  expect(() => store.persist(key)).toThrow();
  expect(accessed.write).toHaveBeenCalledOnce();
});
