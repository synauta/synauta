// SPDX-License-Identifier: AGPL-3.0-only
// B7 change 9: Ask this agent, Ask an advisor, busy agents, moving and retrying a question, and advice beside work.
import {legacyPlan} from './legacy-plan.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';
import { AdvisorStore, NEVER_STARTED, NOT_FINISHED } from '../../src/advisor-store.js';
import { testSoftware } from './software.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Advice test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

/** Each agent has its own connector. `parallel` is the setup result of B7 Order 1 for its program. */
async function setup({parallel = [] as string[], connector = 2} = {}) {
  const room = await store.createRoom({title:'Test room',mode:'collaborative',limits:{}});
  const agent = async (handle:string,position:number) => {
    const m = await store.createModel({name:handle,providerRef:'mock',model:handle});
    const p = await store.addParticipant(room.id,{modelId:m.id,handle,displayName:handle,position});
    const runner = m.executionTarget.slice(7);
    const register = (supported: boolean) => runners.register(runner,{protocol:'v1',software:testSoftware,
      features:['task-handoff','execution-timing','dispatch','advisor','concurrent-execution','program-checks','step-approvals'],
      instances:[{id:m.id,capabilities:{...chatCapabilities,permissionWaitSeconds:300,parallelAdvice:supported}}],repositoryBindings:[],
      capacity:{mappingRevision:randomUUID(),connector,agents:[{id:m.id,maximum:1,verified:1,repositoryBindingIds:[]}]}});
    await register(parallel.includes(handle));
    return {id:p.id,instance:m.id,runner,register};
  };
  const maker = await agent('maker',0), reviewer = await agent('reviewer',1), planner = await agent('planner',2);
  const spec = WorkItemCreate.parse({title:'Venue',brief:'Pick a venue',makerId:maker.id,reviewerIds:[reviewer.id]});
  const plan = await legacyPlan(store.work.plans, room.id,{title:'Conference',goal:'Hold the conference',items:[spec]});
  await pool.query('UPDATE work_plans SET planner_id=$2 WHERE id=$1',[plan.id,planner.id]);
  const running = await store.work.plans.start(plan.id,[plan.items[0]!.id]);
  const id = running.items[0]!.workItemId!;
  const target = {kind:'item' as const,id};
  const advice = new AdvisorStore(store);
  const read = () => advice.request(room.id,{op:'read',target});
  return {room,maker,reviewer,planner,target,advice,read,spec};
}
async function turn(runner:string, result:TurnResultInput) {
  const work = (await runners.claim(runner,randomUUID())).work!;
  const lease = {runId:work.lease.runId,fencingToken:work.lease.fencingToken};
  await runners.event(runner,EventPost.parse({...lease,sequence:1,event:{type:'turn_result',result}}));
  await runners.complete(runner,CompletePost.parse({...lease,status:'succeeded',text:'done'}));
}
const question:TurnResultInput = {type:'question',question:'Which city?',options:['A','B']};
/** The agent starts a turn of other work in another room and keeps it running. */
async function busyWith(f: Awaited<ReturnType<typeof setup>>, who: {id:string; runner:string; instance:string}) {
  const other = await store.createRoom({title:'Other room',mode:'collaborative',limits:{}});
  const p = await store.addParticipant(other.id,{modelId:who.instance,handle:'worker',displayName:'worker',position:0});
  await store.work.create(other.id,{...f.spec,title:'Other work',makerId:p.id,reviewerIds:[]});
  const work = (await runners.claim(who.runner,randomUUID())).work!;
  expect(work).toBeTruthy();
  return {
    runId: work.lease.runId,
    finish: () => runners.complete(who.runner,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'done'})),
  };
}
const counts = async (item:string) => (await pool.query<{runs:number; turns:number}>(`SELECT
  (SELECT count(*) FROM runs)::int AS runs, (SELECT count(*) FROM work_turns WHERE work_item_id=$1)::int AS turns`,[item])).rows[0]!;

