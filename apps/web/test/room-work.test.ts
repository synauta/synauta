// SPDX-License-Identifier: AGPL-3.0-only
// A room's Work as one list: waiting for you first, plans with their items under way, single items; and the bar above the conversation.
import { expect, it } from 'vitest';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { itemStep, planProgress, roomWork, roomWorkBar } from '../src/room-work.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RUNNER_UPGRADE } from '@synauta/contracts';
import { WorkRow, WorkItemDetail, itemState, planProgressText } from '../src/work.js';

const spec = (title: string) => ({title, brief: title, acceptance: [], playbook: 'make_and_review', makerId: 'm', reviewerIds: ['r'], planFirst: false, finishInstruction: null, limits: {}, messageIds: [], attachmentIds: []});
const entry = (id: string, position: number, extra: object = {}) => ({id, position, spec: spec(`Step ${position}`), selected: true, workItemId: null, status: 'selected', dependsOn: [], independent: false, origin: 'planner', edited: false, waived: false, replacedBy: [], milestone: null, ...extra});
const plan = (extra: object = {}) => ({id: 'p1', roomId: 'r1', title: 'Clean-up day', state: 'running', waitingFor: null, items: [
  entry('a', 1, {workItemId: 'w1', status: 'accepted', milestone: 'Try the map.'}),
  entry('b', 2, {workItemId: 'w2', status: 'working'}),
  entry('c', 3, {milestone: 'Try the sign-up.'}),
  entry('d', 4, {selected: false, status: 'proposed'})], ...extra}) as unknown as WorkPlan;
const item = (id: string, extra: object = {}) => ({id, title: id, playbook: 'make_and_review', state: 'working', planId: null, ...extra}) as unknown as WorkItem;

const items = [item('w1', {planId: 'p1', state: 'accepted'}), item('w2', {planId: 'p1'}), item('planning', {planId: 'p1', playbook: 'plan', state: 'waiting_for_you'}),
  item('lead', {planId: 'p1', playbook: 'lead'}), item('solo'), item('solo-waits', {state: 'ready_for_you'})];

it('lists a plan with its items under way, single items apart, and planning and lead turns only through the plan', () => {
  const list = roomWork(items, [plan()]);
  expect(list.plans.map(p => [p.plan.id, p.items.map(i => i.id)])).toEqual([['p1', ['w2']]]);
  expect(list.single.map(i => i.id)).toEqual(['solo']);
  expect(list.waiting.map(w => w.kind === 'item' ? w.item.id : w.plan.id)).toEqual(['solo-waits']);
});

it('puts a plan that waits for you first, before items that wait', () => {
  const list = roomWork(items, [plan({state: 'paused'})]);
  expect(list.waiting.map(w => w.kind === 'item' ? w.item.id : w.plan.id)).toEqual(['p1', 'solo-waits']);
  // Listed once: the waiting plan keeps its items under way, and is not repeated under Plans.
  expect(list.waiting[0]).toMatchObject({kind: 'plan', items: [{id: 'w2'}]});
  expect(list.plans).toEqual([]);
  expect(roomWork(items, [plan({state: 'draft', waitingFor: 'proposal'})]).waiting[0]).toMatchObject({kind: 'plan'});
});

it('counts selected items, names the item under way and the next milestone not yet accepted', () => {
  const p = planProgress(plan());
  expect([p.accepted, p.total, p.current.map(i => i.id), p.nextMilestone?.id]).toEqual([1, 3, ['b'], 'c']);
  expect(planProgressText(plan())).toBe('1 of 3 selected items accepted · now #2 Step 2 · next milestone #3');
  // With the room's items, the step the item under way is at follows its number.
  expect(planProgressText(plan(), [item('w2', {planId: 'p1', stage: 'review', round: 3})])).toBe('1 of 3 selected items accepted · now #2 (review 3) Step 2 · next milestone #3');
});

it('names a work item by its plan number and step', () => {
  expect(itemStep({planPosition: 10, stage: 'make', round: 1})).toBe('#10 · make 1');
  expect(itemStep({planPosition: null, stage: 'review', round: 2})).toBe('review 2');
  expect(itemStep({planPosition: 4, stage: null, round: 0})).toBe('#4');
});

it('shows in the bar what waits for you, otherwise the running plans, and nothing in a quiet room', () => {
  expect(roomWorkBar(items, [plan()]).waiting).toHaveLength(1);
  expect(roomWorkBar(items, [plan()]).running).toEqual([]);
  const calm = roomWorkBar([item('solo')], [plan()]);
  expect([calm.waiting.length, calm.running.map(p => p.id)]).toEqual([0, ['p1']]);
  const quiet = roomWorkBar([item('solo')], [plan({state: 'completed'})]);
  expect([quiet.waiting.length, quiet.running.length]).toEqual([0, 0]);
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
  expect(html).toMatch(/>Answer<.*>Accept<.*<summary>More actions<\/summary>.*>Stop<.*>Pause work item<.*>Extend item limits<.*<\/details>/);
});

import { RoomPresent, AnnouncementAction, activityFor } from '../src/room-present.js';
import type { Message } from '@synauta/contracts';

it('shows concurrent plans, standalone work, the next milestone and distinct waits in this room', () => {
  const waiting = item('waiting', {state:'waiting_for_you', lastParticipantId:'maker', pending:{kind:'question', detail:'Choose a venue'}});
  const live = [...items, waiting];
  const html = renderToStaticMarkup(createElement(RoomPresent, {items:live, plans:[plan(), plan({id:'p2',title:'Second',items:[]})],
    waiting:roomWork(live, [plan()]).waiting, open:()=>{}, actions:[], decisions:[]}));
  for (const label of ['Clean-up day','1 of 3','next milestone #3','Second','w2','solo','Choose a venue','Open decision']) expect(html).toContain(label);
  expect(html).not.toContain('w1');
  expect(activityFor(live,'maker')).toEqual([waiting]);
  expect(activityFor([{...waiting,state:'accepted'}],'maker')).toEqual([]);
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
  expect(text).toBe('1 of 3 selected items accepted · queued #2 Step 2 · next milestone #3');
  expect(itemState({state: 'queued', waitReason: 'waiting_for_parallel_place'})).toBe('Queued: the room is at its limit of independent items at the same time');
  expect(itemState({state: 'queued', waitReason: 'something_new'})).toBe('Queued');
  expect(itemState({state: 'working'})).toBe('Working');
});
