// SPDX-License-Identifier: AGPL-3.0-only
// Q2: required external checks decide completion. Which checks block, how a rerun supersedes an earlier
// report with its provenance, and when a reviewer's approval is refused.
import { expect, it } from 'vitest';
import { approvalChecksProblem, checkRequired, type TurnResultInput } from '@synauta/contracts';
import { blockingLines, externalCheckViews, gate, knownFailing, type ReportedTurn } from '../../src/external-checks.js';
import { itemCard } from '../../src/decision-card.js';

const pr = {kind: 'pull_request' as const, url: 'https://example.com/fair/pull/7'};
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const at = (minute: number) => `2026-12-19T10:${String(minute).padStart(2, '0')}:00Z`;
const check = (name: string, status: string, over: object = {}) => ({output: 1, name, status, observedAt: at(0), revision: A, ...status === 'failing' || status === 'unavailable' ? {summary: `${name} ${status}.`} : {}, ...over});
const turn = (n: number, stage: string, round: number, result: object): ReportedTurn => ({turnId: id(n), stage, participantId: stage === 'review' ? id(9) : id(8), round, result: result as TurnResultInput});
const ready = (outputs: object[], externalChecks?: object[]) => ({type: 'ready_for_review', summary: 'Done.', checks: 'All tests pass locally.', outputs, ...externalChecks ? {externalChecks} : {}});
const verdict = (outputs: object[], externalChecks?: object[], v = 'approve') => ({type: 'verdict', verdict: v, summary: 'Fine.', findings: v === 'approve' ? [] : [{severity: 'high', description: 'Fix it.'}], outputs, ...externalChecks ? {externalChecks} : {}});
const gateOf = (turns: ReportedTurn[], outputs: object[] = [pr], options = {}) => externalCheckViews(turns, outputs as never, options);

it('blocks on every required status but a current pass, and never reads prose as a status', () => {
  const r = gateOf([turn(1, 'make', 1, ready([pr], [check('build', 'passing'), check('test', 'failing'), check('docs', 'pending'), check('e2e', 'cancelled'), check('deploy', 'unavailable')]))]);
  // The maker's prose says the tests pass locally; only the status field counts.
  expect(r.blocking.map(v => [v.name, v.status])).toEqual([['test', 'failing'], ['deploy', 'unavailable'], ['e2e', 'cancelled'], ['docs', 'pending']]);
  expect(r.blocking.map(v => v.blockingReason)).toEqual(['Failing: test failing.', 'Could not be read: deploy unavailable.', 'Cancelled before it finished.', 'Not finished yet.']);
  expect(r.required).toBe(5);
  expect(r.checks.find(v => v.name === 'build')).toMatchObject({required: true, blocking: false, blockingReason: null});
});

it('blocks on a stale success and on a pass whose commit is unknown', () => {
  // A new hand-in without a verifiable revision cannot preserve the earlier pass.
  const r = gateOf([turn(1, 'make', 1, ready([pr], [check('build', 'passing'), check('lint', 'passing')])), turn(2, 'make', 2, ready([pr], [check('lint', 'passing', {revision:undefined, observedAt: at(5)})]))]);
  expect(r.blocking.map(v => [v.name, v.current])).toEqual([['build', false]]);
  expect(r.blocking[0]!.blockingReason).toBe('Passed, but the result is stale: The maker handed in this output again in round 2; nobody has reported this check since.');
  // A pass on a shortened id cannot be matched to the commit.
  const out = [{kind: 'commit', repository: 'example/fair', commit: A}];
  const u = gateOf([turn(1, 'make', 1, ready(out, [check('build', 'passing', {revision: 'aaaaaaa'})]))], out);
  expect(u.blocking).toHaveLength(1);
  expect(u.blocking[0]).toMatchObject({commitUnknown: true, blocking: true});
  // A pass on an earlier commit of a pull request is stale once a newer commit is checked.
  const s = gateOf([turn(1, 'make', 1, ready([pr], [check('build', 'passing'), check('lint', 'passing')])), turn(2, 'make', 2, ready([pr], [check('lint', 'passing', {revision: B, observedAt: at(5)}), check('build', 'passing')]))]);
  expect(s.blocking.map(v => v.name)).toEqual(['build']);
});

