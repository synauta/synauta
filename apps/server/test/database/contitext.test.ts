// SPDX-License-Identifier: AGPL-3.0-only
import {legacyPlan} from './legacy-plan.js';
import {BrowserAuth} from '../../src/browser-auth.js';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createApp} from '../../src/app.js';
import {deliverContitext,enqueueContitext} from '../../src/contitext-outbox.js';

import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import pg from 'pg';
import {CompletePost,EventPost,WorkItemCreate,type RemoteWork} from '@synauta/contracts';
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
  if(target.pathname==='/v1/me')return Response.json({user:'sample',name:'Sample'});
  if(target.pathname==='/v1/projects')return Response.json([{project:'synauta',full_name:'sample/synauta',display_name:'Synauta',owner:'sample',role:'owner',state:'active'}]);
  if(target.pathname==='/v1/resolve')return Response.json({full_name:'sample/'+target.searchParams.get('project')});
  if(target.pathname==='/v1/projects/sample/synauta')return Response.json({full_name:'sample/synauta',display_name:'Synauta',latest_handoff:{payload:{summary:'Streaming fixes landed.',next_action:'Deploy to next.'},author:'Codex',created_at:'2026-12-10T00:00:00+00:00'}});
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
  expect(await integration.status(store.ownerId)).toMatchObject({linked:true,account:'sample',defaultProject:null});
  const row=(await pool.query('SELECT token FROM contitext_links WHERE owner_id=$1',[store.ownerId])).rows[0];
  expect(row.token).toMatch(/^v1:/);expect(row.token).not.toContain(secretToken);
  expect(await integration.projects(store.ownerId)).toEqual([{ref:'sample/synauta',fullName:'sample/synauta',displayName:'Synauta',role:'owner'}]);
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
  await link(integration);await integration.setDefault(store.ownerId,'sample/synauta');
  const room=await store.createRoom({title:'Default project'});expect(room.contitextProject).toBe('sample/synauta');
  expect((await store.createRoom({title:'No project',contitextProject:null})).contitextProject).toBeNull();
  expect((await integration.handoff(store.ownerId,'sample/synauta'))?.summary).toBe('Streaming fixes landed.');
  await expectAgentProject(room.id,'sample/synauta','Streaming fixes landed.\nNext: Deploy to next.');
  await store.updateRoom(room.id,{contitextProject:null});expect((await store.getRoom(room.id)).contitextProject).toBeNull();
});

async function expectAgentProject(roomId:string,project:string,handoff:string|null) {
  const runners=new RunnerStore(store),created=await runners.create('Fixture'),id=created.runner.id;
  const model=await store.createModel({name:'Fixture agent',providerRef:'external',model:'fixture',executionTarget:`runner:${id}`});
  await runners.register(id,{protocol:'v1', software:testSoftware,features:['execution-timing','contitext-project'],instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]} as never);
  await store.addParticipant(roomId,{modelId:model.id,handle:'agent',displayName:'Agent',position:0});
  await store.postMessage(roomId,'@agent Status?',randomUUID());
  const work=(await runners.claim(id,randomUUID())).work!;
  expect(work.context.contitext).toEqual({project,handoff});
  await runners.complete(id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'Done',nativeSession:null,resumed:false,usage:null}));
}

it('restores the project for a capable agent without a project picker or handoff read',async()=>{
  const integration=new ContitextIntegration(pool,origin,'a'.repeat(64),api,fetcher);
  await link(integration);
  const room=await store.createRoom({title:'Legacy',contitextProject:'sample/synauta'});
  await pool.query("UPDATE rooms SET contitext_project='synauta',record_milestones=NULL WHERE id=$1",[room.id]);
  createApp({ownerToken:'a'.repeat(64),store,contitext:integration,ready:async()=>{}});
  await expectAgentProject(room.id,'sample/synauta','Streaming fixes landed.\nNext: Deploy to next.');
  expect((await store.getRoom(room.id)).recordMilestones).toBeNull();
});

const entry = () => ({
  eventKey:randomUUID(),kind:'decision' as const,actor:{kind:'person' as const,name:'Reviewer'},
  target:{kind:'item' as const,id:randomUUID()},text:'Keep the draft.',
});

