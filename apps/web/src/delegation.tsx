// SPDX-License-Identifier: AGPL-3.0-only
import { RoomDelegation, type Delegation, type DelegationRule } from '@synauta/contracts';

const rules: Record<DelegationRule, [string, string]> = {
  acceptReview: ['Accept reviewed work', 'All reviewers must approve, all criteria must be met and required checks must pass.'],
  extendLimits: ['Extend item limits', 'Allow another turn or round within the remaining plan time and budget.'],
  retryFailure: ['Retry a failed turn', 'Retry once, then ask you. Finishes and cancellations always wait.'],
  repeatFinding: ['Continue a repeated finding', 'Send it back to the maker once per item, then ask you.'],
  scopedSplit: ['Approve a split', 'Keep the same brief and roles and divide the existing criteria among the parts.'],
  optionalChecks: ['Honor optional checks', 'Allow automatic acceptance when you marked checks as not required.'],
  integrate: ['Integrate into next', 'Use a merge-only instruction such as “Merge the reviewed branch into next and report checks.” Other instructions wait for you.'],
};

export const delegationLabel = (rule: unknown) => typeof rule === 'string' && Object.hasOwn(rules, rule) ? rules[rule as DelegationRule][0] : String(rule);

export function DelegationField({value, change, disabled = false}: {value: Delegation | undefined; change: (next: Delegation) => void; disabled?: boolean}) {
  const settings = value ?? RoomDelegation.parse({});
  return <details className="work-brief delegation">
    <summary>Room delegation · {settings.enabled ? 'On' : 'Off'}</summary>
    <label className="check"><input type="checkbox" disabled={disabled} checked={settings.enabled} onChange={e => change({...settings, enabled: e.target.checked})}/> Delegate routine decisions for all work in this room</label>
    <small className="muted">Applies to new decisions. When on, these rules replace timed defaults and plan approval preferences. You still decide plans, milestones, questions, sign-ins, new resources, production and irreversible actions.</small>
    {(Object.keys(rules) as DelegationRule[]).map(key => <label key={key}>
      <span><input type="checkbox" disabled={disabled || !settings.enabled} checked={settings.enabled && settings[key]} onChange={e => change({...settings, [key]: e.target.checked})}/> {rules[key][0]} · {settings.enabled && settings[key] ? 'On' : 'Off'}</span>
      <small className="muted">{rules[key][1]}</small>
    </label>)}
  </details>;
}

export function decisionDetail(detail: Record<string, unknown>) {
  if (Array.isArray(detail.names)) return ' · ' + detail.names.join(', ');
  if (Array.isArray(detail.items)) return ` · ${detail.items.length} parts`;
  if (detail.target) {
    const target = detail.target as {repository: string; branch: string};
    return ` · ${target.repository} → ${target.branch}`;
  }
  if (!detail.before || !detail.after) return '';
  const before = detail.before as Record<string, number>, after = detail.after as Record<string, number>;
  const labels = {rounds: 'Rounds', turns: 'Turns', seconds: 'Seconds', costUsd: 'Budget (USD)'};
  return Object.entries(labels).filter(([key]) => before[key] !== after[key])
    .map(([key, label]) => ` · ${label} ${before[key]} → ${after[key]}`).join('');
}
