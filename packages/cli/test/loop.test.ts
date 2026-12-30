// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { OwnerDecisionAction, WorkPending, type StepApproval, type WorkItem, type WorkPlan } from '@synauta/contracts';
import { pendingWork as page } from '../../../apps/web/src/room-work.js';
import { ANSWER_MAX, commands, pages, printed, serverError } from '../src/answer.js';
import { itemWait, pendingWork, planWait, stepWait, type Look } from '../src/waits.js';
import { planSummary } from '../src/plan.js';
import { PER_PAGE, WITH_ITEMS } from '../src/loop.js';
import { watch, watchMinutes, type Reading } from '../src/watch.js';
import { CliError, EXIT } from '../src/answer.js';

const look: Look = {run: commands(false), page: pages('https://rooms.example.invalid'), access: null};
const item = (extra: object = {}) => ({id: 'w1', roomId: 'r1', title: 'Venue', state: 'waiting_for_you', playbook: 'make_and_review', planId: 'p1', planPosition: 1, stage: 'make', round: 1, pending: {kind: 'question', detail: 'Which day?'}, decision: null, briefing: null, blockingChecks: [], updatedAt: '2026-01-01T00:00:00.000Z', ...extra}) as unknown as WorkItem;
const plan = (extra: object = {}) => ({id: 'p1', roomId: 'r1', title: 'Offsite', state: 'running', waitingFor: null, pending: null, decision: null, briefing: null, planningItemId: 'w1', leadItems: [], autonomy: 'every_step', leadId: null, updatedAt: '2026-01-01T00:00:00.000Z', items: [], ...extra}) as unknown as WorkPlan;

it('lists the same work items and plans as the Inbox page', () => {
  const kinds = [null, ...WorkPending.shape.kind.options], states = ['queued', 'waiting_for_you', 'ready_for_you', 'waiting_for_agent', 'accepted'];
  const items = kinds.flatMap(kind => states.flatMap(state => ['make_and_review', 'review', 'plan', 'lead'].map(playbook => item({id: `${kind}/${state}/${playbook}`, state, playbook, pending: kind && {kind, detail: ''}}))));
  const plans = ['draft', 'running', 'paused', 'done', 'completed', 'stopped'].flatMap(state => [null, 'paused', 'proposal', 'split', 'lead', 'blocked', 'acceptance'].flatMap(waitingFor => [[], [{status: 'stopped', replacedBy: []}], [{status: 'failed', replacedBy: ['x']}]].map(list =>
    plan({id: `${state}/${waitingFor}/${list.length}`, state, waitingFor, items: list, leadItems: [{id: 'lead', state: 'waiting_for_you'}]}))));
  for (const some of [items, [], [item()], [item({id: 'lead'})], [item({pending: {kind: 'approve_split', detail: ''}})]]) expect(pendingWork(some, plans)).toEqual(page(some, plans));
});

it('asks again or refuses a missed step by its own command, and names the step', () => {
  const missed = item({pending: {kind: 'permission', detail: ''}, missedSteps: [{id: 's1', title: 'git push origin work/example', detail: '{"force":false}', agentName: 'Maker', endedAt: '2026-01-01T00:00:00.000Z'}],
    decision: {decisionId: 'd1', question: 'Permission?', options: [{action: 'ask_again', label: 'Ask me again', leadsTo: ''}, {action: 'refuse_step', label: 'Do not allow', leadsTo: ''}, {action: 'stop', label: 'Stop', leadsTo: ''}], recommendation: null, byDefault: null}});
  const wait = itemWait(missed, look);
  expect(wait).toMatchObject({needs: 'permission', missedSteps: ['git push origin work/example: {"force":false}']});
  expect(wait.exits.map(e => e.command?.split(' --')[0])).toEqual(['synauta work ask-again', 'synauta work refuse-step', 'synauta work stop']);
});

