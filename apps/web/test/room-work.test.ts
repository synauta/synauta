// SPDX-License-Identifier: AGPL-3.0-only
// A room's Work as one list: waiting for you first, plans with their items under way, single items; and the bar above the conversation.
import { expect, it } from 'vitest';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { itemStep, planProgress, roomPlans, singleItems } from '../src/room-work.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RUNNER_UPGRADE } from '@synauta/contracts';
import { WorkRow, WorkItemDetail, itemState, planProgressText } from '../src/work.js';

const spec = (title: string) => ({title, brief: title, acceptance: [], playbook: 'make_and_review', makerId: 'm', reviewerIds: ['r'], planFirst: false, finishInstruction: null, limits: {}, messageIds: [], attachmentIds: []});
const entry = (id: string, position: number, extra: object = {}) => ({id, code: `WEB-${position}`, position, spec: spec(`Step ${position}`), selected: true, workItemId: null, status: 'selected', dependsOn: [], independent: false, origin: 'planner', edited: false, waived: false, replacedBy: [], milestone: null, ...extra});
const plan = (extra: object = {}) => ({id: 'p1', roomId: 'r1', title: 'Clean-up day', state: 'running', waitingFor: null, items: [
  entry('a', 1, {workItemId: 'w1', status: 'accepted', milestone: 'Try the map.'}),
  entry('b', 2, {workItemId: 'w2', status: 'working'}),
  entry('c', 3, {milestone: 'Try the sign-up.'}),
  entry('d', 4, {selected: false, status: 'proposed'})], ...extra}) as unknown as WorkPlan;
const item = (id: string, extra: object = {}) => ({id, title: id, playbook: 'make_and_review', state: 'working', planId: null, ...extra}) as unknown as WorkItem;

const items = [item('w1', {planId: 'p1', state: 'accepted'}), item('w2', {planId: 'p1'}), item('planning', {planId: 'p1', playbook: 'plan', state: 'waiting_for_you'}),
  item('lead', {planId: 'p1', playbook: 'lead'}), item('solo'), item('solo-waits', {state: 'ready_for_you'})];

it('keeps plans going on apart from ended ones, and work outside every plan apart from planning and lead turns', () => {
  const plans = [plan({id: 'old', state: 'completed', items: []}), plan({id: 'draft', state: 'draft', items: []}), plan()];
  expect([roomPlans(plans).current.map(p => p.id), roomPlans(plans).ended.map(p => p.id)]).toEqual([['p1', 'draft'], ['old']]);
  const single = singleItems([...items, item('done', {state: 'accepted'})], plans);
  expect([single.live.map(i => i.id), single.ended.map(i => i.id)]).toEqual([['solo', 'solo-waits'], ['done']]);
});

it('counts selected items, names the item under way and the next milestone not yet accepted', () => {
  const p = planProgress(plan());
  expect([p.accepted, p.total, p.current.map(i => i.id), p.nextMilestone?.id]).toEqual([1, 3, ['b'], 'c']);
  expect(planProgressText(plan())).toBe('1 of 3 selected items accepted · now WEB-2 Step 2 · next milestone WEB-3');
  // With the room's items, the step the item under way is at follows its number.
  expect(planProgressText(plan(), [item('w2', {planId: 'p1', stage: 'review', round: 3})])).toBe('1 of 3 selected items accepted · now WEB-2 (review 3) Step 2 · next milestone WEB-3');
});

it('names the step a work item is at', () => {
  expect(itemStep({stage: 'make', round: 1})).toBe('make 1');
  expect(itemStep({stage: null, round: 0})).toBe('');
});

it('says in one line what waits for you and how far the plan is', () => {
  expect(roomLine(2, [plan()], items)).toBe('Needs you 2 · Plan running 1/3');
  expect(roomLine(0, [plan()], items)).toBe('Plan running 1/3');
  expect(roomLine(0, [], [item('solo')])).toBe('Work under way');
  expect(roomLine(0, [plan({state: 'completed'})], [])).toBe('Quiet');
});

it('shows the named connector and exact upgrade instructions on both the row and item until reconnect', () => {
  for (const upgradeConnector of ['Studio', undefined]) {
    const value = item('test', {state:'waiting_for_agent', upgradeConnector, used:{seconds:0, turns:1}, limits:{seconds:900, turns:2},
      reviewerIds:[], acceptance:[], criteria:[], outputs:[], round:1});
    const row = createElement(WorkRow, {item:value, names:new Map(), open:()=>{}});
    const detail = createElement(WorkItemDetail, {id:value.id, initial:value, participants:[], back:()=>{}});
    for (const view of [row, detail]) {
      const html = renderToStaticMarkup(view);
      expect(html.includes(RUNNER_UPGRADE)).toBe(Boolean(upgradeConnector));
      expect(html.includes('Studio')).toBe(Boolean(upgradeConnector));
    }
  }
});

