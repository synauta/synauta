// SPDX-License-Identifier: AGPL-3.0-only
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {it,expect} from 'vitest';
import {requestUpgrade,activeUpgrade,clearUpgrade} from '../src/upgrade-state.js';
it('resumes after an interrupted or expired upgrade and never clears another live request',async()=>{
  const state=await mkdtemp(join(tmpdir(),'synauta-upgrade-'));
  try{
    const first=await requestUpgrade(state);expect(await activeUpgrade(state)).toEqual(first);
    await expect(requestUpgrade(state)).rejects.toThrow('already exists');
    await clearUpgrade(state,{...first,token:'f'.repeat(36)});expect(await activeUpgrade(state)).toEqual(first);
    await writeFile(join(state,'upgrade-request'),JSON.stringify({...first,expiresAt:Date.now()-1}),{mode:0o600});
    expect(await activeUpgrade(state)).toBeNull();const second=await requestUpgrade(state);expect(second.token).not.toBe(first.token);
    await clearUpgrade(state,first);expect(JSON.parse(await readFile(join(state,'upgrade-request'),'utf8')).token).toBe(second.token);
    await clearUpgrade(state,second);expect(await activeUpgrade(state)).toBeNull();
    const dead={...first,pid:2147483647};await writeFile(join(state,'upgrade-request'),JSON.stringify(dead),{mode:0o600});
    expect(await activeUpgrade(state)).toBeNull();await clearUpgrade(state,await requestUpgrade(state));
  }finally{await rm(state,{recursive:true,force:true});}
});
