// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { GOVERNANCE_TEMPLATE } from '@synauta/contracts';
import { RoomStore } from '../../src/store.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
import { governanceDocument } from './fixtures.js';
const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:8});
let store:RoomStore,governance:GovernanceStore;
beforeAll(async()=>{await applyMigrations(pool);});
beforeEach(async()=>{const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Example',$1) RETURNING id",[randomUUID()])).rows[0]!;store=new RoomStore(pool,owner.id);governance=new GovernanceStore(store);});
afterAll(async()=>{await pool.end();});
const count=async()=>(await pool.query('SELECT id FROM governance_revisions WHERE owner_id=$1',[store.ownerId])).rowCount;

it('starts without rules and offers a valid template',async()=>{
  const empty=await governance.overview();expect(empty.revision).toBeNull();
  const saved=await governance.save(empty.template,null);expect(saved.revision).toMatchObject({number:1,document:GOVERNANCE_TEMPLATE});
  expect(saved.revision?.snapshot.goals.map(goal=>goal.id)).toEqual(['next-release']);
});
it('numbers each saved version, ignores an unchanged save and keeps the old version on invalid input',async()=>{
  const first=(await governance.save(governanceDocument,null)).revision!;
  expect((await governance.save(governanceDocument,first.id)).revision?.id).toBe(first.id);expect(await count()).toBe(1);
  await expect(governance.save(governanceDocument.replace('default: L1','default: L9'),first.id)).rejects.toMatchObject({issues:[expect.objectContaining({path:expect.stringContaining('policies')})]});
  expect((await governance.overview()).revision?.id).toBe(first.id);
  const second=(await governance.save(governanceDocument.replace('monthly_usd: 60','monthly_usd: 40'),first.id)).revision!;
  expect(second).toMatchObject({number:2});expect(second.snapshot.charter.budget.monthly_usd).toBe(40);
  expect((await pool.query("SELECT kind FROM governance_events WHERE owner_id=$1 ORDER BY created_at",[store.ownerId])).rows.map(row=>row.kind)).toEqual(['revision_activated','revision_activated']);
});
it('refuses a save based on an older version',async()=>{
  const first=(await governance.save(governanceDocument,null)).revision!;
  await governance.save(governanceDocument.replace('monthly_usd: 60','monthly_usd: 50'),first.id);
  await expect(governance.save(governanceDocument.replace('monthly_usd: 60','monthly_usd: 10'),first.id)).rejects.toMatchObject({code:'governance_changed'});
  await expect(governance.save(governanceDocument,null)).rejects.toMatchObject({code:'governance_changed'});
});
it('serializes simultaneous first saves into one version',async()=>{
  const results=await Promise.allSettled(Array.from({length:5},()=>governance.save(governanceDocument,null)));
  expect(results.filter(r=>r.status==='fulfilled').length).toBeGreaterThanOrEqual(1);expect(await count()).toBe(1);
});
it('isolates owners and serves the rules only to the authenticated owner',async()=>{
  await governance.save(governanceDocument,null);
  const otherOwner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!;
  expect((await new GovernanceStore(new RoomStore(pool,otherOwner.id)).overview()).revision).toBeNull();
  const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}}),auth={authorization:`Bearer ${'a'.repeat(64)}`,'content-type':'application/json'};
  expect((await app.request('/v1/governance')).status).toBe(401);
  const current=await (await app.request('/v1/governance',{headers:auth})).json() as {revision:{id:string;number:number}};expect(current.revision.number).toBe(1);
  const invalid=await app.request('/v1/governance',{method:'PUT',headers:auth,body:JSON.stringify({document:'charter: [secret-value',expectedRevisionId:current.revision.id})});
  expect(invalid.status).toBe(400);const body=await invalid.text();expect(body).toContain('governance_invalid');expect(body).not.toContain('secret-value');
  const saved=await app.request('/v1/governance',{method:'PUT',headers:auth,body:JSON.stringify({document:GOVERNANCE_TEMPLATE,expectedRevisionId:current.revision.id})});
  expect(saved.status).toBe(200);expect(((await saved.json()) as {revision:{number:number}}).revision.number).toBe(2);
});
