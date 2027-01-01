// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { z } from '@hono/zod-openapi';
import { LoginApprove } from '@synauta/contracts';
import { closeStreams } from './access.js';
import { DomainError } from './errors.js';

export const choices = LoginApprove.omit({code:true});
export const hash = (s:string) => createHash('sha256').update(s).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
const MAX_CLIENTS = 5000;
export const invalid = () => new DomainError('invalid_grant');

async function transaction<T>(pool: Pool, run:(db:PoolClient)=>Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

export async function registerClient(pool:Pool, name:string, redirects:string[], method:string, resource:string) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(4723077)');
    await db.query('DELETE FROM mcp_requests WHERE expires_at<=now()');
    await db.query(`DELETE FROM mcp_grants WHERE id IN
      (SELECT id FROM access_tokens WHERE revoked_at IS NOT NULL OR expires_at<=now())`);
    await db.query(`DELETE FROM mcp_clients c WHERE touched<now()-interval '30 days'
      AND NOT EXISTS (SELECT FROM mcp_requests WHERE client_id=c.id)
      AND NOT EXISTS (SELECT FROM mcp_grants WHERE client_id=c.id)`);
    // Registration needs no account. At the limit the client unused for longest gives up its place, so that nobody can
    // keep others out by registering. A client with a pending sign-in or a connection keeps its place.
    await db.query(`DELETE FROM mcp_clients WHERE (SELECT count(*) FROM mcp_clients)>=$1 AND id=(SELECT id FROM mcp_clients c
      WHERE NOT EXISTS (SELECT FROM mcp_requests WHERE client_id=c.id)
      AND NOT EXISTS (SELECT FROM mcp_grants WHERE client_id=c.id) ORDER BY touched LIMIT 1)`,[MAX_CLIENTS]);
    const key = method === 'none' ? undefined : secret();
    const row = (await db.query<{id:string}>(`INSERT INTO mcp_clients(name,redirects,method,secret_hash,resource)
      SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM mcp_clients)<$6 RETURNING id`,
      [name,redirects,method,key && hash(key),resource,MAX_CLIENTS])).rows[0];
    if (!row) throw new DomainError('rate_limited',429);
    return {client_id:row.id,...key ? {client_secret:key,client_secret_expires_at:0} : {}};
  });
}

export async function beginRequest(pool:Pool, client:string, redirect:string, challenge:string, state:string|null, resource:string) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(4723077)');
    await db.query('DELETE FROM mcp_requests WHERE expires_at<=now()');
    const row = (await db.query<{id:string}>(`INSERT INTO mcp_requests(client_id,redirect,challenge,state,expires_at)
      SELECT id,$2,$3,$4,now()+interval '5 minutes' FROM mcp_clients
      WHERE id=$1 AND resource=$5 AND $2=ANY(redirects) AND (SELECT count(*) FROM mcp_requests)<500 RETURNING id`,
      [client,redirect,challenge,state,resource])).rows[0];
    if (!row) throw new DomainError('invalid_request');
    await db.query('UPDATE mcp_clients SET touched=now() WHERE id=$1',[client]);
    return row.id;
  });
}

export async function decide(pool:Pool,id:string,owner:string,session:string,resource:string,selection?:z.infer<typeof choices>) {
  const code = secret();
  const change = selection
    ? "UPDATE mcp_requests r SET choices=$5,code_hash=$6,expires_at=now()+interval '60 seconds'"
    : 'DELETE FROM mcp_requests r';
  const row = (await pool.query<{redirect:string;state:string|null}>(`${change}
    WHERE r.id=$1 AND owner_id=$2 AND session_hash=$3 AND code_hash IS NULL AND expires_at>now()
    AND EXISTS (SELECT FROM mcp_clients WHERE id=r.client_id AND resource=$4) RETURNING redirect,state`,
    [id,owner,session,resource,...selection ? [selection,hash(code)] : []])).rows[0];
  if (!row) throw invalid();
  const params = new URLSearchParams({iss:new URL(resource).origin});
  if (row.state !== null) params.set('state',row.state);
  if (selection) params.set('code',code); else params.set('error','access_denied');
  return row.redirect + (row.redirect.includes('?') ? '&' : '?') + params;
}

const response = (access:string,refresh:string,seconds=1800) => ({
  token_type:'Bearer',access_token:access,refresh_token:refresh,expires_in:seconds,scope:'mcp'
});