it('Ask this agent goes to the agent that asked, is marked as its explanation, and leaves the card waiting with no turn', async () => {
  const f = await setup();
  const {room,maker,reviewer,target,advice,read} = f;
  await turn(maker.runner,question);
  const view = await read();
  expect(view).toMatchObject({source:maker.id,sourceReason:null});
  const decisionId = view.decisionId!;
  // Only the agent whose work it is answers Ask this agent; it may not advise on its own work.
  await expect(advice.request(room.id,{op:'ask',target,decisionId,participantId:reviewer.id,question:'What?',mode:'explain'}))
    .rejects.toMatchObject({code:'advisor_unavailable'});
  await expect(advice.request(room.id,{op:'ask',target,decisionId,participantId:maker.id,question:'What?'}))
    .rejects.toMatchObject({code:'advisor_unavailable'});
  const before = await counts(target.id);
  await advice.request(room.id,{op:'ask',target,decisionId,participantId:maker.id,question:'Which city do you mean by A?',mode:'explain'});
  const job = (await advice.claim(maker.runner))!;
  const context = JSON.parse(job.context) as {role:string; buttons:string[]; limits:string; conversation:{mode?:string}[]};
  expect(context.role).toMatch(/agent whose work this card is.*not an answer to the card/);
  expect(context.buttons.join(' ')).toMatch(/never allows a step/);
  expect(context.limits).toMatch(/Never suggest that the owner write consent/);
  expect(context.conversation.at(-1)).toMatchObject({mode:'explain'});
  expect(await advice.reply(maker.runner,{id:job.id,text:'A is the northern city.'})).toBe(true);
  const after = await read();
  expect(after.conversations[0]!.events.at(-1)).toMatchObject({type:'explanation',participantId:maker.id,text:'A is the northern city.'});
  // The item and the owner's decision keep waiting; no work turn or run started.
  expect(await counts(target.id)).toEqual(before);
  const item = (await store.work.get(target.id)).item;
  expect(item.state).toBe('waiting_for_you');
  expect(item.decision?.decisionId).toBe(decisionId);
  expect(after.decisionId).toBe(decisionId);
  expect(after.conversations[0]!.closed).toBe(false);
  // Ask an advisor uses somebody else.
  expect(after.selected).not.toBe(maker.id);
});

it('names a busy agent at once, offers a free one, moves, withdraws and retries a question without retyping', async () => {
  const f = await setup();
  const {room,maker,reviewer,planner,target,advice,read} = f;
  await turn(maker.runner,question);
  const work = await busyWith(f,planner);
  // Automatic prefers an eligible free agent: the planner is busy, so the reviewer.
  let view = await read();
  expect(view.candidates.find(a=>a.participantId===planner.id)).toMatchObject({reason:null,busy:expect.stringMatching(/Busy with work/),parallel:false});
  expect(view.selected).toBe(reviewer.id);
  const decisionId = view.decisionId!;
  // Choosing the busy planner says so at once and names the free reviewer.
  view = await advice.request(room.id,{op:'select',target,decisionId,participantId:planner.id});
  expect(view).toMatchObject({selected:planner.id,free:reviewer.id});
  view = await advice.request(room.id,{op:'ask',target,decisionId,participantId:planner.id,question:'Is A cheaper?'});
  expect(view.conversations[0]).toMatchObject({pending:true,participantId:planner.id,started:false});
  // Fallback queuing: it does not start while the planner works.
  expect(await advice.claim(planner.runner)).toBeNull();
  // Move it to the reviewer without retyping.
  view = await advice.request(room.id,{op:'resend',target,decisionId,participantId:reviewer.id,mode:'advice'});
  expect(view).toMatchObject({selected:reviewer.id});
  expect(view.conversations[0]).toMatchObject({pending:true,participantId:reviewer.id});
  expect(await advice.claim(planner.runner)).toBeNull();
  const job = (await advice.claim(reviewer.runner))!;
  expect(JSON.parse(job.context).conversation.at(-1).text).toBe('Is A cheaper?');
  // The agent fails: the question stays, and Ask again sends it unchanged.
  await advice.reply(reviewer.runner,{id:job.id,failure:'timeout'});
  view = await read();
  expect(view.conversations[0]!.events.at(-1)).toMatchObject({type:'failure',text:NOT_FINISHED});
  view = await advice.request(room.id,{op:'resend',target,decisionId,participantId:reviewer.id,mode:'advice'});
  expect(view.conversations[0]!.events.filter(e=>e.type==='owner').map(e=>e.text)).toEqual(['Is A cheaper?','Is A cheaper?','Is A cheaper?']);
  // Withdraw the waiting question; a late reply is not recorded.
  const retry = (await advice.claim(reviewer.runner))!;
  view = await advice.request(room.id,{op:'withdraw',target,decisionId});
  expect(view.conversations[0]).toMatchObject({pending:false});
  expect(view.conversations[0]!.events.at(-1)).toMatchObject({type:'withdrawn'});
  expect(await advice.reply(reviewer.runner,{id:retry.id,text:'Late'})).toBe(false);
  await expect(advice.request(room.id,{op:'withdraw',target,decisionId})).rejects.toMatchObject({code:'advisor_not_waiting'});
  // When capacity changes the waiting question follows it: queued for the busy planner, it starts once the work ends.
  await advice.request(room.id,{op:'resend',target,decisionId,participantId:planner.id,mode:'advice'});
  expect(await advice.claim(planner.runner)).toBeNull();
  await work.finish();
  const started = (await advice.claim(planner.runner))!;
  expect((await read()).conversations[0]).toMatchObject({pending:true,started:true,participantId:planner.id});
  expect(await advice.reply(planner.runner,{id:started.id,text:'A is cheaper.'})).toBe(true);
  expect((await store.work.get(target.id)).item.state).toBe('waiting_for_you');
});

