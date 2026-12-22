// SPDX-License-Identifier: AGPL-3.0-only
import {fsyncSync, writeFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync} from 'node:fs';
import {z} from 'zod';
import {acpFileSchema} from '../../dist/config.js';

// Only a protected administrator in the isolated guest may issue this
// short-lived record. Never accept a path or evidence from a connector.
const proof = z.strictObject({
  boot: z.uuid(), pid: z.number().int().positive(), uid: z.number().int().positive(),
  readPipe: z.string(), writePipe: z.string(), connection: z.uuid(), instance: z.uuid(),
  expires: z.number().int().positive(),
  dedicatedGuest: z.literal(true), privateRuntime: z.literal(true),
  protectedSoftware: z.literal(true), protectedEnrollment: z.literal(true),
  privateProfile: z.literal(true), noOtherAutomation: z.literal(true),
  noDisplayAccess: z.literal(true), ephemeralCleanStart: z.literal(true)
});
export function optedIn(json: string, instance: string) {
  try {
    const parsed = JSON.parse(json);
    // Restrict the lab file to compact JSON so duplicate keys cannot silently
    // override an opt-out. Unknown fields are rejected by the shared schema.
    if (JSON.stringify(parsed) !== json.trim()) return false;
    const config = acpFileSchema.parse(parsed);
    const ids = config.agents.map(a => a.instanceId);
    return new Set(ids).size === ids.length && config.agents.every(a =>
      a.cwd.startsWith('/') && ![a.cwd, a.command, ...a.args].some(field => field.includes('\0'))) &&
      config.agents.some(a => a.instanceId === instance && a.liveBrowser === true);
  } catch { return false; }
}
// One disposable guest per profile. Keep the marker across process exits,
// even clean ones. Only reprovisioning the guest permits another probe.
export function claimGuest() {
  const state = '/run/synauta-broker/state';
  const info = lstatSync(state);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) throw Error();
  mkdirSync(state + '/claimed', {mode: 0o700});
}

function readProtected(name: 'acp.json' | 'isolation.json' | 'discard.json', uid: number) {
  for (const dir of ['/', '/run', '/run/synauta-broker']) {
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022)) throw Error();
  }
  const fd = openSync('/run/synauta-broker/' + name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 65536 ||
        info.uid !== uid || (info.mode & 0o777) !== (uid === 0 ? 0o444 : 0o400)) throw Error();
    return new TextDecoder('utf-8', {fatal: true}).decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

export function localPolicy() {
  if (process.platform !== 'linux' || !process.getuid?.() ||
      process.getuid() !== process.geteuid?.()) throw Error();
  const uid = process.getuid();
  function inspect() {
    const p = proof.parse(JSON.parse(readProtected('isolation.json', 0)));
    const now = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * 1000;
    if (!Number.isFinite(now) || now <= 0) throw Error();
    if (p.uid !== uid || p.pid !== process.pid || p.expires <= now || p.expires > now + 3000 ||
        p.boot !== readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() ||
        p.readPipe === p.writePipe || !/^pipe:\[\d+\]$/.test(p.readPipe) || !/^pipe:\[\d+\]$/.test(p.writePipe) ||
        readlinkSync('/proc/self/fd/3') !== p.readPipe || readlinkSync('/proc/self/fd/4') !== p.writePipe ||
        !optedIn(readProtected('acp.json', uid), p.instance)) throw Error();
    return p;
  }
  const {connection, instance, readPipe, writePipe} = inspect();
  return {binding: {connection, instance}, permitted() {
    try {
      const p = inspect();
      return p.connection === connection && p.instance === instance && p.readPipe === readPipe && p.writePipe === writePipe;
    } catch { return false; }
  }};
}

// For synthetic disposal only. This local operator decision cannot substitute
// for a live owner's authenticated handback over the future control channel.
export function operatorDiscard(request: string) {
  try {
    const decision = z.strictObject({discard: z.uuid()}).parse(JSON.parse(readProtected('discard.json', 0)));
    return decision.discard === request;
  } catch { return false; }
}

// The guest administrator provisions this separate persistent volume. The
// directory belongs only to the isolated broker. Never take a key path from
// the agent, connection configuration or environment. Rotation provisions a
// new volume and goes through independent approval again.
export function identityStore() {
  const policy = localPolicy();
  const path = '/var/lib/synauta-broker';
  const uid = process.getuid!();
  function check() {
    if (!policy.permitted()) throw Error('broker unavailable');
    for (const parent of ['/', '/var', '/var/lib']) {
      const info = lstatSync(parent);
      if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022)) throw Error('broker unavailable');
    }
    const info = lstatSync(path);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) throw Error('broker unavailable');
  }
  return {
    persist(key: Buffer) {
      check();
      const fd = openSync(path + '/identity', constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
      try { writeFileSync(fd, key); fsyncSync(fd); } finally { closeSync(fd); }
    },
    load() {
      check();
      const fd = openSync(path + '/identity', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.uid !== uid ||
            (info.mode & 0o777) !== 0o400 || info.size > 4096) throw Error('broker unavailable');
        return readFileSync(fd);
      } finally { closeSync(fd); }
    }
  };
}
