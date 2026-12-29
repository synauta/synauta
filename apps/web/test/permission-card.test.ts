// SPDX-License-Identifier: AGPL-3.0-only
// One permission per work item for every page, whether its request is open or nobody answered it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { approvalDisplay, type StepApproval, type WorkItem } from '@synauta/contracts';
import { ApiError } from '../src/api.js';
import { DecisionCardView } from '../src/decision-card.js';
import { RecordedSteps, MissedSteps, PermissionNote, permissions } from '../src/permission-card.js';
import { StepApprovalCard, closedText } from '../src/step-approvals.js';

const missed = [{id: 's1', title: 'git push origin work/example', detail: '{"branch":"work/example"}', agentName: 'Maker', endedAt: '2026-12-26T10:00:00.000Z'}, {id: 's2', title: 'Send the notes', detail: '', agentName: 'Maker', endedAt: '2026-12-26T10:01:00.000Z'}];
const item = (id: string, kind: string) => ({id, title: 'Report', pending: {kind, detail: ''}, missedSteps: missed}) as unknown as WorkItem;
const step = (id: string, itemId: string | null) => ({id, itemId, itemTitle: itemId && 'Report', roomId: 'r', roomTitle: 'Room', runId: 'run', participantId: 'p', agentName: 'Maker', title: 'git push origin work/example', detail: '', status: 'pending', optionId: null, createdAt: '2026-12-26T10:00:00.000Z', expiresAt: new Date(Date.now() + 300000).toISOString(), decidedAt: null,
  options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]}) as StepApproval;
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

it('gives a work item one key from its missed step to its new request', () => {
  const before = permissions([item('i1', 'permission'), item('i2', 'question')], []);
  expect(before).toEqual([expect.objectContaining({key: 'item/i1', state: 'missed', steps: missed})]);
  const after = permissions([item('i1', 'permission')], [step('s3', 'i1'), step('s4', null)]);
  expect(after.map(p => [p.key, p.state])).toEqual([['item/i1', 'open'], ['step/s4', 'open']]);
});
it('offers the three answers together, without a note, and never an Allow', () => {
  const options = [{action: 'ask_again' as const, label: 'Ask me again', leadsTo: 'A new request.'}, {action: 'refuse_step' as const, label: 'Do not allow', leadsTo: 'Another way.'}, {action: 'stop' as const, label: 'Stop work item', leadsTo: 'Kept.'}];
  const card = html(createElement(DecisionCardView, {card: {question: 'Needs permission', options, recommendation: null, byDefault: null}, busy: false, note: '', body: createElement(MissedSteps, {steps: missed}), choose: () => {}}));
  for (const {label} of options) expect(card).toMatch(new RegExp(`<button(?![^>]*disabled)[^>]*>${label}`));
  expect(card).not.toContain('More actions'); expect(card).not.toContain('>Allow');
  expect(card.indexOf('git push')).toBeLessThan(card.indexOf('Ask me again'));
  expect(html(createElement(PermissionNote, null, 'x'))).toContain('A note does not allow the step.');
});
it('lists missed steps below a question and says that the answer does not allow them', () => {
  const card = html(createElement(DecisionCardView, {card: {question: 'Which branch?', options: [], recommendation: null, byDefault: null}, busy: false, note: '', body: createElement(MissedSteps, {steps: missed, asked: true}), choose: () => {}}));
  expect(card.indexOf('Which branch?')).toBeLessThan(card.indexOf('git push'));
  expect(card).toContain('Send the notes'); expect(card).toContain('these steps were not done.'); expect(card).toContain('What you write here does not allow a step.');
});
it('names the item on an open request, and gives the reason when an answer came too late', () => {
  const card = html(createElement(StepApprovalCard, {item: step('s3', 'i1'), done: () => {}}));
  expect(card).toContain('For “Report”'); expect(card).toContain('That is not a refusal'); expect(card).not.toContain('is declined');
  expect(closedText(new ApiError(409, 'step_approval_closed', {error: 'step_approval_closed', message: 'The agent stopped waiting before you answered.'}))).toBe('The agent stopped waiting before you answered.');
});

it('shows the actual program cutoff separately from an earlier cap, and no guessed program deadline', () => {
  const open = step('s5','i1'), later = new Date(Date.now()+7200000).toISOString();
  const render = (item: StepApproval) => html(createElement(StepApprovalCard,{item,done:()=>{}}));
  const known = render({...open, programExpiresAt:open.expiresAt});
  expect(known).toContain('The program stops waiting at');
  expect(known).toContain(open.expiresAt);
  expect(known).not.toContain('Synauta can wait');
  const capped = render({...open, programExpiresAt:later});
  expect(capped).toContain(later);
  expect(capped).toContain(open.expiresAt);
  const unknown = render({...open, programExpiresAt:null});
  expect(unknown).toContain('may stop waiting at any time');
  expect(unknown).not.toContain('The program stops waiting at');
  expect(unknown).toContain('at most');
  for (const closed of [{...open,expiresAt:new Date(Date.now()-1).toISOString()},{...open,status:'lapsed' as const}]) {
    expect(render(closed)).not.toContain('Allow once');
    expect(permissions([], [closed])).toEqual([]);
  }
});

it('shows the tool and safe details on both the open and answered sign-in step', () => {
  const display = approvalDisplay('submit_turn_result', JSON.stringify({signIn:{tool:'Example',code:'ZYXW-5678',url:'https://example.com/private-marker'}}));
  const item = {...step('s3','i1'), ...display};
  const open = html(createElement(StepApprovalCard,{item,done:()=>{}}));
  const history = html(createElement(RecordedSteps,{steps:[{...display,id:item.id,agentName:item.agentName,outcome:'allowed',askedAt:item.createdAt,endedAt:item.createdAt}]}));
  for (const card of [open,history]) {
    expect(card).toContain('submit_turn_result');
    expect(card).toContain('Example');
    expect(card).not.toMatch(/private-marker|ZYXW-5678/);
  }
});
