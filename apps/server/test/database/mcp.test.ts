// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { createWorkspaces } from '../../src/workspaces.js';
import { applyMigrations } from '../../src/database.js';
import { tokenOwner } from '../../src/access.js';
import { RoomStore } from '../../src/store.js';
import { hash, secret } from '../../src/mcp-store.js';

const url=process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url});
const origin='https://rooms.example.invalid',resource=origin+'/mcp', redirect='https://client.example.invalid/return?test=1';
const verifier=secret(), challenge=createHash('sha256').update(verifier).digest('base64url');
const owner=async()=>String((await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES('Example',$1) RETURNING id",[randomUUID()])).rows[0].id);
const setup=(id:string,mcpEnabled=true)=>createWorkspaces({pool,bootstrapOwner:id,storage:new LocalAttachmentStorage(tmpdir()),
  publicOrigin:origin,ownerToken:secret(),ready:async()=>{},contitextApiUrl:null,mcpEnabled});
type Fields=Record<string,string>;
let ws:ReturnType<typeof setup>,browser:Fields,room:string,ownerId:string;
beforeAll(()=>applyMigrations(pool));
afterAll(()=>pool.end());
beforeEach(async()=>{
  ownerId=await owner(); ws=setup(ownerId);
  const session=ws.auth.issue(ownerId);
  browser={origin,cookie:session.cookie,'x-synauta-csrf':session.session.csrf};
  room=(await new RoomStore(pool,ownerId).createRoom({title:'Example',limits:{}})).id;
});
const send=(path:string,init?:RequestInit)=>ws.app.request(origin+path,init);
const post=(path:string,data:unknown,headers:Fields={})=>send(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
const register=(method='none',uri=redirect)=>post('/oauth/register',{redirect_uris:[uri],client_name:'Test client',token_endpoint_auth_method:method});
const token=(params:Fields,headers:Fields={})=>send('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(params)});
const rpc=(access:string,method='tools/list',headers:Fields={},params:unknown={})=>post('/mcp',{jsonrpc:'2.0',id:1,method,params},
  {authorization:'Bearer '+access,'mcp-protocol-version':'2025-11-25',...headers});
const authURL=(client_id:string,extra:Fields={})=>'/oauth/authorize?'+new URLSearchParams({client_id,redirect_uri:redirect,resource,
  response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'example',...extra});
async function pending(client:string) {
  const r=await send(authURL(client));
  expect(r.status).toBe(303);
  const path='/v1/mcp-consent/'+r.headers.get('location')!.split('mcp-')[1];
  const view=await send(path,{headers:browser});
  expect(await view.json()).toMatchObject({name:'Test client',redirect,scope:'assistant'});
  return path;
}
async function approved(access:unknown={rooms:[room]},method='none') {
  const {client_id,client_secret}=await (await register(method)).json() as Fields;
  const path=await pending(client_id!);
  const result=await post(path,{approve:true,access},browser);
  const callback=new URL(((await result.json()) as Fields).destination!);
  expect(callback.searchParams.get('iss')).toBe(origin);
  expect(callback.searchParams.get('state')).toBe('example');
  return {client_id:client_id!,resource,grant_type:'authorization_code',code:callback.searchParams.get('code')!,
    redirect_uri:redirect,code_verifier:verifier,...client_secret ? {client_secret}:{}};
}
async function connect(access?:unknown) {
  const p=await approved(access);
  const r=await token(p);
  expect(r.status).toBe(200);
  const t=await r.json() as OAuthTokens;
  expect(t.expires_in).toBe(1800);
  const refresh={grant_type:'refresh_token',resource,client_id:p.client_id,refresh_token:t.refresh_token!};
  const found=await tokenOwner(pool,t.access_token,resource);
  return {refresh,t,id:found!.tokenId};
}

it('runs SDK discovery, registration, PKCE, browser consent, tool listing, call and automatic renewal',async()=>{
  let info:OAuthClientInformationMixed|undefined,tokens:OAuthTokens|undefined,authorization:URL|undefined,proof='';
  const authProvider:OAuthClientProvider={
    redirectUrl:redirect,clientMetadata:{redirect_uris:[redirect],client_name:'Example',token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token']},
    clientInformation:()=>info,saveClientInformation:value=>{ info=value; },tokens:()=>tokens,saveTokens:value=>{tokens=value;},
    redirectToAuthorization:value=>{authorization=value;},saveCodeVerifier:value=>{proof=value;},codeVerifier:()=>proof,state:()=>'state'
  };
  const paths:string[]=[];
  const transport=()=>new StreamableHTTPClientTransport(new URL(resource),{authProvider,fetch:async(input,init)=>{
    const request=new Request(input,init);
    expect(new URL(request.url).origin).toBe(origin);
    paths.push(new URL(request.url).pathname);
    return ws.app.fetch(request);
  }});
  const first=transport();
  await expect(first.start()).resolves.toBeUndefined();
  await expect(first.send({jsonrpc:'2.0',id:1,method:'initialize',params:{}})).rejects.toThrow();
  expect(paths).toContain('/.well-known/oauth-protected-resource/mcp');
  expect(paths).toContain('/.well-known/oauth-authorization-server');
  expect(paths).toContain('/oauth/register');
  const r=await ws.app.request(authorization!);
  const path='/v1/mcp-consent/'+r.headers.get('location')!.split('mcp-')[1];
  expect((await send(path)).status).toBe(401);
  expect((await send(path,{headers:browser})).status).toBe(200);
  const callback=new URL((await (await post(path,{approve:true,access:{rooms:[room]}},browser)).json() as Fields).destination!);
  expect(callback.searchParams.get('state')).toBe('state');
  await first.finishAuth(callback.searchParams.get('code')!);
  await first.close();
  const client=new Client({name:'Example',version:'1'});
  await client.connect(transport());
  const listed=(await client.listTools()).tools;
  expect(listed.find(t=>t.name==='save_to_project')?.description).toContain('Confirm sharing with the owner first.');
  expect(listed.map(t=>t.name)).toEqual(['connection_status','rooms','room_choices','inbox','propose_plan','plans','work','watch','messages','files','save_to_project']);
  expect((await client.callTool({name:'connection_status',arguments:{}})).content).toEqual([{type:'text',text:'Connected to Synauta as an assistant.'}]);
  const old=tokens!.refresh_token;
  await pool.query("UPDATE mcp_grants SET access_until=now() WHERE access_hash=$1",[hash(tokens!.access_token)]);
  await client.listTools();
  expect(tokens!.refresh_token!==old).toBe(true);
  await client.close();
});

it('rejects changed or missing bindings, expired and reused codes and serializes redemption',async()=>{
  const p=await approved(undefined,'client_secret_post');
  for (const bad of [{code:secret()},{client_id:randomUUID()},{client_secret:'bad'},{code_verifier:''},{code_verifier:secret()},
    {redirect_uri:redirect+'2'},{redirect_uri:redirect.replace('return','other')},{redirect_uri:redirect.replace('invalid','invalid:8443')},
    {resource:origin},{resource:''}]) expect((await token({...p,...bad})).status).toBeGreaterThanOrEqual(400);
  for (const bad of [{resource:''},{resource:origin},{code_challenge_method:'plain'},{code_challenge:''},{redirect_uri:redirect+'2'}]) {
    const r=await send(authURL(p.client_id,bad));
    expect(r.status).toBe(400); expect(r.headers.has('location')).toBe(false);
  }
  const pair=await Promise.all([token(p),token(p)]);
  expect(pair.map(r=>r.status).sort()).toEqual([200,400]);
  expect((await token(p)).status).toBe(400);
  const expired=await approved();
  await pool.query('UPDATE mcp_requests SET expires_at=now() WHERE code_hash=$1',[hash(expired.code)]);
  expect((await token(expired)).status).toBe(400);
});

it('rotates once on simultaneous retries, preserves edits, resets idle time and revokes the family on reuse',async()=>{
  const {refresh,id,t}=await connect({rooms:[room],startPlans:true,acceptWork:true,createRooms:{agentIds:[],projects:[]}});
  const path='/v1/access-tokens/'+id;
  expect((await send(path,{method:'PATCH',headers:{...browser,'content-type':'application/json'},body:JSON.stringify({startPlans:false,rooms:[]})})).status).toBe(200);
  await pool.query("UPDATE access_tokens SET expires_at=now()+interval '1 minute' WHERE id=$1",[id]);
  for (const bad of [{client_id:randomUUID()},{resource:origin},{scope:'manage'}]) expect((await token({...refresh,...bad})).status).toBeGreaterThanOrEqual(400);
  const retry={'idempotency-key':randomUUID()};
  const pair=await Promise.all([token(refresh,retry),token(refresh,retry)]);
  expect(pair.map(r=>r.status)).toEqual([200,200]);
  const a=await pair[0].json() as OAuthTokens,b=await pair[1].json() as OAuthTokens;
  expect(a.refresh_token===b.refresh_token && a.refresh_token!==t.refresh_token && a.access_token===b.access_token).toBe(true);
  expect((await token(refresh,retry)).status).toBe(200);
  expect((await rpc(t.access_token)).status).toBe(401);
  expect((await tokenOwner(pool,a.access_token,resource))?.assistant).toMatchObject({startPlans:false,rooms:[],acceptWork:true});
  expect((await pool.query("SELECT FROM access_tokens WHERE id=$1 AND expires_at>now()+interval '29 days'",[id])).rowCount).toBe(1);
  expect((await token(refresh)).status).toBe(400);
  expect((await rpc(a.access_token)).status).toBe(401);
  expect((await token({...refresh,refresh_token:a.refresh_token!})).status).toBe(400);
});

it('requires owner-session consent and rejects foreign selections, stale approval, CSRF and denial reuse',async()=>{
  const client=(await (await register()).json() as Fields).client_id!;
  const path=await pending(client);
  const other=ws.auth.issue(await owner());
  const foreign={origin,cookie:other.cookie,'x-synauta-csrf':other.session.csrf};
  expect((await send(path,{headers:foreign})).status).toBe(404);
  const allow={approve:true,access:{rooms:[room]}};
  expect((await post(path,allow,foreign)).status).toBeGreaterThanOrEqual(400);
  expect((await post(path,allow,{...browser,'x-synauta-csrf':'invalid'})).status).toBe(403);
  for (const access of [{},{rooms:[randomUUID()]},{rooms:[room],scope:'manage'},{createRooms:{agentIds:[randomUUID()],projects:[]}},
    {createRooms:{agentIds:[],projects:['example/unknown']}}])
    expect((await post(path,{approve:true,access},browser)).status).toBeGreaterThanOrEqual(400);
  const denied=new URL((await (await post(path,{approve:false},browser)).json() as Fields).destination!);
  expect(denied.searchParams.get('error')).toBe('access_denied');
  expect(denied.searchParams.has('code')).toBe(false);
  expect((await post(path,allow,browser)).status).toBe(400);
  const {id,t}=await connect();
  expect((await tokenOwner(pool,t.access_token,resource))?.assistant).toMatchObject({rooms:[room],startPlans:false,acceptWork:false,createRooms:null});
  expect(await (await send('/v1/access-tokens',{headers:foreign})).json()).toEqual([]);
  expect(await (await send('/v1/access-tokens',{headers:browser})).json()).toMatchObject([{id,scope:'assistant'}]);
  const create=await connect({createRooms:{agentIds:[],projects:[]}});
  expect((await tokenOwner(pool,create.t.access_token,resource))?.assistant).toMatchObject({rooms:[],createRooms:{agentIds:[],projects:[]}});
});

it('checks current metadata, request names, notifications and bearer boundaries',async()=>{
  const {t}=await connect(), access=t.access_token;
  const version='2026-07-28',params={_meta:{'io.modelcontextprotocol/protocolVersion':version}};
  const headers={'mcp-protocol-version':version,'mcp-method':'server/discover'};
  expect(await (await rpc(access,'server/discover',headers,params)).json()).toMatchObject({result:{resultType:'complete',supportedVersions:[version,'2025-11-25']}});
  expect((await rpc(access,'tools/list',headers,params)).status).toBe(400);
  expect((await rpc(access,'server/discover',headers)).status).toBe(400);
  const call={...headers,'mcp-method':'tools/call','mcp-name':'connection_status'};
  expect((await rpc(access,'tools/call',call,{...params,name:'other'})).status).toBe(400);
  expect(await (await rpc(access,'tools/call',call,{...params,name:'connection_status'})).json()).toMatchObject({result:{resultType:'complete'}});
  expect(await (await rpc(access,'tools/call',{},{name:'other'})).json()).toMatchObject({error:{code:-32602}});
  expect((await post('/mcp',{jsonrpc:'2.0',method:'notifications/initialized'},{authorization:'Bearer '+access,'mcp-protocol-version':'2025-11-25'})).status).toBe(202);
  expect(await tokenOwner(pool,access,origin+'/another')).toBeNull();
  expect((await send('/v1/status',{headers:{authorization:'Bearer '+access}})).status).toBe(401);
  expect((await rpc('syn_a_'+secret())).status).toBe(401);
  expect((await send('/mcp',{headers:browser})).status).toBe(401);
  expect((await send('/mcp?access_token=example')).status).toBe(400);
  expect((await rpc(access,'tools/list',{origin:redirect})).status).toBe(403);
  expect((await send('/mcp',{headers:{host:'other.example.invalid'}})).status).toBe(403);
});

it('rejects idle refresh and late duplicates even with the original retry key',async()=>{
  const {id,t,refresh}=await connect();
  await pool.query("UPDATE access_tokens SET expires_at=now()-interval '1 second' WHERE id=$1",[id]);
  expect((await token(refresh)).status).toBe(400);
  expect((await rpc(t.access_token)).status).toBe(401);
  const fresh=await connect(),key={'idempotency-key':randomUUID()};
  const next=await (await token(fresh.refresh,key)).json() as OAuthTokens;
  await pool.query("UPDATE mcp_spent SET used_at=now()-interval '31 seconds' WHERE grant_id=$1",[fresh.id]);
  expect((await token(fresh.refresh,key)).status).toBe(400);
  expect((await rpc(next.access_token)).status).toBe(401);
});

it.each(['revoke','expiry','replay'])('closes open SSE on %s before a delayed response',async action=>{
  const {id,t,refresh}=await connect(),other=await connect();
  const current=action==='replay' ? await (await token(refresh)).json() as OAuthTokens : t;
  const access=await import('../../src/access.js');
  let release!: (value:boolean)=>void;
  const gate=new Promise<boolean>(resolve=>{release=resolve;});
  const check=vi.spyOn(access,'mcpLive').mockImplementationOnce(()=>gate);
  try {
    const response=await rpc(current.access_token,'tools/call',{accept:'application/json, text/event-stream'},{name:'connection_status'});
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader=response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    if (action==='revoke') expect((await send('/v1/access-tokens/'+id,{method:'DELETE',headers:browser})).status).toBe(200);
    if (action==='expiry') await pool.query('UPDATE mcp_grants SET access_until=now() WHERE id=$1',[id]);
    if (action==='replay') expect((await token(refresh)).status).toBe(400);
    expect((await reader.read()).done).toBe(true);
    expect((await rpc(current.access_token)).status).toBe(401);
    expect((await rpc(other.t.access_token)).status).toBe(200);
    expect((await token({...refresh,refresh_token:current.refresh_token!})).status).toBe(action==='expiry'?200:400);
  } finally {release(true);check.mockRestore();}
});

it('is off by default and bounds registration, authorization and message size',async()=>{
  ws=setup(ownerId,false);
  for (const path of ['/mcp','/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/mcp','/oauth/authorize','/oauth/register','/oauth/token','/v1/mcp-consent/'+randomUUID()])
    expect((await send(path,{method:path.endsWith('register')||path.endsWith('token')?'POST':'GET'})).status).toBeGreaterThanOrEqual(400);
  ws=setup(ownerId);
  for (const uri of ['http://example.com','https://a.example/*','https://example.com/#test','https://user@example.com','javascript:example'])
    expect((await register('none',uri)).status).toBe(400);
  expect((await post('/oauth/register',{client_name:'a'.repeat(66000)})).status).toBe(413);
  const client=(await (await register()).json() as Fields).client_id!;
  for (let i=0;i<30;i++) expect((await send(authURL(client))).status).toBe(303);
  expect((await send(authURL(client))).status).toBe(429);
  for (let i=0;i<13;i++) await register();
  expect((await register()).status).toBe(429);
});

it('gives a new client the place of the one unused for longest when registrations are full',async()=>{
  const {refresh}=await connect(), waiting=(await (await register()).json() as Fields).client_id!;
  await pending(waiting);
  await pool.query("UPDATE mcp_clients SET touched=now()-interval '20 days' WHERE id=ANY($1::uuid[])",[[refresh.client_id,waiting]]);
  const count=async()=>Number((await pool.query('SELECT count(*) FROM mcp_clients')).rows[0].count);
  try {
    await pool.query(`INSERT INTO mcp_clients(name,redirects,method,resource,touched)
      SELECT 'Filler '||n,ARRAY['https://filler.example.invalid/'],'none',$1,now()-interval '1 day'+n*interval '1 second'
      FROM generate_series(1,5000-$2::int) n`,[resource,await count()]);
    expect(await count()).toBe(5000);
    expect((await register()).status).toBe(201);
    expect(await count()).toBe(5000);
    expect((await pool.query("SELECT FROM mcp_clients WHERE name='Filler 1'")).rowCount).toBe(0);
    expect((await pool.query("SELECT FROM mcp_clients WHERE name='Filler 2'")).rowCount).toBe(1);
    expect((await pool.query('SELECT FROM mcp_clients WHERE id=ANY($1::uuid[])',[[refresh.client_id,waiting]])).rowCount).toBe(2);
    expect((await token(refresh)).status).toBe(200);
  } finally { await pool.query("DELETE FROM mcp_clients WHERE name LIKE 'Filler %'"); }
});

it('persists digests only and keeps codes, verifier and tokens out of logging',async()=>{
  const logs=[vi.spyOn(console,'error'),vi.spyOn(console,'warn'),vi.spyOn(console,'log'),vi.spyOn(console,'info')];
  try {
    const p=await approved(undefined,'client_secret_post');
    const t=await (await token(p)).json() as OAuthTokens;
    await token(p); await rpc(t.access_token);
    const persisted=JSON.stringify((await pool.query(`SELECT row_to_json(c),to_jsonb(g) AS grant_data,to_jsonb(a) AS access_data
      FROM mcp_clients c JOIN mcp_grants g ON g.client_id=c.id JOIN access_tokens a ON a.id=g.id WHERE c.id=$1`,[p.client_id])).rows);
    const output=JSON.stringify(logs.map(l=>l.mock.calls));
    for (const value of [p.code,p.client_secret!,verifier,t.access_token,t.refresh_token!]) {
      expect(persisted.includes(value)).toBe(false); expect(output.includes(value)).toBe(false);
    }
  } finally {logs.forEach(l=>l.mockRestore());}
});

it('coalesces simultaneous unkeyed renewals and detects subsequent reuse of an older generation',async()=>{
  const {refresh}=await connect();
  const pair=await Promise.all([token(refresh),token(refresh)]);
  expect(pair.map(r=>r.status)).toEqual([200,200]);
  const [a,b]=await Promise.all(pair.map(r=>r.json() as Promise<OAuthTokens>));
  expect(a!.refresh_token===b!.refresh_token).toBe(true);
  const latest=await (await token({...refresh,refresh_token:a!.refresh_token!})).json() as OAuthTokens;
  expect((await rpc(latest.access_token)).status).toBe(200);
  expect((await token(refresh)).status).toBe(400);
  expect((await rpc(latest.access_token)).status).toBe(401);
});

it('bounds streams and requests per grant and releases capacity', async()=>{
  const {t}=await connect();
  const access=await import('../../src/access.js');
  let release!: (value:boolean)=>void;
  const gate=new Promise<boolean>(resolve=>{release=resolve;});
  const check=vi.spyOn(access,'mcpLive').mockImplementation(()=>gate);
  const call=()=>rpc(t.access_token,'tools/call',{accept:'text/event-stream'},{name:'connection_status'});
  try {
    const streams=await Promise.all(Array.from({length:4},call));
    expect((await call()).status).toBe(429);
    await Promise.all(streams.map(r=>r.body!.cancel()));
    const again=await call();
    expect(again.status).toBe(200); await again.body!.cancel();
  } finally {release(true);check.mockRestore();}
  for (let i=0;i<294;i++) expect((await rpc(t.access_token)).status).toBe(200);
  expect((await rpc(t.access_token)).status).toBe(429);
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
  try {expect((await rpc(t.access_token)).status).toBe(200);} finally {clock.mockRestore();}
});

it('binds confidential clients and requires the original redirect, verifier and resource',async()=>{
  const {client_secret, ...p}=await approved(undefined,'client_secret_basic');
  const basic={authorization:'Basic '+Buffer.from(p.client_id+':'+client_secret).toString('base64')};
  for (const field of ['code_verifier','resource','redirect_uri']) {
    const missing:Fields={...p};
    delete missing[field];
    expect((await token(missing,basic)).status).toBe(400);
  }
  const other=(await (await register()).json() as Fields).client_id!;
  expect((await token({...p,client_id:other})).status).toBe(400);
  const result=await (await token(p,basic)).json() as OAuthTokens;
  expect((await rpc(result.access_token)).status).toBe(200);
  const renewal={grant_type:'refresh_token',resource,client_id:p.client_id,refresh_token:result.refresh_token!};
  expect((await token({...renewal,client_id:other})).status).toBe(400);
  expect((await token(renewal)).status).toBe(401);
  expect((await token(renewal,basic)).status).toBe(200);
});

it.each(['startPlans','acceptWork'])('only grants the chosen %s switch', async permission=>{
  const {t}=await connect({rooms:[room],[permission]:true});
  expect((await tokenOwner(pool,t.access_token,resource))?.assistant).toMatchObject({
    rooms:[room],startPlans:permission==='startPlans',acceptWork:permission==='acceptWork',createRooms:null
  });
});
