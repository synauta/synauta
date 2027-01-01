// SPDX-License-Identifier: AGPL-3.0-only
// Q2: required checks decide completion. The connector tells a reviewer within its turn that an approval
// cannot stand while a required check is known to fail, and says how checks decide in its instructions.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const PR = {kind: 'pull_request', url: 'https://example.com/fair/pull/7'};
const FEATURES = ['dispatch', 'criteria-status', 'external-checks', 'check-gates'];
const failing = [{outputKey: `url:${PR.url}`, name: 'CI / test', observedAt: '2026-12-19T10:00:00Z', reportedBy: 'maker' as const, round: 1, revision: null}];
const context = (checks?: WorkTurnContextInput['checks']): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Publish the fair page', playbook: 'make_and_review', stage: 'review', role: 'reviewer', round: 1,
  allowedResults: ['verdict', 'blocked', 'question'], brief: 'A page for the fair.', acceptance: ['The page builds'], finishInstruction: null, notes: [], previous: [], carry: '',
  ...checks ? {checks} : {},
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'checker', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Review', depth: 0, work: turn}} as unknown as RemoteWork;
}
const check = (over: object = {}) => ({output: 1, name: 'CI / test', status: 'passing', observedAt: '2026-12-19T10:30:00Z', revision: 'a'.repeat(40), ...over});
const approve = (externalChecks?: object[]) => ({type: 'verdict', verdict: 'approve', summary: 'Fine.', outputs: [PR], criteria: [{criterion: 1, status: 'met', reason: 'Built.'}], ...externalChecks ? {externalChecks} : {}});

async function withTools(turn: WorkTurnContextInput, fn: (send: (result: object) => Promise<Response>, submitted: TurnResultInput[]) => Promise<void>) {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(turn, FEATURES);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try { tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; }); await fn(send, submitted); } finally { await tools.close(); }
}

it('shows inherited optional checks to the maker', () => {
  const turn = context({notRequired: ['Preview'], failing: []});
  expect(workTurnPrompt({...turn, stage: 'make', role: 'maker', allowedResults: ['ready_for_review']}, FEATURES)).toContain('Not required here: Preview.');
});

it('tells reviewers how required checks decide completion, with what is known to fail', () => {
  const prompt = workTurnPrompt(context({notRequired: ['license/cla'], failing}), FEATURES);
  expect(prompt).toContain('You cannot approve while a required check is failing');
  expect(prompt).toContain('Not required here: license/cla.');
  expect(prompt).toContain('Reported failing so far: "CI / test" (by the maker in round 1, read 2026-12-19T10:00:00Z). Read each again and report its current status.');
  expect(workTurnPrompt(context(), FEATURES.filter(f => f !== 'check-gates'))).not.toContain('You cannot approve');
});

it('refuses a reviewer\'s approval within the turn while a required check is known to fail', async () => {
  await withTools(context({notRequired: ['license/cla'], failing}), async (send, submitted) => {
    const error = async (result: object) => { const r = await send(result); expect(r.status).toBe(409); return (await r.json() as {error: string}).error; };
    // Local pass, remote fail: the maker reported the remote check failing, and the reviewer did not read it again.
    expect(await error(approve())).toMatch(/^work_checks_failing: required check "CI \/ test" was reported failing by the maker in round 1/);
    expect(await error(approve([check({status: 'failing', summary: 'Two tests failed.'})]))).toMatch(/^work_checks_failing: required check "CI \/ test" is failing on output 1/);
    // A check the owner does not require can fail.
    expect((await send(approve([check(), check({name: 'license/cla', status: 'failing', summary: 'Not signed.'})]))).status).toBe(200);
    expect(submitted).toHaveLength(1);
  });
  // Requesting changes is never refused for failing checks.
  await withTools(context({notRequired: [], failing}), async (send) => {
    expect((await send({type: 'verdict', verdict: 'changes_requested', summary: 'Fails.', findings: [{severity: 'high', description: 'CI fails.'}], outputs: [PR], criteria: [{criterion: 1, status: 'not_met', reason: 'Fails.'}]})).status).toBe(200);
  });
});
