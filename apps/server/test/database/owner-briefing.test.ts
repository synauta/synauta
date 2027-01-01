// SPDX-License-Identifier: AGPL-3.0-only
// P6 Briefing the owner: every stop for the owner carries a briefing, written by the agent
// or built by Synauta, in the room's briefing language. The work here is not software.
import {legacyPlan} from './legacy-plan.js';
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import pg from 'pg';
import { CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { applyMigrations } from '../../src/database.js';
import { ProtocolRoomStore, chatCapabilities } from './fixtures.js';
import { RunnerStore } from '../../src/runner-store.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname)) throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({connectionString: url, max: 8}); let store: ProtocolRoomStore; let runners: RunnerStore;
beforeAll(() => applyMigrations(pool)); afterAll(() => pool.end());
beforeEach(async () => { const o = await pool.query<{id: string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Briefing test',$1) RETURNING id", [randomUUID()]); store = new ProtocolRoomStore(pool, o.rows[0]!.id); runners = new RunnerStore(store); });

const MODERN: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing'];
const LEGACY: Feature[] = ['task-handoff', 'execution-timing', 'dispatch'];
async function setup(language = 'zh-CN', features: {maker?: Feature[]; reviewer?: Feature[]} = {}) {
  const room = await store.createRoom({title: 'Neighbourhood', mode: 'collaborative', limits: {}, briefingLanguage: language});
  const a = await store.createModel({name: 'Organiser', providerRef: 'mock', model: 'a'}), b = await store.createModel({name: 'Checker', providerRef: 'mock', model: 'b'});
  const maker = await store.addParticipant(room.id, {modelId: a.id, handle: 'organiser', displayName: 'Organiser', position: 0});
  const reviewer = await store.addParticipant(room.id, {modelId: b.id, handle: 'checker', displayName: 'Checker', position: 1});
  await runners.register(a.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.maker ?? MODERN, instances: [{id: a.id, capabilities: chatCapabilities}], repositoryBindings: []});
  await runners.register(b.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: features.reviewer ?? MODERN, instances: [{id: b.id, capabilities: chatCapabilities}], repositoryBindings: []});
  return {room, a, b, maker, reviewer};
}
// Not software: an event organised for a neighbourhood. No repository, no code.
const cleanUp = (makerId: string, reviewerId: string, extra: object = {}) => WorkItemCreate.parse({
  title: 'Neighbourhood clean-up day', brief: 'Organise a clean-up day in the park: a date, volunteers, tools and waste collection.',
  acceptance: ['At least 20 volunteers', 'Waste collection arranged with the city'], makerId, reviewerIds: [reviewerId], ...extra});
const claim = async (target: string) => (await runners.claim(target.slice(7), randomUUID())).work;
const submit = (w: RemoteWork, result: TurnResultInput, sequence = 1) => runners.event(w.instance.executionTarget.slice(7), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence, event: {type: 'turn_result', result}}));
const complete = (w: RemoteWork, status: 'succeeded' | 'failed' = 'succeeded') => runners.complete(w.instance.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status, text: 'Synthetic reply'}));
async function turn(w: RemoteWork, result: TurnResultInput) { await submit(w, result); await complete(w); }
const zh = (done: string) => ({done, problems: '天气预报还没有确认。', decision: '批准，或者附上意见退回。', next: '批准后开始招募志愿者。'});
const messages = async (roomId: string) => (await pool.query<{author: string; body: string}>('SELECT author,body FROM messages WHERE room_id=$1 ORDER BY seq', [roomId])).rows;

