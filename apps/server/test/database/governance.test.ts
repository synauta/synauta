// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { GovernanceSourceConfig } from '@synauta/contracts';
import { RoomStore } from '../../src/store.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { GovernanceSourceError, type GovernanceCandidate } from '../../src/governance-source.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:8});
const config=GovernanceSourceConfig.parse({provider:'github',repository:'example/project',branch:'main',workspace:'example-project',installationId:'12',approvedHumanIds:['17']});
const fixture=():GovernanceCandidate=>({commit:'a'.repeat(40),mergedBy:'17',pullRequest:8,files:Object.fromEntries(['charter.yaml','roles.yaml','policies.yaml','goals/next-release.yaml'].map(name=>[name,readFileSync(`examples/governance/${name}`,'utf8')]))});
let store:RoomStore,governance:GovernanceStore,candidate:GovernanceCandidate;
beforeAll(async()=>{await applyMigrations(pool);});
beforeEach(async()=>{const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example',$1) RETURNING id",[randomUUID()])).rows[0]!;store=new RoomStore(pool,owner.id);candidate=fixture();governance=new GovernanceStore(store,()=>({read:async()=>candidate}));});
afterAll(async()=>{await pool.end();});
const due=()=>pool.query("UPDATE governance_sources SET poll_after=now()-interval '1 second',checked_at=now()-interval '1 minute' WHERE owner_id=$1",[store.ownerId]);
it('activates an immutable revision idempotently and keeps it on invalid input',async()=>{
  await governance.configure(config);const first=await governance.reconcile();expect(first.revision?.commit).toBe(candidate.commit);
  await due();await governance.reconcile();expect((await pool.query('SELECT id FROM governance_revisions WHERE owner_id=$1',[store.ownerId])).rowCount).toBe(1);
  candidate={...candidate,commit:'b'.repeat(40),files:{...candidate.files,'roles.yaml':'invalid'}};
  await due();const rejected=await governance.reconcile();expect(rejected.lastError).toBe('governance_validation_failed');expect(rejected.revision).toEqual(first.revision);
});
it('keeps the last revision when GitHub is unavailable',async()=>{
  await governance.configure(config);const first=await governance.reconcile();await due();
  const failed=new GovernanceStore(store,()=>({read:async()=>{throw new GovernanceSourceError('github_unavailable');}}));
  const result=await failed.reconcile();expect(result.revision?.id).toBe(first.revision?.id);expect(result.lastError).toBe('github_unavailable');
});
it('fences an in-flight result when the owner changes source configuration',async()=>{
  await governance.configure(config);let complete!:(candidate:GovernanceCandidate)=>void;
  const blocked=new GovernanceStore(store,()=>({read:()=>new Promise(resolve=>{complete=resolve;})}));
  const pending=blocked.reconcile();await expect.poll(()=>Boolean(complete)).toBe(true);
  await governance.configure({...config,workspace:'new-project'});complete(candidate);await pending;
  expect((await governance.overview()).revision).toBeNull();
});
it('serializes simultaneous pollers and preserves one active snapshot',async()=>{
  await governance.configure(config);await Promise.all(Array.from({length:5},()=>governance.reconcile()));
  expect((await pool.query('SELECT id FROM governance_revisions WHERE owner_id=$1',[store.ownerId])).rowCount).toBe(1);
});
it('isolates sources and rejects an unconfigured installation before any network access',async()=>{
  await governance.configure(config);await governance.reconcile();
  const otherOwner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!;
  const other=new GovernanceStore(new RoomStore(pool,otherOwner.id));expect((await other.overview()).revision).toBeNull();
  await expect(other.configure(config)).rejects.toMatchObject({code:'governance_installation_not_configured'});
  const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}});
  expect((await app.request('/v1/governance')).status).toBe(401);
  expect((await app.request('/v1/governance',{headers:{authorization:`Bearer ${'a'.repeat(64)}`}})).status).toBe(200);
});