it('falls back to queuing when every agent is busy and tells the two timeouts apart', async () => {
  const f = await setup();
  const {room,maker,reviewer,planner,target,advice,read} = f;
  await turn(maker.runner,question);
  await busyWith(f,planner);
  await busyWith(f,reviewer);
  const view = await read();
  expect(view).toMatchObject({selected:planner.id,free:null});
  await advice.request(room.id,{op:'ask',target,decisionId:view.decisionId!,participantId:planner.id,question:'Which one?'});
  expect(await advice.claim(planner.runner)).toBeNull();
  await pool.query("UPDATE advisor_threads SET deadline=now()-interval '1 second' WHERE decision_id=$1",[view.decisionId]);
  expect((await read()).conversations[0]!.events.at(-1)).toMatchObject({type:'failure',text:NEVER_STARTED,participantId:planner.id});
  // Started but not finished: the job was claimed, then its deadline passed.
  await pool.query("UPDATE advisor_threads SET job_id=gen_random_uuid(),claimed=true,deadline=now()-interval '1 second' WHERE decision_id=$1",[view.decisionId]);
  expect((await read()).conversations[0]!.events.at(-1)).toMatchObject({type:'failure',text:NOT_FINISHED});
});

it('advises beside work where setup confirmed it, one session per agent within the connector limit, without touching the work', async () => {
  const f = await setup({parallel:['planner']});
  const {room,maker,planner,target,advice,read} = f;
  await turn(maker.runner,question);
  const work = await busyWith(f,planner);
  const allocation = async () => (await pool.query('SELECT released_at FROM execution_allocations WHERE run_id=$1',[work.runId])).rows[0];
  const before = await allocation();
  let view = await read();
  expect(view.candidates.find(a=>a.participantId===planner.id)).toMatchObject({busy:null,parallel:true});
  expect(view.selected).toBe(planner.id);
  await advice.request(room.id,{op:'ask',target,decisionId:view.decisionId!,participantId:planner.id,question:'Is A safe?'});
  const job = (await advice.claim(planner.runner))!;
  expect(job.instanceId).toBe(planner.instance);
  // Advice takes no work place: admission for the planner is unchanged, and the work run keeps its lease and place.
  const runner = (await pool.query('SELECT * FROM runners WHERE id=$1',[planner.runner])).rows[0];
  const blocked = await store.transaction(c=>store.admission.capacityBlock(c,runner,planner.instance));
  expect(blocked).toBe('waiting_for_agent'); // The work turn, not the advice, fills the agent's single place.
  expect((await pool.query('SELECT status FROM runs WHERE id=$1',[work.runId])).rows[0]!.status).toBe('running');
  expect(await allocation()).toEqual(before);
  // At most one advice session per agent: a second question for the planner waits.
  const second = await store.work.create(room.id,{...f.spec,title:'Second'});
  await turn(maker.runner,question);
  const secondTarget = {kind:'item' as const,id:second.id};
  view = await advice.request(room.id,{op:'read',target:secondTarget});
  expect(view.candidates.find(a=>a.participantId===planner.id)?.busy).toMatch(/another question/);
  await advice.request(room.id,{op:'select',target:secondTarget,decisionId:view.decisionId!,participantId:planner.id});
  await advice.request(room.id,{op:'ask',target:secondTarget,decisionId:view.decisionId!,participantId:planner.id,question:'And here?'});
  expect(await advice.claim(planner.runner)).toBeNull();
  expect(await advice.reply(planner.runner,{id:job.id,text:'Yes.'})).toBe(true);
  expect((await pool.query('SELECT status FROM runs WHERE id=$1',[work.runId])).rows[0]!.status).toBe('running');
  const next = (await advice.claim(planner.runner))!;
  expect(next).toBeTruthy();
  await advice.reply(planner.runner,{id:next.id,text:'Also yes.'});
  // Within the connector limit: with a limit of one, the running work leaves no room for advice beside it.
  await planner.register(true);
  await pool.query("UPDATE runners SET capacity_advertisement=jsonb_set(capacity_advertisement,'{connector}','1') WHERE id=$1",[planner.runner]);
  view = await read();
  expect(view.candidates.find(a=>a.participantId===planner.id)?.busy).toMatch(/connector is at its limit/);
  expect(view.selected).not.toBe(planner.id); // Automatic now prefers a free agent.
  await advice.request(room.id,{op:'select',target,decisionId:view.decisionId!,participantId:planner.id});
  await advice.request(room.id,{op:'ask',target,decisionId:view.decisionId!,participantId:planner.id,question:'Once more?'});
  expect(await advice.claim(planner.runner)).toBeNull();
  await work.finish();
  expect(await advice.claim(planner.runner)).toBeTruthy();
});