it('carries agent briefings in the briefing language through plan, review and finish of a non-software item', async () => {
  const {room, a, b, maker, reviewer} = await setup('zh-CN');
  const item = await store.work.create(room.id, cleanUp(maker.id, reviewer.id, {planFirst: true, finishInstruction: 'Merge nothing; summarize the result in the room.'}));
  const plan = (await claim(a.executionTarget))!;
  // The connector receives the language; the agent must brief the owner when it stops for them.
  expect(plan.task?.work?.briefingLanguage).toEqual({tag: 'zh-CN', name: expect.stringContaining('Chinese')});
  await expect(submit(plan, {type: 'plan', plan: 'Date: 12 April. Recruit through the school newsletter.'})).rejects.toMatchObject({code: 'briefing_required'});
  await turn(plan, {type: 'plan', plan: 'Date: 12 April. Recruit through the school newsletter.', briefing: zh('定好了日期和招募方式。')});
  const announcements = (await store.history(room.id)).messages.filter(m => m.author === 'Work item');
  expect(announcements.map(m => m.destination)).toEqual([{kind: 'item', id: item.id}, {kind: 'item', id: item.id}]);
  let view = (await store.work.get(item.id)).item;
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'approve_plan'}, briefing: {source: 'agent', participantId: maker.id, language: 'zh-CN', done: '定好了日期和招募方式。'}});
  const posted = (await messages(room.id)).at(-1)!;
  expect(posted.author).toBe('Work item');
  expect(posted.body.startsWith('工作项 NEI-1 "Neighbourhood clean-up day" 需要你处理。\n\n**做了什么**：定好了日期和招募方式。')).toBe(true);
  expect(posted.body).not.toContain('school newsletter');

  await store.work.decide(item.id, 'accept', '');
  const make = (await claim(a.executionTarget))!;
  // Earlier results reach agents without the owner's briefing, in the project's language.
  expect(JSON.stringify(make.task?.work?.previous)).not.toContain('briefing');
  expect(make.task?.work?.previous[0]?.result).toMatchObject({type: 'plan', plan: expect.stringContaining('school newsletter')});
  // A maker's handoff to the reviewer needs no briefing.
  await turn(make, {type: 'ready_for_review', summary: '24 volunteers signed up; city pickup booked for 16:00.', checks: 'Called the city office.', outputs: []});
  expect((await store.work.get(item.id)).item).toMatchObject({stage: 'review', briefing: null});

  const review = (await claim(b.executionTarget))!;
  const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Both criteria met.', findings: [], outputs: []};
  await expect(submit(review, approve)).rejects.toMatchObject({code: 'briefing_required'});
  await turn(review, {...approve, briefing: zh('24 位志愿者已报名，垃圾清运已和市政约好。')});
  view = (await store.work.get(item.id)).item;
  expect(view).toMatchObject({state: 'ready_for_you', briefing: {source: 'agent', participantId: reviewer.id}});
  expect((await store.work.list(room.id))[0]!.briefing?.done).toContain('24 位志愿者');

  await store.work.decide(item.id, 'accept', '');
  expect((await store.work.get(item.id)).item.briefing).toBeNull();
  const finish = (await claim(a.executionTarget))!;
  await expect(submit(finish, {type: 'ready_for_review', summary: 'Posted the summary.', checks: '', outputs: []})).rejects.toMatchObject({code: 'briefing_required'});
  await turn(finish, {type: 'ready_for_review', summary: 'Posted the summary.', checks: '', outputs: [], briefing: zh('已在房间里发布总结。')});
  expect((await store.work.get(item.id)).item).toMatchObject({state: 'accepted', briefing: {source: 'agent', done: '已在房间里发布总结。'}});
  expect((await messages(room.id)).at(-1)!.body.startsWith('工作项 NEI-1 "Neighbourhood clean-up day" 已完成。')).toBe(true);
});

it('keeps older connectors working: their results are accepted and Synauta builds the briefing', async () => {
  const {room, a, b, maker, reviewer} = await setup('en', {maker: MODERN, reviewer: LEGACY});
  const item = await store.work.create(room.id, cleanUp(maker.id, reviewer.id));
  await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Volunteers booked.', checks: '', outputs: []});
  // The older reviewer connector gets no briefing language and nothing its strict schema would reject.
  const review = (await claim(b.executionTarget))!;
  expect(review.task?.work).toBeDefined();
  expect(review.task?.work?.briefingLanguage).toBeUndefined();
  expect(JSON.stringify(review.task?.work)).not.toContain('briefing');
  await turn(review, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: []});
  const view = (await store.work.get(item.id)).item;
  expect(view).toMatchObject({state: 'ready_for_you', briefing: {source: 'system', reason: 'legacy_connector', language: 'en'}});
  expect(view.briefing!.done).toContain('older and cannot send a briefing');
  expect(view.briefing!.decision).toBe('Accept the work, send it back with a note, or stop it.');
});

