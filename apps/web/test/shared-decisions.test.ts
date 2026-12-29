// SPDX-License-Identifier: AGPL-3.0-only
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Approval, GovernanceDecision, WorkItem, WorkPlan } from '@synauta/contracts';
import { ApprovalCard } from '../src/approval-inbox.js';
import { DecisionCard } from '../src/governance.js';
import { NeedsYou } from '../src/needs-you.js';
import { ownerWaits } from '../src/waits.js';
import { pendingWork } from '../src/room-work.js';
import { PlanDetail, WorkItemDetail } from '../src/work.js';
import { itemCard } from './inbox-card.js';
import { submitDecision } from '../src/decision-state.js';

const noop = () => {};
const updatedAt = '2026-01-01T10:00:00Z';
const split = {
  id: 'one', roomId: 'room', planId: 'plan', title: 'Festival', playbook: 'make_and_review',
  pending: {kind: 'approve_split', detail: 'Two venues'}, state: 'waiting_for_you', updatedAt,
  decision: {decisionId: 'wait', question: '拆分工作吗？', recommendation: 'Check both venues',
    options: [{action: 'accept', label: 'Split it', leadsTo: 'Run the parts'},
      {action: 'send_back', label: 'Keep it whole', leadsTo: 'Continue the item'},
      {action: 'stop', label: 'Stop work item', leadsTo: 'Keep the results'}]},
  briefing: {done: 'Compared venues', problems: 'Distance', decision: 'Choose', next: 'Book', source: 'system', language: 'en'},
  outputs: [], acceptance: [], criteria: [], reviewerIds: ['reviewer'], makerId: 'maker',
  limits: {turns: 4, seconds: 300}, used: {turns: 1, seconds: 30},
} as unknown as WorkItem;
const plan = {
  id: 'plan', title: 'Festival', roomId: 'room', state: 'running', waitingFor: 'split', leadItems: [],
  items: [{id: 'entry', workItemId: 'one', position: 1, spec: split, selected: true, status: split.state, replacedBy: [], dependsOn: []}],
  limits: split.limits, totals: split.used, checksNotRequired: [], measures: {decisions: 1, workedSeconds: 30, waitedSeconds: 10},
} as unknown as WorkPlan;

it('renders one localized split once in the room panel, plan, item and Inbox, with each option as its button only', () => {
  const data = {items: [split], plans: [plan], actions: [], steps: [], decisions: [], limits: []};
  const waits = ownerWaits(data, 'room'), detail = {participants: [], back: noop};
  expect(waits.map(w => w.kind)).toEqual(['item']);
  const views = [
    h(NeedsYou, {waits, plans: [plan], reloadSteps: noop, links: {openItem: noop, openPlan: noop, openRoom: noop}}),
    h(PlanDetail, {...detail, initial: plan, id: plan.id, items: [split], openItem: noop}),
    h(WorkItemDetail, {...detail, initial: split, id: split.id}),
    itemCard(split),
  ];
  for (const view of views) {
    const html = render(view);
    expect(html.match(/data-decision="item\/one\/wait"/g)).toHaveLength(1);
    expect(html).toMatch(/Compared venues.*拆分工作吗？.*Check both venues.*textarea.*Split it.*Run the parts.*Keep it whole.*Write a note first.*Continue the item.*Stop work item.*Keep the results.*More actions.*Pause.*Extend.*Ask an advisor.*Advisor history/);
    for (const label of ['Split it', 'Keep it whole', 'Stop work item']) expect(html.match(new RegExp(`>${label}<`, 'g'))).toHaveLength(1);
  }
});

it('distinguishes other rooms and independent pauses, omitting passive waits and separately counted approvals', () => {
  const other = {...split, id: 'other', roomId: 'other-room', planId: null};
  const passive = {...split, id: 'passive', pending: {kind: 'with_lead' as const, detail: ''}, decision: null};
  const approval = {...split, id: 'approval', pending: {kind: 'approval_pending' as const, detail: ''}};
  const pause = {...plan, state: 'paused' as const, waitingFor: 'paused' as const};
  const result = pendingWork([split, other, passive, approval], [pause]);
  expect(result.waitingItems.map(i => i.id)).toEqual(['one', 'other']);
  expect(result.waitingPlans).toEqual([pause]);
  for (const playbook of ['plan', 'lead'] as const) {
    const failed = {...split, playbook, pending: {kind: 'turn_failed' as const, detail: 'Retry'}};
    const derived = {...plan, waitingFor: playbook === 'plan' ? 'proposal' as const : 'lead' as const,
      planningItemId: failed.id, leadItems: [failed]};
    expect(pendingWork([failed], [derived])).toEqual({waitingItems: [failed], waitingPlans: []});
  }
});

