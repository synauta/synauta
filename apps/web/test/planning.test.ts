// SPDX-License-Identifier: AGPL-3.0-only
// P1: a plan's dependencies, totals and why it is in the Inbox, as the owner sees them.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { planRoles, type Room, type RoomParticipant, type WorkItem, type WorkPlan } from '@synauta/contracts';
import { NewPlan, ProposedList, dependencies, planNeeds, planTotals } from '../src/work.js';
import { PlanChanges } from '../src/plan-changes.js';
import { itemCard, planCard } from './inbox-card.js';

const now = new Date().toISOString();
const spec = (title: string) => ({title, brief: `${title} for the clean-up day.`, acceptance: [], playbook: 'make_and_review', makerId: 'm', reviewerIds: ['r'], planFirst: false, finishInstruction: null, limits: {}, messageIds: [], attachmentIds: []});
const entry = (id: string, position: number, extra: object = {}) => ({id, code: `WEB-${position}`, position, spec: spec(`Step ${position}`), selected: true, workItemId: null, status: 'selected', dependsOn: [], independent: false, origin: 'planner', edited: false, waived: false, blockedBy: null, replacedBy: [], ...extra});
const plan = {id: 'p1', roomId: 'r1', title: 'Clean-up day', goal: 'A clean park.', state: 'running', pending: null, plannerId: 'm', planningItemId: 'w0',
  briefing: {done: 'Accepted: "Step 1".', problems: 'Blocked: "Step 3".', decision: 'Decide.', next: 'Next: "Step 2".', source: 'system', participantId: null, language: 'en', fallback: false, reason: 'plan_status', createdAt: now},
  items: [entry('a', 1, {status: 'stopped', workItemId: 'w1'}), entry('b', 2, {dependsOn: ['c'], independent: true}), entry('c', 3, {status: 'blocked', dependsOn: ['a'], blockedBy: '"Step 1" ended as stopped'})],
  totals: {turns: 7, seconds: 5400, costUsd: 1.25, estimatedUsd: 0.25, meteredUsd: 0.25, unpricedRuns: 2}, limits: {seconds: 86400, costUsd: null}, waitingFor: 'blocked', createdAt: now, updatedAt: now, leadItems: [], checksNotRequired: [], decision: null} as unknown as WorkPlan;

it('shows dependencies by code, totals, and why a plan needs the owner', () => {
  expect(dependencies(plan, plan.items[1]!)).toBe(' · depends on WEB-3');
  expect(dependencies(plan, plan.items[0]!)).toBe('');
  // P5: time against the plan's allowance, reported cost with estimates for metered agents, and runs of unknown cost.
  expect(planTotals(plan)).toBe('7 turns, 1.5 h of 24.0 h, $1.25 (incl. $0.25 estimated), 2 runs without a known cost');
  expect(planTotals({...plan, limits: {seconds: 7200, costUsd: 5}})).toBe('7 turns, 1.5 h of 2.0 h, $1.25 (incl. $0.25 estimated), 2 runs without a known cost (metered $0.25 of $5)');
  expect(planNeeds(plan)).toBe('Items blocked');
  expect(planNeeds({...plan, waitingFor: 'proposal'})).toBe('Proposal to review');
  expect(planNeeds({...plan, waitingFor: 'split'})).toBe('Split to approve');
  expect(planNeeds({...plan, waitingFor: 'paused'})).toBe('Paused');
  expect(planNeeds({...plan, waitingFor: null})).toBe('Running');
});

it('lists a plan with blocked items in the Inbox, with its briefing first', () => {
  const html = renderToStaticMarkup(planCard(plan));
  expect(html).toContain('Items blocked');
  expect(html.indexOf('Blocked: &quot;Step 3&quot;.')).toBeGreaterThan(0);
});

