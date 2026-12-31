// SPDX-License-Identifier: AGPL-3.0-only
import { StepApprovals } from '../../src/step-approvals.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

import { AdvisorStore } from '../../src/advisor-store.js';
import { createApp } from '../../src/app.js';
import { AdvisorJob, AdvisorView } from '@synauta/contracts';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Plan test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });
async function setup() {
  const room = await store.createRoom({title:'Test room',mode:'collaborative',limits:{}});
  const agent = async (handle:string,position:number) => {
    const m = await store.createModel({name:handle,providerRef:'mock',model:handle});
    const p = await store.addParticipant(room.id,{modelId:m.id,handle,displayName:handle,position});
    const runner = m.executionTarget.slice(7);
    await runners.register(runner,{protocol:'v1',software:testSoftware,features:['task-handoff','execution-timing','dispatch','advisor','tool-sign-in','step-approvals'],instances:[{id:m.id,capabilities:chatCapabilities}],repositoryBindings:[]});
    return {id:p.id,instance:m.id,runner};
  };
  const maker = await agent('maker',0), reviewer = await agent('reviewer',1), planner = await agent('planner',2);
  const spec = WorkItemCreate.parse({title:'Venue',brief:'Pick a venue',makerId:maker.id,reviewerIds:[reviewer.id]});
  const plan = await store.work.plans.create(room.id,{title:'Conference',goal:'Hold the conference',autonomy:'every_step',items:[spec]});
  await pool.query('UPDATE work_plans SET planner_id=$2 WHERE id=$1',[plan.id,planner.id]);
  const running = await store.work.plans.start(plan.id,[plan.items[0]!.id]);
  const id = running.items[0]!.workItemId!;
  const target = {kind:'item' as const,id};
  const advice = new AdvisorStore(store);
  const read = () => new AdvisorStore(store).request(room.id,{op:'read',target});
  const ask = async (question:string) => {
    const state=await read();
    return advice.request(room.id,{op:'ask',target,decisionId:state.decisionId!,participantId:state.selected!,question});
  };
  return {room,maker,reviewer,planner,plan,target,advice,read,ask,spec};
}

async function turn(runner:string, result:TurnResultInput) {
  const work = (await runners.claim(runner,randomUUID())).work!;
  const lease = {runId:work.lease.runId,fencingToken:work.lease.fencingToken};
  await runners.event(runner,EventPost.parse({...lease,sequence:1,event:{type:'turn_result',result}}));
  await runners.complete(runner,CompletePost.parse({...lease,status:'succeeded',text:'UNRELATED_CHAT'}));
}
const question:TurnResultInput = {type:'question',question:'Which city?',options:['A','B']};

it('prefers a standalone reviewer, falls back to another agent and never picks the author',async()=>{
  const {room,maker,reviewer:other,planner:reviewer,advice,spec} = await setup();
  await turn(maker.runner,question);
  // The reviewer comes after the other eligible agent in room order.
  const item = await store.work.create(room.id,{...spec,reviewerIds:[reviewer.id]});
  const target = {kind:'item' as const,id:item.id};
  const read = () => advice.request(room.id,{op:'read',target});
  await turn(maker.runner,question);
  expect((await read()).selected).toBe(reviewer.id);
  await pool.query('UPDATE runners SET last_heartbeat=NULL WHERE id=$1',[reviewer.runner]);
  const state = await read();
  expect(state.selected).toBe(other.id);
  await pool.query('UPDATE runners SET last_heartbeat=NULL WHERE id=$1',[other.runner]);
  expect((await read()).selected).toBeNull();
  await expect(advice.request(room.id,{op:'ask',target,decisionId:state.decisionId!,participantId:maker.id,question:'Why?'}))
    .rejects.toMatchObject({code:'advisor_unavailable'});
});

