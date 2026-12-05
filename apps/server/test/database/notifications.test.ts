// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { GovernanceSourceConfig, CompletePost, type RemoteWork } from '@synauta/contracts';
import { chatCapabilities } from './fixtures.js';
import { RoomStore } from '../../src/store.js';
import { GovernanceStore } from '../../src/governance-store.js';
import { CouncilStore } from '../../src/council-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { applyMigrations } from '../../src/database.js';
import { DigestStore } from '../../src/digest-store.js';
import { NotificationStore } from '../../src/notification-store.js';
import { NotificationError, type NotificationAdapter, type NotificationPayload } from '../../src/notification-adapters.js';
import { createApp } from '../../src/app.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated TEST_DATABASE_URL required');
const pool=new pg.Pool({connectionString:url,max:12});
let store:RoomStore,runners:RunnerStore,governance:GovernanceStore,council:CouncilStore;
let files:Record<string,string>,sha:string;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{
 const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Council scheduling fixture',$1) RETURNING id",[randomUUID()])).rows[0]!;
 store=new RoomStore(pool,owner.id);runners=new RunnerStore(store);council=new CouncilStore(store);
 files=Object.fromEntries(['charter.yaml','roles.yaml','policies.yaml','goals/next-release.yaml'].map(name=>[name,readFileSync(`examples/governance/${name}`,'utf8')]));sha='a'.repeat(40);
 governance=new GovernanceStore(store,()=>({read:async()=>({commit:sha,mergedBy:'17',pullRequest:8,files})}));
 files['charter.yaml']=files['charter.yaml']!.replace('0 6 * * *','0 0 * * *').replace('America/Toronto','UTC');
 await governance.configure(GovernanceSourceConfig.parse({provider:'github',repository:'example/project',branch:'main',workspace:'example-project',installationId:'12',approvedHumanIds:['17']}));await governance.reconcile();
});
async function setup(){
 const connection=await runners.create('Council scheduling connector');
 const models=await Promise.all(['planner','reviewer'].map(name=>store.createModel({name,executionTarget:`runner:${connection.runner.id}`,providerRef:'external',model:'fixture'})));
 await runners.register(connection.runner.id,{protocol:'v1',repositoryBindings:[],features:['execution-timing','governance-decisions'],instances:models.map(m=>({id:m.id,capabilities:chatCapabilities}))});
 const room=await store.createRoom({title:'Daily Council',mode:'collaborative'}),agents=[];
 for(const m of models){const p=await store.addParticipant(room.id,{modelId:m.id,handle:m.name,displayName:m.name,position:agents.length});agents.push({role:m.name,participantId:p.id});}
 const input={roomId:room.id,agents},revision=(await governance.overview()).revision!;
 const enable=(unavailable:'wait'|'skip'='wait')=>council.configureSchedule({...input,revisionId:revision.id,unavailable},randomUUID());
 const finish=(w:RemoteWork,cost?:number)=>runners.complete(connection.runner.id,CompletePost.parse({runId:w.lease.runId,fencingToken:w.lease.fencingToken,status:'succeeded',text:'Synthetic report.',...(cost===undefined?{}:{usage:{costUsd:cost}})}));
 return {room,connection,models,input,enable,revision,finish};
}
const payload:NotificationPayload={subject:'Synauta: fixture',summary:'One request needs review.',path:'#approval=11111111-1111-4111-8111-111111111111'};
function delivery(){const sent:{id:string;payload:NotificationPayload}[]=[];let fail=false;const adapter:NotificationAdapter={channel:'email',targetKey:'fixture-destination',label:'owner@example.invalid',async send(id,p){sent.push({id,payload:p});if(fail)throw new NotificationError('delivery_unconfirmed');}};const notifications=new NotificationStore(store,()=>[adapter]);return {notifications,sent,adapter,setFail:(value:boolean)=>{fail=value;}};}
it('creates a quiet digest once across workers, keeps exact windows and never treats missing Council as quiet',async()=>{
 await pool.query("UPDATE governance_events SET created_at=now()-interval '2 days' WHERE owner_id=$1",[store.ownerId]);
 const digests=new DigestStore(store),results=await Promise.all([digests.build(),new DigestStore(store).build()]);expect(results.filter(Boolean)).toHaveLength(1);expect(results.find(Boolean)).toMatchObject({quiet:true,schedule:'disabled',pending:0,sessions:{created:0}});
 const first=results.find(Boolean)!;await council.progress({goal:'next-release',status:'at_risk',note:'A synthetic dependency needs review.'});
 const tomorrow=new Date(Date.now()+86400000);const second=await digests.build(tomorrow);expect(second).toMatchObject({quiet:false,goalChanges:1,windowStart:first.cutoff});expect(second?.goals[0]?.status).toBe('at_risk');expect(await digests.build(tomorrow)).toBeNull();
 const f=await setup(),schedule=await f.enable();await pool.query('DELETE FROM daily_digests WHERE owner_id=$1',[store.ownerId]);const missing=await digests.build();expect(missing?.schedule).toBe('not_due');
 await pool.query('DELETE FROM daily_digests WHERE owner_id=$1',[store.ownerId]);
 await pool.query("UPDATE task_schedules SET council=jsonb_set(council,'{eligibleFrom}',to_jsonb($2::text)) WHERE id=$1",[schedule.id,new Date(Date.now()-86400000).toISOString()]);expect(await digests.build()).toMatchObject({quiet:false,schedule:'missing'});expect(schedule.status).toBe('active');
});
it('waits for the current daily occurrence, then reports unfinished work after the local day ends',async()=>{
 const f=await setup(),s=await f.enable();await pool.query("UPDATE task_schedules SET next_due_at=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' WHERE id=$1",[s.id]);await store.tasks.tick();
 const digests=new DigestStore(store);expect(await digests.build()).toBeNull();
 // Just after midnight, latestSlot is today's 00:00, so a missing run is a
 // distinct warning; prior active sessions remain visible in the health count.
 const tomorrow=new Date();tomorrow.setUTCDate(tomorrow.getUTCDate()+1);tomorrow.setUTCHours(0,6,0,0);
 const digest=await digests.build(tomorrow);expect(digest?.sessions.active).toBe(1);expect(digest?.quiet).toBe(false);
});
it('builds counts and owner queues from persisted decisions and records catch-up without replaying every missed day',async()=>{
 const f=await setup();await council.start(f.input,randomUUID());const work=(await runners.claim(f.connection.runner.id,randomUUID())).work!;
 const base={goal:'next-release',statement:'Review the next iteration',rationale:'Synthetic evidence.',estimatedCostUsd:0,changesGovernance:false,dissent:[]};
 await runners.complete(f.connection.runner.id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'Recorded two decisions.',decisions:[{requestId:randomUUID(),decision:{...base,category:'planning'}},{requestId:randomUUID(),decision:{...base,category:'governance',changesGovernance:true}}]}));
 const digests=new DigestStore(store),first=(await digests.build())!;expect(first.pending).toBe(1);expect(first.decisions.recorded).toBe(1);expect(first.decisions.pending).toBe(1);expect(first.needsYou).toHaveLength(1);expect(first.governance.activated).toBe(1);expect(first.sessions.created).toBe(1);
 const later=(await digests.build(new Date(Date.now()+5*86400000)))!;expect(later.catchUp).toBe(true);expect(later.overdue).toBe(1);expect(later.decisions.recorded).toBe(0);expect(later.windowStart).toBe(first.cutoff);
 const other=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Other',$1) RETURNING id",[randomUUID()])).rows[0]!,foreign=new DigestStore(new RoomStore(pool,other.id));expect((await foreign.list()).items).toEqual([]);await expect(foreign.detail(first.id)).rejects.toMatchObject({code:'digest_not_found'});
 const app=createApp({store,ownerToken:'a'.repeat(64),ready:async()=>{}});expect((await app.request('/v1/governance/digests')).status).toBe(401);
});
it('requires explicit preferences and queues only committed summaries, without private action parameters',async()=>{
 const d=delivery();expect(await d.notifications.settings()).toMatchObject({preferences:{email:false,webhook:false},available:{email:true,webhook:false}});await expect(d.notifications.configure({email:false,webhook:true},{email:null,webhook:null})).rejects.toMatchObject({code:'notification_channel_not_configured'});
 const now=new Date(Date.now()+1000);await store.transaction(c=>d.notifications.enqueue(c,'disabled','digest',now,payload));expect((await d.notifications.list()).items).toHaveLength(0);
 await d.notifications.configure({email:true,webhook:false},{email:d.adapter.targetKey,webhook:null});
 await expect(store.transaction(async c=>{await d.notifications.enqueue(c,'rollback','digest',now,payload);throw new Error('rollback');})).rejects.toThrow('rollback');expect((await d.notifications.list()).items).toHaveLength(0);
 await Promise.all([store.transaction(c=>d.notifications.enqueue(c,'once','digest',now,payload)),store.transaction(c=>d.notifications.enqueue(c,'once','digest',now,payload))]);
 await Promise.all([d.notifications.deliverOne(),d.notifications.deliverOne()]);expect(d.sent).toHaveLength(1);expect((await d.notifications.list()).items[0]).toMatchObject({status:'sent',attempts:1});
 const digests=new DigestStore(store,d.notifications);await digests.build();const row=(await pool.query("SELECT payload FROM notification_deliveries WHERE owner_id=$1 AND kind='digest'",[store.ownerId])).rows[0];expect(Object.keys(row.payload).sort()).toEqual(['path','subject','summary']);expect(JSON.stringify(row.payload)).not.toContain('exact action parameters');
});
it('recovers a lease with the same delivery id, bounds retries and refuses expired idempotency or changed destinations',async()=>{
 const d=delivery();await d.notifications.configure({email:true,webhook:false},{email:d.adapter.targetKey,webhook:null});d.setFail(true);await store.transaction(c=>d.notifications.enqueue(c,'retry','digest',new Date(Date.now()+1000),payload));await d.notifications.deliverOne();let row=(await d.notifications.list()).items[0]!;expect(row).toMatchObject({status:'pending',attempts:1,lastError:'delivery_unconfirmed'});
 await pool.query("UPDATE notification_deliveries SET status='sending',lease_until=now()-interval '1 second' WHERE id=$1",[row.id]);d.setFail(false);await d.notifications.deliverOne();expect(d.sent.map(r=>r.id)).toEqual([row.id,row.id]);expect((await d.notifications.list()).items[0]?.status).toBe('sent');
 await store.transaction(c=>d.notifications.enqueue(c,'old','digest',new Date(Date.now()+1000),payload));row=(await d.notifications.list()).items[0]!;await pool.query("UPDATE notification_deliveries SET first_attempt_at=now()-interval '24 hours' WHERE id=$1",[row.id]);await d.notifications.deliverOne();expect((await d.notifications.list()).items[0]).toMatchObject({status:'failed',lastError:'idempotency_window_elapsed'});expect(d.sent).toHaveLength(2);
 await store.transaction(c=>d.notifications.enqueue(c,'changed','digest',new Date(Date.now()+1000),payload));d.adapter.targetKey='another-destination';await d.notifications.deliverOne();expect((await d.notifications.list()).items[0]).toMatchObject({status:'failed',lastError:'destination_changed'});
 await d.notifications.configure({email:true,webhook:false},{email:d.adapter.targetKey,webhook:null});
 await store.transaction(c=>d.notifications.enqueue(c,'cancel','digest',new Date(Date.now()+1000),payload));await d.notifications.configure({email:false,webhook:false},{email:null,webhook:null});await d.notifications.deliverOne();expect((await d.notifications.list()).items[0]?.status).toBe('cancelled');expect(d.sent).toHaveLength(2);
});
it('polls only committed approval events and sends requested/decided summaries without the underlying action',async()=>{
 const d=delivery();await d.notifications.configure({email:true,webhook:false},{email:d.adapter.targetKey,webhook:null});const f=await setup();await pool.query("UPDATE runners SET features=features||'[\"action-approvals\"]'::jsonb WHERE id=$1",[f.connection.runner.id]);await council.start(f.input,randomUUID());const work=(await runners.claim(f.connection.runner.id,randomUUID())).work!;
 await runners.complete(f.connection.runner.id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'Review requested.',quiescent:true,approval:{requestId:randomUUID(),decision:{goal:'next-release',statement:'Confidential plan',rationale:'Private rationale',category:'governance',estimatedCostUsd:0,changesGovernance:true,dissent:[]},action:{operation:'publish.note',parameters:{privateDetails:'Do not include this in notifications'}},continuation:'Continue after review.'}}));
 await Promise.all([d.notifications.approvals(),d.notifications.approvals()]);expect((await d.notifications.list()).items).toHaveLength(1);await d.notifications.deliverOne();expect(JSON.stringify(d.sent)).not.toContain('Confidential');expect(JSON.stringify(d.sent)).not.toContain('privateDetails');const a=(await store.approvals.list()).items[0]!;await store.approvals.decide(a.id,'reject','Private decision reason');await d.notifications.approvals();await d.notifications.deliverOne();expect(d.sent).toHaveLength(2);expect(JSON.stringify(d.sent)).not.toContain('Private decision reason');
});