it('builds a briefing when the system stops the item: a limit, a turn without a result, a lost connection, a turn that cannot start', async () => {
  const {room, a, b, maker, reviewer} = await setup('zh-CN');
  // Turn limit: the review cannot start after the maker's turn.
  const limited = await store.work.create(room.id, cleanUp(maker.id, reviewer.id, {limits: {turns: 1}}));
  await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
  let view = (await store.work.get(limited.id)).item;
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'limit'}, briefing: {source: 'system', reason: 'limit', language: 'zh-CN'}});
  expect(view.briefing!.done).toContain('回合上限（1）');
  expect((await messages(room.id)).at(-1)!.body).toContain('（Synauta 根据已知信息生成）');
  await store.work.decide(limited.id, 'stop', '');

  // A turn that ends without an accepted result, for example because the agent never added the briefing.
  const silent = await store.work.create(room.id, cleanUp(maker.id, reviewer.id));
  const w = (await claim(a.executionTarget))!;
  await complete(w);
  view = (await store.work.get(silent.id)).item;
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}, briefing: {source: 'system', reason: 'turn_failed'}});
  expect(view.briefing!.done).toContain('简报');

  // A turn that cannot start: the reviewer was disabled before the review.
  await store.work.decide(silent.id, 'stop', '');
  const orphan = await store.work.create(room.id, cleanUp(maker.id, reviewer.id));
  await store.updateParticipant(room.id, reviewer.id, {enabled: false});
  await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []});
  view = (await store.work.get(orphan.id)).item;
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}, briefing: {source: 'system', reason: 'cannot_start'}});
  expect(view.briefing!.done).toContain('评审者在这个房间里已经不可用');
  await store.work.decide(orphan.id, 'stop', '');
  await store.updateParticipant(room.id, reviewer.id, {enabled: true});

  // A lost connection: the run's lease expires and the turn ends.
  const again = await store.work.create(room.id, cleanUp(maker.id, reviewer.id));
  const lost = (await claim(a.executionTarget))!;
  await pool.query("UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [lost.lease.runId]);
  await store.recoverExpired();
  view = (await store.work.get(again.id)).item;
  expect(view).toMatchObject({state: 'waiting_for_you', pending: {kind: 'turn_failed'}, briefing: {source: 'system', reason: 'turn_failed'}});
  expect(view.briefing!.done).toContain('连接断开');
  expect(view.briefing!.decision).toContain('连接器正在运行');
  void b;
});

it('briefs a connection the connector reports lost as a connection problem', async () => {
  const {room, a, maker, reviewer} = await setup('en');
  const item = await store.work.create(room.id, cleanUp(maker.id, reviewer.id));
  const w = (await claim(a.executionTarget))!;
  // The connector reports the connection was lost before the turn produced a result.
  await runners.complete(a.executionTarget.slice(7), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'failed', text: '', errorCode: 'connection_lost'}));
  const view = (await store.work.get(item.id)).item;
  expect(view.state).toBe('waiting_for_you');
  expect(view.briefing).toMatchObject({source: 'system', reason: 'turn_failed'});
  expect(view.briefing!.done).toContain('connection to the agent\'s computer was lost');
});