it('shows each proposed item in full before the owner approves a split, with dependencies by title', () => {
  const items = [{key: 'park', title: 'Book the park', brief: 'Call the city.', acceptance: ['Booking confirmed in writing'], maker: 'organiser', reviewers: ['checker'], planFirst: false, finishInstruction: 'Post the booking in the room.', finishTarget: null, dependsOn: ['c'], independent: false, milestone: null},
    {key: 'volunteers', title: 'Recruit volunteers', brief: 'Ask the school.', acceptance: [], maker: 'organiser', reviewers: ['checker'], planFirst: true, finishInstruction: null, finishTarget: null, dependsOn: ['park'], independent: true, milestone: 'Read the volunteer list.'}];
  const html = renderToStaticMarkup(createElement(ProposedList, {items, plan}));
  expect(html).toContain('Booking confirmed in writing');
  expect(html).toContain('Post the booking in the room.');
  expect(html).toContain('&quot;Step 3&quot;');
  expect(html).toContain('&quot;Book the park&quot;');
  expect(html).toContain('can run independently');
});

it('answers the planning item in the Inbox, including selecting fewer items without leaving the card', () => {
  const proposal = {...plan, waitingFor: 'proposal', items: [entry('a', 1, {selected: false, status: 'proposed'}), entry('b', 2, {selected: false, status: 'proposed'})]} as unknown as WorkPlan;
  const item = {id: 'w0', roomId: 'r1', title: 'Planner', state: 'waiting_for_you', playbook: 'plan', planId: proposal.id,
    pending: {kind: 'review_proposal', detail: 'Choose items'}, decision: {decisionId: 'v', question: 'Proceed?', options:
      ['Start all 2 items', 'Start selected', 'Accept the proposal', 'Ask for a revision', 'Stop work item'].map((label, i) =>
        ({label, action: ['start_all', 'start_selected', 'accept', 'send_back', 'stop'][i], leadsTo: 'Review'}))},
    updatedAt: now, reviewerIds: [], criteria: [], outputs: []} as unknown as WorkItem;
  const html = renderToStaticMarkup(itemCard(item, [proposal]));
  expect(html).toContain('Ask an advisor');
  expect(html).toContain('Start all 2 items');
  expect(html).toContain('Ask for a revision');
  expect(html).toContain('Open plan');
  expect(html).toMatch(/Select an item first.*Start selected.*Accept the proposal.*Write a note first.*Stop work item/);
  expect(html.indexOf('Step 1')).toBeGreaterThan(0);
});

it('offers to run an ended item again right in the Inbox, as a button', () => {
  const paused = {...plan, state: 'paused', waitingFor: 'blocked', pending: '"Step 1" ended as stopped.', items: [entry('a', 1, {status: 'stopped', workItemId: 'w1'}), entry('b', 2, {status: 'selected'})]} as unknown as WorkPlan;
  const html = renderToStaticMarkup(planCard(paused));
  expect(html).toMatch(/<button class="primary"[^>]*>Run WEB-1 again…<\/button>/);
  expect(html).not.toContain('Run WEB-2 again');
  expect(html).toMatch(/<button type="button" class="text-button"[^>]*>Open plan<\/button>/);
});

it('lets the owner consult an advisor and enter a revision before a milestone choice in Inbox', () => {
  const milestone = {...plan, state: 'paused', waitingFor: 'paused', decision: {
    question: 'Review the milestone', recommendation: null, byDefault: null, options: [
      {action: 'resume', label: 'Continue the plan', leadsTo: 'Next item'},
      {action: 'revise', label: 'Ask for changes', leadsTo: 'Planner revises'},
      {action: 'stop', label: 'Stop plan', leadsTo: 'No further items'},
    ]}} as WorkPlan;
  const html = renderToStaticMarkup(planCard(milestone));
  expect(html).toMatch(/Changes for the planner.*Continue the plan.*Ask for changes.*Stop plan.*Ask an advisor/);
});

