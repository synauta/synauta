// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readLicensePolicy} from '../scripts/check-licenses.mjs';
import {checkProductInventory} from '../scripts/check-product-inventory.mjs';
const source=fileURLToPath(new URL('..',import.meta.url));
test('release guard rejects version drift, stale public inventory and accidental workspace publication',()=>{
  const root=mkdtempSync(join(tmpdir(),'synauta-inventory-'));
  try {
    const files=['docs/adr/0007-licensing.md','docs/packages-and-releases.md','pyproject.toml','js/index.mjs','packages/contracts/src/adapter.ts','packaging/runner-npm-shrinkwrap.json',...readLicensePolicy(source).packages.filter(p=>p.directory!=='src/synauta').map(p=>`${p.directory}/package.json`)];
    for(const file of files){mkdirSync(dirname(join(root,file)),{recursive:true});copyFileSync(join(source,file),join(root,file));}
    assert.deepEqual(checkProductInventory(root),[]);
    const file=join(root,'packages/runner/package.json'),original=readFileSync(file,'utf8'),pkg=JSON.parse(original);
    pkg.version='0.0.1';writeFileSync(file,JSON.stringify(pkg));
    assert.match(checkProductInventory(root).join('\n'),/Product version mismatch/);
    writeFileSync(file,original);pkg.version=JSON.parse(original).version;pkg.private=false;writeFileSync(file,JSON.stringify(pkg));
    assert.match(checkProductInventory(root).join('\n'),/must remain private/);
    writeFileSync(file,original);
    const doc=join(root,'docs/packages-and-releases.md');writeFileSync(doc,readFileSync(doc,'utf8').replace('`@synauta/runner`','`incorrect`'));
    assert.match(checkProductInventory(root).join('\n'),/table is stale/);
    assert.deepEqual(checkProductInventory(root,true),[]);assert.deepEqual(checkProductInventory(root),[]);
    const runtime=join(root,'packages/contracts/src/adapter.ts');
    writeFileSync(runtime,readFileSync(runtime,'utf8').replace(/ROOMS_VERSION = '[^']+'/,"ROOMS_VERSION = '0.0.1'"));
    assert.match(checkProductInventory(root).join('\n'),/Runtime version mismatch/);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('published versions point to live channels independently of the source inventory',()=>{
  const doc=readFileSync(join(source,'docs/packages-and-releases.md'),'utf8');
  const channels=doc.split('## Published artifacts and release channels')[1].split('\n## ')[0];
  for(const url of [
    'https://registry.npmjs.org/synauta',
    'https://github.com/synauta/homebrew-tap',
    'https://github.com/synauta/synauta/pkgs/container/synauta',
    'https://github.com/synauta/synauta/releases',
    'https://pypi.org/project/synauta/'
  ]) assert.ok(channels.includes(']('+url+')'),url);
  assert.doesNotMatch(channels,/\b\d+\.\d+\.\d+\b/);
});
