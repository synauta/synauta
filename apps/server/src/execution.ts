// SPDX-License-Identifier: AGPL-3.0-only
import type { Pool, PoolClient } from 'pg';

// An expired lease bounds our knowledge of execution. A later recovery sweep
// must not charge the intervening offline time as if the agent were still leased.
export const executionSecondsSql = (alias: string, until = 'clock_timestamp()') =>
  `greatest(0,extract(epoch FROM least(${alias}.finished_at,${alias}.lease_expires_at,${alias}.deadline_at,${until})-${alias}.started_at))`;

export async function chainExecutionSeconds(client: Pool | PoolClient, chainId: string, through?: string): Promise<number> {
  const result = await client.query<{seconds: string}>(`SELECT coalesce(sum(${executionSecondsSql('q',through?'$2::timestamptz':'clock_timestamp()')}) FILTER (WHERE started_at IS NOT NULL),0)::text AS seconds FROM runs q WHERE chain_id=$1`, through?[chainId,through]:[chainId]);
  return Number(result.rows[0]!.seconds);
}

export function deadlineReason(row: Record<string, unknown>): string {
  return typeof row.deadline_reason === 'string' ? row.deadline_reason : 'run_timeout';
}

export function expiredReason(row: Record<string, unknown>): string {
  if (row.cancel_requested && typeof row.error_code === 'string') return row.error_code;
  if (row.deadline_at instanceof Date && row.lease_expires_at instanceof Date && row.deadline_at <= row.lease_expires_at)
    return deadlineReason(row);
  return 'lease_expired';
}

export function terminalExplanation(code: string): string {
  const explanations: Record<string, string> = {
    run_timeout: 'Execution time limit reached.',
    chain_duration_limit: 'Workflow execution budget exhausted.',
    task_family_duration_limit: 'Workflow execution budget exhausted.',
    owner_stopped: 'Run cancelled by the owner.',
    runner_stopped: 'The connector was stopped. Check the external agent before retrying.',
    connection_lost: 'Connection lost. Check the external agent before retrying; its outcome may be uncertain.',
    server_cancelled: 'The server requested cancellation.',
    runner_cancelled: 'The connector reported cancellation without a specific reason.',
    limits_tightened: 'Run stopped because the owner tightened its limits.',
  };
  return explanations[code] ?? `Run stopped: ${code}.`;
}

export function runTiming(row: Record<string, unknown>, now = Date.now()) {
  const stamp=(v:unknown)=>v instanceof Date?v.getTime():typeof v==='string'?Date.parse(v):null;
  const start=stamp(row.started_at),created=stamp(row.created_at) ?? now;
  const end=Math.min(now,...[row.finished_at,row.lease_expires_at,row.deadline_at].map(stamp).filter((n):n is number=>n!==null));
  return {executionSeconds:start===null?0:Math.max(0,(end-start)/1000),waitingSeconds:Math.max(0,((start ?? stamp(row.finished_at) ?? now)-created)/1000),executionRemainingSeconds:row.status==='running'?Math.max(0,((stamp(row.deadline_at) ?? now)-now)/1000):0};
}
