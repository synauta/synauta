// SPDX-License-Identifier: AGPL-3.0-only
import type { RoomStore } from './store.js';

/** One in-flight maintenance pass; database locks also serialize multiple servers. */
export function startTaskScheduler(store: RoomStore | (() => Promise<void>)) {
  let inFlight: Promise<void> | undefined;
  let healthy=true,stopped=false;
  const run=()=>{
    if(stopped || inFlight) return;
    inFlight=(async()=>{if (typeof store === 'function') await store(); else {await store.recoverExpired();await store.skipOffline();await store.tasks.tick();} healthy=true;})()
      .catch(()=>{healthy=false;console.error('Room task maintenance unavailable');})
      .finally(()=>{inFlight=undefined;});
  };
  run();const interval=setInterval(run,1000);
  return {ready:()=>healthy,async stop(){stopped=true;clearInterval(interval);await inFlight;}};
}