it('explains every applicable button and its limits on a step card and never offers text as the approval', async () => {
  const {cardFor, advisorContext, BUTTONS} = await import('../../src/advisor-context.js');
  for (const kind of ['item','plan','step','action','council'] as const) {
    const text = BUTTONS[kind].join(' ');
    expect(text).toMatch(/Only the owner/);
    expect(text).not.toMatch(/write (your )?consent to allow|type .*to allow/i);
  }
  expect(BUTTONS.step.join(' ')).toMatch(/only way to allow the step.*Written consent.*never allows it/);
  const {room,maker,target} = await setup();
  await turn(maker.runner,question);
  const card = (await store.transaction(c=>cardFor(store,c,room.id,target)))!;
  expect(card.source).toBe(maker.id);
  for (const mode of ['advice','explain'] as const) {
    const context = JSON.parse(advisorContext(card,[],mode)) as {buttons:string[]; decision:{options:{label:string; leadsTo:string}[]}};
    expect(context.buttons).toEqual(BUTTONS.item);
    expect(context.decision.options.length).toBeGreaterThan(0);
    for (const option of context.decision.options) expect(option.leadsTo).toBeTruthy();
  }
});

it('keeps the connector limit in both orders and lets work go first by stopping advice beside it', async () => {
  const f = await setup({parallel:['planner'], connector:1});
  const {room,maker,planner,target,advice,read} = f;
  await turn(maker.runner,question);
  // Advice first: it starts in the free place, then yields when work for the same connector needs it.
  let view = await read();
  await advice.request(room.id,{op:'ask',target,decisionId:view.decisionId!,participantId:planner.id,question:'First?'});
  const job = (await advice.claim(planner.runner))!;
  expect(job).toBeTruthy();
  const other = await store.createRoom({title:'Other room',mode:'collaborative',limits:{}});
  const p = await store.addParticipant(other.id,{modelId:planner.instance,handle:'worker',displayName:'worker',position:0});
  await store.work.create(other.id,{...f.spec,title:'Other work',makerId:p.id,reviewerIds:[]});
  const live = async () => (await pool.query<{work:number; advice:number}>(`SELECT
    (SELECT count(*) FROM execution_allocations WHERE runner_id=$1 AND released_at IS NULL)::int AS work,
    (SELECT count(*) FROM advice_sessions WHERE runner_id=$1 AND ended_at IS NULL AND expires_at>now())::int AS advice`,[planner.runner])).rows[0]!;
  expect((await runners.claim(planner.runner,randomUUID())).work).toBeNull();
  expect(await live()).toEqual({work:0,advice:1});
  // The connector is told to stop; the question waits again with its text, and a late reply is dropped.
  expect(await advice.active(planner.runner,job.id)).toBe(false);
  view = await read();
  expect(view.conversations[0]).toMatchObject({pending:true,started:false});
  expect(view.conversations[0]!.events.at(-1)!.text).toMatch(/Paused so that work could start/);
  expect(await advice.reply(planner.runner,{id:job.id,failure:'timeout'})).toBe(false);
  // The place stays with the waiting work: the stopped question cannot take it back first, however often it tries.
  for (let i = 0; i < 3; i++) expect(await advice.claim(planner.runner)).toBeNull();
  expect((await read()).candidates.find(a=>a.participantId===planner.id)?.busy).toMatch(/needed for work/);
  const work = (await runners.claim(planner.runner,randomUUID())).work!;
  expect(work).toBeTruthy();
  expect(await live()).toEqual({work:1,advice:0});
  // Work first: advice does not start beside it while the connector is full.
  expect(await advice.claim(planner.runner)).toBeNull();
  expect(await live()).toEqual({work:1,advice:0});
  await runners.complete(planner.runner,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'done'}));
  const again = (await advice.claim(planner.runner))!;
  const conversation = JSON.parse(again.context).conversation as {type:string; text:string}[];
  expect(conversation.filter(e=>e.type==='owner').map(e=>e.text)).toEqual(['First?']);
});

