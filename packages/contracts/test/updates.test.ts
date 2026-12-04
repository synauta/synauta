// SPDX-License-Identifier: Apache-2.0
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {it,expect} from 'vitest';
import {UpdateChecker,UPDATE_INTERVAL} from '../src/updates.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

it('fences successful and failed checks across restarts, concurrent callers, and notices',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'synauta-updates-'));let calls=0,now=Date.now();
  const fetcher:typeof fetch=async(url,options)=>{calls++;expect(url).toBe('https://registry.npmjs.org/synauta/latest');expect(Object.keys(options!.headers!)).toEqual(['user-agent','accept']);return Response.json({version:'9.0.0'});};
  const checker=()=>new UpdateChecker(join(dir,'npm.json'),'npm',{env:{},now:()=>now,fetcher});
  try{
    await Promise.all([checker().check(),checker().check()]);expect(calls).toBe(1);
    expect((await checker().check()).status).toBe('available');expect(calls).toBe(1);
    expect(await checker().notice()).toContain('9.0.0');expect(await checker().notice()).toBeNull();
    const cache=await readFile(join(dir,'npm.json'),'utf8');expect(cache).not.toContain('host');
    now+=UPDATE_INTERVAL+1;await checker().check();expect(calls).toBe(2);
    const failure=()=>new UpdateChecker(join(dir,'fail.json'),'npm',{env:{},now:()=>now,fetcher:async()=>{calls++;throw new Error('Offline');}});
    expect((await failure().check()).status).toBe('unavailable');await failure().check();expect(calls).toBe(3);
  }finally{await rm(dir,{recursive:true,force:true});}
});
it('makes zero requests when disabled or in CI and excludes prereleases from stable checks',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'synauta-updates-'));let calls=0;
  const fetcher:typeof fetch=async()=>{calls++;return Response.json({version:'9.0.0-rc.1'});};
  try{
    for(const env of [{CI:'true'},{SYNAUTA_UPDATE_CHECK:'0'}])expect((await new UpdateChecker(join(dir,'x'),'npm',{env,fetcher}).check()).status).toBe('disabled');
    expect(calls).toBe(0);
    expect((await new UpdateChecker(join(dir,'x'),'npm',{env:{},fetcher}).check()).status).toBe('unavailable');
    expect(calls).toBe(1);
  }finally{await rm(dir,{recursive:true,force:true});}
});
it('persists the request limit between separate processes and disables outbound calls',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'synauta-update-restarts-'));
  const script=`import {UpdateChecker} from ${JSON.stringify(new URL('../dist/updates.js',import.meta.url).href)};
    import {appendFile} from 'node:fs/promises';
    const checker=new UpdateChecker(process.argv[1],'npm',{env:JSON.parse(process.argv[3]),fetcher:async()=>{
      await appendFile(process.argv[2],'outbound metadata request\\n');return Response.json({version:'9.0.0'});
    }});console.log((await checker.check()).status);`;
  const run=promisify(execFile),cache=join(dir,'npm.json'),log=join(dir,'network.log');
  try{
    for(let n=0;n<2;n++)expect((await run(process.execPath,['--input-type=module','-e',script,cache,log,'{}'])).stdout.trim()).toBe('available');
    expect((await readFile(log,'utf8')).trim().split('\n')).toHaveLength(1);
    await rm(log);
    for(const env of [{SYNAUTA_UPDATE_CHECK:'0'},{CI:'true'}])expect((await run(process.execPath,['--input-type=module','-e',script,join(dir,'disabled.json'),log,JSON.stringify(env)])).stdout.trim()).toBe('disabled');
    await expect(readFile(log)).rejects.toMatchObject({code:'ENOENT'});
  }finally{await rm(dir,{recursive:true,force:true});}
});