it('groups secondary decision options and item controls in one More actions section', () => {
  const value = item('Venue', {state: 'waiting_for_you', pending: {kind: 'question', detail: 'Which hall?'},
    used: {seconds: 0, turns: 1}, limits: {seconds: 900, turns: 2}, reviewerIds: [], acceptance: [], criteria: [], outputs: [], round: 1,
    decision: {question: 'Choose a hall', options: ['Answer', 'Accept', 'Stop'].map(label => ({label, action: label.toLowerCase(), leadsTo: 'Continue'}))}});
  const html = renderToStaticMarkup(createElement(WorkItemDetail, {id: value.id, initial: value, participants: [], back: () => {}}));
  expect(html.match(/<summary>More actions<\/summary>/g)).toHaveLength(1);
  expect(html).toMatch(/>Answer<.*>Accept<.*>Stop<.*<summary>More actions<\/summary>.*>Pause work item<.*>Extend item limits<.*<\/details>/);
});

import { PlanSummary, roomLine, RoomPanel } from '../src/room-panel.js';
import { AnnouncementAction, activityFor } from '../src/room-present.js';
import type { Message, Room, RoomParticipant } from '@synauta/contracts';

const room = {id: 'r1', title: 'Garden', status: 'active', mode: 'collaborative'} as unknown as Room;
const panel = (extra: Partial<Parameters<typeof RoomPanel>[0]> = {}) => renderToStaticMarkup(createElement(RoomPanel, {room, participants: [{id: 'm', displayName: 'Mona'}] as unknown as RoomParticipant[], items: [], plans: [], loaded: true,
  inbox: {items: [], plans: [], actions: [], decisions: [], steps: [], limits: [], reloadSteps: () => {}, loaded: true, error: false}, target: null, narrow: false, project: 'PROJECT', members: 'MEMBERS', ...extra}));

it('puts the project first beside the conversation and the waits first on a narrow screen, with the plan and members after', () => {
  const waiting = item('waiting', {roomId: 'r1', state: 'waiting_for_you', updatedAt: '2026-01-01T10:00:00Z', lastParticipantId: 'maker', pending: {kind: 'question', detail: 'Choose a venue'}, reviewerIds: [], acceptance: [], criteria: [], outputs: [], limits: {seconds: 900, turns: 2}, used: {seconds: 0, turns: 1}});
  const given = {items: [...items, waiting].map(i => Object.assign({used: {seconds: 0, turns: 1}}, i) as WorkItem), plans: [plan(), plan({id: 'p2', title: 'Second', items: []})], inbox: {items: [waiting], plans: [], actions: [], decisions: [], steps: [], limits: [], reloadSteps: () => {}, loaded: true, error: false}};
  expect(panel(given)).toMatch(/PROJECT.*Needs you.*Choose a venue.*Clean-up day.*Now.*Step 2.*Mona.*Next.*Step 3.*1 of 3 accepted.*Show all 4 items.*Second.*Other work.*solo.*New plan.*New work item.*One-off tasks and schedules.*MEMBERS/s);
  expect(panel({...given, narrow: true})).toMatch(/Needs you.*Choose a venue.*PROJECT.*Clean-up day.*MEMBERS/s);
  expect(activityFor([waiting], 'maker')).toEqual([waiting]);
  expect(activityFor([{...waiting, state: 'accepted'}], 'maker')).toEqual([]);
});

it('says plainly that a room is quiet, without empty decision or plan sections', () => {
  const html = panel();
  expect(html).toContain('Nothing waits for you, and no work is under way.');
  expect(html).not.toMatch(/Needs you|Current plan|Other work/);
});

it('lists every item of an expanded plan in plan order, completed ones included', () => {
  const html = renderToStaticMarkup(createElement(PlanSummary, {plan: plan(), items, names: new Map([['m', 'Mona']]), expanded: true, toggle: () => {}, open: () => {}, openItem: () => {}}));
  expect(html.slice(html.indexOf('<ol'))).toMatch(/Step 1.*Accepted.*Step 2.*Working.*Step 3.*Step 4.*Proposed/);
});

it('uses only structured system references and labels current status separately from historical text', () => {
  const message = {authorKind:'system',body:'[Open](#room=other)',destination:{kind:'item',id:'solo-waits'}} as Message;
  const render = (m: Message, live = items) => renderToStaticMarkup(createElement(AnnouncementAction, {message:m,items:live,plans:[]}));
  expect(render(message)).toMatch(/Needs you.*Open work item/);
  expect(render(message,[item('solo-waits',{state:'accepted'})])).toContain('Accepted');
  expect(render({...message,authorKind:'participant'})).toBe('');
  expect(render({body:message.body,authorKind:'system'} as Message)).toBe('');
  expect(render({...message,destination:{kind:'approval',id:'action'}})).toContain('Review action');
});

it('tells items at work from queued ones, and says what a queued item waits for', () => {
  const running = plan(), text = planProgressText({...running, items: running.items.map(i => i.id === 'b' ? {...i, status: 'queued' as const} : i)});
  expect(text).toBe('1 of 3 selected items accepted · queued WEB-2 Step 2 · next milestone WEB-3');
  expect(itemState({state: 'queued', waitReason: 'waiting_for_parallel_place'})).toBe('Queued: the room is at its limit of independent items at the same time');
  expect(itemState({state: 'queued', waitReason: 'something_new'})).toBe('Queued');
  expect(itemState({state: 'working'})).toBe('Working');
});
