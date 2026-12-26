// SPDX-License-Identifier: AGPL-3.0-only
/** Delivery retries are durable in PostgreSQL. This worker never schedules work. */
export function startNotificationWorker(deliver:()=>Promise<void>, label='Notification'){
 let inFlight:Promise<void>|undefined,stopped=false;
 const run=()=>{if(stopped||inFlight)return;inFlight=deliver().catch(()=>{console.error(label+' delivery unavailable');}).finally(()=>{inFlight=undefined;});};
 run();const timer=setInterval(run,5000);
 return {async stop(){stopped=true;clearInterval(timer);await inFlight;}};
}