async function fixture(mode: 'collaborative' | 'human_only' = 'human_only') {
  const saved = new Map<string,{id:string;created_at:string}>();
  const calls:{path:string;body:Record<string,string>;auth:string|undefined}[]=[];
  const state = {latency:0,handoff:'',reads:0,mode:'ok',status:200,account:'sample',archived:'',names:['sample/demo','team/demo'],members:null as {user:string;name?:string;role:string}[]|null};
  function signal() {
    let resolve!:()=>void;
    const promise=new Promise<void>(done=>{resolve=done;});
    return {resolve,promise};
  }
  const arrived=signal(), release=signal();
  const server = createServer(async (req,res)=>{
    let raw='';
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    calls.push({path:req.url!,body,auth:req.headers.authorization});
    if (state.mode==='hold') { arrived.resolve(); await release.promise; }
    if (state.mode==='timeout') return;
    if (state.status!==200) { res.writeHead(state.status); res.end('private upstream diagnostic'); return; }
    const key=req.url!.split('/').slice(0,-1).join('/')+'/'+body.idempotency_key;
    const duplicate=saved.has(key);
    if (!duplicate) saved.set(key,{id:randomUUID(),created_at:new Date().toISOString()});
    if (state.mode==='lost') { res.destroy(); return; }
    res.end(JSON.stringify({...saved.get(key),duplicate}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  if (!address || typeof address==='string') throw new Error('Expected loopback listener');
  const transport:typeof fetch=async(input,init)=>{
    const path=new URL(String(input)).pathname;
    if (path==='/v1/me') return Response.json({user:state.account});
    if (path.endsWith('/members')) return state.members ? Response.json(state.members) : Response.json({error:'forbidden'},{status:403});
    if (path==='/v1/projects') {
      const archived=new URL(String(input)).searchParams.get('archived')==='true';
      return Response.json(state.names.filter(name=>archived || name!==state.archived)
        .map(full_name=>({full_name,project:full_name,role:'writer',state:full_name===state.archived?'archived':'active'})));
    }
    if (state.mode==='down') throw new TypeError('connection refused');
    if (path==='/v1/projects/team/demo' && init?.method!=='POST') {
      state.reads++;
      if (state.latency) await new Promise(resolve=>setTimeout(resolve,state.latency));
      if (state.mode==='slow-read') await release.promise;
      return Response.json({full_name:'team/demo',latest_handoff:state.handoff
        ? {payload:{summary:state.handoff,next_action:'Book the hall.'},created_at:new Date().toISOString()} : null});
    }
    if (path.startsWith('/v1/projects/')) return fetch('http://127.0.0.1:'+address.port+path,
      {...init,...(state.mode==='timeout'?{signal:AbortSignal.timeout(100)}:{})});
    return fetcher(input,init);
  };
  const key='a'.repeat(64);
  const restart=()=>new ContitextIntegration(pool,origin,key,api,transport);
  const integration=restart();
  await link(integration);
  const room=await store.createRoom({title:'Example',mode,contitextProject:'team/demo'});
  const app=createApp({ownerToken:key,store,contitext:integration,ready:async()=>{}});
  const status=async()=>{
    const res=await app.request('/v1/rooms/'+room.id+'/contitext/recording',{headers:{authorization:'Bearer '+key}});
    expect(res.status).toBe(200);
    return res.json();
  };
  const due=()=>pool.query("UPDATE contitext_outbox SET due_at=now() WHERE room_id=$1 AND written_at IS NULL",[room.id]);
  const send=()=>deliverContitext(pool,restart());
  const close=async()=>{
    release.resolve();
    server.closeAllConnections();
    server.close();
    await store.updateRoom(room.id,{contitextProject:null});
  };
  return {app,key,room,integration,restart,calls,saved,state,status,send,due,close,arrived,release};
}

it('commits with the event and replays the same request across timeouts, lost responses, lease expiry and restart',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const event=entry();
  expect(f.room.recordMilestones).toBe(true);
  await expect(store.transaction(async client=>{
    await client.query("UPDATE rooms SET title='Rollback' WHERE id=$1",[f.room.id]);
    await enqueueContitext(client,f.room.id,event);
    await f.send();
    expect(f.calls).toHaveLength(0);
    throw new Error('abort');
  })).rejects.toThrow('abort');
  expect((await store.getRoom(f.room.id)).title).toBe('Example');
  expect(await f.status()).toEqual({reason:'empty',last:null});
  const id=await store.transaction(async client=>{
    await client.query("UPDATE rooms SET title='Committed' WHERE id=$1",[f.room.id]);
    return enqueueContitext(client,f.room.id,event);
  });
  expect(await store.transaction(c=>enqueueContitext(c,f.room.id,event))).toBeUndefined();
  f.state.mode='timeout'; await f.send();
  expect(f.saved.size).toBe(0);
  expect(await f.status()).toMatchObject({reason:'unavailable'});
  f.state.mode='lost';
  for(let i=0;i<3;i++){await f.due();await f.send();}
  expect(f.saved.size).toBe(1);
  // Simulate process death after Contitext commits and before the local receipt is stored.
  await pool.query("UPDATE contitext_outbox SET due_at=now()+interval '30 seconds',failure=NULL WHERE id=$1",[id]);
  await f.send(); expect(f.calls).toHaveLength(4);
  f.state.mode='ok'; await f.due(); await Promise.all([f.send(),f.send()]);
  expect(f.calls).toHaveLength(5);
  for(const call of f.calls) {
    expect(call.body).toEqual(f.calls[0]!.body);
    expect(call.body.idempotency_key).toBe(id);
  }
  expect(f.saved.size).toBe(1);
  const receipt=[...f.saved.values()][0]!;
  expect(await f.status()).toEqual({reason:null,last:{kind:'decision',id:receipt.id,at:receipt.created_at,text:event.text}});
  await f.send(); expect(f.calls).toHaveLength(5);
});

it('keeps work independent of a stalled write and reports safe failure reasons until recovery',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  await store.transaction(c=>enqueueContitext(c,f.room.id,entry()));
  f.state.mode='hold';
  const sending=f.send();
  await f.arrived.promise;
  expect((await store.updateRoom(f.room.id,{title:'Still working'})).title).toBe('Still working');
  f.state.status=503; f.release.resolve(); await sending;
  expect(await f.status()).toEqual({reason:'unavailable',last:null});
  f.state.mode='down'; await f.due(); await f.send();
  expect(await f.status()).toEqual({reason:'unavailable',last:null});
  f.state.mode='ok';
  for(const [code,reason] of [[401,'sign_in_again'],[403,'no_write_permission'],[404,'project_unavailable'],[503,'unavailable']] as const) {
    f.state.status=code; await f.due(); await f.send();
    expect(await f.status()).toEqual({reason,last:null});
  }
  f.state.status=200; await f.due(); await f.send();
  expect(await f.status()).toMatchObject({reason:null,last:{kind:'decision'}});
  await store.transaction(c=>enqueueContitext(c,f.room.id,entry()));
  const count=f.calls.length;
  await f.integration.unlink(store.ownerId);
  await f.send(); expect(f.calls).toHaveLength(count);
  expect(await f.status()).toMatchObject({reason:'sign_in_again'});
});

it('keeps legacy consent undecided, resolves only unique names and never redirects pending entries',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const id=f.room.id;
  await pool.query("UPDATE rooms SET contitext_project='demo',record_milestones=NULL WHERE id=$1",[id]);
  await f.integration.projects(store.ownerId);
  expect(await f.status()).toMatchObject({reason:'choice_required'});
  await expect(store.updateRoom(id,{recordMilestones:true})).rejects.toMatchObject({code:'contitext_choice_required'});
  f.state.archived='sample/demo';
  expect(await f.integration.projects(store.ownerId)).toHaveLength(1);
  expect(await f.status()).toMatchObject({reason:'choice_required'});
  f.state.names=[]; await f.integration.projects(store.ownerId);
  expect((await store.getRoom(id)).contitextProject).toBe('demo');
  const ambiguous=await store.createRoom({title:'Needs an answer',contitextProject:'team/demo'});
  await pool.query("UPDATE rooms SET contitext_project='demo',record_milestones=NULL WHERE id=$1",[ambiguous.id]);
  expect((await store.updateRoom(ambiguous.id,{contitextProject:'team/demo'})).recordMilestones).toBeNull();
  f.state.names=['team/demo']; await f.integration.projects(store.ownerId);
  expect(await store.updateRoom(id,{title:'Legacy'})).toMatchObject({contitextProject:'team/demo',recordMilestones:null});
  expect(await f.status()).toMatchObject({reason:'undecided'});
  await expect(f.integration.recording(randomUUID(),id)).rejects.toMatchObject({status:404});
  const enqueue=()=>store.transaction(c=>enqueueContitext(c,id,entry()));
  expect(await enqueue()).toBeUndefined();
  const other=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0];
  await expect(new RoomStore(pool,other.id).updateRoom(id,{recordMilestones:true})).rejects.toMatchObject({status:404});
  await store.updateRoom(id,{recordMilestones:false});
  expect(await enqueue()).toBeUndefined();
  await store.updateRoom(id,{recordMilestones:true});
  expect(await enqueue()).toBeTruthy();
  await store.updateRoom(id,{contitextProject:'sample/demo'});
  await f.send(); expect(f.calls).toHaveLength(0);
  await enqueue(); await f.send();
  expect(f.calls[0]?.path).toBe('/v1/projects/sample/demo/events');
  await enqueue(); f.state.account='replacement'; await link(f.integration); await f.send();
  expect(await f.status()).toMatchObject({reason:'sign_in_again'});
  expect(f.calls).toHaveLength(1);
  await store.updateRoom(id,{contitextProject:null});
  expect(await enqueue()).toBeUndefined(); expect(await f.status()).toBeNull();
});