it('lets a fresh passing rerun supersede a failure, with the provenance of the report it replaced', () => {
  const r = gateOf([turn(1, 'make', 1, ready([pr], [check('test', 'failing', {url: 'https://example.com/runs/1'})])),
    turn(2, 'review', 1, verdict([pr], [check('test', 'passing', {observedAt: at(10), url: 'https://example.com/runs/2'})]))]);
  expect(r.blocking).toEqual([]);
  expect(r.checks[0]).toMatchObject({status: 'passing', reportedBy: 'reviewer', supersedes: {status: 'failing', observedAt: at(0), reportedBy: 'maker', round: 1, turnId: id(1), url: 'https://example.com/runs/1', summary: 'test failing.', revision: A}});
  // A rerun read earlier than the failure does not supersede it, even when reported later.
  const late = gateOf([turn(1, 'make', 1, ready([pr], [check('test', 'failing', {observedAt: at(10)})])), turn(2, 'review', 1, verdict([pr], [check('test', 'passing', {observedAt: at(5)})]))]);
  expect(late.blocking.map(v => [v.status, v.supersedes])).toEqual([['failing', null]]);
  // A later failure supersedes an earlier pass.
  const worse = gateOf([turn(1, 'make', 1, ready([pr], [check('test', 'passing')])), turn(2, 'review', 1, verdict([pr], [check('test', 'failing', {observedAt: at(3)})]))]);
  expect(worse.blocking[0]).toMatchObject({status: 'failing', supersedes: {status: 'passing'}});
  // A rerun on a shortened id never supersedes a failure on the full id.
  const out = [{kind: 'commit', repository: 'example/fair', commit: A}];
  const short = gateOf([turn(1, 'make', 1, ready(out, [check('test', 'failing')])), turn(2, 'review', 1, verdict(out, [check('test', 'passing', {revision: 'aaaaaaa', observedAt: at(9)})]))], out);
  expect(short.blocking.map(v => [v.status, v.commitUnknown])).toEqual([['failing', false], ['passing', true]]);
  expect(short.checks.every(v => v.supersedes === null)).toBe(true);
});

it('does not block on checks the owner does not require, or on outputs no longer listed', () => {
  const turns = [turn(1, 'make', 1, ready([pr], [check('license/cla', 'failing'), check('CI / test', 'passing')]))];
  const r = gateOf(turns, [pr], {notRequired: ['License/CLA']});
  expect(r.blocking).toEqual([]);
  expect(r.required).toBe(1);
  expect(r.checks.find(v => v.name === 'license/cla')).toMatchObject({required: false, blocking: false});
  expect(checkRequired('license / cla', ['license/cla'])).toBe(true);
  expect(gateOf(turns, [{kind: 'link', url: 'https://example.com/other'}]).blocking).toEqual([]);
});

it('keeps a waived check visible with the waiver and stops it blocking', () => {
  const turns = [turn(1, 'make', 1, ready([pr], [check('deploy', 'unavailable')]))];
  const waiver = {outputKey: `url:${pr.url}`, name: 'Deploy', status: 'unavailable' as const, blockingReason: 'Could not be read.', observedAt: at(0), revision: A, note: 'The provider is down; checked by hand.', at: '2026-12-19T11:00:00.000Z'};
  const r = gateOf(turns, [pr], {waivers: [waiver]});
  expect(r.blocking).toEqual([]);
  expect(r.checks[0]).toMatchObject({blocking: false, blockingReason: 'Could not be read: deploy unavailable.', waived: waiver});
});