it('uses an independent planner, switches to reviewer for maker or question conflict, and scopes overrides',async()=>{
  const {room,maker,reviewer,planner,plan,target,advice,read,spec} = await setup();
  await turn(maker.runner,question);
  const state=await read();
  expect(state.selected).toBe(planner.id);
  const select = (participantId:string|null) => advice.request(room.id,{op:'select',target,decisionId:state.decisionId!,participantId});
  await expect(select(maker.id)).rejects.toMatchObject({code:'advisor_unavailable'});
  await expect(select(randomUUID())).rejects.toMatchObject({code:'advisor_unavailable'});
  await pool.query('UPDATE work_plans SET planner_id=$2 WHERE id=$1',[plan.id,maker.id]);
  expect((await read()).selected).toBe(reviewer.id);
  await pool.query('UPDATE work_items SET maker_id=$2 WHERE id=$1',[target.id,planner.id]);
  expect((await read()).selected).toBe(reviewer.id); // Original author is no longer maker.
  await pool.query('UPDATE work_items SET maker_id=$2 WHERE id=$1',[target.id,maker.id]);
  await advice.request(room.id,{op:'room',participantId:reviewer.id});
  expect((await select(planner.id)).selected).toBe(planner.id);
  const other = await store.work.create(room.id,spec);
  await turn(maker.runner,question);
  const second = {kind:'item' as const,id:other.id};
  expect((await advice.request(room.id,{op:'read',target:second})).selected).toBe(reviewer.id);
  expect((await select(null)).selected).toBe(reviewer.id);
  await advice.request(room.id,{op:'room',participantId:null});
  expect(await advice.request(room.id,{op:'read',target:second})).toMatchObject({selected:reviewer.id,reason:null});
  await pool.query("UPDATE runners SET last_heartbeat=NULL WHERE id=$1",[reviewer.runner]);
  await expect(select(reviewer.id)).rejects.toMatchObject({details:{problem:'Agent offline'}});
  expect((await read()).selected).toBeNull();
});

