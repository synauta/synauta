// SPDX-License-Identifier: AGPL-3.0-only
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {AcpExecutor, runAcp} from '../dist/main.js';

let root: string, file: string, record: string;
beforeEach(async()=>{
  root = await mkdtemp(join(tmpdir(),'synauta-lock-'));
  file = join(root,'acp.json');
  record = join(root,'state','acp.lock','process.json');
  await mkdir(join(root,'state','acp.lock'),{recursive:true,mode:0o700});
  const instanceId = randomUUID();
  await writeFile(file,JSON.stringify({connectionFile:'connection.json',agents:[{instanceId,command:process.execPath,cwd:root,args:[]}]}),{mode:0o600});
  await writeFile(join(root,'connection.json'),JSON.stringify({server:'https://example.invalid',stateDirectory:'state',
    credentialFile:'unused',instances:[{id:instanceId}]}),{mode:0o600});
  // Stop before any real agent or connection starts.
  vi.spyOn(AcpExecutor.prototype,'start').mockImplementation(async()=>{
    expect(JSON.parse(await readFile(record,'utf8')).pid).toBe(process.pid);
    throw new Error('fixture reached startup');
  });
});
afterEach(async()=>{vi.restoreAllMocks();await rm(root,{recursive:true,force:true});});

it('recovers the lock of an exited process and excludes a competing restart',async()=>{
  const child=spawnSync(process.execPath,['-e','']);
  expect(child.status).toBe(0);
  await writeFile(record,JSON.stringify({pid:child.pid,startedAt:new Date().toISOString()}));
  let release!: () => void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  vi.mocked(AcpExecutor.prototype.start).mockImplementation(async()=>{
    await held;
    throw new Error('fixture reached startup');
  });
  const attempt=()=>runAcp(file).catch((error:Error)=>error.message);
  const attempts=[attempt(),attempt()];
  try {
    expect(await Promise.race(attempts)).toContain('ACP state is locked');
    await expect.poll(async()=>JSON.parse(await readFile(record,'utf8')).pid).toBe(process.pid);
  } finally { release(); }
  expect(await Promise.all(attempts)).toContain('fixture reached startup');
  expect(AcpExecutor.prototype.start).toHaveBeenCalledTimes(1);
  await expect(readFile(record)).rejects.toMatchObject({code:'ENOENT'});
});

it('recovers a lock predating the process that now has its PID',async()=>{
  await writeFile(record,JSON.stringify({pid:process.pid,startedAt:'2000-01-01T00:00:00.000Z'}));
  await expect(runAcp(file)).rejects.toThrow('fixture reached startup');
});

it.each(['live','invalid'])('leaves a %s lock alone',async kind=>{
  const owner=kind==='live'?JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}):'{';
  await writeFile(record,owner);
  await expect(runAcp(file)).rejects.toThrow('ACP state is locked');
  expect(await readFile(record,'utf8')).toBe(owner);
  expect(AcpExecutor.prototype.start).not.toHaveBeenCalled();
});

it('checks the birth time of a separate process before replacing a reused PID',async()=>{
  const child=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore']});
  await once(child,'spawn');
  try {
    await writeFile(record,JSON.stringify({pid:child.pid,startedAt:new Date().toISOString()}));
    await expect(runAcp(file)).rejects.toThrow('ACP state is locked');
    await writeFile(record,JSON.stringify({pid:child.pid,startedAt:'2000-01-01T00:00:00.000Z'}));
    await expect(runAcp(file)).rejects.toThrow('fixture reached startup');
  } finally {
    const done=once(child,'exit');
    child.stdin.end();
    await done;
  }
});
