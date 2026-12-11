// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import type { CouncilBudgetView } from '@synauta/contracts';

/** Global ordering: Council admission budget -> source -> room -> run. */
export async function councilBudgetLock(c:PoolClient,owner:string) {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`council-budget:${owner}`]);
}
/** Operational allocation by UTC session-creation month, not a provider invoice.
 * Active families and closed families with unknown usage retain the session cap.
 * Closed, fully reported families release unused allocation. Never sum an estimate
 * and a reported amount for the same run. Retries/children belong to one family.
 */
export async function councilBudget(c:PoolClient,owner:string,limit:number,now:Date):Promise<CouncilBudgetView> {
  const month=now.toISOString().slice(0,7),start=new Date(`${month}-01T00:00:00Z`),end=new Date(start);
  end.setUTCMonth(end.getUTCMonth()+1);
  const rows=(await c.query<{reported:string;unknown:string;active:boolean;reservation:string}>(`
    SELECT coalesce(usage.reported,0)::text AS reported,coalesce(usage.unknown,0)::text AS unknown,
      EXISTS(SELECT 1 FROM tasks t WHERE coalesce(t.root_task_id,t.id)=s.task_id AND t.active)
        OR EXISTS(SELECT 1 FROM execution_allocations e JOIN runs q ON q.id=e.run_id JOIN task_attempts a ON a.chain_id=q.chain_id JOIN tasks t ON t.id=a.task_id WHERE coalesce(t.root_task_id,t.id)=s.task_id AND e.released_at IS NULL) AS active,
      coalesce(s.reserved_budget_usd,(r.snapshot->'charter'->'council'->>'max_session_cost_usd')::numeric)::text AS reservation
    FROM council_sessions s JOIN governance_revisions r ON r.id=s.revision_id
    LEFT JOIN LATERAL (
      SELECT sum((q.usage->>'costUsd')::numeric) AS reported,
        count(*) FILTER(WHERE q.started_at IS NOT NULL AND q.usage->>'costUsd' IS NULL) AS unknown
      FROM runs q JOIN task_attempts a ON a.chain_id=q.chain_id JOIN tasks t ON t.id=a.task_id
      WHERE coalesce(t.root_task_id,t.id)=s.task_id
    ) usage ON true
    WHERE s.owner_id=$1 AND s.created_at>=$2 AND s.created_at<$3`,[owner,start,end])).rows;
  // Agent reports are untrusted. Preserve raw evidence in runs, but keep the
  // public numeric representation finite. This bound exceeds every charter cap,
  // so truncated totals conservatively block further admission.
  const displayLimit=1_000_000_000;
  const rawReported=rows.reduce((n,r)=>n+Number(r.reported),0);
  const rawAllocated=rows.reduce((n,r)=>n+Math.max(Number(r.reported),r.active||Number(r.unknown)>0?Number(r.reservation):0),0);
  const reportedUsd=Math.min(displayLimit,rawReported),allocatedUsd=Math.min(displayLimit,rawAllocated);
  return {amountsTruncated:rawReported>displayLimit||rawAllocated>displayLimit,month,timezone:'UTC',limitUsd:limit,reportedUsd,allocatedUsd,remainingUsd:Math.max(0,limit-allocatedUsd),unknownRuns:rows.reduce((n,r)=>n+Number(r.unknown),0),activeSessions:rows.filter(r=>r.active).length,sessions:rows.length};
}
