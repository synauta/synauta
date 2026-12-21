// SPDX-License-Identifier: AGPL-3.0-only
// tool-sign-in: the connector offers sign-in requests, refuses within the turn one that is not public, and keeps the
// submitted code out of what the agent reports afterwards.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { AcpExecutor } from '../src/adapter.js';
import { TOOL_SIGN_IN, workTurnPrompt } from '../src/work-prompt.js';

const FEATURES = ['dispatch', 'work-status', 'tool-sign-in'];
const context = (allowed = ['ready_for_review', 'blocked', 'question', 'sign_in']): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Publish the notes', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1,
  allowedResults: allowed, brief: 'Publish the notes.', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: '',
});
function work(turn: WorkTurnContextInput, features: string[]): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'maker', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Make', depth: 0, work: turn}} as unknown as RemoteWork;
}
const signIn = (over: object = {}) => ({type: 'sign_in', signIn: {tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: new Date(Date.now() + 600000).toISOString(), ...over}});

it('advertises tool-sign-in and tells the agent how to ask for a sign-in only when the turn allows it', () => {
  expect(new AcpExecutor({connection: {stateDirectory: '/workspace/state'}} as never, async () => ({outcome: {outcome: 'cancelled'}})).features()).toContain('tool-sign-in');
  const prompt = workTurnPrompt(context(), FEATURES);
  expect(prompt).toContain(TOOL_SIGN_IN);
  expect(prompt).toContain('never ask the owner to put a password or verification code in the room');
  expect(workTurnPrompt(context(['ready_for_review', 'blocked', 'question']), FEATURES)).not.toContain('"sign_in"');
});

it('refuses within the turn a sign-in request that is not public, then takes the corrected one and keeps its code out of later status (1d, 4c)', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [], reports: string[] = [];
  const w = work(context(), FEATURES);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try {
    tools.begin(w, async r => { reports.push(r.summary); }, async () => false, async result => { submitted.push(result); return null; });
    const bad = await send(signIn({url: 'https://github.com/login/device?access_token=abc'}));
    expect(bad.status).toBe(409);
    expect((await bad.json() as {error: string}).error).toMatch(/^sign_in_invalid: "url" may only carry the user code/);
    expect((await send(signIn({instructions: 'Then type the password in the chat.'}))).status).toBe(409);
    expect(submitted).toHaveLength(0);
    expect((await send(signIn())).status).toBe(200);
    expect(submitted).toHaveLength(1);
    expect(tools.redactSignIn('Enter WXYZ-1234 on the page.')).toBe('Enter [sign-in code] on the page.');
    await tools.reportProgress({state: 'working', summary: 'Waiting for WXYZ-1234 to be entered.'});
    expect(reports).toEqual(['Waiting for [sign-in code] to be entered.']);
  } finally { await tools.close(); }
});
