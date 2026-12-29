// SPDX-License-Identifier: AGPL-3.0-only
// Ready answers: the connector asks for them, returns a question or blocker without usable ones within the turn, and
// takes the corrected result. An older server gets results without them.
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { AcpExecutor } from '../src/adapter.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const FEATURES = ['dispatch', 'owner-briefing', 'ready-answers'];
const turn = (tag = 'zh-CN', name = 'Chinese (China)'): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Publish the notes', playbook: 'make_and_review', stage: 'make', role: 'maker', round: 1,
  allowedResults: ['ready_for_review', 'blocked', 'question'], brief: 'Publish the notes.', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: '', briefingLanguage: {tag, name},
});
const work = (features: string[]) => ({lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {},
  roomId: randomUUID(), participantId: randomUUID(), handle: 'maker', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
  context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
  task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Make', depth: 0, work: turn()}}) as unknown as RemoteWork;
async function session(features: string[], use: (send: (result: object) => Promise<{status: number; error?: string}>, submitted: TurnResultInput[]) => Promise<void>) {
  const tools = new RoomTools(), submitted: TurnResultInput[] = [], w = work(features); await tools.start();
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    await use(async result => {
      const r = await fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
      return {status: r.status, ...await r.json().catch(() => ({})) as {error?: string}};
    }, submitted);
  } finally { await tools.close(); }
}
const briefing = {done: '分支已准备好。', problems: '无。', decision: '是否推送。', next: '继续工作。'};
const agree = {label: '同意', text: '同意。推送 work/example，并向 next 开一个 PR。不要合并。', recommended: true}, later = {label: '先不推送', text: '不要推送，先交付提交。'};
const asking = (type: 'question' | 'blocked', over: object = {}) => ({type, ...type === 'question' ? {question: 'The branch is ready.'} : {reason: 'The branch is ready.', needed: 'A decision.'}, briefing, ask: '可以推送这个分支吗？', answers: [agree, later], ...over});

it('advertises ready answers and explains them in the briefing language', () => {
  expect(new AcpExecutor({connection: {stateDirectory: '/workspace/state'}} as never, async () => ({outcome: {outcome: 'cancelled'}})).features()).toContain('ready-answers');
  const prompt = workTurnPrompt(turn(), FEATURES);
  expect(prompt).toContain('one to 3, each with "label"');
  expect(prompt).toContain('all in Chinese (China)');
  expect(prompt).toContain('"已完成" and "我做不到"');
  expect(prompt).toContain('It never allows a step of your program');
  expect(workTurnPrompt(turn('de', 'German'), FEATURES)).toContain('the German words for "Done"');
  expect(workTurnPrompt(turn(), ['dispatch', 'owner-briefing'])).not.toContain('"answers"');
});

it.each(['question', 'blocked'] as const)('returns a %s with missing, empty, too many, malformed or several recommended answers, then takes the corrected one in the same turn', async type => {
  await session(FEATURES, async (send, submitted) => {
    const four = [1, 2, 3, 4].map(n => ({label: `选项 ${n}`, text: `选择 ${n}。`}));
    for (const answers of [undefined, [], four, [{label: '同意'}], '同意', [agree, {...later, recommended: true}]]) {
      const r = await send(asking(type, {answers}));
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.error).toMatch(/^answers_invalid: .*then submit again$/s);
    }
    expect((await send(asking(type, {answers: undefined}))).error).toContain('in Chinese (China)');
    expect(submitted).toHaveLength(0);
    expect((await send(asking(type))).status).toBe(200);
    expect(submitted).toEqual([expect.objectContaining({type, ask: '可以推送这个分支吗？', answers: [agree, {...later, recommended: false}]})]);
  });
});

it('sends an older server results without answers, and other results need none', async () => {
  await session(['dispatch', 'owner-briefing'], async (send, submitted) => {
    expect((await send(asking('question'))).status).toBe(200);
    expect(submitted[0]).not.toHaveProperty('answers'); expect(submitted[0]).not.toHaveProperty('ask');
  });
  await session(FEATURES, async send => { expect((await send({type: 'ready_for_review', summary: 'Ready.'})).status).toBe(200); });
});

it.each(['question', 'blocked'] as const)('returns a %s with a personal link in its path, without repeating the link, and takes the corrected one in the same turn', async type => {
  await session(FEATURES, async (send, submitted) => {
    const link = 'https://login.example.com/magic/3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
    for (const over of [{answers: [{...agree, text: `打开 ${link} 登录。`}, later]}, {ask: `可以打开 ${link} 吗？`}]) {
      const r = await send(asking(type, over));
      expect(r.status).toBe(409); expect(r.error).toMatch(/^answers_invalid: .*personal link/s); expect(r.error).not.toContain('3f2b8c1e');
    }
    expect(submitted).toHaveLength(0);
    expect((await send(asking(type))).status).toBe(200);
    expect(submitted).toHaveLength(1);
  });
});