it('briefs the owner when a plan pauses, and shows a waiting item\'s briefing in a running plan', async () => {
  const {room, a, b, maker, reviewer} = await setup('en');
  const steps = ['Book the park', 'Recruit volunteers', 'Arrange waste collection'].map(t => cleanUp(maker.id, reviewer.id, {title: t}));
  const plan = await legacyPlan(store.work.plans, room.id, {title: 'Clean-up day', goal: 'A clean park by spring.', items: steps});
  let view = await store.work.plans.start(plan.id, plan.items.map(i => i.id));
  // Nothing waits for the owner: the plan briefs where it stands (P1).
  expect(view).toMatchObject({state: 'running', briefing: {source: 'system', reason: 'plan_status'}});
  expect(view.briefing!.next).toContain('Running: NEI-1 "Book the park"');
  // Item 1 waits for the owner: the plan shows the item's own briefing.
  await turn((await claim(a.executionTarget))!, {type: 'ready_for_review', summary: 'Park booked.', checks: '', outputs: []});
  await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'approve', summary: 'Booked.', findings: [], outputs: [], briefing: {done: 'The park is booked.', problems: 'None.', decision: 'Accept.', next: 'Volunteers are recruited next.'}});
  view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'running', briefing: {source: 'agent', done: 'The park is booked.'}});
  expect((await store.work.get(view.items[0]!.workItemId!)).item).toMatchObject({
    planId:plan.id, planTitle:plan.title, lastParticipantId:reviewer.id, turnAgent:reviewer.displayName,
  });
  // Owner pauses: a plan briefing, listed for the Inbox.
  view = await store.work.plans.control(plan.id, 'pause');
  expect(view).toMatchObject({state: 'paused', briefing: {source: 'system', reason: 'plan_paused'}});
  expect((await store.work.plans.waiting()).map(p => p.id)).toEqual([plan.id]);
  view = await store.work.plans.control(plan.id, 'resume');
  expect(view.state).toBe('running');
  // Item 1 is stopped: the items after it wait for it, nothing else can run, so the plan pauses with a briefing.
  await store.work.decide(view.items[0]!.workItemId!, 'stop', '');
  view = await store.work.plans.get(plan.id);
  expect(view).toMatchObject({state: 'paused', briefing: {source: 'system', reason: 'plan_blocked'}});
  expect(view.briefing!.problems).toContain('"Recruit volunteers"');
  expect(view.briefing!.done).toContain('"Book the park" ended as stopped');
  expect((await messages(room.id)).at(-1)!.body.startsWith('Plan NEI-P1 "Clean-up day" is paused for you. (built by Synauta from what is known)')).toBe(true);
  expect((await store.history(room.id)).messages.at(-1)?.destination).toEqual({kind:'plan', id:plan.id});
  // Item 2 cannot start: its reviewer was disabled.
  await store.updateParticipant(room.id, reviewer.id, {enabled: false});
  view = await store.work.plans.control(plan.id, 'resume');
  expect(view).toMatchObject({state: 'paused', briefing: {source: 'system', reason: 'plan_item_cannot_start'}});
  expect(view.briefing!.done).toContain('NEI-2 "Recruit volunteers" could not start');
  await store.work.plans.control(plan.id, 'stop');
  expect((await store.work.plans.get(plan.id)).briefing).toBeNull();
  expect(await store.work.plans.waiting()).toEqual([]);
});

it('sets the briefing language in room settings', async () => {
  const room = await store.createRoom({title: 'Default', mode: 'collaborative', limits: {}});
  expect(room.briefingLanguage).toBe('en');
  expect((await store.updateRoom(room.id, {briefingLanguage: 'ja'})).briefingLanguage).toBe('ja');
  expect((await store.getRoom(room.id)).briefingLanguage).toBe('ja');
});

