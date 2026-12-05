// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createApp} from '../../src/app.js';
import {BrowserAuth} from '../../src/browser-auth.js';
import {TrialAccess} from '../../src/trial-access.js';
import type {OidcConfig} from '../../src/auth-config.js';

const origin='https://rooms.example.invalid',operator=randomUUID(),subject=randomUUID(),target=randomUUID(),roleId=randomUUID();
const config:OidcConfig={issuer:'https://auth.example.invalid/realms/rooms',clientId:'synauta-web',clientSecret:'synthetic-oidc-secret',bootstrapSubject:subject,
  accessRole:'synauta-user',maxWorkspaces:100,providers:{github:'github',google:'google'},trialAccess:{serverUrl:'https://identity.example.invalid',realm:'rooms',targetClientUuid:target,serviceClientId:'trial-access',serviceClientSecret:'synthetic-service-secret'}};
function fixture(){
  const user={id:randomUUID(),username:'pilot',email:'pilot@example.invalid',enabled:true,emailVerified:true,attributes:{private:'not-for-the-browser'},serviceAccountClientId:undefined as string|undefined};
  const role={id:roleId,name:'synauta-user',containerId:target,clientRole:true,composite:false};
  let granted=false,inherited=false,uncertain=false,linked=true;
  const requests:{path:string;method:string;body:unknown}[]=[];
  const fetcher=vi.fn<typeof fetch>(async(input,init)=>{
    const url=new URL(String(input)),path=url.pathname.replace('/admin/realms/rooms/',''),method=init?.method??'GET';
    expect(init?.redirect).toBe('error');expect(init?.signal).toBeDefined();
    if(url.pathname.endsWith('/token')){
      expect(String(init?.body)).toContain('grant_type=client_credentials');return Response.json({access_token:'synthetic-access-token'});
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-access-token');
    requests.push({path,method,body:init?.body?JSON.parse(String(init.body)):null});
    if(path===`clients/${target}`)return Response.json({id:target,clientId:'synauta-web',secret:'must-not-leak'});
    if(path===`clients/${target}/roles/synauta-user`)return Response.json(role);
    if(path==='users')return Response.json([user]);
    if(path===`users/${user.id}`)return Response.json(user);
    if(path.endsWith('/federated-identity'))return Response.json(linked?[{identityProvider:'google',userId:'private-upstream-subject',userName:'pilot'}]:[]);
    if(path.includes('/role-mappings/')){
      if(method==='POST'||method==='DELETE'){
        granted=method==='POST';if(uncertain)throw new Error('secret upstream body');return new Response(null,{status:204});
      }
      return Response.json(granted||inherited&&path.endsWith('/composite')?[role]:[]);
    }
    throw new Error('Unexpected path');
  });
  const auth=new BrowserAuth('a'.repeat(64),origin,operator),a=auth.issue(operator),b=auth.issue(randomUUID());
  const headers={cookie:a.cookie,origin,'x-synauta-csrf':a.session.csrf,'content-type':'application/json'};
  const app=createApp({ownerToken:'a'.repeat(64),browserAuth:auth,publicOrigin:origin,ready:async()=>{},authFetch:fetcher,
    loginConfig:{ownerKeyLogin:false,oidc:config},resolveIdentity:async()=>operator});
  const access=new TrialAccess(config,fetcher);
  return {app,access,fetcher,headers,user,role,requests,b,inherit(){inherited=true;},uncertain(){uncertain=true;},unlink(){linked=false;}};
}

it('only lets the bootstrap operator browser see trial identities; not other workspace owners, bearer or anonymous callers',async()=>{
  const f=fixture();
  for(const headers of [{},{authorization:'Bearer '+'a'.repeat(64)},{cookie:f.b.cookie},{cookie:f.headers.cookie,origin:'https://evil.invalid'}]){
    const response=await f.app.request('/v1/operator/trial-users',{headers});expect([401,403]).toContain(response.status);
  }
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await(await f.app.request('/auth/session',{headers:f.headers})).json()).toHaveProperty('trialAccess',true);
  expect(await(await f.app.request('/auth/session',{headers:{cookie:f.b.cookie}})).json()).not.toHaveProperty('trialAccess');
  const result=await f.app.request('/v1/operator/trial-users',{headers:f.headers});expect(result.status).toBe(200);
  const text=await result.text();expect(text).toContain('pending');
  for(const privateField of ['must-not-leak','private-upstream-subject','not-for-the-browser','synthetic-service-secret'])expect(text).not.toContain(privateField);
});