it('has a command for every way out, and none that an assistant may not use', () => {
  const options = OwnerDecisionAction.options.map(action => ({action, label: action, leadsTo: ''}));
  const card = {decisionId: 'd1', question: 'What now?', options, recommendation: null, byDefault: null};
  for (const wait of [itemWait(item({decision: card}), look), planWait(plan({decision: card, items: [{position: 1, status: 'failed', replacedBy: [], spec: {title: 'Venue'}}]}), look)]) for (const e of wait.exits) expect(e.command, e.do).toMatch(/^synauta /);
  const exits = itemWait(item({decision: card}), {...look, access: {startPlans: false, acceptWork: false}}).exits;
  expect(Object.fromEntries(exits.map(e => [e.do, e.needs ?? 'command']))).toMatchObject({accept: 'the permission accept_work, or the owner', extend: 'the owner', refuse_step: 'the owner', ask_again: 'command', signed_in: 'the owner', start_all: 'the permission start_plans and accept_work, or the owner', send_back: 'command', answer: 'command', stop: 'command'});
  // Accepting over blocking checks waives them: the owner's alone, whatever is turned on.
  expect(itemWait(item({decision: {...card, notice: 'Already merged.'}}), look).question).toBe('Already merged. What now?');
  const blocked = item({decision: card, pending: {kind: 'ready', detail: ''}, blockingChecks: [{name: 'build', status: 'failing'}]});
  expect(itemWait(blocked, look).exits[0]!.command).toContain('--waive-checks --text WHY');
  expect(itemWait(blocked, {...look, access: {startPlans: true, acceptWork: true}}).exits[0]).toMatchObject({needs: 'the owner'});
});

it('shows a step\'s own deadline only when it is known, and offers an assistant no way to decide it', () => {
  const asked = {id: 's1', roomId: 'r1', roomTitle: 'Garden', agentName: 'Maker', title: 'git push', detail: '', options: [], expiresAt: '2026-01-01T02:00:00.000Z', programExpiresAt: null, createdAt: '2026-01-01T00:00:00.000Z'} as unknown as StepApproval;
  const assistant: Look = {...look, access: {startPlans: true, acceptWork: true}};
  expect(stepWait(asked, assistant).byDefault).toBe('Answer by 2026-01-01T02:00:00.000Z at the latest. The program may stop waiting earlier.');
  expect(stepWait({...asked, programExpiresAt: '2026-01-01T00:05:00.000Z'}, assistant).byDefault).toContain('Program deadline: 2026-01-01T00:05:00.000Z');
  for (const options of [[], [{optionId: 'yes', name: 'Allow', kind: 'allow_once' as const}]]) {
    const wait = stepWait({...asked, options}, assistant);
    expect(wait).not.toHaveProperty('read');
    for (const e of wait.exits) { expect(e.command).toBeUndefined(); expect(e).toMatchObject({needs: 'the owner', link: expect.stringContaining('#step=s1')}); }
  }
});

it('keeps commands whole and safe to paste, and answers bounded', () => {
  expect(commands(true)('plan', 'answer', '--text', "It's $(fine)")).toBe("synauta plan answer --text 'It'\\''s $(fine)' --assistant");
  const huge = 'x'.repeat(20000), many = Array.from({length: 40}, (_, i) => ({id: `id-${i}`, title: huge.slice(0, 200), brief: huge, command: 'synauta inbox'}));
  const text = printed({items: many, brief: huge, link: 'https://rooms.example.invalid/#inbox'});
  expect(text.length).toBeLessThanOrEqual(ANSWER_MAX);
  expect(JSON.parse(text)).toMatchObject({link: 'https://rooms.example.invalid/#inbox', items: expect.arrayContaining([expect.objectContaining({id: 'id-39', command: 'synauta inbox'})])});
});

it('never prints more than the limit, whatever cannot be shortened', () => {
  const url = `https://example.com/${'x'.repeat(1900)}`, link = 'https://rooms.example.invalid/#inbox';
  const text = printed({id: 'w1', outputs: Array.from({length: 40}, () => ({url})), link, next: ['synauta inbox']}), cut = JSON.parse(text);
  expect(text.length).toBeLessThan(ANSWER_MAX);
  expect(cut).toMatchObject({id: 'w1', link, next: ['synauta inbox'], leftOut: 40 - cut.outputs.length}); expect(cut.outputs[0]).toEqual({url});
  expect(JSON.parse(printed({one: {url: 'x'.repeat(30000)}, link, next: ['synauta inbox']}))).toMatchObject({link, next: ['synauta inbox']});
});