it('writes all four types as the room connection with sanitized person and agent attribution',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const planted='sign-in code 783921 user_code=QWER-TYUI /tmp/fixture.log sign-in code: 938175 Bearer synthetic-secret /workspace/private.md access_token=synthetic-value';
  await store.postMessage(f.room.id,'Conversation only',randomUUID());
  await f.send(); expect(f.calls).toHaveLength(0);
  for(const kind of ['decision','question','checkpoint','handoff'] as const) {
    const actor=kind==='decision' ? {kind:'person' as const,name:'Reviewer'} : {kind:'agent' as const,name:'Builder'};
    const event={...entry(),kind,actor,text:'Result '+planted,nextAction:'Continue '+planted};
    await store.transaction(c=>enqueueContitext(c,f.room.id,event));
    await f.send();
    const call=f.calls.at(-1)!;
    expect(call.path).toBe('/v1/projects/team/demo/'+(kind==='handoff'?'handoffs':'events'));
    expect(call.auth).toBe('Bearer '+secretToken);
    expect(call.body.agent).toBe('Synauta');
    if(kind==='handoff') expect(call.body.next_action).toContain('Continue');
    else expect(call.body.kind).toBe(kind);
    const text=call.body.summary??call.body.text;
    expect(text).toContain(actor.kind+' '+actor.name);
    expect(text).toContain(origin+'/#room='+f.room.id+'&item='+event.target.id);
  }
  expect(f.saved.size).toBe(4);
  expect(new Set(f.calls.map(call=>call.body.idempotency_key)).size).toBe(4);
  const rows=(await pool.query('SELECT * FROM contitext_outbox WHERE room_id=$1',[f.room.id])).rows;
  expect(JSON.stringify([rows,f.calls.map(c=>c.body),await f.status()])).not.toMatch(/783921|QWER|fixture.log|938175|synthetic-secret|private\.md|synthetic-value|Conversation only|ct_synthetic/);
});

