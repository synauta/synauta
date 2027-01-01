// SPDX-License-Identifier: AGPL-3.0-only
import {createRoute,z,type OpenAPIHono} from '@hono/zod-openapi';
import {TrialChange,TrialUser,TrialUsers,ErrorResponse} from '@synauta/contracts';
import {type BrowserAuth,RateLimit} from './browser-auth.js';
import type {TrialAccess} from './trial-access.js';

export function registerTrialAccess(app:OpenAPIHono,auth:BrowserAuth,access:TrialAccess|undefined){
  if(!access)return;
  const rate=new RateLimit(60);
  app.use('/v1/operator/*',async(c,next)=>{
    // Only the configured bootstrap operator's browser session. An agent token,
    // ordinary workspace owner or even the legacy bearer cannot administer users.
    const session=auth.session(c.req.raw);
    if(!session)return c.json({error:'unauthorized'},401);
    if(!auth.defaultOwnerId||session.ownerId!==auth.defaultOwnerId||auth.bearer(c.req.raw))return c.json({error:'forbidden'},403);
    const denied=auth.authorize(c.req.raw,auth.defaultOwnerId);
    if(denied)return c.json({error:'forbidden'},denied);
    if(!rate.allow())return c.json({error:'rate_limited'},429);
    return next();
  });
  const errors=Object.fromEntries([400,401,403,404,409,429,503].map(code=>[code,{description:'Request rejected',content:{'application/json':{schema:ErrorResponse}}}]));
  app.openapi(createRoute({method:'get',path:'/v1/operator/trial-users',request:{query:z.object({offset:z.coerce.number().int().min(0).max(100000).default(0),search:z.string().trim().max(200).default('')})},responses:{...errors,200:{description:'Trial access accounts',content:{'application/json':{schema:TrialUsers}}}}}),async c=>{
    const {offset,search}=c.req.valid('query');return c.json(await access!.list(offset,search),200);
  });
  app.openapi(createRoute({method:'post',path:'/v1/operator/trial-users/{id}',request:{params:z.object({id:z.string().uuid()}),body:{required:true,content:{'application/json':{schema:TrialChange}}}},responses:{...errors,200:{description:'Confirmed trial access change',content:{'application/json':{schema:TrialUser}}}}}),async c=>{
    const {action,revision}=c.req.valid('json');return c.json(await access!.change(c.req.valid('param').id,action,revision),200);
  });
}
