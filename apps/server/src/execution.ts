// SPDX-License-Identifier: AGPL-3.0-only
import type { Pool, PoolClient } from 'pg';

// An expired lease bounds our knowledge of execution. A later recovery sweep
// must not charge the intervening offline time as if the agent were still leased.
const occupiedSecondsSql = (alias: string, until = 'clock_timestamp()') =>
  `greatest(0,extract(epoch FROM least(${alias}.finished_at,${alias}.lease_expires_at,${alias}.deadline_at,${until})-${alias}.started_at))`;

// A live wait counts only until its cutoff, even if the next poll is late.
export const executionSecondsSql = (q: string, until = 'clock_timestamp()') =>
  `greatest(0,${occupiedSecondsSql(q, until)} - ${q}.step_wait_ms/1000 -
    coalesce(greatest(0,extract(epoch FROM least(${q}.finished_at,${q}.lease_expires_at,${q}.deadline_at,${q}.step_pause_until,${until})-${q}.step_paused_at)),0))`;

/**
 * Cost of a run (P5). What the agent reported counts first. A metered run without a report is estimated:
 * from the agent's estimate per run, else from its estimated hourly price and occupied time, including waits.
 * Other runs without a report have no known cost.
 */
export const reportedCostSql = (q: string) => `(${q}.usage->>'costUsd')::numeric`;
export const estimatedCostSql = (q: string) => `CASE WHEN ${q}.billing='metered' AND ${q}.started_at IS NOT NULL THEN coalesce(${q}.reserved_cost_usd,${q}.hourly_usd*${occupiedSecondsSql(q)}/3600) END`;
/** Reported or estimated cost of a run, or null when unknown. */
export const knownCostSql = (q: string) => `coalesce(${reportedCostSql(q)},${estimatedCostSql(q)})`;
/** What cost limits count: metered runs only. */
export const meteredCostSql = (q: string) => `CASE WHEN ${q}.billing='metered' THEN coalesce(${knownCostSql(q)},0) ELSE 0 END`;
/** Sums for WorkUsage over runs `q`: cost, its estimated part, metered cost, and started runs with no known cost. */
export const costColumnsSql = (q: string) => `coalesce(sum(${knownCostSql(q)}),0)::text AS cost,
  coalesce(sum(CASE WHEN ${reportedCostSql(q)} IS NULL THEN ${estimatedCostSql(q)} END),0)::text AS estimated,
  coalesce(sum(${meteredCostSql(q)}),0)::text AS metered,
  (count(*) FILTER (WHERE ${q}.started_at IS NOT NULL AND ${knownCostSql(q)} IS NULL))::text AS unpriced`;
export const costColumns = (row: {cost: string; estimated: string; metered: string; unpriced: string}) =>
  ({costUsd: Number(row.cost), estimatedUsd: Number(row.estimated), meteredUsd: Number(row.metered), unpricedRuns: Number(row.unpriced)});

/**
 * Whether an amount passes a cost limit (P5); there is none when it is null. `atLimit` also stops at the
 * limit itself, for a run whose cost is not known up front.
 */
export function overCostLimit(amount: number, limit: number | null | undefined, atLimit = false): boolean {
  return limit != null && (atLimit ? amount >= limit - 1e-9 : amount > limit + 1e-9);
}
/** The tighter of two sets of limits: the lower of each, where null (no limit) is the loosest. */
export function tighterLimits<T extends Record<string, number | null>>(a: T, b: T): T {
  const out: Record<string, number | null> = {...a};
  for (const key of Object.keys(a)) { const x = a[key] ?? null, y = b[key] ?? null; out[key] = x == null ? y : y == null ? x : Math.min(x, y); }
  return out as T;
}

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
  const pauseEnd=stamp(row.step_pause_until) ?? now;
  const wait=Number(row.step_wait_ms ?? 0)+Math.max(0,Math.min(end,pauseEnd)-(stamp(row.step_paused_at) ?? end));
  return {executionSeconds:start===null?0:Math.max(0,(end-start-wait)/1000),waitingSeconds:Math.max(0,((start ?? stamp(row.finished_at) ?? now)-created)/1000),executionRemainingSeconds:row.status==='running'?Math.max(0,((stamp(row.deadline_at) ?? now)-Math.max(now,pauseEnd))/1000):0};
}
