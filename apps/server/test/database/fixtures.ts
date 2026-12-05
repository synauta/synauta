// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { randomUUID } from 'node:crypto';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { RunStreams } from '../../src/live.js';
export const chatCapabilities = {imageInput:false,fileInput:false,fileOutput:false,tools:false,nativeSessions:false,streaming:true,cancellation:true,usage:true,readOnlyEnforced:false};
// Synthetic protocol fixtures only: no SDK, model client, repository or credentials.
export class ProtocolRoomStore extends RoomStore {
  override async createModel(input: Parameters<RoomStore['createModel']>[0]) {
    const connections = new RunnerStore(this, new RunStreams());
    const connection = await connections.create('Synthetic external connection');
    const instance = await super.createModel({...input,kind:'agent',adapter:'external-agent',executionTarget:'runner:'+connection.runner.id});
    await connections.register(connection.runner.id,{protocol:'v1',features:['execution-timing'],instances:[{id:instance.id,capabilities:chatCapabilities}],repositoryBindings:[]});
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
