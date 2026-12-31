// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createHmac } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { z } from '@hono/zod-openapi';
import { EntityId } from '@synauta/contracts';
/** `decisions`: each waiting decision with the link to its own card. `keys`: the decisions it names, kept for the delivery record only. */
export interface NotificationPayload {subject:string;summary:string;path:string;decisions?:{summary:string;path:string}[];keys?:string[]}
export interface NotificationAdapter {channel:'email'|'webhook';targetKey:string;label:string;send(id:string,payload:NotificationPayload,signal:AbortSignal):Promise<void>}
export type NotificationFactory=(ownerId:string)=>NotificationAdapter[];
export class NotificationError extends Error {constructor(readonly code:string,readonly retryable=true){super(code);}}
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const safePath=(path:string)=>/^#(?:(?:room|approval|digest|step)=[a-f0-9-]{36}|room=[a-f0-9-]{36}&(?:item|plan)=[a-f0-9-]{36})$/.test(path);
export function notificationLink(origin:string,payload:Pick<NotificationPayload,'path'>){if(!safePath(payload.path))throw new NotificationError('invalid_notification_link',false);return new URL('/'+payload.path,origin).href;}
const emailText=(origin:string,p:NotificationPayload)=>p.decisions?[p.summary,...p.decisions.map(d=>`${d.summary}\nOpen: ${notificationLink(origin,d)}`)].join('\n\n'):`${p.summary}\n\nReview in Synauta: ${notificationLink(origin,p)}`;
async function deliver(fetcher:typeof fetch,url:string,headers:Record<string,string>,body:string,signal:AbortSignal){
 try{
  const response=await fetcher(url,{method:'POST',headers,body,signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),redirect:'error'});
  void response.body?.cancel();
  if(!response.ok)throw new NotificationError(response.status===429?'delivery_rate_limited':'delivery_rejected',response.status===429||response.status>=500);
 }catch(error){if(error instanceof NotificationError)throw error;throw new NotificationError('delivery_unconfirmed');}
}
export function resendAdapter(input:{to:string;from:string;apiKey:string},origin:string,fetcher:typeof fetch=fetch):NotificationAdapter {
 return {channel:'email',label:input.to,targetKey:hash(`resend:${input.from}:${input.to}:${origin}`),async send(id,payload,signal){
  await deliver(fetcher,'https://api.resend.com/emails',{'content-type':'application/json',authorization:`Bearer ${input.apiKey}`,'Idempotency-Key':id},JSON.stringify({from:input.from,to:[input.to],subject:payload.subject,text:`${emailText(origin,payload)}\n\nSign in to review. This message does not authorize an action.`}),signal);
 }};
}
export function webhookAdapter(input:{url:string;secret:string},origin:string,fetcher:typeof fetch=fetch,now:()=>number=Date.now):NotificationAdapter {
 return {channel:'webhook',label:new URL(input.url).origin,targetKey:hash(`webhook:${input.url}:${origin}`),async send(id,payload,signal){
  const timestamp=String(Math.floor(now()/1000)),body=JSON.stringify({id,subject:payload.subject,summary:payload.summary,url:notificationLink(origin,payload),...payload.decisions?{decisions:payload.decisions.map(d=>({summary:d.summary,url:notificationLink(origin,d)}))}:{}});
  const signature=createHmac('sha256',input.secret).update(`${timestamp}.${id}.${body}`).digest('hex');
  await deliver(fetcher,input.url,{'content-type':'application/json','Synauta-Event-Id':id,'Synauta-Timestamp':timestamp,'Synauta-Signature':`v1=${signature}`},body,signal);
 }};
}
const https=z.url().max(2000).refine(value=>{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.hash;});
const file=z.string().startsWith('/').max(1000);
const configSchema=z.strictObject({version:z.literal(1),workspaces:z.array(z.strictObject({ownerId:EntityId,email:z.strictObject({provider:z.literal('resend'),to:z.email().max(254),from:z.email().max(254),apiKeyFile:file}).optional(),webhook:z.strictObject({url:https,secretFile:file}).optional()})).max(1000)});
function privateFile(path:string,max:number){const st=lstatSync(path);if(!st.isFile()||st.isSymbolicLink()||st.size>max||(st.mode&0o077)!==0)throw new Error('private_notification_configuration_required');return readFileSync(path,'utf8');}
/** Configuration is operator-owned; neither agents nor browser input choose a destination. */
export function loadNotificationFactory(path:string|undefined,origin:string):NotificationFactory {
 if(!path)return()=>[];
 try{
  const base=new URL(origin);if(base.protocol!=='https:'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw new Error();
  const cfg=configSchema.parse(JSON.parse(privateFile(path,262144))),owners=new Map<string,NotificationAdapter[]>();
  for(const entry of cfg.workspaces){
   if(owners.has(entry.ownerId))throw new Error();const adapters:NotificationAdapter[]=[];
   if(entry.email){const apiKey=privateFile(entry.email.apiKeyFile,8192).trim();if(!/^[\x21-\x7e]{16,4096}$/.test(apiKey))throw new Error();adapters.push(resendAdapter({...entry.email,apiKey},origin));}
   if(entry.webhook){const secret=privateFile(entry.webhook.secretFile,8192).trim();if(Buffer.byteLength(secret)<32||Buffer.byteLength(secret)>4096)throw new Error();adapters.push(webhookAdapter({...entry.webhook,secret},origin));}
   owners.set(entry.ownerId,adapters);
  }
  return owner=>owners.get(owner)??[];
 }catch{throw new Error('notification_configuration_invalid');}
}