it('releases the kept place when the work it was kept for does not come', async () => {
  const f = await setup({parallel:['planner'], connector:1});
  const {room,maker,planner,target,advice,read} = f;
  await turn(maker.runner,question);
  await pool.query("INSERT INTO advice_holds(runner_id,until) VALUES ($1,now()-interval '1 second')",[planner.runner]);
  const view = await read();
  await advice.request(room.id,{op:'ask',target,decisionId:view.decisionId!,participantId:planner.id,question:'Later?'});
  expect(await advice.claim(planner.runner)).toBeTruthy();
});

it('counts a withdrawn or moved session until its connector reports the end, so one agent never runs two', async () => {
  const {room,maker,planner,target,advice,read} = await setup({parallel:['planner']});
  await turn(maker.runner,question);
  const {decisionId} = await read();
  await advice.request(room.id,{op:'ask',target,decisionId:decisionId!,participantId:planner.id,question:'Hold?'});
  const first = (await advice.claim(planner.runner))!;
  expect(await advice.active(planner.runner,first.id)).toBe(true);
  await advice.request(room.id,{op:'withdraw',target,decisionId:decisionId!});
  await advice.request(room.id,{op:'resend',target,decisionId:decisionId!,participantId:planner.id,mode:'advice'});
  expect(await advice.active(planner.runner,first.id)).toBe(false);
  expect((await read()).candidates.find(a=>a.participantId===planner.id)?.busy).toMatch(/another question/);
  expect(await advice.claim(planner.runner)).toBeNull();
  expect(await advice.reply(planner.runner,{id:first.id,failure:'timeout'})).toBe(false);
  const second = (await advice.claim(planner.runner))!;
  expect(second.id).not.toBe(first.id);
  expect(await advice.reply(planner.runner,{id:second.id,text:'Answer'})).toBe(true);
});

