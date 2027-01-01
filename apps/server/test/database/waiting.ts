// SPDX-License-Identifier: AGPL-3.0-only
// Makes a room in which one decision of every kind waits for the owner, through the same calls that connectors make.
import {legacyPlan} from './legacy-plan.js';
import { randomUUID } from 'node:crypto';
import { ActionApprovalRequest, CompletePost, EventPost, WorkItemCreate, type Feature, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { CouncilStore } from '../../src/council-store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { StepApprovals } from '../../src/step-approvals.js';
import { chatCapabilities, type ProtocolRoomStore } from './fixtures.js';
import { testSoftware } from './software.js';

const FEATURES: Feature[] = ['task-handoff', 'execution-timing', 'dispatch', 'owner-briefing', 'criteria-status', 'work-planning', 'step-approvals', 'step-clock', 'tool-sign-in', 'ready-answers', 'governance-decisions', 'action-approvals'];
export const KINDS = ['ready', 'question', 'blocked', 'permission', 'sign_in', 'limit', 'turn_failed', 'approve_plan', 'plan', 'council', 'action', 'conversation', 'step'] as const;
export type Kind = typeof KINDS[number];
export const briefing = {done: 'The notes are written and checked.', problems: 'The links were not checked.', decision: 'Whether to go on.', next: 'The work goes on.'};
export const answers: {label: string; text: string; recommended: boolean}[] = [{label: 'Agree', text: 'Agreed. Push work/example and open one pull request. Do not merge.', recommended: true}, {label: 'Do not push yet', text: 'Do not push. Hand in the commit.', recommended: false}];

export async function waitingRoom(store: ProtocolRoomStore, title: string) {
  const runners = new RunnerStore(store), steps = new StepApprovals(runners), council = new CouncilStore(store), plans = store.work.plans;
  const room = await store.createRoom({title, mode: 'collaborative', limits: {maxFollowups: 0}});
  const machines: string[] = [], seats: string[] = [], models: string[] = [];
  const connect = async () => { for (const [i, machine] of machines.entries()) await runners.register(machine, {protocol: 'v1', software: testSoftware, features: FEATURES, instances: [{id: models[i]!, capabilities: chatCapabilities}], repositoryBindings: []}); };
  for (const [position, handle] of ['planner', 'reviewer'].entries()) {
    const m = await store.createModel({name: `${handle} ${randomUUID().slice(0, 6)}`, providerRef: 'mock', model: handle});
    models.push(m.id); machines.push(m.executionTarget.slice(7));
    seats.push((await store.addParticipant(room.id, {modelId: m.id, handle, displayName: handle === 'planner' ? 'Maker' : 'Reviewer', position})).id);
  }
  await connect();
  const claim = async (at = 0) => { const {work} = await runners.claim(machines[at]!, randomUUID()); if (!work) throw new Error('No work to claim'); return work; };
  const machineOf = (w: RemoteWork) => w.instance.executionTarget.slice(7);
  const end = (w: RemoteWork, over: object = {}) => runners.complete(machineOf(w), CompletePost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, status: 'succeeded', text: 'Synthetic turn reply', quiescent: true, ...over}));
  const turn = async (w: RemoteWork, result: TurnResultInput) => {
    await runners.event(machineOf(w), EventPost.parse({runId: w.lease.runId, fencingToken: w.lease.fencingToken, sequence: 1, event: {type: 'turn_result', result}}));
    await end(w);
  };
  const spec = (name: string, extra: object = {}) => ({title: name, brief: 'Write the notes and publish them.', makerId: seats[0]!, reviewerIds: [seats[1]!], ...extra});
  const item = (name: string, extra: object = {}) => store.work.create(room.id, WorkItemCreate.parse(spec(name, extra)));
  const ask = (w: RemoteWork, name: string, over: object = {}) => steps.request(machineOf(w), w.lease.runId, {fencingToken: w.lease.fencingToken, requestKey: randomUUID(), title: name, detail: '{"command":"git push origin work/example"}',
    options: [{optionId: 'yes', name: 'Allow once', kind: 'allow_once'}, {optionId: 'no', name: 'Deny', kind: 'reject_once'}], ...over});
  const governed = async () => { await council.start({roomId: room.id, agents: [{role: 'planner', participantId: seats[0]!}, {role: 'reviewer', participantId: seats[1]!}]}, randomUUID()); return claim(); };
  const proposal = {statement: `Confirm the scope of ${title}`, rationale: 'The owner decides the scope.', goal: 'next-release', category: 'governance' as const, estimatedCostUsd: 0, changesGovernance: true, dissent: ['Check the date.']};

  /** Creates one wait and returns the ids it can be found by. `step` leaves its turn running, so make it last. */
  async function make(kind: Kind, name = `${title}: ${kind}`, extra: object = {}): Promise<string> {
    switch (kind) {
      case 'ready': {
        const {id} = await item(name, {acceptance: ['The notes are complete'], ...extra});
        await turn(await claim(), {type: 'ready_for_review', summary: 'The notes are written.', checks: '', outputs: [{kind: 'pull_request', url: 'https://github.com/example/notes/pull/7', label: 'Notes'}, {kind: 'link', url: 'https://example.com/preview.png', label: 'Preview image'}]});
        await turn(await claim(1), {type: 'verdict', verdict: 'approve', summary: 'Fine.', findings: [], outputs: [], criteria: [{criterion: 1, status: 'met', reason: 'Read them.'}], briefing});
        return id;
      }
      case 'question': { const {id} = await item(name, extra); await turn(await claim(), {type: 'question', question: 'The branch is ready.', options: [], ask: 'May I push the branch?', answers, briefing}); return id; }
      case 'blocked': { const {id} = await item(name, extra); await turn(await claim(), {type: 'blocked', reason: 'The date is unknown.', needed: 'A date.', ask: 'May I use Saturday?', answers, briefing}); return id; }
      case 'permission': {
        const {id} = await item(name, extra), w = await claim(), asked = await ask(w, 'git push origin work/example');
        await steps.lapse(machineOf(w), w.lease.runId, asked.id, w.lease.fencingToken);
        await turn(w, {type: 'blocked', reason: 'The owner declined the push.', needed: 'Permission to push.', ask: 'May I push the branch?', answers, briefing}); return id;
      }
      case 'sign_in': { const {id} = await item(name, extra); await turn(await claim(), {type: 'sign_in', signIn: {tool: 'example-cli', flow: 'command', command: 'example-cli auth login', instructions: 'Choose the work account.'}, briefing}); return id; }
      case 'limit': { const {id} = await item(name, {limits: {turns: 1}, ...extra}); await turn(await claim(), {type: 'ready_for_review', summary: 'Done.', checks: '', outputs: []}); return id; }
      case 'turn_failed': { const {id} = await item(name, extra); await end(await claim()); return id; }
      case 'approve_plan': { const {id} = await item(name, {planFirst: true, ...extra}); await turn(await claim(), {type: 'plan', plan: 'Write, check, publish.', briefing}); return id; }
      case 'plan': {
        const plan = await legacyPlan(plans, room.id, {title: name, items: [spec('First part'), spec('Second part')]} as never);
        const started = await plans.start(plan.id, plan.items.map(i => i.id));
        // Its first item ends unfinished, so the plan asks what to do with the other.
        await store.work.decide(started.items.find(i => i.workItemId)!.workItemId!, 'stop', ''); return plan.id;
      }
      case 'council': {
        const w = await governed();
        await end(w, {decisions: [{requestId: randomUUID(), decision: proposal}]});
        await end(await claim(1)); // The second agent of the Council reviews.
        const {id} = (await council.decisions(undefined, true)).items.find(d => d.roomId === room.id)!; return id;
      }
      case 'action': {
        const w = await governed();
        await end(w, {approval: ActionApprovalRequest.parse({requestId: randomUUID(), decision: {...proposal, statement: name}, action: {operation: 'publish.note', parameters: {repository: 'example/project', title: 'Release note'}}, continuation: 'Report the outcome.'})});
        return (await store.approvals.list()).items.find(a => a.roomId === room.id && a.status === 'pending')!.id;
      }
      case 'conversation': {
        await store.postMessage(room.id, '@planner Begin', randomUUID());
        const w = await claim(); await end(w, {replyRequests: [{type: 'request_reply', target: 'reviewer', reason: 'Please check the notes.'}]});
        return (await store.pausedChains()).find(c => c.roomId === room.id)!.id;
      }
      case 'step': { await item(name, extra); return (await ask(await claim(), name)).id; }
    }
  }
  return {room, seats, machines, runners, steps, council, make, claim, turn, end, ask, item, connect};
}
