// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from 'hono';
import { z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Pool } from 'pg';
import { ROOMS_VERSION } from '@synauta/contracts';
import { tokenOwner, onRevoked, mcpLive } from './access.js';
import type { BrowserAuth } from './browser-auth.js';
import { tools, callTool, type Route } from './mcp-tools.js';


const modern='2026-07-28', legacy='2025-11-25';
const supported=[modern,legacy];
const capabilities={tools:{}}, serverInfo={name:'Synauta',version:ROOMS_VERSION};
const message=z.strictObject({jsonrpc:z.literal('2.0'),id:z.union([z.string(),z.number().int()]).optional(),
  method:z.string(),params:z.record(z.string(),z.unknown()).optional()});
const meta=z.object({'io.modelcontextprotocol/protocolVersion':z.string().optional()});
async function dispatch(method:string,p:Record<string,unknown>,version:string,origin:string,route:Route) {
  switch (method) {
    case 'initialize': if (version===legacy) return {result:{protocolVersion:legacy,capabilities,serverInfo}}; break;
    case 'server/discover': return {result:{supportedVersions:supported,_meta:{'io.modelcontextprotocol/serverInfo':serverInfo},capabilities}};
    case 'ping': return {result:{}};
    case 'tools/list': return {result:{tools}};
    case 'tools/call': return callTool(p, origin, route);
  }
  return {error:{code:-32601,message:'Method not found'}};
}

export function mcpTransport(pool:Pool,resource:string,metadata:string,limit:(key:string,max:number)=>void,auth:BrowserAuth,workspace:(owner:string)=>OpenAPIHono) {
  const streams=new Map<string,number>();
  return async (c:Context)=>{
    const token=/^Bearer ([\w-]{43})$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const grant=token && await tokenOwner(pool,token,resource);
    if (!grant || !grant.assistant) {
      c.header('WWW-Authenticate',`Bearer resource_metadata="${metadata}", scope="mcp"${token?', error="invalid_token"':''}`);
      return c.json({error:'invalid_token'},401);
    }
    const key=grant.tokenId;
    limit('grant:'+key,300);
    if (c.req.method!=='POST') { c.header('Allow','POST'); return c.body(null,405); }
    if (c.req.header('content-type')?.split(';')[0]?.trim()!=='application/json') return c.body(null,415);
    const parsed=message.safeParse(await c.req.json());
    if (!parsed.success) return c.json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid Request'}},400);
    const {id,method,params={}}=parsed.data;
    const envelope={jsonrpc:'2.0',id:id ?? null};
    const version=c.req.header('mcp-protocol-version'), bodyVersion=meta.safeParse(params._meta).data?.['io.modelcontextprotocol/protocolVersion'];
    if (version && !supported.includes(version)) return c.json({...envelope,error:{code:-32022,message:'Unsupported protocol version',data:{supported,requested:version}}},400);
    if (version===modern || bodyVersion!==undefined || c.req.header('mcp-method')!==undefined || c.req.header('mcp-name')!==undefined) {
      if (version!==bodyVersion || version!==modern || c.req.header('mcp-method')!==method ||
          (method==='tools/call' && (!params.name || c.req.header('mcp-name')!==params.name)))
        return c.json({...envelope,error:{code:-32020,message:'Header mismatch'}},400);
    } else if (!version && method!=='initialize') return c.json({...envelope,error:{code:-32020,message:'Missing version'}},400);
    if (id===undefined) return method.startsWith('notifications/') ? c.body(null,202) : c.body(null,400);
    // Only internal requests built by the command adapter enter the workspace.
    // Re-read the grant between subrequests (including after room creation).
    const route:Route=async request=>{
      const current=await tokenOwner(pool,token,resource);
      if (!current?.assistant || current.tokenId!==key || current.ownerId!==grant.ownerId)
        return Response.json({error:'unauthorized'},{status:401});
      auth.grantToken(request,current.ownerId,key,{...current.assistant,mcp:true});
      return workspace(current.ownerId).fetch(request);
    };
    const run=async()=>{
      const reply=await dispatch(method,params,version ?? legacy,auth.origin,route);
      return {...envelope,...version===modern && 'result' in reply ? {result:{resultType:'complete',...reply.result}} : reply};
    };
    if (method!=='tools/call' || !c.req.header('accept')?.includes('text/event-stream')) {
      const result=await run();
      if (method==='tools/call' && !await mcpLive(pool,key,token)) return c.json({error:'invalid_token'},401);
      return c.json(result);
    }
    if ((streams.get(key) ?? 0)>=4) return c.json({error:'too_many_streams'},429);
    streams.set(key,(streams.get(key) ?? 0)+1);
    // Request-scoped SSE. Close synchronously on local revocation, check the database
    // for expiry or other workers, and always fence the final write with a fresh read.
    const signal=c.req.raw.signal;
    let cancel=()=>{};
    const body=new ReadableStream<Uint8Array>({
      start(controller) {
        let closed=false, cancelled=false;
        const encode=(s:string)=>new TextEncoder().encode(s);
        const live=()=>mcpLive(pool,key,token);
        const stop=()=>{
          if (closed) return;
          closed=true; clearInterval(timer); unsubscribe(); signal.removeEventListener('abort',stop);
          const n=(streams.get(key) ?? 1)-1;
          if (n) streams.set(key,n); else streams.delete(key);
          if (!cancelled) controller.close();
        };
        const unsubscribe=onRevoked(key,stop);
        let checking=false;
        const timer=setInterval(()=>{
          if (checking) return;
          checking=true;
          void live().then(ok=>{checking=false; if (!ok) stop();},stop);
        },250);
        cancel=()=>{cancelled=true; stop();};
        signal.addEventListener('abort',stop,{once:true});
        if (signal.aborted) return stop();
        controller.enqueue(encode(': connected\n\n'));
        void run().then(async result=>{
          if (!closed && await live() && !closed) controller.enqueue(encode('event: message\ndata: '+JSON.stringify(result)+'\n\n'));
          stop();
        }).catch(stop);
      },
      cancel(){cancel();}
    });
    return c.body(body,200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
  };
}
