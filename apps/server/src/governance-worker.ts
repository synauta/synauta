// SPDX-License-Identifier: AGPL-3.0-only
import type { Pool } from 'pg';
import { GovernanceStore } from './governance-store.js';
import type { GovernanceSourceFactory } from './governance-source.js';
import { RoomStore } from './store.js';

/** Network polling is isolated from the room admission/heartbeat maintenance loop. */
export function startGovernanceWorker(pool:Pool, factory:GovernanceSourceFactory) {
  let pending:Promise<void>|undefined, stopped=false;
  const run=()=>{
    if(stopped || pending)return;
    pending=(async()=>{
      const sources=await pool.query<{owner_id:string}>('SELECT owner_id FROM governance_sources WHERE poll_after<=now() ORDER BY poll_after LIMIT 20');
      // Bound parallel network work; DB reservations fence competing processes.
      for(let i=0;i<sources.rows.length;i+=4)await Promise.all(sources.rows.slice(i,i+4).map(row=>new GovernanceStore(new RoomStore(pool,row.owner_id),factory).reconcile()));
    })().catch(()=>console.error('Governance synchronization unavailable')).finally(()=>{pending=undefined;});
  };
  run();const interval=setInterval(run,30000).unref();
  return {async stop(){stopped=true;clearInterval(interval);await pending;}};
}