it('delivers only decision context through the connector, rejects actions and keeps the eventual vote',async()=>{
  const {room,maker,reviewer,planner,plan,target,advice,read,ask} = await setup();
  await turn(maker.runner,{type:'ready_for_review',summary:'Venue chosen',checks:'Compared costs',outputs:[
    {kind:'pull_request',url:'https://example.com/pull/1'},{kind:'file',path:'venue.md'},
    {kind:'commit',repository:'team/events',commit:'abcd1234'},{kind:'link',url:'https://example.com/venue'}]});
  await turn(reviewer.runner,{type:'verdict',verdict:'approve',summary:'Fits budget',findings:[],outputs:[]});
  await pool.query("UPDATE rooms SET rules='PRIVATE_RULE', standing_grants=$2 WHERE id=$1",
    [room.id,JSON.stringify([{repository:'team/private-grant',actions:['pushBranch'],base:'next',revision:randomUUID()}])]);
  // The planner made this work but the reviewer raised no question.
  await pool.query('UPDATE work_plans SET planner_id=$2 WHERE id=$1',[plan.id,maker.id]);
  expect((await read()).selected).toBe(reviewer.id);
  await pool.query('UPDATE work_plans SET planner_id=$2 WHERE id=$1',[plan.id,planner.id]);
  const owner = randomUUID().replaceAll('-','').repeat(2);
  const machine = (await runners.rotate(planner.runner)).credential;
  const app = createApp({store,ownerToken:owner,ready:async()=>{}});
  const post = (path:string,body:object,token=machine) => app.request('/v1/'+path,{method:'POST',body:JSON.stringify(body),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
  const path='rooms/'+room.id+'/advisor';
  const view = AdvisorView.parse(await (await post(path,{op:'read',target},owner)).json());
  expect(view.selected).toBe(planner.id);
  await ask('Compare these options');
  expect(await advice.claim(maker.runner)).toBeNull();
  const job=AdvisorJob.parse(await (await post('runners/advisor/claim',{})).json());
  expect(job.instanceId).toBe(planner.instance);
  for (const v of ['Compare these options','Venue chosen','Fits budget','Conference','briefing','venue.md','abcd1234','/pull/1','/venue']) expect(job.context).toContain(v);
  expect(JSON.parse(job.context)).toMatchObject({naming: expect.stringContaining('fixed codes'), item: {code: expect.stringMatching(/^[A-Z0-9]+-1( Q1)?$/)}});
  expect(job.context).not.toMatch(/UNRELATED_CHAT|PRIVATE_RULE|private-grant|standingGrants|signIn|fencingToken|credential/);
  for (const route of [path,'work/'+target.id+'/decision','work/'+target.id+'/stop','governance/approvals/'+job.id+'/actions']) {
    expect((await post(route,{decision:'accept'})).status).toBe(401);
  }
  for (const suffix of ['events','consume-approval','complete']) {
    const body = suffix==='events' ? {sequence:1,event:{type:'turn_result',result:{type:'ready_for_review',summary:'finish',outputs:[]}}} :
      suffix==='complete' ? {status:'succeeded',text:'finish'} : {approvalId:randomUUID(),payloadHash:'a'.repeat(64)};
    expect((await post('runs/'+job.id+'/'+suffix,{runId:job.id,fencingToken:1,...body})).ok).toBe(false);
  }
  expect(await advice.reply(maker.runner,{id:job.id,text:'Wrong runner'})).toBe(false);
  expect((await post('runners/advisor/reply',{id:job.id,text:'Proceed',decision:'accept'})).status).toBe(400);
  expect(await (await post('runners/advisor/reply',{id:job.id,text:'Proceed'})).json()).toEqual({accepted:true});
  await ask('Why?');
  const follow = (await advice.claim(planner.runner))!;
  expect(follow.context).toContain('Proceed');
  expect((await store.work.get(target.id)).item.state).toBe('ready_for_you');
  await store.work.decide(target.id,'accept','Agreed');
  expect(await advice.reply(planner.runner,{id:follow.id,text:'Late'})).toBe(false);
  const thread=(await read()).conversations[0]!;
  expect(thread).toMatchObject({closed:true,pending:false,decisionId:view.decisionId});
  expect(thread.events.map(e=>e.text)).toEqual(['Compare these options','Proceed','Why?','accept: Agreed']);
  expect(thread.events.at(-1)).toMatchObject({type:'decision',ownerDecision:true,participantId:null});
  expect(thread.events[1]).toMatchObject({type:'advisor',participantId:planner.id,at:expect.any(String)});
});

it('reports disconnection and failure without blocking answers or leaking into a new wait',async()=>{
  const {maker,planner,target,advice,read,ask}=await setup();
  await turn(maker.runner,question);
  await ask('Earlier wait');
  await pool.query('UPDATE runners SET last_heartbeat=NULL WHERE id=$1',[planner.runner]);
  expect(await advice.claim(planner.runner)).toBeNull();
  expect((await read()).conversations[0]?.events.at(-1)?.text).toBe('Agent offline');
  await store.work.decide(target.id,'answer','A');
  await pool.query('UPDATE runners SET last_heartbeat=now() WHERE id=$1',[planner.runner]);
  await turn(maker.runner,question);
  await ask('New wait');
  const job=(await advice.claim(planner.runner))!;
  expect(job.context).not.toContain('Earlier wait');
  expect(await advice.reply(planner.runner,{id:job.id,failure:{code:'agent_rate_limited'}})).toBe(true);
  const history=(await read()).conversations;
  expect(history[0]?.events.at(-1)?.text).toMatch(/limit/);
  expect(history[1]?.events.at(-1)?.text).toBe('answer: A');
  await store.work.decide(target.id,'stop','');
  expect((await read()).decisionId).toBeNull();
});

it('withholds device codes, links and instructions from advice on a sign-in',async()=>{
  const {maker,planner,ask,advice}=await setup();
  await turn(maker.runner,{type:'sign_in',signIn:{tool:'gh',flow:'device',code:'WXYZ-1234',
    url:'https://github.com/login/device',expiresAt:new Date(Date.now()+900000).toISOString(),instructions:'Private login instructions'}});
  await ask('How do I continue?');
  const job=(await advice.claim(planner.runner))!;
  expect(job.context).toContain('sign_in');
  expect(job.context).not.toMatch(/WXYZ|login\/device|Private login instructions/);
});

it('keeps a plan decision separate from a waiting item and records the owner action',async()=>{
  const {room,plan,maker,planner,advice,read}=await setup();
  await turn(maker.runner,question);
  await store.work.plans.control(plan.id,'pause');
  const target = {kind:'plan' as const,id:plan.id};
  const state=await advice.request(room.id,{op:'read',target});
  expect(state.selected).toBe(planner.id);
  await advice.request(room.id,{op:'ask',decisionId:state.decisionId!,target,participantId:planner.id,question:'Should we resume?'});
  expect((await read()).conversations).toHaveLength(0);
  await store.work.plans.control(plan.id,'resume');
  expect((await advice.request(room.id,{op:'read',target})).conversations[0]?.events.at(-1)?.text).toBe('resume');
  expect(await advice.claim(planner.runner)).toBeNull();
});

it('advises on an agent step without its private arguments or approval channel',async()=>{
  const {room,maker,planner,advice}=await setup();
  const approvals=new StepApprovals(runners);
  const work=(await runners.claim(maker.runner,randomUUID())).work!;
  const step=await approvals.request(maker.runner,work.lease.runId,{fencingToken:work.lease.fencingToken,requestKey:randomUUID(),
    title:'Write report',detail:'PRIVATE_ARGUMENTS',options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject',kind:'reject_once'}]});
  const target={kind:'step' as const,id:step.id};
  const state=await advice.request(room.id,{op:'read',target});
  expect(state.selected).toBe(planner.id);
  await advice.request(room.id,{op:'ask',target,decisionId:step.id,participantId:planner.id,question:'What does this mean?'});
  const job=(await advice.claim(planner.runner))!;
  expect(job.context).toContain('Write report');
  expect(job.context).not.toContain('PRIVATE_ARGUMENTS');
  expect((await advice.request(room.id,{op:'history',offset:0})).conversations).toEqual([]);
  await approvals.decide(step.id,'no');
  const saved = await advice.request(room.id,{op:'history',offset:0});
  expect(saved.conversations[0]?.events.at(-1)).toMatchObject({type:'decision',ownerDecision:true,participantId:null,text:'Reject'});
  expect(saved.conversations[0]?.events[0]?.text).toBe('What does this mean?');
  expect(await advice.reply(planner.runner,{id:job.id,text:'Late advice'})).toBe(false);
  expect((await advice.request(room.id,{op:'read',target})).conversations[0]?.events.at(-1)?.text).toBe('Reject');
});

it('serializes competing surfaces and refuses a stale answer against the next question', async () => {
  const {maker, target, read, ask, room, plan} = await setup();
  await turn(maker.runner, question);
  const {decisionId} = await read();
  expect(decisionId).toBeTruthy();
  for (const items of [await store.work.list(), await store.work.list(room.id), [(await store.work.get(target.id)).item]]) {
    expect(items.find(i => i.id === target.id)?.decision).toMatchObject({decisionId, question: 'Which city?'});
  }
  await ask('Compare');
  const owner = randomUUID().replaceAll('-', '').repeat(2);
  const app = createApp({store, ownerToken: owner, ready: async () => {}});
  const submit = () => app.request('/v1/work/' + target.id + '/decision', {
    method: 'POST', body: JSON.stringify({decision: 'answer', note: 'A', decisionId}),
    headers: {authorization: 'Bearer ' + owner, 'content-type': 'application/json'},
  });
  const results = await Promise.all([submit(), submit()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await results.find(r => r.status === 409)!.json()).toMatchObject({error: 'decision_closed_or_changed'});
  expect((await read()).conversations[0]?.events.filter(e => e.type === 'decision')).toHaveLength(1);
  await turn(maker.runner, question);
  const next = (await read()).decisionId;
  expect(next).toBeTruthy();
  expect(next).not.toEqual(decisionId);
  expect((await submit()).status).toBe(409);
  expect((await read()).decisionId).toBe(next);
  const plans = store.work.plans;
  const pause = await plans.control(plan.id, 'pause');
  const version = pause.decision!.decisionId!;
  await plans.control(plan.id, 'resume', false, version);
  await plans.control(plan.id, 'pause');
  await expect(plans.control(plan.id, 'stop', false, version)).rejects.toMatchObject({code: 'decision_closed_or_changed'});
  expect((await plans.get(plan.id)).state).toBe('paused');
});

it('ends the history of a step with what became of an Allow that came too late, once, and keeps a Deny',async()=>{
  const {room,maker,planner,advice}=await setup();
  const approvals=new StepApprovals(runners),work=(await runners.claim(maker.runner,randomUUID())).work!,fence=work.lease.fencingToken;
  const decided=async(optionId:string)=>{
    const step=await approvals.request(maker.runner,work.lease.runId,{fencingToken:fence,requestKey:randomUUID(),title:'Write file',detail:'',
      options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Deny',kind:'reject_once'}]});
    const target={kind:'step' as const,id:step.id};
    await advice.request(room.id,{op:'ask',target,decisionId:step.id,participantId:planner.id,question:'Is this safe?'});
    await approvals.decide(step.id,optionId);
    for(let i=0;i<2;i++)await approvals.lapse(maker.runner,work.lease.runId,step.id,fence);
    const view=await advice.request(room.id,{op:'read',target});
    return view.conversations.flatMap(thread=>thread.events).filter(event=>event.type==='decision').map(event=>[event.ownerDecision,event.text]);
  };
  expect(await decided('yes')).toEqual([[true,'Allow once'],[false,'"Allow once" was not used: it came after the agent stopped waiting, so the step was not done.']]);
  expect(await decided('no')).toEqual([[true,'Deny']]);
});
