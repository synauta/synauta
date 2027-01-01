// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RoomLimits, connectorLimits, type RemoteWork, type TurnResultInput, type WorkTurnContextInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { workTurnPrompt } from '../src/work-prompt.js';

const briefing = {done: 'Volunteers are scheduled.', problems: 'Rain plan not checked.', decision: 'Approve the schedule.', next: 'Reminders go out.'};
const context = (stage: WorkTurnContextInput['stage'], allowed: string[], language = true): WorkTurnContextInput => ({
  itemId: randomUUID(), turnId: randomUUID(), title: 'Clean-up day', playbook: 'make_and_review', stage, role: stage === 'review' ? 'reviewer' : 'maker', round: 1,
  allowedResults: allowed, brief: 'Organise a neighbourhood clean-up day.', acceptance: [], finishInstruction: null, notes: [], previous: [], carry: '',
  ...(language ? {briefingLanguage: {tag: 'zh-CN', name: 'Chinese (China)'}} : {}),
});
function work(features: RemoteWork['features'], turn: WorkTurnContextInput): RemoteWork {
  return {lease: {runId: randomUUID(), fencingToken: 1, expiresAt: new Date(Date.now() + 45000).toISOString()}, instance: {id: randomUUID(), name: 'Fixture', kind: 'agent'}, capabilities: {} as RemoteWork['capabilities'],
    roomId: randomUUID(), participantId: randomUUID(), handle: 'agent', collaborative: true, deadlineAt: new Date(Date.now() + 60000).toISOString(), limits: connectorLimits(RoomLimits.parse({})),
    context: {roomTitle: 'Room', fromSeq: 1, uptoSeq: 1, messages: [], triggerMessageId: randomUUID(), participants: []}, features,
    task: {id: randomUUID(), rootId: randomUUID(), parentId: null, title: 'Clean-up day · plan 1', depth: 0, work: turn}} as unknown as RemoteWork;
}

it('tells the agent which results need a briefing, its four parts and the language', () => {
  const prompt = workTurnPrompt(context('make', ['ready_for_review', 'blocked', 'question']));
  // A maker's ready_for_review goes to the reviewer, so it needs no briefing.
  expect(prompt).toContain('A result of type "blocked", "question" stops this work item for the owner');
  expect(prompt).toContain('in Chinese (China) (zh-CN)');
  for (const part of ['- done:', '- problems:', '- decision:', '- next:']) expect(prompt).toContain(part);
  expect(prompt).toContain("project's language");
  // A turn without the negotiated language asks for no briefing.
  expect(workTurnPrompt(context('make', ['ready_for_review'], false))).not.toContain('briefing');
});

it('rejects a result that needs a briefing and has none within the turn, and passes one that has it', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(['dispatch', 'owner-briefing'], context('plan', ['plan', 'blocked', 'question']));
  const send = (result: object) => fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result})});
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    const missing = await send({type: 'plan', plan: 'Steps'});
    expect(missing.status).toBe(409);
    expect((await missing.json() as {error: string}).error).toMatch(/^briefing_required: .*Chinese \(China\)/);
    expect(submitted).toEqual([]);
    expect((await send({type: 'plan', plan: 'Steps', briefing})).status).toBe(200);
    expect(submitted).toEqual([{type: 'plan', plan: 'Steps', briefing}]);
  } finally { await tools.close(); }
});

it('does not send a briefing to a server that did not negotiate owner briefings', async () => {
  const tools = new RoomTools(); await tools.start();
  const submitted: TurnResultInput[] = [];
  const w = work(['dispatch'], context('plan', ['plan', 'blocked', 'question'], false));
  try {
    tools.begin(w, async () => {}, async () => false, async result => { submitted.push(result); return null; });
    const response = await fetch(tools.url, {method: 'POST', headers: {authorization: 'Bearer ' + tools.token, 'content-type': 'application/json'}, body: JSON.stringify({type: 'submit_turn_result', turnId: w.lease.runId, result: {type: 'plan', plan: 'Steps', briefing}})});
    expect(response.status).toBe(200);
    expect(submitted).toEqual([{type: 'plan', plan: 'Steps'}]);
  } finally { await tools.close(); }
});
