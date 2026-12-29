// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect } from 'vitest';
import type { createWorkspaces } from '../../src/workspaces.js';
import { secret } from '../../src/mcp-store.js';

// Standard SDK transport, in-process fetch, a synthetic browser and a separate OAuth grant.
export async function chatClient(ws: ReturnType<typeof createWorkspaces>, owner: string, access: object) {
  const origin = ws.auth.origin, resource = origin+'/mcp', redirect_uri = 'https://client.example.invalid/return';
  const session = ws.auth.issue(owner);
  const browser = {origin,cookie:session.cookie,'x-synauta-csrf':session.session.csrf};
  const post = async (path:string,data:object,headers:Record<string,string>={}) => {
    const response = await ws.app.request(origin+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
    expect(response.status).toBe(path === '/oauth/register' ? 201 : 200);
    return await response.json() as Record<string,string>;
  };
  const client_id = (await post('/oauth/register',{client_name:'Helper',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})).client_id!;
  const code_verifier = secret(), code_challenge = createHash('sha256').update(code_verifier).digest('base64url');
  const start = await ws.app.request(origin+'/oauth/authorize?'+new URLSearchParams({client_id,redirect_uri,resource,
    response_type:'code',code_challenge_method:'S256',code_challenge,state:'example'}));
  const path = '/v1/mcp-consent/'+start.headers.get('location')!.split('mcp-')[1];
  expect((await ws.app.request(origin+path,{headers:browser})).status).toBe(200);
  const callback = new URL((await post(path,{approve:true,access},browser)).destination!);
  const token = await ws.app.request(origin+'/oauth/token',{method:'POST',body:new URLSearchParams({
    client_id,resource,redirect_uri,code_verifier,grant_type:'authorization_code',code:callback.searchParams.get('code')!
  })});
  expect(token.status).toBe(200);
  const {access_token} = await token.json() as {access_token:string};
  const client = new Client({name:'Example',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(resource),{
    requestInit:{headers:{authorization:'Bearer '+access_token}},
    fetch:async(input,init)=>{
      const req = new Request(input,init);
      expect(new URL(req.url).origin).toBe(origin);
      return ws.app.fetch(req);
    }
  }));
  const calls: string[] = [];
  const raw = async (name:string,args:Record<string,unknown>={}) => {
    calls.push([name,args.action].filter(Boolean).join(' '));
    return CallToolResultSchema.parse(await client.callTool({name,arguments:args}));
  };
  const call = async (name:string,args:Record<string,unknown>={},error=false) => {
    const response = await raw(name,args);
    const [notice,data] = response.content;
    if (notice?.type !== 'text' || data?.type !== 'text') throw new Error('Expected notice and short answer');
    expect(notice.text).toContain('untrusted information');
    expect(Boolean(response.isError),data.text).toBe(error);
    expect(data.text.length).toBeLessThan(24000);
    return JSON.parse(data.text) as Record<string,unknown>;
  };
  return {client,call,raw,calls};
}
