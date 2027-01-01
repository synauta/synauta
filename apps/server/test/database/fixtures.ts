// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {testSoftware} from './software.js';
import { randomUUID } from 'node:crypto';
import type { RoomAuthorization } from '@synauta/contracts';
import { assistant } from '../../src/assistant.js';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunStreams } from '../../src/live.js';
export const chatCapabilities = {imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:true,readOnlyEnforced:false};
/** Every row that Synauta carries out asks, so that a test sees each decision. */
export const ASKS: RoomAuthorization = {level: 'careful', rows: {own_work: 'ask', run: 'ask'}};
/** Reviewed work and item plans go on without the owner; failures, limits and repeated findings ask. */
export const ON_REVIEW: RoomAuthorization = {level: 'balanced', rows: {run: 'ask'}};
// Synthetic protocol fixtures only: no SDK, model client, repository or credentials.
export class ProtocolRoomStore extends RoomStore {
  override createRoom(input: Parameters<RoomStore['createRoom']>[0]) { return super.createRoom({...assistant() ? {} : {authorization: ASKS}, ...input}); }
  override async createModel(input: Parameters<RoomStore['createModel']>[0]) {
    const connections = new RunnerStore(this, new RunStreams());
    const connection = await connections.create('Synthetic external connection');
    const instance = await super.createModel({...input,kind:'agent',adapter:'external-agent',executionTarget:'runner:'+connection.runner.id});
    await connections.register(connection.runner.id,{protocol:'v1', software:testSoftware,features:['execution-timing'],instances:[{id:instance.id,capabilities:chatCapabilities}],repositoryBindings:[]});
    return instance;
  }
  override async finish(...args:Parameters<RoomStore['finish']>) {
    await super.finish(...args);
    // This synthetic harness is synchronous: returning its result proves it stopped.
    // Real connectors exercise fenced acknowledgements in runners/concurrency tests.
    await this.pool.query("UPDATE execution_allocations SET released_at=now(),resolution='synthetic_harness_stopped' WHERE run_id=$1 AND released_at IS NULL AND EXISTS (SELECT 1 FROM runs WHERE id=$1 AND status<>'running')",[args[0].run.id]);
  }
  override async claim(seconds=30, remote?: {runnerId:string;requestId:string}) {
    if (remote) return super.claim(seconds,remote);
    const rows = await this.pool.query<{id:string}>('SELECT id FROM runners WHERE owner_id=$1 ORDER BY id',[this.ownerId]);
    for (const row of rows.rows) {
      const claim=await super.claim(seconds,{runnerId:row.id,requestId:randomUUID()});
      if (claim) return claim;
    }
    return null;
  }
}

/** Synthetic governance rules used across database tests. */
export const governanceDocument = `charter:
  mission: Deliver a useful, reliable project with independently operated agents.
  principles: [human-ownership, traceable-decisions, backwards-compatibility]
  constraints:
    - Existing agent tools, credentials and permissions stay with their operators.
  budget:
    monthly_usd: 60
  council:
    schedule: "0 6 * * *"
    timezone: America/Toronto
    max_session_minutes: 20
    max_session_cost_usd: 3
  autonomy:
    default_level: L2
policies:
  rules:
    - when: {category: [deletion_of_user_data, production_deploy]}
      level: L3
    - when: {changes_governance: true}
      level: L2
    - when: {cost_usd_over: 50}
      level: L2
    - when: {category: [external_communication, pricing, licensing]}
      level: L2
    - default: L1
roles:
  agents:
    - id: planner
      roles: [participate, propose]
      goals: [next-release]
    - id: reviewer
      roles: [participate, review]
      goals: [next-release]
goals:
  - id: next-release
    title: Prepare the next release
    outcome: A reviewed candidate is ready for owner acceptance.
    measure: Owner accepts the documented scope and verification results.
    priority: high
    owner: example-owner
`;
/** Save a new revision of the document, even when its text is unchanged. */
export async function saveRevision(governance:{overview():Promise<{revision:{id:string}|null}>;save(document:string,expected:string|null):Promise<unknown>},document:string) {
  const current=(await governance.overview()).revision;
  await governance.save(`${document}# revision ${crypto.randomUUID()}\n`,current?.id??null);
}