it('requires new destination consent for future events and rejects a stale settings form',async()=>{
 const d=delivery(),old=d.adapter.targetKey;await d.notifications.configure({email:true,webhook:false},{email:old,webhook:null});
 d.adapter.targetKey='new-recipient';d.adapter.label='new@example.invalid';
 expect(await d.notifications.settings()).toMatchObject({preferences:{email:false},needsConfirmation:{email:true},targets:{email:{label:'new@example.invalid'}}});
 await store.transaction(c=>d.notifications.enqueue(c,'not-consented','digest',new Date(Date.now()+1000),payload));expect((await d.notifications.list()).items).toHaveLength(0);
 await expect(d.notifications.configure({email:true,webhook:false},{email:old,webhook:null})).rejects.toMatchObject({code:'notification_destination_changed'});
 await d.notifications.configure({email:true,webhook:false},{email:d.adapter.targetKey,webhook:null});await store.transaction(c=>d.notifications.enqueue(c,'consented','digest',new Date(Date.now()+1000),payload));await d.notifications.deliverOne();expect(d.sent).toHaveLength(1);
 const removed=new NotificationStore(store,()=>[]);expect(await removed.settings()).toMatchObject({preferences:{email:true},available:{email:false}});await removed.configure({email:false,webhook:false},{email:null,webhook:null});expect(await removed.settings()).toMatchObject({preferences:{email:false}});
});