it('restores a failed delivery only for the original account after disconnect', async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const id=await store.transaction(c=>enqueueContitext(c,f.room.id,entry()));
  f.state.status=401; await f.send();
  expect(await f.status()).toMatchObject({reason:'sign_in_again'});
  await f.integration.unlink(store.ownerId);
  f.state.status=200; f.state.account='another'; await link(f.integration);
  await f.due(); await f.send();
  expect(f.calls).toHaveLength(1);
  expect(await f.status()).toMatchObject({reason:'sign_in_again'});
  await f.integration.unlink(store.ownerId);
  f.state.account='sample'; await link(f.integration);
  await f.due(); await f.send();
  expect(f.calls).toHaveLength(2);
  expect(f.calls[1]?.body.idempotency_key).toBe(id);
  expect(f.saved.size).toBe(1);
  expect(await f.status()).toMatchObject({reason:null,last:{id:expect.any(String)}});
});

it('resolves a legacy default for new rooms without opening the project list',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  f.state.names=['team/demo'];
  await pool.query("UPDATE contitext_links SET default_project='demo' WHERE owner_id=$1",[store.ownerId]);
  const room=await store.createRoom({title:'From old default'});
  expect(room.recordMilestones).toBe(true);
  await expect.poll(async()=> (await store.getRoom(room.id)).contitextProject).toBe('team/demo');
  expect(await f.integration.defaultProject(store.ownerId)).toBe('team/demo');
  expect(await f.integration.recording(store.ownerId,room.id)).toMatchObject({reason:'empty'});
});

