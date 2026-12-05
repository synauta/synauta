// SPDX-License-Identifier: AGPL-3.0-only
import { DecisionCategory, DecisionLevel, DecisionSubmission, type GovernanceSnapshot } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';
type Level = z.infer<typeof DecisionLevel>;
export const levelRank = (level:Level) => Number(level.slice(1));
const higher = (a:Level,b:Level):Level => levelRank(a)>=levelRank(b)?a:b;

/** Conservative fields are still classified when other model output is malformed. */
export function classifyDecision(snapshot:GovernanceSnapshot, input:unknown) {
  const parsed=DecisionSubmission.safeParse(input);
  const raw=input && typeof input==='object' && !Array.isArray(input) ? input as Record<string,unknown> : {};
  const category=DecisionCategory.safeParse(raw.category);
  let level:Level=snapshot.charter.autonomy.default_level, rule='charter.default_level';
  if(category.success) {
    for(const [i,policy] of snapshot.policies.rules.entries()) {
      if('default' in policy){level=policy.default;rule=`policies.rules.${i}.default`;break;}
      const when=policy.when;
      if(when.changes_governance!==undefined && raw.changesGovernance!==when.changes_governance)continue;
      if(when.cost_usd_over!==undefined && (typeof raw.estimatedCostUsd!=='number' || !Number.isFinite(raw.estimatedCostUsd) || raw.estimatedCostUsd<=when.cost_usd_over))continue;
      if(when.category && !when.category.includes(category.data))continue;
      level=policy.level;rule=`policies.rules.${i}`;break;
    }
  }
  const malformed=!!raw.progress&&(raw.category!=='goal_progress'||raw.changesGovernance===true||!!raw.proposal||!!raw.reviewOf) || !category.success || !parsed.success || !snapshot.goals.some(goal=>goal.id===parsed.data?.goal);
  const floors:string[]=[];
  if(raw.progress&&(raw.progress as {status?:unknown}).status==='done'){level=higher(level,'L2');floors.push('completion_requires_owner');}
  if(raw.estimatedCostUsd===null && snapshot.policies.rules.some(policy=>'when' in policy && policy.when.cost_usd_over!==undefined)){level=higher(level,'L2');floors.push('cost_unknown');}
  if(raw.changesGovernance===true || raw.category==='governance'){level=higher(level,'L2');floors.push('governance_change');}
  if(malformed){level=higher(level,'L2');floors.push('invalid_decision');}
  const requested=DecisionLevel.safeParse(raw.proposedLevel);
  if(raw.progress&&level==='L0'&&requested.success&&requested.data==='L1'){level='L2';floors.push('progress_effect_requires_owner');}
  if(requested.success && levelRank(requested.data)>levelRank(level)){level=requested.data;floors.push('agent_requested_higher_level');}
  return {level,rule:[rule,...floors].join('; '),malformed,decision:parsed.success && !malformed ? parsed.data : null};
}

/** Unknown policy changes are conservatively treated as tightening for existing work. */
export function governanceTightens(previous:GovernanceSnapshot,next:GovernanceSnapshot) {
  return next.charter.budget.monthly_usd<previous.charter.budget.monthly_usd || next.charter.council.max_session_minutes<previous.charter.council.max_session_minutes || next.charter.council.max_session_cost_usd<previous.charter.council.max_session_cost_usd || levelRank(next.charter.autonomy.default_level)>levelRank(previous.charter.autonomy.default_level)
    || JSON.stringify(previous.charter.constraints)!==JSON.stringify(next.charter.constraints)
    || JSON.stringify(previous.charter.principles)!==JSON.stringify(next.charter.principles)
    || JSON.stringify(previous.policies)!==JSON.stringify(next.policies)
    || previous.roles.agents.some(agent=>{const current=next.roles.agents.find(row=>row.id===agent.id);return !current || agent.roles.some(role=>!current.roles.includes(role)) || JSON.stringify(agent.goals)!==JSON.stringify(current.goals);})
    || previous.goals.some(goal=>!next.goals.some(current=>current.id===goal.id));
}

export function buildCouncilAgenda(snapshot:GovernanceSnapshot, progress:unknown[], asks:unknown[], activity:unknown[]) {
  const priority={critical:0,high:1,normal:2,low:3};
  return {mission:snapshot.charter.mission,goals:[...snapshot.goals].sort((a,b)=>priority[a.priority]-priority[b.priority] || a.id.localeCompare(b.id)),progress,asks,activity};
}
