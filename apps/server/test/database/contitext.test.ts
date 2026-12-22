// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,expect,it} from 'vitest';
import pg from 'pg';
import {CompletePost} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {ContitextIntegration} from '../../src/contitext.js';
import {chatCapabilities} from './fixtures.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url,max:6});
const origin='https://rooms.example.invalid',api='https://api.contitext.invalid',as='https://app.contitext.invalid',secretToken='ct_synthetic_token_value';
let store:RoomStore;const requests:string[]=[];
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const owner=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Contitext fixture',$1) RETURNING id",[randomUUID()])).rows[0];store=new RoomStore(pool,owner.id);requests.length=0;});
const fetcher:typeof fetch=async(input,init)=>{
  const target=new URL(String(input));requests.push(`${init?.method??'GET'} ${target.origin}${target.pathname}`);
  const auth=new Headers(init?.headers).get('authorization');
  if(target.href===`${api}/.well-known/oauth-protected-resource/mcp`)return Response.json({resource:`${api}/mcp`,authorization_servers:[as]});
  if(target.href===`${as}/.well-known/oauth-authorization-server`)return Response.json({issuer:as,authorization_endpoint:`${as}/oauth/authorize`,token_endpoint:`${as}/oauth/token`,registration_endpoint:`${as}/oauth/register`});
  if(target.href===`${as}/oauth/register`){const body=JSON.parse(String(init?.body));expect(body.redirect_uris).toEqual([`${origin}/integrations/contitext/callback`]);expect(body.token_endpoint_auth_method).toBe('none');return Response.json({client_id:'synauta-client'});}
  if(target.href===`${as}/oauth/token`){const body=new URLSearchParams(String(init?.body));expect(body.get('code_verifier')).toBeTruthy();return body.get('code')==='good'?Response.json({access_token:secretToken,token_type:'Bearer'}):Response.json({error:'invalid_grant'},{status:400});}
  if(auth!==`Bearer ${secretToken}`)return Response.json({error:'unauthorized'},{status:401});
  if(target.pathname==='/v1/me')return Response.json({user:'jessy',name:'Jessy'});
  if(target.pathname==='/v1/projects')return Response.json([{project:'synauta',full_name:'jessy/synauta',display_name:'Synauta',owner:'jessy',role:'owner',state:'active'}]);
  if(target.pathname==='/v1/resolve')return Response.json({full_name:'jessy/'+target.searchParams.get('project')});
  if(target.pathname==='/v1/projects/jessy/synauta')return Response.json({full_name:'jessy/synauta',display_name:'Synauta',latest_handoff:{payload:{summary:'Streaming fixes landed.',next_action:'Deploy to next.'},author:'Codex',created_at:'2026-12-10T00:00:00+00:00'}});
  return Response.json({error:'not_found'},{status:404});
};
async function link(integration:ContitextIntegration){
  const begun=await integration.start(store.ownerId),start=new URL(begun.url);
  expect(start.origin+start.pathname).toBe(`${as}/oauth/authorize`);
  expect(Object.fromEntries(start.searchParams)).toMatchObject({client_id:'synauta-client',scope:'context',code_challenge_method:'S256',resource:`${api}/mcp`,redirect_uri:`${origin}/integrations/contitext/callback`});
  const callback=new URL(`${origin}/integrations/contitext/callback`);callback.search=new URLSearchParams({state:start.searchParams.get('state')!,code:'good'}).toString();
  await expect(integration.finish(callback,undefined)).rejects.toMatchObject({code:'contitext_link_failed'});
  const again=await integration.start(store.ownerId);callback.searchParams.set('state',new URL(again.url).searchParams.get('state')!);
  await expect(integration.finish(callback,begun.binding)).rejects.toMatchObject({code:'contitext_link_failed'});
  const third=await integration.start(store.ownerId);callback.searchParams.set('state',new URL(third.url).searchParams.get('state')!);
  expect(await integration.finish(callback,third.binding)).toBe(store.ownerId);
}

it('links an account with PKCE, keeps the token encrypted and lists projects',async()=>{
  const integration=new ContitextIntegration(pool,origin,'a'.repeat(64),api,fetcher);
  expect(await integration.status(store.ownerId)).toMatchObject({linked:false});
  await link(integration);
  expect(await integration.status(store.ownerId)).toMatchObject({linked:true,account:'jessy',defaultProject:null});
  const row=(await pool.query('SELECT token FROM contitext_links WHERE owner_id=$1',[store.ownerId])).rows[0];
  expect(row.token).toMatch(/^v1:/);expect(row.token).not.toContain(secretToken);
  expect(await integration.projects(store.ownerId)).toEqual([{ref:'synauta',fullName:'jessy/synauta',displayName:'Synauta',role:'owner'}]);
  // A second link reuses the registered client.
  const registered=requests.filter(r=>r.endsWith('/oauth/register')).length;expect(registered).toBeLessThanOrEqual(1);
  await link(integration);expect(requests.filter(r=>r.endsWith('/oauth/register'))).toHaveLength(registered);
  // A different server secret cannot read the token: the person must link again.
  await expect(new ContitextIntegration(pool,origin,'b'.repeat(64),api,fetcher).projects(store.ownerId)).rejects.toMatchObject({code:'contitext_relink_required'});
  await integration.unlink(store.ownerId);expect(await integration.status(store.ownerId)).toMatchObject({linked:false});
});

it('rejects a callback with an unknown or reused state',async()=>{
  const integration=new ContitextIntegration(pool,origin,'a'.repeat(64),api,fetcher);
  const begun=await integration.start(store.ownerId),start=new URL(begun.url);
  const callback=new URL(`${origin}/integrations/contitext/callback?code=good&state=${'x'.repeat(43)}`);
  await expect(integration.finish(callback,begun.binding)).rejects.toMatchObject({code:'contitext_link_failed'});
  callback.searchParams.set('state',start.searchParams.get('state')!);
  await integration.finish(callback,begun.binding);
  await expect(integration.finish(callback,begun.binding)).rejects.toMatchObject({code:'contitext_link_failed'});
});

it('gives new rooms the default project and tells a capable connector about it',async()=>{
  const integration=new ContitextIntegration(pool,origin,'a'.repeat(64),api,fetcher);
  await link(integration);await integration.setDefault(store.ownerId,'synauta');
  const room=await store.createRoom({title:'Default project'});expect(room.contitextProject).toBe('synauta');
  expect((await store.createRoom({title:'No project',contitextProject:null})).contitextProject).toBeNull();
  expect((await integration.handoff(store.ownerId,'synauta'))?.summary).toBe('Streaming fixes landed.');
  const runners=new RunnerStore(store),created=await runners.create('Fixture'),id=created.runner.id;
  const model=await store.createModel({name:'Fixture agent',providerRef:'external',model:'fixture',executionTarget:`runner:${id}`});
  await runners.register(id,{protocol:'v1', software:testSoftware,features:['execution-timing','contitext-project'],instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]} as never);
  await store.addParticipant(room.id,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});
  await store.postMessage(room.id,'@agent Status?',randomUUID());
  const work=(await runners.claim(id,randomUUID())).work!;
  expect(work.context.contitext).toEqual({project:'synauta',handoff:'Streaming fixes landed.\nNext: Deploy to next.'});
  await runners.complete(id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'Done',nativeSession:null,resumed:false,usage:null}));
  await store.updateRoom(room.id,{contitextProject:null});expect((await store.getRoom(room.id)).contitextProject).toBeNull();
});