it('resolves the room on the first handoff read without assuming consent',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  await pool.query("UPDATE rooms SET contitext_project='demo',record_milestones=NULL WHERE id=$1",[f.room.id]);
  const read=()=>f.app.request('/v1/rooms/'+f.room.id+'/contitext',{headers:{authorization:'Bearer '+f.key}});
  expect((await read()).status).toBe(409);
  f.state.names=['team/demo'];
  const response=await read();
  expect(response.status).toBe(200);
  expect(await store.getRoom(f.room.id)).toMatchObject({contitextProject:'team/demo',recordMilestones:null});
  expect(f.calls).toHaveLength(0);
});

it('preserves ordinary development text and removes delimited paths and device codes',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const prose='The code is ready for review; access token handling was fixed. The code is in PR 12.';
  const text=prose+' Enter code 938175 on the page. See `/workspace/private.md` and [/workspace/draft.txt].';
  const id=await store.transaction(c=>enqueueContitext(c,f.room.id,{...entry(),text}));
  await f.send();
  const stored=(await pool.query('SELECT payload FROM contitext_outbox WHERE id=$1',[id])).rows[0].payload.text;
  for (const value of [stored,f.calls[0]?.body.text,(await f.status()).last.text]) {
    expect(value).toContain(prose);
    expect(value).not.toMatch(/938175|workspace|private\.md|draft\.txt/);
  }
});

it('saves only one chosen message, with a working room link, author and recorder',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const other=await store.createRoom({title:'Other'});
  const adjacent=await store.postMessage(other.id,'Unrelated',randomUUID());
  await store.postMessage(f.room.id,'Adjacent conversation',randomUUID());
  const save=(messageId:string,kind:string,auth=true,project='team/demo')=>f.app.request('/v1/rooms/'+f.room.id+'/contitext/save',{
    method:'POST',headers:{'content-type':'application/json',...auth && {authorization:'Bearer '+f.key}},body:JSON.stringify({messageId,kind,project})});
  expect((await save(adjacent.message.id,'decision')).status).toBe(404);
  expect((await save(randomUUID(),'question')).status).toBe(404);
  expect((await save(randomUUID(),'other')).status).toBe(400);
  expect((await save(randomUUID(),'decision',false)).status).toBe(401);
  for(const kind of ['decision','question']) {
    const {message}=await store.postMessage(f.room.id,'Keep this '+kind+' /workspace/private.txt '+secretToken,randomUUID());
    expect(await (await save(message.id,kind)).json()).toEqual({queued:true});
    expect(await (await save(message.id,kind)).json()).toEqual({queued:false});
    await f.send();
    const call=f.calls.at(-1)!;
    expect(call.path).toBe('/v1/projects/team/demo/events');
    expect(call.body.kind).toBe(kind);
    expect(call.body.text).toContain('Owner: Keep this '+kind);
    expect(call.body.text).toContain('Synauta · person Room owner · '+origin+'/#room='+f.room.id+'&message='+message.seq);
    expect(call.body.text).not.toMatch(/Adjacent|Unrelated|private.txt|ct_synthetic/);
  }
  expect(f.saved.size).toBe(2);
  for(const state of [false,null,true]) {
    await pool.query("UPDATE rooms SET record_milestones=$2,contitext_project=CASE WHEN $2 THEN NULL ELSE 'team/demo' END WHERE id=$1",[f.room.id,state]);
    const {message}=await store.postMessage(f.room.id,'Do not record',randomUUID());
    expect((await save(message.id,'question')).status).toBe(409);
    await f.send();
    expect(f.calls).toHaveLength(2);
  }
});