it('shows every reviewer\'s risk when two reviewers disagree, also when the last reviewer\'s connector is older', async () => {
  for (const lastFeatures of [MODERN, LEGACY]) {
    const {room, a, b, reviewer} = await setup('en', {maker: MODERN, reviewer: MODERN});
    const c = await store.createModel({name: 'Second checker', providerRef: 'mock', model: 'c'});
    const second = await store.addParticipant(room.id, {modelId: c.id, handle: 'second', displayName: 'Second', position: 2});
    await runners.register(c.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: lastFeatures, instances: [{id: c.id, capabilities: chatCapabilities}], repositoryBindings: []});
    const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Check the clean-up plan', brief: 'Check the clean-up day plan.', playbook: 'review', reviewerIds: [reviewer.id, second.id]}));
    await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'changes_requested', summary: 'Permit missing.', findings: [{severity: 'high', location: 'Permits', description: 'No park permit.', repeated: false}], outputs: [],
      briefing: {done: 'The route is safe.', problems: 'The park permit is missing.', decision: 'Send it back.', next: 'Wait for the permit approval before inviting anyone.'}});
    const approve: TurnResultInput = {type: 'verdict', verdict: 'approve', summary: 'Venue fine.', findings: [], outputs: []};
    await turn((await claim(c.executionTarget))!, lastFeatures === MODERN ? {...approve, briefing: {done: 'The venue is fine.', problems: 'None.', decision: 'Accept.', next: 'Invitations go out.'}} : approve);
    const view = (await store.work.get(item.id)).item;
    expect(view.state).toBe('ready_for_you');
    expect(view.briefing).toMatchObject({reason: 'reviews', source: lastFeatures === MODERN ? 'agent' : 'system'});
    expect(view.briefing!.problems.split('\n')[0]).toBe('The reviewers disagree: @checker requested changes, @second approved.');
    expect(view.briefing!.problems).toContain('The park permit is missing.');
    const posted = (await messages(room.id)).at(-1)!.body;
    expect(posted).toContain('The park permit is missing.');
    // Each reviewer's own next step is kept, not only the workflow text.
    expect(view.briefing!.next).toContain('@checker requested changes: Wait for the permit approval before inviting anyone.');
    expect(posted).toContain('@checker requested changes: Wait for the permit approval before inviting anyone.');
    if (lastFeatures === MODERN) {
      expect(view.briefing!.next).toContain('@second approved: Invitations go out.');
      expect(posted).toContain('@second approved: Invitations go out.');
    }
    void a;
  }
});

it('keeps the briefing language a turn was given when the room changes it during the turn', async () => {
  const {room, a, maker, reviewer} = await setup('zh-CN');
  const item = await store.work.create(room.id, cleanUp(maker.id, reviewer.id, {planFirst: true}));
  const w = (await claim(a.executionTarget))!;
  expect(w.task?.work?.briefingLanguage?.tag).toBe('zh-CN');
  await store.updateRoom(room.id, {briefingLanguage: 'en'});
  await turn(w, {type: 'plan', plan: 'Steps', briefing: zh('定好了日期。')});
  expect((await store.work.get(item.id)).item.briefing).toMatchObject({language: 'zh-CN', done: '定好了日期。'});
  expect((await messages(room.id)).at(-1)!.body).toContain('**做了什么**：定好了日期。');
  // The next turn uses the room's new language.
  await store.work.decide(item.id, 'send_back', 'Add a rain date.');
  const next = (await claim(a.executionTarget))!;
  expect(next.task?.work?.briefingLanguage?.tag).toBe('en');
  await turn(next, {type: 'plan', plan: 'Steps with a rain date', briefing: {done: 'Added a rain date.', problems: 'None.', decision: 'Approve.', next: 'Recruiting starts.'}});
  expect((await store.work.get(item.id)).item.briefing).toMatchObject({language: 'en'});
});

it('marks a combined review from two older connectors in a French room as English, with the notice', async () => {
  const {room, b, reviewer} = await setup('fr', {maker: MODERN, reviewer: LEGACY});
  const c = await store.createModel({name: 'Second checker', providerRef: 'mock', model: 'c'});
  const second = await store.addParticipant(room.id, {modelId: c.id, handle: 'second', displayName: 'Second', position: 2});
  await runners.register(c.executionTarget.slice(7), {protocol: 'v1', software:testSoftware, features: LEGACY, instances: [{id: c.id, capabilities: chatCapabilities}], repositoryBindings: []});
  const item = await store.work.create(room.id, WorkItemCreate.parse({title: 'Vérifier la fête', brief: 'Check the neighbourhood party plan.', playbook: 'review', reviewerIds: [reviewer.id, second.id]}));
  await turn((await claim(b.executionTarget))!, {type: 'verdict', verdict: 'changes_requested', summary: 'Permit missing.', findings: [{severity: 'high', location: 'Permits', description: 'No permit.', repeated: false}], outputs: []});
  await turn((await claim(c.executionTarget))!, {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: []});
  const view = (await store.work.get(item.id)).item;
  expect(view.briefing).toMatchObject({reason: 'reviews', source: 'system', language: 'fr', fallback: true});
  expect((await messages(room.id)).at(-1)!.body.split('\n\n')[0]).toBe('Work item NEI-1 "Vérifier la fête" needs you. (built by Synauta from what is known; Synauta has no built-in text in fr, so it is in English)');
});