export async function exchange(pool:Pool,client:string,code:string,redirect:string,verifier:string) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw invalid();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return transaction(pool,async db => {
    const row = (await db.query<{owner_id:string;name:string;choices:z.infer<typeof choices>}>(`DELETE FROM mcp_requests r USING mcp_clients c
      WHERE r.client_id=c.id AND c.id=$1 AND r.code_hash=$2 AND r.redirect=$3 AND r.challenge=$4 AND r.expires_at>now()
      RETURNING r.owner_id,r.choices,c.name`,[client,hash(code),redirect,challenge])).rows[0];
    if (!row) throw invalid();
    const {rooms=[],startPlans=false,acceptWork=false,createRooms=null} = row.choices;
    await db.query('SELECT id FROM owners WHERE id=$1 FOR UPDATE',[row.owner_id]);
    // An independent, discarded random preimage keeps even older API servers from accepting MCP credentials.
    const grant = (await db.query<{id:string}>(`INSERT INTO access_tokens(owner_id,name,token_hash,scope,computer,start_plans,accept_work,create_rooms,expires_at)
      SELECT $1,$2,$3,'assistant','MCP (self-reported client name)',$4,$5,$6,now()+interval '30 days'
      WHERE (SELECT count(*) FROM access_tokens WHERE owner_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()))<200 RETURNING id`,
      [row.owner_id,row.name,hash(secret()),startPlans,acceptWork,createRooms])).rows[0];
    if (!grant) throw new DomainError('too_many_tokens',409);
    await db.query('INSERT INTO access_token_rooms(token_id,room_id) SELECT $1,id FROM rooms WHERE owner_id=$2 AND id=ANY($3::uuid[])',[grant.id,row.owner_id,rooms]);
    const access=secret(), refresh=secret();
    await db.query("INSERT INTO mcp_grants(id,client_id,access_hash,access_until,refresh_hash) VALUES ($1,$2,$3,now()+interval '30 minutes',$4)",[grant.id,client,hash(access),hash(refresh)]);
    return response(access,refresh);
  });
}

// The old high-entropy token is supplied by the caller only. A fresh random salt makes each
// successor unpredictable. An exact retry can reconstruct the response without saving plaintext.
export async function rotate(pool:Pool,client:string,token:string,retry?:string) {
  const digest=hash(token), retryHash=retry ? hash(retry) : null;
  const result=await transaction(pool,async db => {
    const found=(await db.query<{id:string}>(`SELECT id FROM mcp_grants WHERE refresh_hash=$1
      UNION ALL SELECT grant_id FROM mcp_spent WHERE hash=$1`,[digest])).rows[0];
    if (!found) throw invalid();
    const {id}=found;
    const current=(await db.query<{refresh_hash:string;remaining:number}>(`SELECT g.refresh_hash,
      floor(extract(epoch from g.access_until-clock_timestamp()))::int AS remaining
      FROM access_tokens a JOIN mcp_grants g USING(id) WHERE a.id=$1 AND g.client_id=$2
      AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() FOR UPDATE OF a,g`,[id,client])).rows[0];
    if (!current) throw invalid();
    const spent=(await db.query<{salt:string;duplicate:boolean}>(`SELECT salt,
      ((used_at>=transaction_timestamp() AND retry_hash IS NOT DISTINCT FROM $2)
        OR (retry_hash=$2 AND used_at>clock_timestamp()-interval '30 seconds')) AS duplicate
      FROM mcp_spent WHERE hash=$1 AND grant_id=$3`,[digest,retryHash,id])).rows[0];
    const salt=spent?.salt ?? secret();
    const derive=(label:string)=>createHmac('sha256',token).update(label+salt).digest('base64url');
    const access=derive('access:'),refresh=derive('refresh:');
    if (spent) {
      if (spent.duplicate && hash(refresh)===current.refresh_hash && current.remaining>0)
        return response(access,refresh,current.remaining);
      // Commit the revocation before reporting invalid_grant.
      await db.query('UPDATE access_tokens SET revoked_at=now() WHERE id=$1',[id]);
      return id;
    }
    if (current.refresh_hash!==digest) throw invalid();
    await db.query('INSERT INTO mcp_spent(hash,grant_id,used_at,retry_hash,salt) VALUES ($1,$2,clock_timestamp(),$3,$4)',[digest,id,retryHash,salt]);
    await db.query("UPDATE mcp_grants SET access_hash=$2,refresh_hash=$3,access_until=now()+interval '30 minutes' WHERE id=$1",[id,hash(access),hash(refresh)]);
    await db.query("UPDATE access_tokens SET expires_at=now()+interval '30 days' WHERE id=$1",[id]);
    return response(access,refresh);
  });
  if (typeof result==='string') { closeStreams(result); throw invalid(); }
  return result;
}