it('tells the owner who can read a project and writes one entry for simultaneous saves',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const read=(project:string)=>f.app.request('/v1/integrations/contitext/readers?project='+encodeURIComponent(project),{headers:{authorization:'Bearer '+f.key}});
  f.state.members=[{user:'team',name:'Team',role:'owner'},{user:f.state.account,name:'Me',role:'reader'},{user:'guest',role:'reader'}];
  expect(await (await read('team/demo')).json()).toEqual({mine:false,role:'reader',others:[{user:'team',name:'Team'},{user:'guest',name:null}]});
  f.state.members=[{user:f.state.account,role:'owner'}];
  expect(await (await read(f.state.account+'/own')).json()).toEqual({mine:true,role:'owner',others:[]});
  f.state.members=null;
  expect((await read('team/demo')).status).toBe(404);
  expect((await read('demo')).status).toBe(400);
  const {message}=await store.postMessage(f.room.id,'Keep the north entrance.',randomUUID());
  const save=async(kind:string)=>(await f.app.request('/v1/rooms/'+f.room.id+'/contitext/save',{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+f.key},body:JSON.stringify({messageId:message.id,kind,project:'team/demo'})})).json();
  const answers=await Promise.all([save('decision'),save('decision'),save('question')]) as {queued:boolean}[];
  expect(answers.filter(a=>a.queued)).toHaveLength(1);
  await f.send(); await f.send();
  expect(f.calls).toHaveLength(1);
});

it('refuses to save to another project than the one the person was shown',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const {message}=await store.postMessage(f.room.id,'Keep the north entrance.',randomUUID());
  const save=(project?:string)=>f.app.request('/v1/rooms/'+f.room.id+'/contitext/save',{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+f.key},body:JSON.stringify({messageId:message.id,kind:'decision',project})});
  // The room changes after the person pressed the button and before the request is handled.
  await store.updateRoom(f.room.id,{contitextProject:'sample/demo'});
  const refused=await save('team/demo');
  expect(refused.status).toBe(409); expect(await refused.json()).toMatchObject({error:'contitext_project_changed'});
  expect((await save()).status).toBe(400); expect((await save('demo')).status).toBe(400);
  expect((await pool.query('SELECT 1 FROM contitext_outbox WHERE room_id=$1',[f.room.id])).rowCount).toBe(0);
  await f.send(); expect(f.calls).toHaveLength(0);
  // A refused attempt does not use up the message. Confirming the new project saves it once.
  expect(await (await save('sample/demo')).json()).toEqual({queued:true});
  expect(await (await save('sample/demo')).json()).toEqual({queued:false});
  await f.send(); await f.send();
  expect(f.calls.map(c=>c.path)).toEqual(['/v1/projects/sample/demo/events']);
});

async function planFixture(f: Awaited<ReturnType<typeof fixture>>, waiting = false) {
  // New workspace and integration, with only the persisted account and room. No page reads.
  store = new RoomStore(pool, store.ownerId);
  const app = createApp({ownerToken:f.key, store, contitext:f.restart(), ready:async()=>{}});
  const runners = new RunnerStore(store);
  async function agent(handle:string, position:number) {
    const {runner:{id},credential} = await runners.create(handle);
    const model = await store.createModel({name:handle, providerRef:'external', model:'fixture', executionTarget:'runner:'+id});
    await runners.register(id, {protocol:'v1',software:testSoftware,features:['execution-timing','task-handoff','dispatch',
      'criteria-status','owner-briefing','work-planning','contitext-project',...position===0 ? ['contitext-recording' as const] : []],
      instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]});
    const person = await store.addParticipant(f.room.id,{modelId:model.id,handle,displayName:handle,position});
    const longPoll = async () => {
      const response = await app.request('/v1/runs/claim', {
        method:'POST', headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
        body:JSON.stringify({runnerId:id,requestId:randomUUID(),waitSeconds:20}),
      });
      expect(response.status).toBe(200);
      return (await response.json() as {work:RemoteWork}).work;
    };
    return {id:person.id,longPoll,claim:async()=>(await runners.claim(id,randomUUID())).work!};
  }
  const maker = await agent('builder',0), reviewer = await agent('checker',1);
  const item = WorkItemCreate.parse({title:'Choose a venue',brief:'Find a hall.',acceptance:['A venue is chosen.'],makerId:maker.id,reviewerIds:[reviewer.id]});
  const plan = await legacyPlan(store.work.plans, f.room.id,{title:'Fair',items:[item]});
  let first: Promise<RemoteWork> | undefined;
  if (waiting) {
    const claims = vi.spyOn(store,'claim');
    first = maker.longPoll();
    await vi.waitFor(()=>expect(claims).toHaveBeenCalled());
    expect(await claims.mock.results[0]!.value).toBeNull();
    claims.mockRestore();
  }
  await store.work.plans.start(plan.id,[plan.items[0]!.id]);
  const briefing = {done:'Chosen.',problems:'None.',decision:'None.',next:'Book.'};
  const submit = (w:RemoteWork,result:object,sequence=1)=>runners.event(w.instance.executionTarget.slice(7),
    EventPost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,sequence,event:{type:'turn_result',result:{...result,briefing}}}));
  const complete = (w:RemoteWork)=>runners.complete(w.instance.executionTarget.slice(7),
    CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Done.'}));
  return {maker,reviewer,submit,complete,plan,first};
}

