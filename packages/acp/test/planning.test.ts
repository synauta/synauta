// SPDX-License-Identifier: AGPL-3.0-only
// P1: a planner's proposal and a maker's split, checked by the connector within the turn.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PLAN_QUESTIONS, RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const briefing = {done: 'Four items cover the day.', problems: 'Rain plan not covered.', decision: 'Select the items to run.', next: 'The selected items start.'};
const planning = {goal: 'A clean park by spring.', participants: [{handle: 'organiser', name: 'Organiser', agent: true, canWork: true}, {handle: 'checker', name: 'Checker', agent: true, canWork: true}, {handle: 'owner', name: 'Owner', agent: false, canWork: false}],
  items: [{id: 'kept-1', title: 'Book the park', status: 'selected', kept: true, dependsOn: []}], room: 39};
const context = (stage: 'planning' | 'make', allowed: string[]): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Clean-up day', playbook: stage === 'planning' ? 'plan' : 'make_and_review', stage, role: stage === 'planning' ? 'planner' : 'maker', round: 1,
  allowedResults: allowed, brief: 'Goal:\nA clean park by spring.', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: '',
  briefingLanguage: {tag: 'en', name: 'English'}, planning,
});
function work(turn: WorkTurnContextInput): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'organiser', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features: ['dispatch', 'owner-briefing', 'work-planning'],
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Plan', depth: 0, work: turn}} as unknown as RemoteWork;
}
const item = (key: string, extra: object = {}) => ({key, title: `Step ${key}`, brief: 'For the clean-up day.', maker: 'organiser', reviewers: ['checker'], ...extra});

it('tells a planner who can take roles, what is kept and how many items fit', () => {
  const prompt = workTurnPrompt(context('planning', ['proposal', 'blocked', 'question']));
  expect(prompt).toContain('Participants who can take roles: @organiser (Organiser), @checker (Checker). Use only these handles.');
  expect(prompt).toContain('- kept-1: Book the park [selected, kept]');
  expect(prompt).toContain('Propose at most 39 items.');
  expect(prompt).toContain('need not be software');
});

it('offers a split to a maker of a plan item', () => {
  const prompt = workTurnPrompt(context('make', ['ready_for_review', 'blocked', 'question', 'split']));
  expect(prompt).toContain('you may submit "split" instead');
  expect(prompt).toContain('"split"');
});

it('tells a lead why it is called, how the plan integrates work, and what it may add', () => {
  const turn: WorkTurnContextInput = {...context('planning', ['lead', 'blocked', 'question']), playbook: 'lead', stage: 'lead', role: 'lead',
    lead: {integration: 'Add every booking to the shared calendar.', reason: 'out_of_rounds', itemTitle: 'Book the park'}, planning: {...planning, room: 10}};
  const prompt = workTurnPrompt(turn, ['dispatch', 'owner-briefing', 'work-planning', 'criteria-status', 'plan-lead']);
  expect(prompt).toContain('You are the lead of a work plan');
  expect(prompt).toContain('Why you are called: "Book the park" ran out of review rounds.');
  expect(prompt).toContain('How the plan integrates accepted work: Add every booking to the shared calendar.');
  expect(prompt).toContain('add at most 10');
  expect(prompt).toContain('"lead"');
  expect(prompt).not.toContain('"split" instead');
});

it('tells the planner within its turn what is wrong with a proposal', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(context('planning', ['proposal', 'blocked', 'question']));
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    const error = async (result: object) => { const r = await send(result); expect(r.status).toBe(409); return (await r.json() as {error: string}).error; };
    expect(await error({type: 'proposal', briefing, items: [item('a', {maker: 'owner'})]})).toBe('proposal_invalid: item "a": @owner cannot take work roles in this room. Correct the items and submit again');
    expect(await error({type: 'proposal', briefing, items: [item('a', {dependsOn: ['b']}), item('b', {dependsOn: ['a']})]})).toContain('circular dependency: a -> b -> a');
    expect(await error({type: 'proposal', items: [item('a')]})).toMatch(/^briefing_required/);
    expect(await error({type: 'split', reason: 'Big.', briefing, items: [item('a'), item('b')]})).toMatch(/^result_not_allowed_for_stage/);
    const turn = w.task!.work!;
    turn.acceptance = PLAN_QUESTIONS;
    expect(workTurnPrompt(turn)).toContain('early milestone');
    const goalPage = {outcomes: [{use: 'A clean park', deliveredBy: [{item: 'a', criterion: 1}]}],
      excluded: [], decisions: [], inputs: [], signIns: [], authorizations: [], personalTests: [], commands: [], time: 'One day', cost: 'Free'};
    expect(await error({type: 'proposal', briefing, goalPage, items: [item('a')]})).toContain('Missing criterion 1');
    expect((await send({type: 'proposal', briefing, goalPage, items: [item('a', {acceptance: ['No litter'], dependsOn: ['kept-1']}), item('b', {maker: null, reviewers: ['@checker', 'organiser']})]})).status).toBe(200);
    expect(submitted[0]).toMatchObject({type: 'proposal', items: [{key: 'a', dependsOn: ['kept-1']}, {key: 'b', maker: null, reviewers: ['checker', 'organiser']}]});
  } finally { await tools.close(); }
});
