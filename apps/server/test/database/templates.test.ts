// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {drizzle} from 'drizzle-orm/node-postgres';
import {migrate} from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {ROOM_TEMPLATES,RoomView,TemplateView} from '@synauta/contracts';
import {LocalAttachmentStorage} from '../../src/attachment-storage.js';
import {applyMigrations} from '../../src/database.js';
import {IdentityStore} from '../../src/identity-store.js';
import {createWorkspaces} from '../../src/workspaces.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated test database required');
const pool = new pg.Pool({connectionString:url});
let dir:string;
beforeAll(async () => {dir = await mkdtemp(join(tmpdir(),'templates-')); await applyMigrations(pool);});
afterAll(async () => {await pool.end(); await rm(dir,{recursive:true,force:true});});

async function installation(db:pg.Pool, brokered=false) {
  const owner = async () => (await db.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example',$1) RETURNING id",[randomUUID()])).rows[0]!.id;
  const bootstrapOwner = await owner();
  const origin = 'https://example.com';
  const oidc = {issuer:origin+'/'+randomUUID(),bootstrapSubject:'operator',clientId:'example',clientSecret:'fixture',
    accessRole:'member',maxWorkspaces:1000,providers:{github:'github',google:'google'}};
  const {app,auth} = createWorkspaces({pool:db,...brokered ? {loginConfig:{oidc,ownerKeyLogin:false}} : {},bootstrapOwner,publicOrigin:origin,storage:new LocalAttachmentStorage(dir),ownerToken:randomUUID(),ready:async()=>{}});
  function browser(id:string) {
    const {cookie,session} = auth.issue(id);
    return async (path:string,method='GET',body?:unknown,status=200) => {
      const response = await app.request('/v1/'+path,{method,headers:{cookie,origin,'x-synauta-csrf':session.csrf,'content-type':'application/json'},
        ...body === undefined ? {} : {body:typeof body === 'string' ? body : JSON.stringify(body)}});
      const data:unknown = await response.json();
      expect(response.status,method+' '+path+' '+JSON.stringify(data).slice(0,100)).toBe(status);
      return data;
    };
  }
  const operator = browser(bootstrapOwner);
  if (brokered) {
    await operator('templates','POST',{scope:'site',...content},403);
    const identities = new IdentityStore(db,oidc,bootstrapOwner);
    const resolve = (subject:string) => identities.resolve({issuer:oidc.issuer,subject,name:'Example'});
    expect(await resolve(oidc.bootstrapSubject)).toBe(bootstrapOwner);
    return {operator,user:browser(await resolve('member'))};
  }
  return {operator,user:browser(await owner())};
}
const content = {name:'Report',description:'Writing',rules:'Review\nDraft'};
it('limits site writes to the operator and isolates Mine even by id, history, export, copy and room selection',async()=>{
  const {operator,user} = await installation(pool,true);
  expect(await user('templates')).toMatchObject({canManageSite:false});
  const site = TemplateView.parse(await operator('templates','POST',{scope:'site',...content}));
  const path = 'templates/'+site.id;
  expect(await user(path)).toEqual(site);
  await user('templates','POST',{scope:'site',...content},403);
  await user(path,'PATCH',{version:1,...content},403);
  await user(path+'/archive','POST',{version:1},403);
  await user(path+'/copy','POST',{scope:'site',name:'Other'},403);
  const mine = TemplateView.parse(await user(path+'/copy','POST',{scope:'mine',name:'Other'}));
  expect(mine).toMatchObject({name:'Other',scope:'mine',rules:content.rules});
  const privatePath = 'templates/'+mine.id;
  expect(JSON.stringify(await operator('templates'))).not.toContain(mine.id);
  for (const suffix of ['','/versions','/export']) await operator(privatePath+suffix,'GET',undefined,404);
  await operator(privatePath+'/copy','POST',{scope:'mine',name:'Copy'},404);
  await operator(privatePath,'PATCH',{version:1,...content},404);
  await operator(privatePath+'/archive','POST',{version:1},404);
  await operator('rooms','POST',{title:'Denied',rulesTemplate:mine.id},404);
  expect(await user(privatePath,'PATCH',{version:1,...content})).toMatchObject({version:2});
  await user(privatePath+'/archive','POST',{version:2});
  await user('rooms','POST',{title:'Archived',rulesTemplate:mine.id},409);
  expect(await user('templates?archived=true')).toMatchObject({templates:[{id:mine.id}]});
});

it('keeps suggestions with the template version and applies only the owner’s explicit choices', async()=>{
  const {operator,user} = await installation(pool);
  const suggestedAuthorization = {level:'hands_off',rows:{spend:'never'}};
  const site = TemplateView.parse(await operator('templates','POST',{scope:'site',...content,suggestedAuthorization}));
  const create = {title:'Report',rulesTemplate:site.id,rulesTemplateVersion:1};
  const room = RoomView.parse(await user('rooms','POST',create));
  expect(room.authorization).toEqual({level:'balanced',rows:{}});
  expect(await user('rooms','POST',{...create,authorization:site.suggestedAuthorization}))
    .toMatchObject({authorization:suggestedAuthorization,exceptions:[]});

  const path = 'templates/'+site.id, saved = 'rooms/'+room.id;
  const file = await user(path+'/export');
  expect(file).toEqual({format:'synauta.room-template.v1',...content,suggestedAuthorization});
  const mine = TemplateView.parse(await user('templates/import','POST',file));
  expect(mine).toMatchObject({scope:'mine',suggestedAuthorization});
  expect(await user('templates/'+mine.id+'/export')).toEqual(file);
  const next = {level:'careful',rows:{}};
  await operator(path,'PATCH',{...content,rules:'New rules',version:1,suggestedAuthorization:next});
  expect(await user(path+'/versions')).toMatchObject([{suggestedAuthorization:next},{suggestedAuthorization}]);
  expect(await user(saved)).toEqual(room);
  await user('rooms','POST',{...create,authorization:suggestedAuthorization},409);
  expect(await user(saved,'PATCH',{authorization:suggestedAuthorization})).toMatchObject({authorization:suggestedAuthorization});
  expect(await user(saved+'/template-update','POST',{id:site.id,version:2,fromVersion:1,rules:room.rules}))
    .toMatchObject({rules:'New rules',authorization:suggestedAuthorization,exceptions:[]});
});

it('rejects extra permissions in a file or a template edit', async()=>{
  const {user} = await installation(pool);
  const file = {...content,format:'synauta.room-template.v1'};
  const mine = TemplateView.parse(await user('templates/import','POST',file));
  for (const extra of [{target:'example/app'},{exceptions:[]},{allowedCommands:['pnpm test']},{unknown:true}]) {
    const suggestedAuthorization = {level:'hands_off',...extra};
    for (const data of [{...file,...extra},{...file,suggestedAuthorization}])
      expect(await user('templates/import','POST',data,400)).toMatchObject({error:'invalid_template_file'});
    await user('templates/'+mine.id,'PATCH',{...content,version:1,suggestedAuthorization},400);
  }
  for (const rows of [{release:'automatic'},{change_goal:'automatic'},{commands:'ask'}])
    await user('templates/import','POST',{...file,suggestedAuthorization:{level:'hands_off',rows}},400);
  expect(await user('templates/'+mine.id)).toEqual(mine);
});

it('pins room rules, compares local edits, and takes only the reviewed update',async()=>{
  const {operator,user} = await installation(pool);
  const {id} = TemplateView.parse(await operator('templates','POST',{scope:'site',...content}));
  const room = RoomView.parse(await user('rooms','POST',{title:'Report',rulesTemplate:id,rulesTemplateVersion:1}));
  const path = 'rooms/'+room.id, update = path+'/template-update';
  expect(room).toMatchObject({rules:content.rules,rulesTemplate:id,rulesTemplateVersion:1});
  expect(await user(update)).toBeNull();
  const edit = {...content,rules:'Review\nPublish',version:1};
  await operator('templates/'+id,'PATCH',edit);
  await operator('templates/'+id,'PATCH',edit,409);
  expect(await user('templates/'+id+'/versions')).toMatchObject([{version:2,rules:edit.rules},{version:1,rules:content.rules}]);
  expect(await user(path)).toEqual(room);
  expect(await user('rooms','POST',{title:'New',rulesTemplate:id})).toMatchObject({rules:edit.rules,rulesTemplateVersion:2});
  await user('rooms','POST',{title:'Stale',rulesTemplate:id,rulesTemplateVersion:1},409);
  const rules = 'Review\nLocal';
  await user(path,'PATCH',{rules,rulesTemplate:id});
  expect(await user(update)).toMatchObject({rules,fromVersion:1,latest:{version:2},difference:{line:2,removed:['Local'],added:['Publish']}});
  const take = {id,fromVersion:1,version:2,rules};
  await operator(update,'GET',undefined,404);
  await operator(update,'POST',take,404);
  await user(update,'POST',{...take,rules:content.rules},409);
  expect(await user(path)).toMatchObject({rules,rulesTemplateVersion:1});
  expect(await user(update,'POST',take)).toMatchObject({rules:edit.rules,rulesTemplateVersion:2});
  expect(await user(update)).toBeNull();
  await user(update,'POST',take,409);
});

it('upgrades a populated installation once and carries only validated template data between installations',async()=>{
  const name = 'synauta_test_templates_'+randomUUID().replaceAll('-','');
  const target = new URL(url!); target.pathname = '/'+name;
  await pool.query(`CREATE DATABASE "${name}"`);
  const old = new pg.Pool({connectionString:target.href});
  try {
    const folder = join(dir,'old');
    await cp(new URL('../../migrations/',import.meta.url),folder,{recursive:true});
    const journal = join(folder,'meta','_journal.json');
    const data = JSON.parse(await readFile(journal,'utf8'));
    data.entries = data.entries.filter((entry:{idx:number}) => entry.idx < 74);
    await writeFile(journal,JSON.stringify(data));
    await migrate(drizzle(old),{migrationsFolder:folder});
    await old.query(`WITH person AS (INSERT INTO owners(display_name,auth_identity) VALUES ('Example','legacy') RETURNING id)
      INSERT INTO rooms(owner_id,title,limits,rules_template,rules) SELECT id,'Legacy','{}','general','Keep me' FROM person`);
    await applyMigrations(old);
    expect((await old.query('SELECT rules,rules_template_version FROM rooms')).rows).toEqual([{rules:'Keep me',rules_template_version:1}]);
    const {operator,user} = await installation(old);
    for (const seed of ROOM_TEMPLATES) expect(await operator('templates/'+seed.id)).toMatchObject({...seed,rules:seed.rules.trim(),version:1});
    await operator('templates/general','PATCH',{...content,version:1});
    await operator('templates/blank/archive','POST',{version:1});
    await applyMigrations(old);
    expect(await user('templates/general')).toMatchObject({...content,version:2});
    expect(await user('templates/blank')).toMatchObject({archived:true});
    const file = await user('templates/general/export');
    expect(file).toEqual({format:'synauta.room-template.v1',...content});
    const other = (await installation(pool)).user;
    const room = RoomView.parse(await other('rooms','POST',{title:'Unchanged',rules:'Original'}));
    const imported = TemplateView.parse(await other('templates/import','POST',JSON.stringify(file)));
    expect(imported).toMatchObject({...content,scope:'mine',version:1});
    expect(await other('templates/'+imported.id+'/export')).toEqual(file);
    await other('templates/import?scope=site','POST',file,403);
    await other('templates/import','POST','{',400);
    for (const invalid of [{}, {...content,format:'unknown'}, {...imported,format:'synauta.room-template.v1'},
      {...content,format:'synauta.room-template.v1',rules:'x'.repeat(8001)}]) expect(await other('templates/import','POST',invalid,400)).toEqual({error:'invalid_template_file'});
    expect(await other('templates/import','POST',' '.repeat(65536)+JSON.stringify(file),413)).toEqual({error:'request_too_large'});
    expect(await other('rooms/'+room.id)).toEqual(room);
  } finally {await old.end(); await pool.query(`DROP DATABASE "${name}"`);}
});
