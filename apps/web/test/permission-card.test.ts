// SPDX-License-Identifier: AGPL-3.0-only
// One permission per work item for every page, whether its request is open or nobody answered it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { approvalDisplay, stepRows, type StepApproval, type StepFacts, type WorkItem } from '@synauta/contracts';
import { permissionText } from '../src/permission-text.js';
import { ApiError } from '../src/api.js';
import { DecisionCardView } from '../src/decision-card.js';
import { RecordedSteps, MissedSteps, PermissionNote, permissions } from '../src/permission-card.js';
import { StepApprovalCard, closedText } from '../src/step-approvals.js';

const missed = [{id: 's1', title: 'git push origin work/example', detail: '{"branch":"work/example"}', agentName: 'Maker', endedAt: '2026-12-26T10:00:00.000Z'}, {id: 's2', title: 'Send the notes', detail: '', agentName: 'Maker', endedAt: '2026-12-26T10:01:00.000Z'}];
const item = (id: string, kind: string) => ({id, title: 'Report', pending: {kind, detail: ''}, missedSteps: missed}) as unknown as WorkItem;
const step = (id: string, itemId: string | null) => ({id, itemId, itemTitle: itemId && 'Report', roomId: 'r', roomTitle: 'Room', runId: 'run', participantId: 'p', agentName: 'Maker', title: 'git push origin work/example', detail: '', status: 'pending', optionId: null, createdAt: '2026-12-26T10:00:00.000Z', expiresAt: new Date(Date.now() + 300000).toISOString(), decidedAt: null,
  allow: [], repository: null, options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]}) as unknown as StepApproval;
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
  expect(card).toContain('before this step, for '); expect(card).toContain('“Report”'); expect(card).toContain('the agent can ask again'); expect(card).not.toContain('is declined');
  expect(closedText(new ApiError(409, 'step_approval_closed', {error: 'step_approval_closed', message: 'The agent stopped waiting before you answered.'}))).toBe('The agent stopped waiting before you answered.');
});