it('contains extreme untrusted monetary reports without breaking digest generation or admitting more work',async()=>{
 const f=await setup(),session=await council.start(f.input,randomUUID()),first=(await runners.claim(f.connection.runner.id,randomUUID())).work!;
 await f.finish(first,0);const second=(await runners.claim(f.connection.runner.id,randomUUID())).work!;await f.finish(second,0);
 await pool.query("UPDATE runs SET usage=jsonb_build_object('costUsd',1e308::numeric) WHERE id=ANY($1::uuid[])",[[first.lease.runId,second.lease.runId]]);
 const budget=await council.budget();expect(budget).toMatchObject({amountsTruncated:true,reportedUsd:1000000000,remainingUsd:0});
 expect((await new DigestStore(store).build())?.budget.amountsTruncated).toBe(true);await expect(council.start(f.input,randomUUID())).rejects.toMatchObject({code:'council_monthly_budget_exhausted'});expect(session.id).toBeTruthy();
});

it('defers a just-due digest until the independent schedule worker creates and completes Council',async()=>{
 const f=await setup(),schedule=await f.enable(),due=new Date();due.setUTCHours(0,0,0,0);
 await pool.query("UPDATE task_schedules SET next_due_at=$2,council=jsonb_set(council,'{eligibleFrom}',to_jsonb($3::text)) WHERE id=$1",[schedule.id,due,due.toISOString()]);
 const digests=new DigestStore(store);expect(await digests.build(new Date(+due+1000))).toBeNull();
 await store.tasks.tick();expect(await digests.build(new Date(+due+2000))).toBeNull();
 await f.finish((await runners.claim(f.connection.runner.id,randomUUID())).work!);await f.finish((await runners.claim(f.connection.runner.id,randomUUID())).work!);
 expect(await digests.build()).toMatchObject({schedule:'completed',sessions:{created:1,active:0}});
});
