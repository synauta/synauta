// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtemp, cp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
vi.mock('node:fs/promises',async original=>({...await original<typeof fs>()}));
import { validateGovernanceDirectory } from '../../packages/cli/src/governance.js';
const exec = promisify(execFile);
it('runs the built public command without owner credentials or server connectivity', async () => {
  const {stdout} = await exec(process.execPath, ['js/cli.mjs','governance','validate','examples/governance'], {env:{PATH:process.env.PATH, SYNAUTA_OWNER_TOKEN_FILE:'/nonexistent', SYNAUTA_URL:'https://unreachable.invalid'}});
  expect(JSON.parse(stdout)).toEqual({valid:true, workspace:'example-project', goals:1});
});
it('refuses symlink files, symlink directories and malformed files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-governance-'));
  try {
    const directory = join(root, 'governance'); await cp('examples/governance', directory, {recursive:true});
    await writeFile(join(root,'private.yaml'), 'private: do-not-print');
    await rm(join(directory,'roles.yaml')); await symlink(join(root,'private.yaml'), join(directory,'roles.yaml'));
    const result = await validateGovernanceDirectory(directory);
    expect(result.ok).toBe(false); expect(JSON.stringify(result)).not.toContain('do-not-print');
    await symlink(directory, join(root,'linked')); expect((await validateGovernanceDirectory(join(root,'linked'))).ok).toBe(false);
  } finally { await rm(root,{recursive:true, force:true}); }
});

it('detects a goals directory replaced between inspection and a file read',async()=>{
  const root=await mkdtemp(join(tmpdir(),'synauta-governance-race-'));
  try{
    const directory=join(root,'governance');await cp('examples/governance',directory,{recursive:true});
    const original=fs.open;
    const spy=vi.spyOn(fs,'open').mockImplementationOnce(async(...args)=>{
      await fs.rename(join(directory,'goals'),join(root,'old-goals'));
      await fs.symlink(join(root,'old-goals'),join(directory,'goals'));
      return original(...args);
    });
    try{expect((await validateGovernanceDirectory(directory)).ok).toBe(false);}finally{spy.mockRestore();}
  }finally{await rm(root,{recursive:true,force:true});}
});