it('includes a delayed handoff on the first claim of a connector already waiting at plan start',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  f.state.latency=600;
  f.state.handoff='Use the north entrance.';
  const {first}=await planFixture(f,true);
  expect((await first)?.context.contitext?.handoff).toBe('Use the north entrance.\nNext: Book the hall.');
  expect(f.state.reads).toBe(1);
});

it('replaces a cached handoff on plan start even when the copy is still recent',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  f.state.handoff='Original venue.';
  await f.integration.handoff(store.ownerId,'team/demo');
  f.state.latency=300;
  f.state.handoff='New venue.';
  const {maker}=await planFixture(f);
  expect((await maker.claim()).context.contitext?.handoff).toBe('New venue.\nNext: Book the hall.');
  expect(f.state.reads).toBe(2);
});

it('loads a cold handoff, records one redacted result suggestion without agent tools, and supports a legacy reviewer',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  f.state.handoff='Use the town centre.';
  const {maker,reviewer,submit,complete,plan}=await planFixture(f);
  const w=await maker.claim();
  expect(w.context.contitext).toEqual({project:'team/demo',handoff:'Use the town centre.\nNext: Book the hall.',recording:true});
  expect(f.state.reads).toBe(1);
  const result={type:'ready_for_review',summary:'Chosen.',suggestion:{kind:'decision',text:'Use the library. code 783921 /workspace/private.md access_token=synthetic-value'}};
  await submit(w,result);
  await submit(w,result,2);
  await expect(submit(w,{...result,suggestion:{kind:'question',text:'Which day?'}},3)).rejects.toMatchObject({code:'only_one_suggestion_per_turn'});
  const messages=(await pool.query("SELECT body FROM messages WHERE room_id=$1 AND body LIKE '%suggested a decision%' ",[f.room.id])).rows;
  expect(messages).toHaveLength(1);
  expect(messages[0].body).toContain('@builder suggested a decision for team/demo: Use the library.');
  await f.send();
  expect(f.calls).toHaveLength(0);
  // Only the handoff cache is aged. Lease and plan clocks stay in real time.
  f.state.handoff='The library is confirmed.';
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()-61000);
  try { await f.integration.handoff(store.ownerId,'team/demo',true); }
  finally { clock.mockRestore(); }
  f.state.handoff='Use the main entrance.';
  await complete(w);
  const review=await reviewer.claim();
  expect(review.context.contitext).toEqual({project:'team/demo',handoff:'Use the main entrance.\nNext: Book the hall.'});
  expect(f.state.reads).toBe(3);
  expect(review.task?.work?.previous[0]?.result).toEqual({type:'ready_for_review',summary:'Chosen.',checks:'',outputs:[]});
  await submit(review,{type:'verdict',verdict:'approve',summary:'Confirmed.',criteria:[{criterion:1,status:'met',reason:'Confirmed.'}]});
  await complete(review);
  expect((await store.work.plans.get(plan.id)).items[0]?.status).toBe('accepted');
  expect((await store.work.plans.get(plan.id)).state).toBe('completed');
  await f.send(); await f.send(); await f.send();
  expect(f.calls).toHaveLength(2);
  expect(f.calls.filter(c=>c.body.kind==='decision').map(c=>c.body.text)).toEqual([expect.stringContaining('Use the library.')]);
  const stored=(await pool.query('SELECT result FROM work_turns WHERE id=$1',[w.task!.work!.turnId])).rows;
  expect(JSON.stringify([stored,messages,f.calls.map(c=>c.body)])).not.toMatch(/783921|private\.md|synthetic-value/);
});

