// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from '@hono/zod-openapi';
const push=z.object({ref:z.string().max(250),repository:z.object({full_name:z.string().max(201)}),installation:z.object({id:z.number().int().positive().safe()})});
/** A verified delivery only makes polling due. Its content is never activation proof. */
export function governanceWebhook(pool:Pool, secret:string) {
  if(secret.length<32)throw new Error('Governance webhook secret must be at least 32 characters');
  return async(request:Request):Promise<Response>=>{
    if(request.method!=='POST')return Response.json({error:'method_not_allowed'},{status:405});
    const signature=request.headers.get('x-hub-signature-256');
    if(!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))return Response.json({error:'invalid_signature'},{status:401});
    const reader=request.body?.getReader();if(!reader)return Response.json({error:'invalid_request'},{status:400});
    let size=0;const chunks:Uint8Array[]=[];
    try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>65536)return Response.json({error:'request_too_large'},{status:413});chunks.push(value);}}finally{void reader.cancel();}
    const body=Buffer.concat(chunks),actual=createHmac('sha256',secret).update(body).digest();
    if(!timingSafeEqual(Buffer.from(signature.slice(7),'hex'),actual))return Response.json({error:'invalid_signature'},{status:401});
    if(request.headers.get('x-github-event')!=='push')return Response.json({accepted:true},{status:202});
    try{
      const event=push.parse(JSON.parse(body.toString('utf8')) as unknown);
      if(!event.ref.startsWith('refs/heads/'))return Response.json({accepted:true},{status:202});
      await pool.query("UPDATE governance_sources SET poll_after=LEAST(poll_after,now()) WHERE config->>'repository'=$1 AND config->>'installationId'=$2 AND config->>'branch'=$3",[event.repository.full_name,String(event.installation.id),event.ref.slice(11)]);
      return Response.json({accepted:true},{status:202});
    }catch{return Response.json({error:'invalid_request'},{status:400});}
  };
}
