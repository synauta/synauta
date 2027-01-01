// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it } from 'vitest';
import { loadNotificationFactory, notificationLink, resendAdapter, webhookAdapter } from '../../src/notification-adapters.js';
import { clean } from '../../src/notification-store.js';
const payload={subject:'Synauta: fixture',summary:'One approval needs review.',path:'#approval=11111111-1111-4111-8111-111111111111'},origin='https://example.invalid';
it('sends plain text email with a stable provider idempotency key and refuses redirect authority',async()=>{
 const requests:{url:string;options:RequestInit}[]=[];
 const fetcher:typeof fetch=async(url,options)=>{requests.push({url:String(url),options:options!});return new Response('{}',{status:200});};
 const adapter=resendAdapter({from:'notifications@example.invalid',to:'owner@example.invalid',apiKey:'k'.repeat(32)},origin,fetcher);await adapter.send('delivery-id',payload,AbortSignal.timeout(1000));await adapter.send('delivery-id',payload,AbortSignal.timeout(1000));
 expect(requests[0]?.url).toBe('https://api.resend.com/emails');expect(requests[0]?.options.redirect).toBe('error');expect(new Headers(requests[0]?.options.headers).get('Idempotency-Key')).toBe('delivery-id');expect(requests[0]?.options.body).toBe(requests[1]?.options.body);const body=JSON.parse(String(requests[0]?.options.body));expect(body.text).toContain('Sign in to review');expect(body.html).toBeUndefined();expect(body.text).not.toContain('kkkk');
 expect(()=>notificationLink(origin,{...payload,path:'https://elsewhere.invalid'})).toThrow('invalid_notification_link');
});
it('signs the exact webhook bytes with timestamp and event ID, and never follows redirects',async()=>{
 let options:RequestInit|undefined;const secret='s'.repeat(32),fetcher:typeof fetch=async(_url,init)=>{options=init;return new Response(null,{status:204});};
 await webhookAdapter({url:'https://receiver.invalid/events',secret},origin,fetcher,()=>123456000).send('event-id',payload,AbortSignal.timeout(1000));
 const headers=new Headers(options?.headers),body=String(options?.body);expect(headers.get('Synauta-Signature')).toBe('v1='+createHmac('sha256',secret).update('123456.event-id.'+body).digest('hex'));expect(headers.get('Synauta-Event-Id')).toBe('event-id');expect(options?.redirect).toBe('error');expect(JSON.parse(body).url).toBe(origin+'/'+payload.path);
 const rejected=webhookAdapter({url:'https://receiver.invalid/events',secret},origin,async()=>new Response(null,{status:403}));await expect(rejected.send('id',payload,AbortSignal.timeout(1000))).rejects.toMatchObject({code:'delivery_rejected',retryable:false});
 const throttled=webhookAdapter({url:'https://receiver.invalid/events',secret},origin,async()=>new Response(null,{status:429}));await expect(throttled.send('id',payload,AbortSignal.timeout(1000))).rejects.toMatchObject({code:'delivery_rate_limited',retryable:true});
});
it('loads only private operator configuration and rejects unsafe files and unsupported destinations',()=>{
 const dir=mkdtempSync(join(tmpdir(),'synauta-notification-')),config=join(dir,'config.json'),secret=join(dir,'key.txt'),id='11111111-1111-4111-8111-111111111111';
 try{
  writeFileSync(secret,'s'.repeat(64),{mode:0o600});const data={version:1,workspaces:[{ownerId:id,email:{provider:'resend',to:'owner@example.invalid',from:'mail@example.invalid',apiKeyFile:secret},webhook:{url:'https://receiver.invalid/events',secretFile:secret}}]};writeFileSync(config,JSON.stringify(data),{mode:0o600});
  const factory=loadNotificationFactory(config,origin);expect(factory(id).map(a=>a.channel)).toEqual(['email','webhook']);expect(factory('22222222-2222-4222-8222-222222222222')).toEqual([]);expect(loadNotificationFactory(undefined,origin)(id)).toEqual([]);
  chmodSync(secret,0o644);expect(()=>loadNotificationFactory(config,origin)).toThrow('notification_configuration_invalid');chmodSync(secret,0o600);
  data.workspaces[0]!.webhook.url='http://receiver.invalid/events';writeFileSync(config,JSON.stringify(data));expect(()=>loadNotificationFactory(config,origin)).toThrow('notification_configuration_invalid');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it('links each decision to its own card, also for items and plans, and refuses any other link',async()=>{
 const room='22222222-2222-4222-8222-222222222222',item=`#room=${room}&item=11111111-1111-4111-8111-111111111111`,plan=`#room=${room}&plan=11111111-1111-4111-8111-111111111111`;
 const both={subject:'Synauta: 2 decisions wait for you',summary:'2 decisions wait for you.',path:item,decisions:[{summary:'First',path:item},{summary:'Second',path:plan}]};
 let email='',hook='';await resendAdapter({from:'notifications@example.invalid',to:'owner@example.invalid',apiKey:'k'.repeat(32)},origin,async(_u,o)=>{email=String(o?.body);return new Response('{}');}).send('id',both,AbortSignal.timeout(1000));
 expect(JSON.parse(email).text).toContain(`First\nOpen: ${origin}/${item}\n\nSecond\nOpen: ${origin}/${plan}`);
 await webhookAdapter({url:'https://receiver.invalid/events',secret:'s'.repeat(32)},origin,async(_u,o)=>{hook=String(o?.body);return new Response(null,{status:204});}).send('id',both,AbortSignal.timeout(1000));
 expect(JSON.parse(hook).decisions).toEqual([{summary:'First',url:`${origin}/${item}`},{summary:'Second',url:`${origin}/${plan}`}]);
 for(const path of [`#item=${room}`,`${item}&action=accept`,`#room=${room}&task=${room}`])expect(()=>notificationLink(origin,{path})).toThrow('invalid_notification_link');
});
it('leaves out each sentence of free text that has a link, path, file, credential, code or command, and keeps the rest',()=>{
 const safe='The reviewer checks the pull request.';
 for(const unsafe of ['Run python3 report.py.','Read /workspace/report.md.','Open https://example.com/start now.','See example.com for it.','Use token: ghp_abcdefghij1234567890.','Enter WXYZ-1234 on the page.','The code: 482913.','Then run `make release`.','Start it with --force.','The key is in C:\\data\\private.env.','Keep it in ~ only.'])
  expect(clean(`${safe} ${unsafe}`)).toBe(safe);
 expect(clean('The current item continues; no further items start.')).toBe('The current item continues; no further items start.');
});
it('keeps a question or recommendation whole or leaves it out',()=>{
 expect(clean('Push work/example and open one pull request. Do not merge.',400,true)).toBe('');
 expect(clean('Accept the work. It passed every check.',400,true)).toBe('Accept the work. It passed every check.');
});