it('bounds the wait for a stalled read and delivers a question once at the UTC day boundary',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  f.state.mode='slow-read';
  const {maker,submit,complete}=await planFixture(f);
  const started=Date.now();
  const w=await maker.claim();
  expect(Date.now()-started).toBeLessThan(2000);
  expect(w.context.contitext?.handoff).toBeNull();
  expect(f.state.reads).toBe(1);
  f.release.resolve();
  await submit(w,{type:'ready_for_review',summary:'Ready.',suggestion:{kind:'question',text:'Which entrance?'}});
  await complete(w);
  await f.send();
  expect(f.calls).toHaveLength(0);
  const rows=await pool.query("SELECT due_at AT TIME ZONE 'UTC' = date_trunc('day',created_at AT TIME ZONE 'UTC') + interval '1 day' AS midnight FROM contitext_outbox WHERE room_id=$1 AND kind='question'",[f.room.id]);
  expect(rows.rows).toEqual([{midnight:true}]);
  await f.due(); await f.send(); await f.send();
  expect(f.calls.map(c=>c.body.kind)).toEqual(['question']);
});

it('continues after a failed project read and refuses a suggestion with recording off',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  f.state.mode='down';
  await store.updateRoom(f.room.id,{recordMilestones:false});
  const {maker,submit,complete}=await planFixture(f);
  const started=Date.now();
  const w=await maker.claim();
  expect(Date.now()-started).toBeLessThan(900);
  expect(w.context.contitext).toEqual({project:'team/demo',handoff:null,recording:false});
  const result={type:'ready_for_review',summary:'Ready.'};
  await expect(submit(w,{...result,suggestion:{kind:'decision',text:'Keep.'}})).rejects.toMatchObject({code:'recording_changed_submit_without_suggestion'});
  await submit(w,result);
  await complete(w);
  expect((await pool.query('SELECT * FROM contitext_outbox WHERE room_id=$1',[f.room.id])).rows).toEqual([]);
});

it('lists only approved projects and saves only to an accessible room’s exact recording project',async({onTestFinished})=>{
  const f=await fixture(); onTestFinished(f.close);
  const auth=new BrowserAuth(f.key,origin,store.ownerId);
  const app=createApp({ownerToken:f.key,store,contitext:f.integration,browserAuth:auth,ready:async()=>{}});
  const by={id:randomUUID(),name:'Helper',startPlans:false,acceptWork:false,rooms:[f.room.id],
    createRooms:{agentIds:[],projects:['team/demo']}};
  const ask=(path:string,body?:object)=>{
    const request=new Request(origin+path,body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {});
    auth.grantToken(request,store.ownerId,by.id,by);
    return app.fetch(request);
  };
  expect(await (await ask('/v1/integrations/contitext/projects')).json()).toMatchObject([{ref:'team/demo'}]);
  const {message}=await store.postMessage(f.room.id,'Keep the garden.',randomUUID());
  const save=(project:string)=>ask('/v1/rooms/'+f.room.id+'/contitext/save',{messageId:message.id,kind:'decision',project});
  by.rooms=[];
  expect((await save('team/demo')).status).toBe(404);
  by.rooms=[f.room.id];
  expect((await save('sample/demo')).status).toBe(409);
  expect(await (await save('team/demo')).json()).toEqual({queued:true});
  await f.send();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]!.path).toBe('/v1/projects/team/demo/events');
  expect(f.calls[0]!.body.text).toContain('Assistant Helper');
  await store.updateRoom(f.room.id,{contitextProject:null});
  expect((await save('team/demo')).status).toBe(409);
});

it('records three answers once even when the next results paraphrase two of them',async({onTestFinished})=>{
  const f=await fixture('collaborative'); onTestFinished(f.close);
  const {maker,submit,complete}=await planFixture(f);
  for (const [i,note] of ['Library','Friday','Main entrance'].entries()) {
    const w=await maker.claim();
    await submit(w,{type:'question',question:['Where?','When?','Which entrance?'][i],options:[],
      ...(i ? {suggestion:{kind:'decision',text:i===1?'Meet among books.':'Use the last weekday.'}} : {})});
    await complete(w);
    await store.work.decide(w.task!.work!.itemId,'answer',note);
  }
  const rows=await pool.query("SELECT payload FROM contitext_outbox WHERE room_id=$1 AND kind='decision'",[f.room.id]);
  expect(rows.rows).toHaveLength(3);
});
