// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {POSTGRES_IMAGE,restoreVolume,attachmentPath,verifyRunningAttachments} from '../scripts/ops/restore-plan.mjs';
const config=()=>({services:{database:{image:POSTGRES_IMAGE,environment:{POSTGRES_USER:'synauta',POSTGRES_DB:'synauta',POSTGRES_PASSWORD_FILE:'/run/secrets/database-password'},volumes:[{type:'volume',source:'postgres-data',target:'/var/lib/postgresql'}]}},volumes:{'postgres-data':{name:'synauta-restore_postgres-data'}}});
test('accepts only the exact new project volume',()=>assert.equal(restoreVolume(config(),'synauta-restore'),'synauta-restore_postgres-data'));
for(const [name,change] of [
 ['renamed volume',c=>{c.volumes['postgres-data'].name='existing-production';}],
 ['external volume',c=>{c.volumes['postgres-data'].external=true;}],
 ['driver bind options',c=>{c.volumes['postgres-data'].driver_opts={type:'none',device:'/existing',o:'bind'};}],
 ['database bind mount',c=>{c.services.database.volumes[0].type='bind';}],
 ['alternate data path',c=>{c.services.database.volumes[0].target='/existing';}],
 ['additional storage',c=>{c.services.database.volumes.push({type:'bind',source:'/existing',target:'/data'});}],
 ['custom entrypoint',c=>{c.services.database.entrypoint=['custom'];}],
 ['external host settings',c=>{c.services.database.environment.PGHOST='external.example.invalid';}],
 ['custom image',c=>{c.services.database.image='unreviewed';}],
]) test(`refuses ${name} before starting a database`,()=>{const c=config();change(c);assert.throws(()=>restoreVolume(c,'synauta-restore'));});

const attachments=()=>({services:{server:{environment:{ATTACHMENTS_DIR:'/var/lib/synauta/attachments'},volumes:[{type:'bind',source:'/private/deployment/.local/attachments',target:'/var/lib/synauta/attachments'}]}}});
test('checks configured and running attachment storage against the archived path',()=>{
 const expected=attachmentPath(attachments(),'/private/deployment');
 const running={Config:{Env:['ATTACHMENTS_DIR=/var/lib/synauta/attachments']},Mounts:[{Type:'bind',Source:expected,Destination:'/var/lib/synauta/attachments',RW:true}]};
 verifyRunningAttachments(running,expected);
 running.Mounts[0].Source='/private/other-files';assert.throws(()=>verifyRunningAttachments(running,expected));
});
for(const [name,change] of [
 ['moved attachment directory',c=>{c.services.server.volumes[0].source='/private/other-files';}],
 ['named attachment volume',c=>{c.services.server.volumes[0].type='volume';}],
 ['changed storage environment',c=>{c.services.server.environment.ATTACHMENTS_DIR='/other';}],
 ['nested attachment mount',c=>{c.services.server.volumes.push({type:'bind',source:'/other',target:'/var/lib/synauta/attachments/nested'});}]
])test(`refuses ${name}`,()=>{const c=attachments();change(c);assert.throws(()=>attachmentPath(c,'/private/deployment'));});