it('keeps one set of secondary actions including reassignment and the required input explanation', () => {
  const item = {...split, pending: {kind: 'question' as const, detail: 'Where?', options: ['Park', 'Hall']},
    decision: {...split.decision!, options: [{action: 'answer' as const, label: 'Answer', leadsTo: 'Continue'}]}};
  const html = render(h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: [
    {enabled: true, id: 'other'} as Parameters<typeof WorkItemDetail>[0]['participants'][number],
  ]}));
  expect(html).toMatch(/1. Park.*2. Hall.*Your answer.*Write or choose an answer first.*More actions.*Reassign maker.*Reassign reviewer/);
  expect(html.match(/More actions/g)).toHaveLength(1);
});

it('begins the card of a finish that something else blocks with the fact that the work is already merged', () => {
  const notice = 'The work is already merged into next (cccccccccccc). Nothing has to be merged again.';
  const item = {...split, stage: 'finish' as const, pending: {kind: 'checks_blocking' as const, detail: 'CI / test failed'},
    decision: {...split.decision!, question: 'Required checks block it.', notice}};
  for (const view of [h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: []}), itemCard(item)]) {
    const html = render(view), card = html.slice(html.indexOf('class="work-gate"'));
    expect(card.match(/already merged/g)).toHaveLength(1);
    expect(card).toMatch(/^class="work-gate"><p class="decision-notice" role="status"><strong>The work is already merged/);
    expect(card.indexOf(notice)).toBeLessThan(card.indexOf('Required checks block it.'));
  }
});

it('keeps a reviewer excerpt out of the editable note in the room and Inbox', () => {
  const reason = {number: 1, label: 'Send back · 1', text: 'Address the reviewer’s findings', recommended: false};
  const item = {...split, pending: {kind: 'ready' as const, detail: 'Review'}, decision: {...split.decision!,
    options: [{action: 'send_back' as const, label: 'Send back', leadsTo: 'Another round', reasons: [reason], finding: '<b>Example</b>'}]}};
  for (const view of [h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: []}), itemCard(item)]) {
    const html = render(view);
    expect(html).toContain('<blockquote>&lt;b&gt;Example&lt;/b&gt;</blockquote>');
    expect(html).toContain(reason.text);
    expect(html).toContain('Edit: Send back · 1');
    expect(html).not.toContain('Write a note first');
  }
});

it('locks a submission across surfaces and unlocks a failed attempt', async () => {
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_, reject) => { fail = reject; });
  const write = vi.fn(() => pending);
  const first = submitDecision('split', write);
  expect(await submitDecision('split', write)).toBe(false);
  expect(write).toHaveBeenCalledOnce();
  fail(new Error('offline'));
  await expect(first).rejects.toThrow('offline');
  expect(await submitDecision('split', async () => {})).toBe(true);
});

it('shares history and status without losing approval payload, confirmation or Council choices', () => {
  const common = {id: 'request', roomId: 'room', status: 'pending', dissent: [], createdAt: updatedAt};
  const approval = {...common, expiresAt: '2099-01-01', rationale: 'It is due.', action: {name: 'Write report'}} as unknown as Approval;
  const props = {busy: false, decide: async () => {}, openRoom: noop};
  expect(render(h(ApprovalCard, {...props, approval}))).toMatch(/Write report.*action\/request\/request.*checkbox.*disabled=""[^>]*>Approve this action once.*Reject action.*Ask an advisor.*Advisor history/s);
  const decision = {...common, classificationInput: {}, rationale: 'It is unclear.', statement: 'Revise the rule'} as unknown as GovernanceDecision;
  expect(render(h(DecisionCard, {...props, decision}))).toMatch(/Revise the rule.*council\/request\/request.*Approve decision.*Reject.*Ask for more.*Write a question first.*Ask an advisor.*Advisor history/);
});

