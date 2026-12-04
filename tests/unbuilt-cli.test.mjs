// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

test('legacy configuration commands work in an unbuilt checkout',()=>{
  const root=mkdtempSync(join(tmpdir(),'synauta-unbuilt-'));
  try {
    for(const name of ['cli.mjs','legacy-cli.mjs','index.mjs','node-support.mjs'])copyFileSync(new URL('../js/'+name,import.meta.url),join(root,name));
    const run=(args)=>spawnSync(process.execPath,[join(root,'cli.mjs'),...args],{cwd:root,encoding:'utf8'});
    const init=run(['init','project']);assert.equal(init.status,0,init.stderr);
    const valid=run(['validate',join(root,'project','synauta.json'),'--json']);assert.equal(valid.status,0,valid.stderr);assert.equal(JSON.parse(valid.stdout).valid,true);
    const version=run(['--version']);assert.equal(version.status,2);assert.match(version.stderr,/Build this checkout with pnpm build/);assert.equal(version.stdout,'');
  } finally {rmSync(root,{recursive:true,force:true});}
});