it('names a wait after the blocking checks it shows', () => {
  const check = (name: string, extra: object = {}) => ({outputKey: 'o', name, status: 'pending', observedAt: '2026-01-01T00:00:00.000Z', revision: null, ...extra});
  const id = (...blockingChecks: object[]) => itemWait(item({blockingChecks}), look).id, one = id(check('Lint'));
  expect(id(check('Lint'))).toBe(one); expect(id(check('Lint'), check('Build'))).toBe(id(check('Build'), check('Lint')));
  for (const other of [id(), id(check('Lint'), check('Build')), id(check('Lint', {status: 'failing'})), id(check('Lint', {observedAt: '2026-01-02T00:00:00.000Z'})), id(check('Lint', {revision: 'a'})), id(check('Lint', {outputKey: 'p'}))]) expect(other).not.toBe(one);
  // A waiver lists every check. A summary without acceptance still counts the rest.
  const checks = Array.from({length: 12}, (_, i) => check('Gate ' + i));
  expect(itemWait(item({blockingChecks: checks, decision: {options: [{action: 'accept', label: 'Waive'}]}}), look))
    .toMatchObject({blockingChecks: checks.map(c => c.name + ': pending')});
  expect(itemWait(item({blockingChecks: Array.from({length: 12}, (_, i) => check(`Check ${i}`))}), look)).toMatchObject({blockingChecks: expect.arrayContaining([expect.stringContaining('2 more')])});
});

it('fits a full page of the largest waits in an answer', () => {
  const long = 'x'.repeat(4000), id = '10000000-0000-4000-8000-000000000001', briefing = {done: long, problems: long, decision: long, next: long};
  const options = ['answer', 'answer', 'answer', 'stop', 'extend'].map(action => ({action, label: 'It costs more. '.repeat(20), leadsTo: long}));
  const card = {decisionId: id, question: long, options, recommendation: long, byDefault: null};
  const items = Array.from({length: 40}, (_, i) => ({position: i + 1, status: i % 2 ? 'failed' : 'blocked', blockedBy: long, replacedBy: [], spec: {title: long}}));
  const wide = {...look, run: commands(true), rooms: new Map([[id, 'Room '.repeat(20)]])}, plans = planWait(plan({id, roomId: id, decision: card, briefing, items}), wide);
  const works = itemWait(item({id, roomId: id, planId: id, planTitle: long, title: long, decision: {...card, options: ['start_all', 'start_selected', 'accept', 'send_back', 'stop'].map(action => ({action, label: long, leadsTo: long}))}, briefing, pending: {kind: 'ready', detail: long, options: Array(8).fill(long)}, blockingChecks: Array(30).fill({name: long, status: 'failing'})}), wide);
  for (const wait of [plans, works]) expect(printed({waiting: Array(PER_PAGE).fill(wait), next: Array(9).fill(wait.exits[0]!.command)}).length).toBeLessThanOrEqual(ANSWER_MAX);
  // A plan with as many items as it can have, beside what waits in it.
  const full = {...plan({id, title: long, pending: long, briefing, totals: {}, items}), items: items.map(i => ({...i, id, workItemId: id, dependsOn: [], independent: false, origin: 'planner', spec: {title: long, makerId: id, reviewerIds: [id]}}))} as never;
  expect(printed({...planSummary(full, [{id, handle: 'a-handle-with-thirty-two-letters', enabled: true}]), waiting: Array(WITH_ITEMS).fill(plans), next: Array(9).fill(plans.exits[0]!.command)}).length).toBeLessThanOrEqual(ANSWER_MAX);
});

it('maps server errors to exit codes', () => {
  expect([400, 401, 403, 404, 409, 429, 503, 418].map(status => serverError(status, {error: 'x'}).exit)).toEqual([EXIT.usage, EXIT.signIn, EXIT.notAllowed, EXIT.notFound, EXIT.conflict, EXIT.unreachable, EXIT.unreachable, EXIT.failed]);
  expect(serverError(403, {error: 'assistant_permission_required', permission: 'accept_work', message: 'Ask the owner.'})).toMatchObject({message: 'Ask the owner.', details: {permission: 'accept_work'}});
});

it('ends a watch for a refusal, but not for a lost connection', async () => {
  const reading = (extra: Partial<Reading> = {}): Reading => ({title: 'Venue', link: '', waits: [], ended: null, progress: {}, ...extra});
  const steps: (Reading | CliError)[] = [reading(), new CliError('Lost', EXIT.unreachable), new CliError('Lost', EXIT.unreachable), reading({ended: 'completed'})];
  const next = async () => { const s = steps.shift()!; if (s instanceof CliError) throw s; return s; };
  expect(await watch(next, {minutes: 1, seen: [], interval: 1})).toMatchObject({result: 'ended', connectionLost: 1});
  steps.push(reading(), new CliError('Revoked', EXIT.signIn));
  await expect(watch(next, {minutes: 1, seen: [], interval: 1})).rejects.toMatchObject({exit: EXIT.signIn});
  expect(() => watchMinutes('0')).toThrow('--minutes');
});