it('keeps passive lead work out of the count while preserving item recovery controls', () => {
  const item = {...split, state: 'waiting_for_agent' as const, decision: null,
    pending: {kind: 'with_lead' as const, detail: 'Awaiting the lead'}};
  expect(pendingWork([item], []).waitingItems).toEqual([]);
  const html = render(h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: [
    {enabled: true, id: 'spare'} as Parameters<typeof WorkItemDetail>[0]['participants'][number],
  ]}));
  expect(html).toMatch(/With the lead.*Reassign maker.*Reassign reviewer.*Stop/);
  expect(html).not.toContain('Ask an advisor');
});

import { inboxCount } from '../src/inbox.js';

it('counts live requests and keeps the same title in two rooms separate', async () => {
  const actions = ['a','b','c'].map(id=>({id} as Approval));
  const items = [split, {...split,id:'two',roomId:'second',planId:null},
    {...split,id:'approval',approvalId:'a',pending:{kind:'approval_pending' as const,detail:''}}];
  expect(inboxCount({items,plans:[plan],actions,steps:[],decisions:[],limits:[]})).toBe(5);
  expect(inboxCount({items,plans:[{...plan,state:'paused'}],actions,steps:[],decisions:[],limits:[]})).toBe(6);
});

it('keeps required room settings, the plan and running turn controls reachable from the work item', () => {
  const item = {...split, planTitle:'Spring', decision:{...split.decision!,byDefault:{at:updatedAt,label:'Split it'}},
    turn:{runId:'run',participantId:'maker',startedAt:updatedAt,deadlineAt:updatedAt,controls:true}} as WorkItem;
  const html = render(h(WorkItemDetail,{id:item.id,participants:[],back:noop,initial:item}));
  expect(html).toMatch(/Open plan · Spring.*Work item · Festival.*Open running turn.*Room settings/);
});

it('asks about a missed step in the card without listing the options that its buttons are', () => {
  const list = 'Choose one: have the agent ask you again, do not allow it, or stop the work.';
  const question = '"Publish the notes" needs your permission for a step. Nobody answered in time, so it was not done. How should it go on?';
  const item = {...split, planId: null, title: 'Publish the notes', pending: {kind: 'permission' as const, detail: 'The owner declined the push.'},
    missedSteps: [{id: 'step', title: 'git push origin work/example', details: null}],
    briefing: {...split.briefing!, reason: 'missed_steps', done: 'The agent stopped.', problems: 'The step was not done.', decision: list, next: 'If it asks again, you see the step.'},
    decision: {...split.decision!, question, recommendation: null, options: [
      {action: 'ask_again' as const, label: 'Ask me again', leadsTo: 'You see a new request.'},
      {action: 'refuse_step' as const, label: 'Do not allow', leadsTo: 'The agent is told that you refused.'},
      {action: 'stop' as const, label: 'Stop work item', leadsTo: 'The work ends here.'}]}} as unknown as WorkItem;
  for (const view of [h(WorkItemDetail, {id: item.id, initial: item, back: noop, participants: []}), itemCard(item)]) {
    const html = render(view);
    expect(html).not.toContain('Choose one');
    expect(html.match(/How should it go on\?/g)).toHaveLength(1);
    expect(html).toMatch(/The step was not done\..*What you need to decide.*How should it go on\?.*git push origin work\/example.*Ask me again.*You see a new request.*Do not allow.*The agent is told that you refused.*Stop work item.*The work ends here/);
  }
  // Once it is over, the briefing is history and keeps its full text.
  expect(render(h(WorkItemDetail, {id: item.id, initial: {...item, state: 'stopped', pending: null, decision: null}, back: noop, participants: []}))).toContain(list);
});

