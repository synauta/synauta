// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {it,expect,vi} from 'vitest';
import type * as FsPromises from 'node:fs/promises';

// A run that finishes between recovery listing the journals and reading them
// removes its journal in that gap. Recovery must skip it, not end the connection.
const gone = {path: ''};
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof FsPromises>();
  return {...fs, readdir: (async (...args: Parameters<typeof fs.readdir>) => {
    const listed = await fs.readdir(...args);
    if (gone.path) await fs.rm(gone.path, {force: true});
    return listed;
  }) as typeof fs.readdir};
});
const {mkdtemp, writeFile, rm} = await import('node:fs/promises');
const {RunnerClient} = await import('../src/client.js');

const caps={imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:false,readOnlyEnforced:false};

it('skips a journal whose run finished after the listing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-journals-')), credentialFile = join(root, 'credential');
  try {
    await writeFile(credentialFile, 'a'.repeat(64), {mode: 0o600});
    gone.path = join(root, `run-${randomUUID()}.json`);
    await writeFile(gone.path, JSON.stringify({phase: 'claiming', requestId: randomUUID()}));
    const client = new RunnerClient({server: 'http://127.0.0.1:1', credentialFile, stateDirectory: root, instances: []},
      {capabilities: () => caps, execute: async () => { throw new Error('Must never execute during recovery'); }},
      (async () => { throw new Error('No request expected'); }) as typeof fetch);
    await expect(client.recover()).resolves.toBeUndefined();
  } finally { gone.path = ''; await rm(root, {recursive: true, force: true}); }
});
