// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import { DomainError } from './errors.js';

/**
 * One pending step per locked run. Reserve only the possible wait up front, so
 * even without another poll the deadline is finite. No lease or allocation changes.
 */
export async function pauseStep(c: PoolClient, runId: string, requestedAt?: string) {
  const row = (await c.query<{start: Date; cutoff: Date; program: Date | null}>(`
    WITH instant AS (SELECT clock_timestamp() AS t),
    limits AS (
      SELECT q.id,t,
        least(t,$2::timestamptz) +
          (runner_capabilities->>'permissionWaitSeconds')::numeric * interval '1 second' AS program,
        t + greatest(0,7200000-step_wait_ms)*interval '1 millisecond' AS cap
      FROM runs q CROSS JOIN instant WHERE q.id=$1 AND q.deadline_at>t AND q.lease_expires_at>t
    ), bounds AS (
      SELECT id,t,program,greatest(t,least(cap,program)) AS cutoff FROM limits
    )
    UPDATE runs q SET step_paused_at=t,step_pause_until=cutoff,deadline_at=deadline_at+(cutoff-t)
    FROM bounds b WHERE q.id=b.id RETURNING t AS start,cutoff,program`, [runId, requestedAt ?? null])).rows[0];
  if (!row) throw new DomainError('stale_lease', 409);
  return row;
}

/** Only the transition out of pending calls this. Return unused reservation even
 * when expiry is noticed late. A stop may already have shortened the deadline. */
export async function finishStepWait(c: PoolClient, stepId: unknown) {
  await c.query(`WITH elapsed AS (
    SELECT q.id, greatest(q.step_paused_at,least(s.decided_at,q.step_pause_until,q.finished_at,q.lease_expires_at,q.deadline_at)) AS ended
    FROM runs q JOIN step_approvals s ON s.run_id=q.id WHERE s.id=$1 AND q.step_paused_at IS NOT NULL
  )
  UPDATE runs q SET step_wait_ms=step_wait_ms+extract(epoch FROM (ended-step_paused_at))*1000,
    deadline_at=CASE WHEN cancel_requested THEN deadline_at ELSE deadline_at-(step_pause_until-ended) END,
    step_paused_at=NULL,step_pause_until=NULL FROM elapsed e WHERE q.id=e.id`, [stepId]);
}
