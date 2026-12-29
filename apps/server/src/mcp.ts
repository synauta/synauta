// SPDX-License-Identifier: AGPL-3.0-only
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getConnInfo } from '@hono/node-server/conninfo';
import { z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Pool } from 'pg';
import { AccessStore } from './access.js';
import { type BrowserAuth, equal, RateLimit } from './browser-auth.js';
import type { ContitextIntegration } from './contitext.js';
import { DomainError } from './errors.js';
import { beginRequest, choices, decide, exchange, hash, registerClient, rotate } from './mcp-store.js';
import { mcpTransport } from './mcp-transport.js';

const metadata='/.well-known/oauth-protected-resource/mcp';
const server='/.well-known/oauth-authorization-server';
const consent='/v1/mcp-consent/:id';
const malformed=()=>new DomainError('invalid_request');
const uuid=z.uuid();
function safeRedirect(value:string) {
  if (!/^(https|http):\/\/[!-~]+$/.test(value) || /[\\#*]/.test(value) || !URL.canParse(value)) return false;
  const u=new URL(value);
  return !u.username && !u.password && !!value.split('/')[2] && !value.split('/')[2]?.includes('@') &&
    !['code','state','iss','error'].some(k=>u.searchParams.has(k)) &&
    (u.protocol==='https:' || ['127.0.0.1','[::1]','localhost'].includes(u.hostname));
}
const registration=z.object({
  client_name:z.string().trim().min(1).max(80).regex(/^[^\p{C}]+$/u).default('Unnamed client'),
  redirect_uris:z.array(z.string().max(2048).refine(safeRedirect)).min(1).max(10),
  token_endpoint_auth_method:z.enum(['none','client_secret_basic','client_secret_post']).default('client_secret_basic'),
  grant_types:z.array(z.enum(['authorization_code','refresh_token'])).optional(),
  response_types:z.array(z.literal('code')).optional(),
});
function unique(params:URLSearchParams) {
  if (new Set(params.keys()).size!==params.size || params.has('access_token')) throw malformed();
  return Object.fromEntries(params);
}
function content(c:Context,type:string) {
  if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()!==type) throw malformed();
}
function limiter() {
  let until=0;
  const counts=new Map<string,number>();
  return (key:string,max:number)=>{
    if (Date.now()>=until) { counts.clear(); until=Date.now()+60000; }
    const count=counts.get(key) ?? 0;
    if (count>=max || (!count && counts.size>=10000)) throw new DomainError('rate_limited',429);
    counts.set(key,count+1);
  };
}
export function registerMcp(root:OpenAPIHono,pool:Pool,auth:BrowserAuth,workspace:(owner:string)=>OpenAPIHono,projects?:ContitextIntegration) {
  const app=new Hono(), issuer=auth.origin, resource=issuer+'/mcp';
  const limit=limiter(), total=new RateLimit(6000);
  // Coalesce overlapping deliveries even if the second request is still waiting for
  // a database connection when the first one commits. Never cache a completed pair.
  const rotating=new Map<string,ReturnType<typeof rotate>>();
  app.onError((e,c)=>e instanceof DomainError ? c.json({error:e.code},e.status)
    : e instanceof SyntaxError ? c.json({error:'invalid_request'},400) : c.json({error:'server_error'},500));
  const guard=async (c:Context,next:()=>Promise<void>)=>{
    c.header('Cache-Control','no-store'); c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff'); c.header('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    const host=c.req.header('host') ?? new URL(c.req.url).host;
    if (host.toLowerCase()!==new URL(issuer).host || (c.req.header('origin')!==undefined && !auth.sameOrigin(c.req.raw))) throw new DomainError('forbidden',403);
    if (c.req.url.length>8192 || (c.req.header('authorization')?.length ?? 0)>1024) throw new DomainError('request_too_large',413);
    if (c.req.path!=='/oauth/authorize' && new URL(c.req.url).search) throw malformed();
    if (!total.allow()) throw new DomainError('rate_limited',429);
    let peer='local';
    try { peer=getConnInfo(c).remote.address ?? peer; } catch { /* In-process requests */ }
    const route=c.req.path.startsWith('/v1/') ? 'consent' : c.req.path;
    limit(peer+':'+route,route==='/oauth/register'?20:route==='/mcp'?1200:120);
    await next();
  };
  for (const path of [metadata,server,'/oauth/register','/oauth/authorize','/oauth/token',consent,'/mcp']) {
    app.use(path,guard,bodyLimit({maxSize:65536,onError:c=>c.json({error:'request_too_large'},413)}));
  }
  app.get(metadata,c=>c.json({resource,authorization_servers:[issuer],scopes_supported:['mcp'],bearer_methods_supported:['header']}));
  app.get(server,c=>c.json({issuer,registration_endpoint:issuer+'/oauth/register',authorization_endpoint:issuer+'/oauth/authorize',
    token_endpoint:issuer+'/oauth/token',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
    token_endpoint_auth_methods_supported:['none','client_secret_basic','client_secret_post'],scopes_supported:['mcp'],
    authorization_response_iss_parameter_supported:true,code_challenge_methods_supported:['S256']}));
  app.post('/oauth/register',async c=>{
    content(c,'application/json');
    const parsed=registration.safeParse(await c.req.json());
    if (!parsed.success || (parsed.data.grant_types && !parsed.data.grant_types.includes('authorization_code'))) throw new DomainError('invalid_client_metadata');
    const {client_name,redirect_uris,token_endpoint_auth_method}=parsed.data;
    const client=await registerClient(pool,client_name,redirect_uris,token_endpoint_auth_method,resource);
    return c.json({...client,client_name,redirect_uris,token_endpoint_auth_method,grant_types:['authorization_code','refresh_token'],response_types:['code']},201);
  });
  app.get('/oauth/authorize',async c=>{
    const p=unique(new URL(c.req.url).searchParams);
    if (!uuid.safeParse(p.client_id).success || !p.client_id || !p.redirect_uri || p.resource!==resource ||
        p.response_type!=='code' || p.code_challenge_method!=='S256' || !p.code_challenge || !/^[\w-]{43}$/.test(p.code_challenge) ||
        (p.scope && p.scope!=='mcp') || (p.state?.length ?? 0)>1024) throw malformed();
    limit('authorize:'+p.client_id,30);
    const id=await beginRequest(pool,p.client_id,p.redirect_uri,p.code_challenge,p.state ?? null,resource);
    return c.redirect(issuer+'/#login=mcp-'+id,303);
  });
  app.on(['GET','POST'],consent,async c=>{
    const session=auth.session(c.req.raw), id=c.req.param('id');
    if (!session?.ownerId || c.req.header('authorization')!==undefined) throw new DomainError('unauthorized',401);
    if (auth.authorize(c.req.raw) || !uuid.safeParse(id).success) throw new DomainError('forbidden',403);
    const owner=session.ownerId;
    if (c.req.method==='GET') {
      const row=(await pool.query<{name:string;redirect:string;expires_at:Date}>(`UPDATE mcp_requests r SET owner_id=$2,session_hash=$3
        FROM mcp_clients c WHERE r.id=$1 AND r.client_id=c.id AND c.resource=$4 AND r.expires_at>now() AND r.code_hash IS NULL
        AND (r.session_hash IS NULL OR (r.session_hash=$3 AND r.owner_id=$2)) RETURNING c.name,r.redirect,r.expires_at`,[id,owner,session.id,resource])).rows[0];
      if (!row) throw new DomainError('expired',404);
      return c.json({id,name:row.name,redirect:row.redirect,expiresAt:row.expires_at,scope:'assistant',status:'waiting'});
    }
    content(c,'application/json');
    const parsed=z.strictObject({approve:z.boolean(),access:choices.optional()}).safeParse(await c.req.json());
    if (!parsed.success) throw malformed();
    const {approve,access}=parsed.data;
    if (approve) {
      if (!access?.rooms?.length && !access?.createRooms) throw new DomainError('assistant_rooms_required',409);
      await new AccessStore(pool,owner).ownRooms(access.rooms ?? []);
      const creation=access.createRooms;
      if (creation?.agentIds.length && (await pool.query('SELECT id FROM participant_templates WHERE owner_id=$1 AND enabled AND id=ANY($2::uuid[])',[owner,creation.agentIds])).rowCount!==creation.agentIds.length) throw malformed();
      if (creation?.projects.length) {
        const allowed=new Set((await projects?.projects(owner))?.map(p=>p.fullName));
        if (creation.projects.some(p=>!allowed.has(p))) throw malformed();
      }
    }
    return c.json({destination:await decide(pool,id,owner,session.id,resource,approve?access:undefined)});
  });
  app.post('/oauth/token',async c=>{
    content(c,'application/x-www-form-urlencoded');
    const p=unique(new URLSearchParams(await c.req.text()));
    if (p.resource!==resource) throw new DomainError('invalid_target');
    if (p.scope && p.scope!=='mcp') throw new DomainError('invalid_scope');
    const basic=c.req.header('authorization');
    let client=p.client_id, key=p.client_secret;
    if (basic!==undefined) {
      if (!basic.startsWith('Basic ') || key!==undefined) throw malformed();
      const parts=Buffer.from(basic.slice(6),'base64').toString().split(':');
      if (parts.length!==2 || (client && client!==parts[0])) throw malformed();
      [client,key]=parts;
    }
    if (!client || !uuid.safeParse(client).success) throw new DomainError('invalid_client',401);
    limit('token:'+client,90);
    const row=(await pool.query<{method:string;secret_hash:string|null}>('SELECT method,secret_hash FROM mcp_clients WHERE id=$1 AND resource=$2',[client,resource])).rows[0];
    if (!row || row.method!==(basic?'client_secret_basic':key!==undefined?'client_secret_post':'none') ||
        (row.secret_hash && !equal(row.secret_hash,hash(key ?? '')))) throw new DomainError('invalid_client',401);
    if (p.grant_type==='authorization_code') return c.json(await exchange(pool,client,p.code ?? '',p.redirect_uri ?? '',p.code_verifier ?? ''));
    if (p.grant_type!=='refresh_token' || !p.refresh_token) throw malformed();
    const retry=c.req.header('idempotency-key');
    if (retry!==undefined && !/^[\w.-]{16,128}$/.test(retry)) throw malformed();
    const pendingKey=hash(JSON.stringify([client,p.refresh_token,retry]));
    const pending=rotating.get(pendingKey);
    if (pending) return c.json(await pending);
    const result=rotate(pool,client,p.refresh_token,retry);
    rotating.set(pendingKey,result);
    try { return c.json(await result); }
    finally { rotating.delete(pendingKey); }
  });
  app.all('/mcp',mcpTransport(pool,resource,issuer+metadata,limit,auth,workspace));
  root.route('/',app);
}