it('requires CSRF and an unchanged account snapshot before granting exactly one configured role',async()=>{
  const f=fixture(),view=(await f.access.list(0,'')).users[0]!;
  const body=JSON.stringify({action:'approve',revision:view.revision});
  for(const headers of [{cookie:f.headers.cookie,origin,'content-type':'application/json'},{...f.headers,origin:'https://evil.invalid'}]){
    expect((await f.app.request(`/v1/operator/trial-users/${view.id}`,{method:'POST',headers,body})).status).toBe(403);
  }
  expect((await f.app.request(`/v1/operator/trial-users/${view.id}`,{method:'POST',headers:f.headers,body:JSON.stringify({action:'approve',revision:'0'.repeat(64)})})).status).toBe(409);
  expect(f.requests.filter(r=>r.method==='POST')).toHaveLength(0);
  const result=await f.app.request(`/v1/operator/trial-users/${view.id}`,{method:'POST',headers:f.headers,body});
  expect(result.status).toBe(200);expect(await result.json()).toMatchObject({access:'approved'});
  expect(f.requests.filter(r=>r.method==='POST')).toEqual([{path:`users/${view.id}/role-mappings/clients/${target}`,method:'POST',body:[f.role]}]);
  const approved=(await f.access.list(0,'')).users[0]!;
  expect(await f.access.change(view.id,'revoke',approved.revision)).toMatchObject({access:'pending'});
});

it('protects the operator, service accounts, disabled accounts, inherited roles and composite grants',async()=>{
  const f=fixture();await expect(f.access.change(subject,'revoke','0'.repeat(64))).rejects.toMatchObject({code:'trial_account_protected'});expect(f.fetcher).not.toHaveBeenCalled();
  f.user.enabled=false;let user=(await f.access.list(0,'')).users[0]!;
  await expect(f.access.change(user.id,'approve',user.revision)).rejects.toMatchObject({code:'trial_account_not_eligible'});
  f.user.enabled=true;f.inherit();user=(await f.access.list(0,'')).users[0]!;expect(user.access).toBe('inherited');
  await expect(f.access.change(user.id,'revoke',user.revision)).rejects.toMatchObject({code:'trial_access_inherited'});
  f.role.composite=true;await expect(f.access.list(0,'')).rejects.toMatchObject({code:'trial_access_unavailable'});
  f.role.composite=false;f.user.serviceAccountClientId='service-only';
  expect((await f.access.list(0,'')).users).toEqual([]);
  await expect(f.access.change(f.user.id,'approve','0'.repeat(64))).rejects.toMatchObject({code:'trial_account_protected'});
  expect(f.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

it('requires review after an account changes and reports uncertain upstream writes without leaking their errors',async()=>{
  const f=fixture();let user=(await f.access.list(0,'')).users[0]!;
  f.user.email='changed@example.invalid';await expect(f.access.change(user.id,'approve',user.revision)).rejects.toMatchObject({code:'trial_account_changed'});
  user=(await f.access.list(0,'')).users[0]!;f.uncertain();
  const response=await f.app.request(`/v1/operator/trial-users/${user.id}`,{method:'POST',headers:f.headers,body:JSON.stringify({action:'approve',revision:user.revision})});
  expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'trial_change_unconfirmed'});
  expect((await f.access.list(0,'')).users[0]!.access).toBe('approved');
});

it('can revoke a direct grant after the identity is disabled or loses its sign-in link',async()=>{
  for(const situation of ['disabled','unlinked']){
    const f=fixture();const before=(await f.access.list(0,'')).users[0]!;
    await f.access.change(before.id,'approve',before.revision);
    if(situation==='disabled')f.user.enabled=false;else f.unlink();
    const current=(await f.access.list(0,'')).users[0]!;
    expect(await f.access.change(current.id,'revoke',current.revision)).toMatchObject({access:'pending'});
    const revoked=(await f.access.list(0,'')).users[0]!;
    await expect(f.access.change(revoked.id,'approve',revoked.revision)).rejects.toMatchObject({code:'trial_account_not_eligible'});
  }
});

it('rejects caller-selected roles, malformed identifiers, disabled setup and oversized upstream bodies',async()=>{
  const f=fixture();
  expect((await f.app.request(`/v1/operator/trial-users/${f.user.id}`,{method:'POST',headers:f.headers,body:JSON.stringify({action:'approve',revision:'0'.repeat(64),role:'realm-admin'})})).status).toBe(400);
  expect((await f.app.request('/v1/operator/trial-users?offset=-1',{headers:f.headers})).status).toBe(400);
  expect(f.fetcher).not.toHaveBeenCalled();
  const disabled=createApp({ownerToken:'a'.repeat(64),ready:async()=>{}});
  expect((await disabled.request('/v1/operator/trial-users',{headers:{authorization:'Bearer '+'a'.repeat(64)}})).status).toBe(404);
  const access=new TrialAccess(config,async()=>new Response('x'.repeat(1024*1024+1)));
  await expect(access.list(0,'')).rejects.toMatchObject({code:'trial_access_unavailable'});
});
