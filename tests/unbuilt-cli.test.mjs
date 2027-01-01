// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {version} from '../js/index.mjs';

test('legacy configuration commands work in an unbuilt checkout',()=>{
  const root=mkdtempSync(join(tmpdir(),'synauta-unbuilt-'));
  try {
    for(const name of ['cli.mjs','legacy-cli.mjs','index.mjs','node-support.mjs'])copyFileSync(new URL('../js/'+name,import.meta.url),join(root,name));
    const run=(args)=>spawnSync(process.execPath,[join(root,'cli.mjs'),...args],{cwd:root,encoding:'utf8'});
    const init=run(['init','project']);assert.equal(init.status,0,init.stderr);
    const valid=run(['validate',join(root,'project','synauta.json'),'--json']);assert.equal(valid.status,0,valid.stderr);assert.equal(JSON.parse(valid.stdout).valid,true);
    const plain=run(['--version']);assert.equal(plain.status,0);assert.equal(plain.stdout,version+'\n');assert.equal(plain.stderr,'');
    const details=run(['version']);assert.equal(details.status,2);assert.match(details.stderr,/Build this checkout with pnpm build/);assert.equal(details.stdout,'');
    // connect reaches the room and runner commands, not the general help.
    const connect=run(['connect','https://synauta.example']);assert.equal(connect.status,2);assert.match(connect.stderr,/Build this checkout with pnpm build/);
    for(const args of [['login','https://synauta.example'],['logout'],['assistant','guide'],['room','list'],['participant','list'],['work','list']]){const routed=run(args);assert.equal(routed.status,2);assert.match(routed.stderr,/Build this checkout with pnpm build/);}
  } finally {rmSync(root,{recursive:true,force:true});}
});