it('keeps what an agent or a reviewer wrote about the decision, and what has to be repaired first', () => {
  const card = (briefing: object) => render(h(WorkItemDetail, {id: split.id, initial: {...split, briefing: {...split.briefing!, ...briefing}} as WorkItem, back: noop, participants: []}));
  expect(card({source: 'agent', reason: null, decision: 'Choose one: the park or the hall.'})).toContain('Choose one: the park or the hall.');
  const reviews = card({source: 'agent', reason: 'reviews', decision: 'Accept the work, send it back, or stop it.\n@remy approved: Read the budget first.'});
  expect(reviews).toContain('@remy approved: Read the budget first.');
  expect(reviews).not.toContain('Accept the work, send it back');
  expect(card({reason: 'turn_failed', decision: 'Select a supported model, then run the turn again.'})).toContain('Select a supported model');
});

it('shows what an item depends on beside its maker and reviewer, also after that is completed', () => {
  const entry = plan.items[0]!;
  for (const status of ['working', 'completed'] as const) {
    const initialPlan = {...plan, items: [{...entry, id: 'first', code: 'PR-1', workItemId: 'first-item', status}, {...entry, code: 'PR-2', position: 2, dependsOn: ['first']}]} as WorkPlan;
    expect(render(h(WorkItemDetail, {id: split.id, initial: split, initialPlan, back: noop, participants: []}))).toMatch(/Maker .*Reviewer .* · depends on PR-1 · Used/);
  }
});

it('keeps the personal sign-in on the same room and Inbox card with no generic or numbered answers', () => {
  const item = {...split, planId: null, pending: {kind: 'sign_in', detail: 'Sign in.'}, briefing: null,
    signIn: {tool: 'Example', itemId: split.id, requestId: 'request', flow: 'link', url: null, code: null, command: null,
      expiresAt: new Date(Date.now() + 600000).toISOString(), expired: false, instructions: '', computer: null,
      account: 'Work', choice: 'Select Team.', remaining: 1, host: 'accounts.signin.example.com'},
    decision: {decisionId: 'wait', question: 'Have you signed in?', byDefault: null, recommendation: null,
      options: [{action: 'signed_in', label: 'I have signed in', leadsTo: 'Check sign-in.'},
        {action: 'renew_sign_in', label: 'Get a new link', leadsTo: 'Start again.'},
        {action: 'decline_sign_in', label: 'I cannot do this', leadsTo: 'Continue without it.'}]}} as WorkItem;
  const waits = ownerWaits({items: [item], plans: [], steps: [], actions: [], decisions: [], limits: []}, item.roomId);
  for (const view of [h(NeedsYou, {waits, plans: [], reloadSteps: noop, links: {openItem: noop, openRoom: noop, openPlan: noop}}),
    itemCard(item)]) {
    const html = render(view);
    expect(html).toMatch(/Use Work.*Select Team.*accounts\.signin\.example\.com.*Open sign-in page.*I have signed in.*Get a new link.*I cannot do this/);
    expect(html).not.toMatch(/>Done<|Write something else|<textarea|Copy the code|href="https:/);
  }
});

it('never invents work acceptance or a waiver in the room, plan, item or Inbox', () => {
  for (const kind of ['blocked', 'question', 'turn_failed', 'limit', 'permission', 'ready'] as const) {
    const item = {...split, pending: {kind, detail: 'Waiting'}, decision: null,
      criteria: [{criterion: 'Venue', status: 'not_checked', reason: 'Waiting', by: 'synauta'}],
      outputs: [{kind: 'file', path: '/workspace/draft.md'}]} as WorkItem;
    const waits = ownerWaits({items: [item], plans: [plan], actions: [], steps: [], decisions: [], limits: []}, 'room');
    const detail = {participants: [], back: noop};
    for (const view of [
      h(NeedsYou, {waits, plans: [plan], reloadSteps: noop, links: {openItem: noop, openPlan: noop, openRoom: noop}}),
      h(PlanDetail, {...detail, initial: plan, id: plan.id, items: [item], openItem: noop}),
      h(WorkItemDetail, {...detail, initial: item, id: item.id}),
      itemCard(item),
    ]) {
      const html = render(view);
      expect(html).not.toMatch(/Accept work item|If you accept now|and accept/);
    }
  }
});

it('says Needs you only once on an expanded decision',()=>{
  const item = {...split,outcome:'needs_you' as const};
  for (const view of [itemCard(item),h(WorkItemDetail,{initial:item,id:item.id,participants:[],back:noop})]) {
    expect(render(view).match(/Needs you/g)).toHaveLength(1);
  }
});