it('shows the actual program cutoff separately from an earlier cap, and no guessed program deadline', () => {
  const open = step('s5','i1'), later = new Date(Date.now()+7200000).toISOString();
  const render = (item: StepApproval) => html(createElement(StepApprovalCard,{item,done:()=>{}}));
  const known = render({...open, programExpiresAt:open.expiresAt});
  expect(known).toContain('The program stops waiting at');
  expect(known).toContain(open.expiresAt);
  expect(known).not.toContain('Synauta waits');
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

const facts = {kind: 'command' as const, target: 'pnpm test', reversible: null, agentReason: 'Check that the tests still pass',
  proof: {binding: '00000000-0000-4000-8000-000000000001', item: '00000000-0000-4000-8000-000000000002', rule: 'command' as const}};
const command = {...step('s6', 'i1'), itemCode: 'WEB-7', repository: 'example/app', title: 'cd /workspace/copy && pnpm test', detail: '$ pnpm test', facts, row: 'own_work' as const, rowValue: 'automatic' as const, allow: ['item', 'room'] as ('item' | 'room')[]};
const card = (item: StepApproval) => html(createElement(StepApprovalCard, {item, done: () => {}}));
it('shows the agent’s words, Synauta’s findings, a refusal and the closed exact step, in this order', () => {
  const text = card(command), at = (part: string) => text.indexOf(part);
  const parts = ['What the agent says', 'Maker’s own words:', 'Check that the tests still pass', 'What Synauta found', 'Run a repository command', 'pnpm test',
    'Can it be undone?', 'Not known', 'The room has not allowed this command yet.', 'If you refuse', 'The exact step', 'Show the exact command or change', 'cd /workspace/copy &amp;&amp; pnpm test', 'Allow once'];
  for (const [i, part] of parts.entries()) expect(at(part), part).toBeGreaterThan(i ? at(parts[i - 1]!) : -1);
  expect(text).toContain('<blockquote class="agent-words">');
  expect(text).toMatch(/<details><summary>Show the exact command/);
  expect(text).not.toContain('Shortened');
  expect(card({...command, detail: 'x'.repeat(4000)})).toContain('Shortened: the request was longer than Synauta keeps.');
  expect(text).toContain('aria-label="Maker asks to allow a step"');
  for (const label of ['Allow once', 'Allow for this work item', 'Allow in this room', 'Refuse']) expect(text).toMatch(new RegExp(`<button[^>]*aria-describedby="[^"]+"[^>]*>${label}<`));
});
it('says when a step is not recognised or has no reason, and never calls it safe', () => {
  const unknown = card({...command, facts: {...facts, kind: 'unknown', target: null, agentReason: null, proof: undefined}, row: null, allow: []});
  expect(unknown).toContain('Synauta does not recognise this step.'); expect(unknown).toContain('Maker gave no reason.');
  expect(unknown).toContain('No row of the room’s table fits this step');
  const old = card(step('s7', 'i1'));
  expect(old).toContain('Synauta does not recognise this step.'); expect(old).toContain('Maker gave no reason.');
  for (const text of [unknown, old]) expect(text.replace('does not call it safe', '')).not.toMatch(/safe/i);
  expect(card({...command, facts: {...facts, agentReason: '[Reason withheld]'}})).toContain('Synauta hid it');
});
it('names exactly what each wider answer covers, and offers it only where the server does', () => {
  const text = card(command);
  expect(text).toContain('“pnpm test” runs without asking in WEB-7 until WEB-7 ends. Other items still ask.');
  expect(text).toContain('in every item of this room that works in the repository example/app, until you withdraw it in Room settings.');
  expect(text.match(/can do whatever that code does/g)).toHaveLength(1);
  const del = card({...command, facts: {...facts, kind: 'delete', target: 'data', reversible: false}, row: 'delete', rowValue: 'ask', allow: [], options: [...command.options, {optionId: 'always', name: 'Always allow', kind: 'allow_always'}]});
  expect(del).not.toContain('Allow for this work item'); expect(del).not.toContain('Allow in this room'); expect(del).not.toContain('Always allow');
  expect(del).toContain('“Delete data or change permissions” is set to ask you.'); expect(del).toContain('<dd>No</dd>');
});
it('says which row asks, keeps several one-time choices under their own names, and warns before a test runs once', () => {
  const asking = card({...command, rowValue: 'ask', allow: []});
  expect(asking).toContain('“Work in one’s own branch or copy, and submit it for review” is set to ask you.');
  expect(asking).not.toContain('Allow for this work item'); expect(asking).not.toContain('not allowed this command yet');
  // A command that Synauta could not place in the item's copy: one answer, and still the warning.
  const unplaced = card({...command, facts: {...facts, proof: undefined}, allow: []});
  expect(unplaced).toContain('could not confirm that it stays in the item’s own copy');
  expect(unplaced.match(/can do whatever that code does/g)).toHaveLength(1);
  // Codex offers two one-time choices for the rest of its turn.
  const turn = card({...command, allow: [], options: [{optionId: 'turn', name: 'Allow for this turn', kind: 'allow_once'}, {optionId: 'strict', name: 'Allow for this turn with strict review', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}]});
  for (const name of ['Allow for this turn', 'Allow for this turn with strict review']) expect(turn).toMatch(new RegExp(`<button[^>]*>${name}</button>`));
  expect(turn).not.toContain('>Allow once<'); expect(turn).not.toContain('Only this step is done');
  expect(turn).toContain('it may cover more than this one step');
  expect(card({...command, detail: ''})).toContain('The program sent only this title.');
});

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/g, ' ');
/** What is left of a card after the agent's words, commands, names and Synauta's own name. */
const leftover = (html: string, item: StepApproval) => [item.title, item.detail, item.agentName, item.itemTitle, item.itemCode, item.repository, item.facts?.target, item.facts?.agentReason, 'Synauta']
  .filter((s): s is string => Boolean(s)).reduce((text, s) => text.split(s).join(' '), words(html));
const risky = {...command, facts: {...facts, kind: 'delete' as const, target: 'reports/old.csv', reversible: false, proof: undefined}, row: 'delete' as const, rowValue: 'ask' as const, allow: []};
const unrecognised = {...command, facts: {...facts, kind: 'unknown' as const, target: null, proof: undefined}, row: null, allow: []};
it('is in Chinese in a room with a Chinese language, keeping the agent’s words, and in English elsewhere', () => {
  for (const item of [command, risky, unrecognised]) {
    const zh = card({...item, language: 'zh-CN'});
    expect(zh).toContain('lang="zh-CN"'); expect(zh).toContain('代理怎么说'); expect(zh).toContain('可能出什么问题'); expect(zh).toContain('允许这一步吗？');
    expect(leftover(zh, item).match(/[A-Za-z]{2,}/g), item.facts?.kind).toBeNull();
    expect(card({...item, language: 'fr'})).toContain('What could go wrong');
  }
  const zh = card({...command, language: 'zh', rowValue: 'ask', allow: []});
  expect(zh).toContain('“在自己的分支或副本里工作，并提交审查”设为先问你。'); expect(zh).toContain('Check that the tests still pass'); expect(zh).toContain('cd /workspace/copy &amp;&amp; pnpm test');
});
it('says in one sentence what could go wrong for each kind of step, and that Synauta cannot tell for an unrecognised one', () => {
  for (const kind of Object.keys(stepRows) as StepFacts['kind'][]) {
    const text = card({...command, facts: {...facts, kind}}), wrong = permissionText().card.wrong[kind];
    expect(text.indexOf(wrong), kind).toBeGreaterThan(text.indexOf('What could go wrong'));
  }
  expect(card(unrecognised)).toContain('Synauta cannot say, so read the exact step before you allow it.');
  expect(card(risky)).toContain('What is deleted may be impossible to get back.');
});
it('names the risk at the top in words, and then Allow once is not the main button', () => {
  const top = (text: string) => text.slice(0, text.indexOf('waits for you'));
  const cases: [StepApproval, string][] = [[risky, 'It deletes something. It cannot be undone.'], [unrecognised, 'Synauta does not recognise this step.'],
    [{...command, facts: {...facts, kind: 'edit', reversible: false}}, 'It cannot be undone.'], [{...command, facts: {...facts, kind: 'send'}}, 'It sends a message or publishes.'],
    [{...command, facts: {...facts, kind: 'permissions'}}, 'It changes permissions.'], [step('s8', 'i1'), 'Synauta does not recognise this step.'],
    [{...command, facts: {...facts, kind: 'push'}}, 'It pushes to a branch that others use.'], [{...command, facts: {...facts, kind: 'install'}}, 'It installs a package whose code can then run here.']];
  for (const [item, said] of cases) {
    const text = card(item);
    expect(top(text)).toContain('Risky step.'); expect(top(text)).toContain(said);
    expect(text).toMatch(/<button[^>]*class="danger-outline"[^>]*>Allow once</); expect(text).not.toMatch(/class="primary"[^>]*>Allow once/);
  }
  expect(card(command)).not.toContain('Risky step'); expect(card(command)).toMatch(/class="primary"[^>]*>Allow once</);
  expect(card({...risky, language: 'zh-CN'})).toMatch(/有风险的步骤。.*它会删除东西。它无法撤销。.*等你决定.*class="danger-outline"[^>]*>允许一次</s);
});
it('says in the card’s language when an answer came too late or may not have arrived', () => {
  const late = new ApiError(409, 'step_approval_closed', {error: 'step_approval_closed', message: 'The agent stopped waiting before you answered.'});
  expect(closedText(late, permissionText('zh-CN'))).toBe('请求已结束，这次提交的回答没有生效。');
  expect(closedText(late, permissionText('fr'))).toBe('The agent stopped waiting before you answered.');
  expect(permissionText('zh').card.failed('Connection unavailable. Please try again.')).toBe('没能确认你的回答是否已送达。请再试一次。');
  expect(permissionText().card.failed('Connection unavailable. Please try again.')).toBe('Connection unavailable. Please try again.');
});