it('shows the complete reviewed goal and budget without opening or selecting any items', () => {
  const draft = {...plan, state: 'draft', reviewerId: 'r', goalDecisionId: 'v', proposalReady: true, waitingFor: 'proposal', briefing: null,
    limits: {seconds: 7200, costUsd: 10}, items: [entry('a', 1, {selected: false, key: 'park', milestone: 'Try the map', waitForMe: true, spec: {...spec('Reserve a park'), acceptance: ['Written confirmation']}})],
    goalPage: {outcomes: [{use: 'A picnic spot', deliveredBy: [{item: 'park', criterion: 1}]}],
      excluded: ['Catering'], decisions: ['Choose the day'], inputs: ['Group size'], signIns: ['Park portal'],
      authorizations: ['Reserve the site'], personalTests: ['Show the pass on your phone'], commands: ['pnpm test'], time: 'An hour', cost: 'Free'},
  } as unknown as WorkPlan;
  const item = {id: 'w0', roomId: 'r1', title: 'Planner', state: 'waiting_for_you', playbook: 'plan', planId: draft.id,
    pending: {kind: 'confirm_goal', detail: 'Confirm the goal'}, decision: {decisionId: 'v', question: 'Proceed?', options:
      ['Confirm and start', 'Ask for a revision', 'Stop plan'].map((label, i) => ({label, action: ['start_all', 'send_back', 'stop'][i], leadsTo: 'Review'}))},
    updatedAt: now, reviewerIds: ['r'], criteria: [], outputs: []} as unknown as WorkItem;
  const html = renderToStaticMarkup(itemCard(item, [draft]));
  for (const text of ['A picnic spot', 'WEB-1', 'Reserve a park', 'Written confirmation', 'Try the map', 'Wait for me', 'Catering', 'Choose the day', 'Group size',
    'Park portal', 'Reserve the site', 'Show the pass on your phone', 'pnpm test', 'An hour', 'Free', '2 execution hours', 'USD 10',
    'Confirm and start', 'Ask for a revision', 'Stop plan']) expect(html).toContain(text);
  expect(html).not.toMatch(/Start selected|Accept the proposal|type="checkbox"/);
});

it('suggests another model and explains when only one agent can plan', () => {
  const agents = ['a', 'a', 'b', null].map((planningModel, i) => ({id: String(i), displayName: 'Agent '+i, handle: 'agent'+i, enabled: true, planningModel}));
  expect(planRoles(agents).reviewer?.id).toBe('2');
  expect(planRoles(agents.slice(0, 2)).reviewer?.id).toBe('1');
  const html = renderToStaticMarkup(createElement(NewPlan, {room: {} as Room, participants: [agents[0]!, agents[3]!] as RoomParticipant[], cancel: () => {}, created: () => {}}));
  expect(html).toContain('Only one agent can plan here');
  expect(html).not.toContain('Create plan');
});

it('shows each change of a running plan: who asked, why, what changed, who reviewed it and what waited', () => {
  const changes: WorkPlan['changes'] = [{id: 'c1', step: 'applied', requestedBy: 'm', reason: 'More people come.', items: ['WEB-2 Step 2'], summary: 'Ten helpers.', changesGoal: false, reviewedBy: 'r', waited: ['WEB-2 Step 2'], workItemId: 'w5', createdAt: now, decidedAt: now,
    parts: [{kind: 'criteria', item: 'WEB-2 Step 2', before: '1. Helpers confirmed', after: '1. Ten helpers confirmed'}], refusals: []},
  {id: 'c0', step: 'refused', requestedBy: null, reason: 'Another park.', items: [], summary: null, changesGoal: false, reviewedBy: null, waited: [], workItemId: null, createdAt: now, decidedAt: now, parts: [], refusals: [{by: 'r', reason: 'It is booked.', recommendation: 'Keep it.'}]}];
  const html = renderToStaticMarkup(createElement(PlanChanges, {plan: {changes}, name: id => id === 'm' ? 'Organiser' : 'Checker', openItem: () => {}}));
  for (const text of ['Changes of the plan (2)', 'Applied', 'Organiser asked', 'More people come.', 'Criteria', '1. Helpers confirmed', '1. Ten helpers confirmed', 'Reviewed by Checker', 'Waited: WEB-2 Step 2', 'You asked', 'Refused by Checker: It is booked.', 'Recommendation: Keep it.']) expect(html).toContain(text);
});
