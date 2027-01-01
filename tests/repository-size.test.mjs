// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

function workspace(t) {
  const root=mkdtempSync(join(tmpdir(),'synauta-size-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {
    write(file,text){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),text);},
    remove(file){rmSync(join(root,file));},
    git(...args){const r=spawnSync('git',['-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false',...args],{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);},
    run(script,...args){return spawnSync(process.execPath,[fileURLToPath(new URL(`../scripts/${script}`,import.meta.url)),...args],{cwd:root,encoding:'utf8'});}
  };
}

test('count:lines counts each revision by its own files, each file once',t=>{
  const w=workspace(t);
  w.write('apps/web/src/old.ts','1\n2\n3\n');w.write('packages/acp/broker/src/a.ts','1\n2');
  w.git('init','-q');w.git('add','.');w.git('commit','-qm','before');w.git('tag','before');
  w.remove('apps/web/src/old.ts');
  for(const file of ['tests/a.mjs','scripts/test/a.ts','apps/web/test/a.ts','scripts/a.mjs','docs/a.md','apps/server/migrations/0000_a.sql'])w.write(file,'1\n');
  w.write('docs/a.png','\0\n\n');
  w.git('add','.');w.git('commit','-qm','after');
  assert.deepEqual(w.run('count-lines.mjs','before').stdout.trim().split('\n').slice(1).map(line=>line.split(/ +/)),
    [['product','2','-3'],['tests','3','+3'],['docs','1','+1'],['scripts','1','+1']]);
  const unknown=w.run('count-lines.mjs','missing');
  assert.notEqual(unknown.status,0);assert.match(unknown.stderr,/missing/);
});

test('the snapshot check accepts only the newest snapshot and says what to delete',t=>{
  const w=workspace(t),meta='apps/server/migrations/meta';
  w.write(`${meta}/_journal.json`,JSON.stringify({entries:[{idx:0,tag:'0000_a'},{idx:1,tag:'0001_b'}]}));
  const rejected=()=>{const r=w.run('check-snapshots.mjs');assert.equal(r.status,1);assert.match(r.stderr,/only the newest snapshot, 0001_snapshot\.json[^]*delete the older snapshot/);};
  rejected();
  w.write(`${meta}/0000_snapshot.json`,'{}');rejected();
  w.write(`${meta}/0001_snapshot.json`,'{}');rejected();
  w.remove(`${meta}/0000_snapshot.json`);assert.equal(w.run('check-snapshots.mjs').status,0);
});
