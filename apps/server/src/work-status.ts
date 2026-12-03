// SPDX-License-Identifier: AGPL-3.0-only
import { WorkStatusView } from '@synauta/contracts';
import type { RoomStore } from './store.js';
export async function workStatus(store:RoomStore,roomId:string) {
  await store.getRoom(roomId);
  const {rows}=await store.pool.query(`SELECT q.*,a.task_id FROM runs q LEFT JOIN task_attempts a ON a.chain_id=q.chain_id
    WHERE q.room_id=$1 ORDER BY (q.status='running') DESC,(q.status<>'queued') DESC,q.started_at DESC NULLS LAST,q.created_at DESC,q.id DESC LIMIT 100`,[roomId]);
  return rows.map(q=>WorkStatusView.parse({runId:q.id,participantId:q.participant_id,taskId:q.task_id??null,
    supported:q.runner_features.includes('work-status'),active:q.status==='running'&&!q.cancel_requested&&q.lease_expires_at?.getTime()>Date.now(),
    report:q.work_report?{...q.work_report,receivedAt:q.work_reported_at.toISOString(),stale:Date.now()-q.work_reported_at.getTime()>60000}:null}));
}