it('never lets the agent that asked give the independent opinion, and a plan pause has no asker', async () => {
  const {room,maker,planner,target,advice,read} = await setup();
  await turn(maker.runner,question);
  const {decisionId} = await read();
  await expect(advice.request(room.id,{op:'resend',target,decisionId:decisionId!,participantId:maker.id,mode:'advice'}))
    .rejects.toMatchObject({code:'advisor_no_question'});
  await advice.request(room.id,{op:'ask',target,decisionId:decisionId!,participantId:maker.id,question:'Mean?',mode:'explain'});
  await advice.request(room.id,{op:'withdraw',target,decisionId:decisionId!});
  await expect(advice.request(room.id,{op:'resend',target,decisionId:decisionId!,participantId:maker.id,mode:'advice'}))
    .rejects.toMatchObject({code:'advisor_unavailable'});
  expect((await read()).candidates.find(a=>a.participantId===maker.id)?.reason).toMatch(/own proposal/);
  // A pause of the plan is Synauta's: nobody asked, and the planner may advise.
  const planId = (await pool.query<{id:string}>('SELECT id FROM work_plans WHERE room_id=$1',[room.id])).rows[0]!.id;
  await store.work.decide(target.id,'answer','A');
  await store.work.plans.control(planId,'pause');
  const plan = {kind:'plan' as const,id:planId};
  const paused = await advice.request(room.id,{op:'read',target:plan});
  expect(paused).toMatchObject({source:null,sourceReason:'No agent asked here',selected:planner.id});
  await expect(advice.request(room.id,{op:'ask',target:plan,decisionId:paused.decisionId!,participantId:planner.id,question:'Why?',mode:'explain'}))
    .rejects.toMatchObject({code:'advisor_unavailable'});
});

it('warns at once when the agent that asked is busy and names a free independent advisor', async () => {
  const f = await setup();
  const {maker,reviewer,read} = f;
  await turn(maker.runner,question);
  await busyWith(f,maker);
  const view = await read();
  expect(view).toMatchObject({source:maker.id,sourceReason:null,sourceBusy:expect.stringMatching(/Busy with work/)});
  expect(view.free).toBe(view.selected);
  expect([reviewer.id,f.planner.id]).toContain(view.free);
});

it('explains every kind of step option to both kinds of help from a real step, without its private details', async () => {
  const {StepApprovals} = await import('../../src/step-approvals.js');
  // The maker's program runs advice beside its turn, so it can explain the step that turn waits on.
  const {room,maker,planner,advice} = await setup({parallel:['maker']});
  const work = (await runners.claim(maker.runner,randomUUID())).work!;
  const step = await new StepApprovals(runners).request(maker.runner,work.lease.runId,{fencingToken:work.lease.fencingToken,requestKey:randomUUID(),
    title:'Write report',detail:'PRIVATE_ARGUMENTS',options:(['allow_once','allow_always','reject_once','reject_always'] as const).map(kind=>({optionId:kind,name:kind,kind}))});
  const target = {kind:'step' as const,id:step.id};
  for (const mode of ['advice','explain'] as const) {
    const view = await advice.request(room.id,{op:'read',target});
    const to = mode === 'explain' ? view.source! : planner.id;
    expect(to).toBe(mode === 'explain' ? maker.id : planner.id);
    await advice.request(room.id,{op:'ask',target,decisionId:step.id,participantId:to,question:'What does always mean?',mode});
    const job = (await advice.claim(mode === 'explain' ? maker.runner : planner.runner))!;
    const context = JSON.parse(job.context) as {buttons:string[]; limits:string; decision:{options:{kind:string}[]}};
    expect(context.decision.options.map(o=>o.kind)).toEqual(['allow_once','allow_always','reject_once','reject_always']);
    const text = context.buttons.join(' ');
    expect(text).toMatch(/allow_always: .*later without asking/);
    expect(text).toMatch(/reject_always: .*refuses steps like it later/);
    expect(text).not.toMatch(/offers Ask me again/);
    expect(context.limits).toMatch(/Never suggest that the owner write consent/);
    expect(job.context).not.toContain('PRIVATE_ARGUMENTS');
    await advice.reply(mode === 'explain' ? maker.runner : planner.runner,{id:job.id,text:'Explained.'});
  }
  const {BUTTONS} = await import('../../src/advisor-context.js');
  expect(BUTTONS.action.join(' ')).toMatch(/confirm first that they reviewed.*does not do the action itself/);
  expect(BUTTONS.council.join(' ')).toMatch(/does not run anything.*Ask for more .*keeps the decision open/);
});
