// SPDX-License-Identifier: AGPL-3.0-only
import { publicText, GrantAction, GRANT_LABELS, type GrantSettings, DELEGATION_LABELS, RoomDelegation, type Delegation, type DelegationRule } from '@synauta/contracts';

const rules: Record<DelegationRule, string> = {
  acceptReview: 'All reviewers must approve, all criteria must be met and required checks must pass.',
  extendLimits: 'Allow another turn or round within the remaining plan time and budget.',
  retryFailure: 'Retry once, then ask you. Finishes and cancellations always wait.',
  repeatFinding: 'Send it back to the maker once per item, then ask you.',
  scopedSplit: 'Keep the same brief and roles and divide the existing criteria among the parts.',
  optionalChecks: 'Allow automatic acceptance when you marked checks as not required.',
  integrate: 'Use “Integrate the reviewed work into the non-production destination and report checks.” Choose the destination in advance. Unclear or additional actions wait for you.',
};

export const delegationLabel = (rule: unknown) => typeof rule === 'string' && Object.hasOwn(rules, rule) ? DELEGATION_LABELS[rule as DelegationRule] : ({
  standingApproval: 'Standing approval', timedDefault: 'Room time limit', milestones: 'Plan milestone rule', planLead: 'Plan lead',
} as Record<string, string>)[String(rule)] ?? 'Automatic decision';

export function DelegationField({value, change, disabled = false}: {value: Delegation | undefined; change: (next: Delegation) => void; disabled?: boolean}) {
  const settings = value ?? RoomDelegation.parse({});
  return <details className="work-brief delegation">
    <summary>Room delegation · {settings.enabled ? 'On' : 'Off'}</summary>
    <label className="check"><input type="checkbox" disabled={disabled} checked={settings.enabled} onChange={e => change({...settings, enabled: e.target.checked})}/> Delegate routine decisions for all work in this room</label>
    <small className="muted">Applies to new decisions. When on, these rules replace timed defaults and plan approval preferences. You still decide plans, milestones, questions, sign-ins, new resources, production and irreversible actions.</small>
    {(Object.keys(rules) as DelegationRule[]).map(key => <label key={key}>
      <span><input type="checkbox" disabled={disabled || !settings.enabled} checked={settings.enabled && settings[key]} onChange={e => change({...settings, [key]: e.target.checked})}/> {DELEGATION_LABELS[key]} · {settings.enabled && settings[key] ? 'On' : 'Off'}</span>
      <small className="muted">{rules[key]}</small>
    </label>)}
  </details>;
}

export function GrantField({value, change, enabled, integrate}: {
  value: GrantSettings[]; change: (next: GrantSettings[]) => void; enabled: boolean; integrate: boolean;
}) {
  return <details className="work-brief">
    <summary>Standing approvals for repository work ({value.length})</summary>
    <p>Only for this room’s maker, in the named repository, with next as the non-production destination.
      The review branch is work/ followed by the item ID. Integration requires a reviewed, accepted revision.
      These approvals never allow production, irreversible changes, spending, new resources or contacting others.</p>
    {!enabled && <p>Turn on room delegation to activate approvals.</p>}
    {!integrate && <p>Integration approvals are inactive while the integration rule is off.</p>}
    {value.map((grant, i) => {
      const update = (patch: Partial<GrantSettings>) => change(value.map((g, j) => i === j ? {...g, ...patch} : g));
      return <fieldset key={i}>
        <label>Repository<input required maxLength={200} placeholder="example/app" value={grant.repository}
          onChange={e => update({repository: e.target.value})}/></label>
        {GrantAction.options.map(action => <label key={action} className="check">
          <input type="checkbox" checked={grant.actions.includes(action)} required={!grant.actions.length}
            onChange={e => update({actions: e.target.checked ? [...grant.actions, action] : grant.actions.filter(a => a !== action)})}/>
          {GRANT_LABELS[action]}
        </label>)}
        <button type="button" onClick={() => change(value.filter((_, j) => i !== j))}>Revoke approvals for this repository</button>
      </fieldset>;
    })}
    <button type="button" disabled={value.length >= 10} onClick={() => change([...value, {repository: '', base: 'next', actions: []}])}>Add repository</button>
  </details>;
}

export function decisionDetail(detail: Record<string, unknown>) {
  const text = typeof detail.description === 'string' ? ' · ' + publicText(detail.description, 600) : '';
  return text + decisionScope(detail);
}

function decisionScope(detail: Record<string, unknown>) {
  if (Array.isArray(detail.names)) return ' · ' + detail.names.map(n => publicText(String(n), 200)).join(', ');
  if (Array.isArray(detail.items)) return ` · ${detail.items.length} parts`;
  if (detail.target) {
    const target = detail.target as {repository: string; branch: string};
    return ' · ' + publicText(`${target.repository} → ${target.branch}`, 600);
  }
  if (!detail.before || !detail.after) return '';
  const before = detail.before as Record<string, number>, after = detail.after as Record<string, number>;
  const labels = {rounds: 'Rounds', turns: 'Turns', seconds: 'Seconds', costUsd: 'Budget (USD)'};
  return Object.entries(labels).filter(([key]) => before[key] !== after[key])
    .map(([key, label]) => ` · ${label} ${before[key]} → ${after[key]}`).join('');
}