it('lists blocking checks for the owner and the next agent', () => {
  const r = gateOf([turn(1, 'make', 1, ready([pr], [check('test', 'failing', {url: 'https://example.com/runs/1'}), check('docs', 'pending')]))]);
  expect(blockingLines(r.blocking)).toBe(`- test on ${pr.url}: Failing: test failing. https://example.com/runs/1\n- docs on ${pr.url}: Not finished yet.`);
  expect(knownFailing(r.blocking)).toEqual([{outputKey: `url:${pr.url}`, name: 'test', observedAt: at(0), reportedBy: 'maker', round: 1, revision: A}]);
  expect(gate(r.checks, [`url:${pr.url}`], {notRequired: ['test', 'docs']})).toEqual([]);
});

it('refuses an approval while a required check is known to fail', () => {
  const approve = (checks?: object[]) => verdict([pr], checks) as never;
  const known = [{outputKey: `url:${pr.url}`, name: 'test', observedAt: at(0), reportedBy: 'maker' as const, round: 1, revision: null as string | null}];
  // Failing in the verdict itself.
  expect(approvalChecksProblem(approve([check('test', 'failing')]), [], [])).toBe('required check "test" is failing on output 1: request changes, or report a passing rerun before approving');
  expect(approvalChecksProblem(approve([check('test', 'failing')]), [], ['test'])).toBeNull();
  // Reported failing before (local pass, remote fail): an approval must read it again.
  expect(approvalChecksProblem(approve(), known, [])).toMatch(/^required check "test" was reported failing by the maker in round 1/);
  expect(approvalChecksProblem(approve([check('test', 'passing', {observedAt: at(5)})]), known, [])).toBeNull();
  // An older reading, or one on a shortened id, does not count as reading it again.
  expect(approvalChecksProblem(approve([check('test', 'passing', {observedAt: '2026-12-19T09:00:00Z'})]), known, [])).not.toBeNull();
  expect(approvalChecksProblem({...verdict([pr], [check('test', 'passing', {observedAt: at(5), revision: 'aaaaaaa'})]), outputs: [{kind: 'commit', repository: 'example/fair', commit: A}]} as never,
    [{...known[0]!, outputKey: `commit:example/fair@${A}`}], [])).not.toBeNull();
  // A reading of another commit than the failing one does not read it again.
  expect(approvalChecksProblem(approve([check('test', 'passing', {observedAt: at(5), revision: B})]), [{...known[0]!, revision: A}], [])).toMatch(/on commit a{40}: request changes, or read the check again on that commit/);
  expect(approvalChecksProblem(approve([check('test', 'passing', {observedAt: at(5)})]), [{...known[0]!, revision: A}], [])).toBeNull();
  // Pending or unavailable checks do not stop an approval, and changes requested are never refused.
  expect(approvalChecksProblem(approve([check('docs', 'pending'), check('deploy', 'unavailable')]), [], [])).toBeNull();
  expect(approvalChecksProblem(verdict([pr], [check('test', 'failing')], 'changes_requested') as never, known, [])).toBeNull();
});

it('says on the owner\'s card that accepting waives the blocking checks', () => {
  const facts = {title: 'Publish', state: 'ready_for_you', playbook: 'make_and_review', submitted: true, finishing: false, pending: {kind: 'ready' as const, detail: ''}, finishInstruction: null, unmet: 1, planner: false};
  expect(itemCard(facts, 'en')!.options[0]!.label).toBe('Accept work item');
  const card = itemCard({...facts, blocking: 2}, 'en')!;
  expect(card.options[0]!.label).toBe('Waive 2 blocking checks and accept');
  expect(card.recommendation).toMatch(/^2 required checks block completion: read them first/);
  const finish = itemCard({...facts, state: 'waiting_for_you', finishing: true, pending: {kind: 'checks_blocking', detail: ''}, blocking: 1}, 'zh-CN')!;
  expect(finish.options.map(o => o.action)).toEqual(['send_back', 'accept', 'stop']);
  expect(finish.options[1]!.label).toBe('豁免 1 项阻塞检查并验收');
});
