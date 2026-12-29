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
    // Split across chunks: the first half is held until the second shows it is the code.
    const emitted = [tools.redactReply('Enter WXYZ'), tools.redactReply('-1234 on the page.'), tools.redactReply('', true)];
    expect(emitted.join('')).toBe('Enter [sign-in code] on the page.');
    expect(emitted.join('')).not.toContain('WXYZ-1234');
    // Text that only looked like the start of the code is released with the next chunk, or at the end.
    expect(tools.redactReply('Next: WX') + tools.redactReply('Y and more', true)).toBe('Next: WXY and more');
    expect(tools.redactReply('Ends with WXYZ') + tools.redactReply('', true)).toBe('Ends with WXYZ');
    await tools.reportProgress({state: 'working', summary: 'Waiting for WXYZ-1234 to be entered.'});
    expect(reports).toEqual(['Waiting for [sign-in code] to be entered.']);
  } finally { await tools.close(); }
});

it('refuses within the turn a briefing that carries a credential or asks for a code in the room (1d, 5b)', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work({...context(), briefingLanguage: {tag: 'zh-CN', name: 'Chinese (China)'}}, [...FEATURES, 'owner-briefing']);
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  const briefing = (done: string) => ({done, problems: '无。', decision: '在卡片上确认。', next: '继续工作。'});
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    for (const done of ['完成后请在房间里回复验证码。', 'Used ghp_abcdefghijklmnop1234 before.']) {
      const r = await send({...signIn(), briefing: briefing(done)});
      expect(r.status).toBe(409);
      expect((await r.json() as {error: string}).error).toMatch(/^sign_in_invalid: "briefing.done"/);
    }
    expect(submitted).toHaveLength(0);
    expect((await send({...signIn(), briefing: briefing('已在本机启动 gh 登录。')})).status).toBe(200);
  } finally { await tools.close(); }
});

it('defers the initial remote sign-in and issues material only in the owner-triggered turn', () => {
  const features = [...FEATURES,'sign-in-on-open'];
  const initial = workTurnPrompt(context(), features);
  expect(initial).toContain('"deferred":true');
  expect(initial).not.toContain(TOOL_SIGN_IN);
  const opened = workTurnPrompt({...context(),issueSignIn:'gh'},features);
  expect(opened).toContain('Do not defer again');
  expect(opened).toContain(TOOL_SIGN_IN);
});

it('keeps link issuance private before submission and across split replies and status', async () => {
  const tools = new RoomTools(), reports: string[] = [];
  const w = work({...context(), issueSignIn: 'Example'}, [...FEATURES, 'sign-in-on-open']);
  tools.begin(w, async r => { reports.push(r.summary); });
  const parts = ['https://login.example.com/', 'synthetic-marker'];
  const reply = parts.map(p => tools.redactReply(p)).join('') + tools.redactReply('', true);
  await tools.reportProgress({state: 'working', summary: parts.join('')});
  expect(/example|synthetic-marker/.test(reply + reports.join(''))).toBe(false);
  expect(workTurnPrompt(w.task!.work!, w.features!)).toContain('ONLY in signIn.url');
  tools.end();
});

it('accepts one long link only in the owner-triggered result and returns no link in the acknowledgement', async () => {
  const tools = new RoomTools(); await tools.start();
  const w = work({...context(), issueSignIn: 'gh'}, [...FEATURES, 'sign-in-on-open']);
  const url = 'https://login.example.com/synthetic-marker?code=true&token_usage=remote&id_token_add_organizations=true&state=' + 'a'.repeat(4096);
  let delivered = 0;
  try {
    tools.begin(w, undefined, undefined, async result => {
      if (result.type === 'sign_in' && result.signIn.url === url) delivered++;
      return null;
    });
    const page = url.split('?')[0]!;
    const leaks: TurnResultInput[] = [
      {type: 'blocked', reason: 'Failed at ' + page, needed: 'Retry.'},
      {type: 'question', question: 'Open ' + page + '?', options: []},
      {type: 'ready_for_review', summary: url, checks: '', outputs: []},
      {type: 'blocked', reason: 'Failed.', needed: 'Retry.', briefing: {done: 'Started.', problems: page, decision: 'Retry?', next: 'Wait.'}},
      {type: 'ready_for_review', summary: 'Finished.', checks: '', outputs: [{kind: 'link', url: page, label: 'Page'}]},
    ];
    for (const result of leaks) {
      const response = await fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'},
        body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
      expect(response.status).toBe(409);
      const error = await response.text();
      expect(error.includes('synthetic-marker')).toBe(false);
      expect(error).toContain('Remove all web links');
    }
    for (const bad of [true, false]) {
      const result = signIn({flow: 'link', url: bad ? url + '&access_token=sample' : url, code: undefined, account: 'Work', choice: 'Select Team.', remaining: 0});
      const response = await fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'},
        body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
      expect(response.status).toBe(bad ? 409 : 200);
      expect((await response.text()).includes('synthetic-marker')).toBe(false);
    }
    expect(delivered).toBe(1);
  } finally { tools.end(); await tools.close(); }
});
