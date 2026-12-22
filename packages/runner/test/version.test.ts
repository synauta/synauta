// SPDX-License-Identifier: AGPL-3.0-only
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {it,expect} from 'vitest';
import {BUILD_INFO,RUNNER_UPGRADE} from '@synauta/contracts';
import {RunnerClient,type Executor} from '../src/client.js';
import {installMethod} from '../src/installation.js';
const executor:Executor={features:()=>['task-handoff'],capabilities:()=>{throw new Error('No instances');},execute:async()=>{throw new Error('Must not execute');}};
it('reports the loaded runtime, never retries without a version and refuses incompatible servers without fallback',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'synauta-version-')),credential=join(directory,'credential');await writeFile(credential,'a'.repeat(64),{mode:0o600});
  try {
    const bodies:Record<string,unknown>[]=[];
    const config={server:'http://127.0.0.1:1',credentialFile:credential,stateDirectory:directory,instances:[]};
    const fetcher:typeof fetch=async(_url,init)=>{
      bodies.push(JSON.parse(String(init!.body)));
      return Response.json({error:'invalid_request'},{status:400});
    };
    await expect(new RunnerClient(config,executor,fetcher).register()).rejects.toThrow();
    expect(bodies).toHaveLength(1);expect(bodies[0]?.software).toMatchObject({version:BUILD_INFO.version,protocol:{min:1,max:1}});
    let rejectedCalls=0;const reject:typeof fetch=async()=>{rejectedCalls++;return Response.json({error:'runner_unsupported',minimumVersion:'0.4.0',message:'private /workspace/secret',protocol:{min:1,max:1}},{status:409});};
    await expect(new RunnerClient(config,executor,reject).run()).rejects.toMatchObject({unsupported:true,code:'runner_unsupported',message:RUNNER_UPGRADE});
    expect(rejectedCalls).toBe(1);
    expect(installMethod('/opt/homebrew/Cellar/synauta/0.2.1/libexec/runtime/runner/main.js')).toBe('homebrew');
    expect(installMethod('/prefix/lib/node_modules/synauta/runtime/runner/main.js')).toBe('npm');
    expect(installMethod('/project/node_modules/synauta/runtime/runner/main.js')).toBe('unknown');
  }finally{await rm(directory,{recursive:true,force:true});}
});
