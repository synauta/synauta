// SPDX-License-Identifier: AGPL-3.0-only
import { upgradesFor } from './runner-policy.js';
import { WorkStatusView } from '@synauta/contracts';
import type { RoomStore } from './store.js';
import { activityView, guidanceFor, runningTurnView } from './turns.js';
/** Steps shown with a running turn in the room; Run details has the full list. */
const ROOM_STEPS = 30;
export async function workStatus(store:RoomStore,roomId:string) {
  await store.getRoom(roomId);
  const {rows}=await store.pool.query(`SELECT q.*,a.task_id,w.work_item_id FROM runs q LEFT JOIN task_attempts a ON a.chain_id=q.chain_id LEFT JOIN work_turns w ON w.task_id=a.task_id
    WHERE q.room_id=$1 ORDER BY (q.status='running') DESC,(q.status<>'queued') DESC,q.started_at DESC NULLS LAST,q.created_at DESC,q.id DESC LIMIT 100`,[roomId]);
  // Steps and guidance only for running turns: the room state stays small.
  const running=rows.filter(q=>q.status==='running');
  const upgrades = await upgradesFor(store.pool, store.ownerId, rows.filter(q => q.status === 'queued').map(q => q.participant_id));
  const guidance=await guidanceFor(store.pool,running);
  return rows.map(q=>{
    const active=q.status==='running'&&!q.cancel_requested&&q.lease_expires_at?.getTime()>Date.now();
    return WorkStatusView.parse({runId:q.id,participantId:q.participant_id,taskId:q.task_id??null,
      upgradeConnector:q.status === 'queued' ? upgrades.get(q.participant_id) : undefined,
      supported:q.runner_features.includes('work-status'),active,
      report:q.work_report?{...q.work_report,receivedAt:q.work_reported_at.toISOString(),stale:Date.now()-q.work_reported_at.getTime()>60000}:null,
      workItemId:q.work_item_id??null,
      ...(q.status==='running'?{turn:active&&q.work_item_id?runningTurnView(q):null,activity:activityView(q.activity,ROOM_STEPS),guidance:guidance.get(String(q.id))??[]}:{})});
  });
}
